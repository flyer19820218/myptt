/**
 * High-level Async PTT Client over WebSocket (/ws -> wss://ws.ptt.cc/bbs)
 * Coordinates VT100Terminal + Screen Parser + serialized command queue.
 */

import { VT100Terminal } from './vt100.js?v=27';
import {
  ScreenType,
  detectScreen,
  parseBoardList,
  parseArticleList,
  parseMailList,
  parseFullArticle,
  parseArticleStatusBar,
} from './ptt-parser.js?v=27';

const KEY_UP = '\x1b[A';
const KEY_DOWN = '\x1b[B';
const KEY_RIGHT = '\x1b[C';
const KEY_LEFT = '\x1b[D';
const KEY_PGUP = '\x1b[5~';
const KEY_PGDN = '\x1b[6~';
const KEY_HOME = '\x1b[1~';
const KEY_END = '\x1b[4~';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export class PttClient {
  constructor() {
    this.ws = null;
    this.connected = false;
    this.loggedIn = false;
    this.username = '';
    this.utf8Mode = true;
    this.autoOver18 = true;

    this.textEncoder = new TextEncoder();
    this.listeners = new Map();
    this.waiters = [];
    this.settleTimer = null;
    this.keepAliveTimer = null;

    // Command queue so concurrent UI actions don't collide
    this._queue = Promise.resolve();
    this._abortArticleLoad = false;

    this.term = new VT100Terminal({
      onSendBytes: (bytes) => this.sendRawBytes(bytes),
      onUpdate: () => this._onTerminalUpdate(),
    });
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    return () => this.listeners.get(event)?.delete(fn);
  }

  emit(event, payload) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[PttClient listener error:${event}]`, err);
      }
    }
  }

  enqueue(taskFn) {
    const next = this._queue.then(taskFn, taskFn);
    this._queue = next.catch(() => {});
    return next;
  }

  _onTerminalUpdate() {
    this.emit('term-update', this.term);

    // Debounce screen settle so waiters see complete redraws
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      const screen = detectScreen(this.term);
      this.emit('screen', screen);
      this._notifyWaiters(screen);
    }, 95);
  }

  _notifyWaiters(screen) {
    if (this.waiters.length === 0) return;
    const remaining = [];
    for (const w of this.waiters) {
      let matched = false;
      try {
        matched = Boolean(w.predicate(screen, this.term));
      } catch {
        matched = false;
      }
      if (matched) {
        clearTimeout(w.timer);
        w.resolve(screen);
      } else {
        remaining.push(w);
      }
    }
    this.waiters = remaining;
  }

  /**
   * Wait until screen settles and satisfies predicate(screen, term)
   */
  waitFor(predicate, timeoutMs = 12000, checkImmediate = false) {
    if (checkImmediate) {
      const current = detectScreen(this.term);
      if (predicate(current, this.term)) {
        return Promise.resolve(current);
      }
    }
    return new Promise((resolve, reject) => {
      const entry = {
        predicate,
        resolve,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== entry);
          const cur = detectScreen(this.term);
          reject(new Error(`等待 PTT 回應逾時（目前畫面：${cur.type}）`));
        }, timeoutMs),
      };
      this.waiters.push(entry);
    });
  }

  /**
   * Wait for the next terminal redraw + settle (regardless of screen type)
   */
  waitNextFrame(timeoutMs = 5000) {
    const startRev = this.term.revision;
    return this.waitFor((_, term) => term.revision > startRev, timeoutMs, false);
  }

  sendRawBytes(bytes) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(bytes);
  }

  sendText(str) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const bytes = this.textEncoder.encode(str);
    this.ws.send(bytes);
  }

  /**
   * Connect to /ws proxy -> wss://ws.ptt.cc/bbs
   */
  connect() {
    return new Promise((resolve, reject) => {
      this.disconnect(true);
      this.term.reset();
      this.term.setEncoding('big5');

      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${location.host}/ws`;

      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      let settled = false;

      ws.onopen = () => {
        this.connected = true;
        this._startKeepAlive();
        this.emit('status', { connected: true, loggedIn: false });
        settled = true;
        resolve();
      };

      ws.onmessage = (evt) => {
        if (evt.data instanceof ArrayBuffer) {
          this.term.feed(new Uint8Array(evt.data));
        } else if (typeof evt.data === 'string') {
          this.term.feed(this.textEncoder.encode(evt.data));
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error('無法連線到 PTT WebSocket 代理，請確認伺服器狀態。'));
        }
      };

      ws.onclose = (evt) => {
        this._stopKeepAlive();
        const wasConnected = this.connected;
        this.connected = false;
        this.loggedIn = false;
        // Reject pending waiters
        for (const w of this.waiters) {
          clearTimeout(w.timer);
        }
        this.waiters = [];
        this.emit('status', { connected: false, loggedIn: false, code: evt.code });
        if (wasConnected) {
          this.emit('disconnected', { code: evt.code, reason: evt.reason });
        }
      };
    });
  }

  disconnect(silent = false) {
    this._stopKeepAlive();
    this._abortArticleLoad = true;
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      if (silent) {
        old.onclose = null;
        old.onerror = null;
        old.onmessage = null;
      }
      try {
        old.close(1000, 'user disconnect');
      } catch {}
    }
    this.connected = false;
    this.loggedIn = false;
  }

  _startKeepAlive() {
    this._stopKeepAlive();
    this.keepAliveTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        // Send Telnet NOP (IAC NOP) so PTT won't idle-disconnect
        this.sendRawBytes(new Uint8Array([255, 241]));
      }
    }, 55000);
  }

  _stopKeepAlive() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  /**
   * Full login sequence with callbacks for interactive prompts (e.g., duplicate login kick)
   */
  async login({ username, password, utf8Mode = true, onPromptKick }) {
    this.utf8Mode = utf8Mode;
    const cleanUser = username.trim();
    const isGuest = cleanUser.toLowerCase() === 'guest';
    this.username = cleanUser.replace(/,$/, '');

    // Always start from a clean WebSocket connection & terminal buffer
    await this.connect();

    // 1. Wait for "請輸入代號"
    await this.waitFor((s) => s.type === ScreenType.LOGIN_USER, 15000, true);

    // 2. Send username (append ',' for UTF-8 mode on non-guest accounts)
    const loginId = !isGuest && utf8Mode ? `${this.username},` : this.username;
    this.sendText(loginId + '\r');

    if (!isGuest && utf8Mode) {
      this.term.setEncoding('utf8');
    }

    if (!isGuest) {
      // Wait for password prompt or immediate error
      const afterUser = await this.waitFor(
        (s) =>
          s.type === ScreenType.LOGIN_PASS ||
          s.type === ScreenType.LOGIN_ERROR ||
          s.type === ScreenType.GUEST_DISABLED,
        12000,
        false
      );
      if (afterUser.type === ScreenType.GUEST_DISABLED) {
        throw new Error('PTT BBS 已停用 guest 連線，請改點下方「免帳號直接逛」或輸入正式帳號。');
      }
      if (afterUser.type === ScreenType.LOGIN_ERROR) {
        throw new Error('查無此帳號或代號輸入有誤');
      }
      this.sendText(password + '\r');
    } else {
      throw new Error('PTT BBS 已停用 guest 連線，請改點下方「免帳號直接逛」或輸入正式帳號。');
    }

    // 3. Step through post-login prompts until we reach MAIN_MENU
    const maxSteps = 18;
    let minRev = this.term.revision;

    for (let step = 0; step < maxSteps; step++) {
      const screen = await this.waitFor(
        (s, t) =>
          t.revision > minRev &&
          (s.type === ScreenType.MAIN_MENU ||
            s.type === ScreenType.LOGIN_ERROR ||
            s.type === ScreenType.KICK_DUPLICATE ||
            s.type === ScreenType.DELETE_BAD_LOGIN ||
            s.type === ScreenType.UNFINISHED_POST ||
            s.type === ScreenType.PRESS_ANY_KEY ||
            s.type === ScreenType.LOGIN_USER),
        15000,
        false
      );

      if (screen.type === ScreenType.MAIN_MENU) {
        this.loggedIn = true;
        this.emit('status', { connected: true, loggedIn: true, username: this.username });
        return { username: this.username };
      }

      if (screen.type === ScreenType.LOGIN_ERROR) {
        const errLine =
          this.term
            .getLines()
            .find((l) => l.includes('密碼不對') || l.includes('無此帳號'))
            ?.trim() || '密碼不對或無此帳號，請檢查大小寫。';
        this.disconnect(true);
        throw new Error(`PTT 回覆：${errLine}`);
      }

      if (screen.type === ScreenType.LOGIN_USER) {
        throw new Error('登入失敗，請確認帳號密碼或開啟終端機查看原因。');
      }

      if (screen.type === ScreenType.KICK_DUPLICATE) {
        let shouldKick = true;
        if (onPromptKick) {
          shouldKick = await onPromptKick();
        }
        minRev = this.term.revision;
        this.sendText((shouldKick ? 'y' : 'n') + '\r');
        continue;
      }

      if (screen.type === ScreenType.DELETE_BAD_LOGIN) {
        minRev = this.term.revision;
        this.sendText('n\r');
        continue;
      }

      if (screen.type === ScreenType.UNFINISHED_POST) {
        // Keep draft safe by pressing q (do not delete)
        minRev = this.term.revision;
        this.sendText('q\r');
        continue;
      }

      if (screen.type === ScreenType.PRESS_ANY_KEY) {
        minRev = this.term.revision;
        this.sendText('\r');
        continue;
      }
    }

    throw new Error('登入流程未進入主選單，請點右上角「終端機」查看目前畫面。');
  }

  /**
   * Navigate reliably back to MAIN_MENU from any screen
   */
  async goMainMenu() {
    this._abortArticleLoad = true;
    for (let i = 0; i < 8; i++) {
      const s = detectScreen(this.term);
      if (s.type === ScreenType.MAIN_MENU) return s;

      if (s.type === ScreenType.PRESS_ANY_KEY) {
        this.sendText(' ');
      } else if (s.type === ScreenType.OVER_18) {
        this.sendText('n\r');
      } else {
        this.sendText(KEY_LEFT);
      }

      try {
        await this.waitNextFrame(2500);
      } catch {
        // Try 'q' as fallback
        this.sendText('q');
        await sleep(200);
      }
    }
    const finalScreen = detectScreen(this.term);
    if (finalScreen.type !== ScreenType.MAIN_MENU) {
      throw new Error(`無法返回主選單（目前在 ${finalScreen.type}），請用終端機檢視`);
    }
    return finalScreen;
  }

  /**
   * Fetch Favorites (我的最愛) - auto-paginates up to 4 pages
   */
  getFavorites() {
    return this.enqueue(async () => {
      const cur = detectScreen(this.term);
      if (cur.type === ScreenType.BOARD_LIST && cur.listKind === 'FAVORITES') {
        // Already on Favorites! Jump to top (page 1) if needed, then parse directly
        const beforeHome = this.term.revision;
        this.sendText(KEY_HOME);
        try {
          await this.waitFor((_, t) => t.revision > beforeHome, 450, false);
        } catch {}
        return await this._collectBoardListPages(4);
      }

      await this.goMainMenu();
      const beforeRev = this.term.revision;
      this.sendText('f');
      await sleep(90);
      this.sendText('\r');
      await this.waitFor(
        (s, t) => t.revision > beforeRev && s.type === ScreenType.BOARD_LIST,
        8000,
        false
      );

      return await this._collectBoardListPages(6);
    });
  }

  /**
   * Enter a Favorites folder by its 1-based index
   */
  openFavoriteFolder(folderIndex) {
    return this.enqueue(async () => {
      const cur = detectScreen(this.term);
      if (cur.type !== ScreenType.BOARD_LIST) {
        throw new Error('目前不在我的最愛列表');
      }
      const beforeRev = this.term.revision;
      this.sendText(`${folderIndex}\r`);
      await sleep(160);
      this.sendText(KEY_RIGHT);
      await this.waitFor(
        (s, t) => t.revision > beforeRev && s.type === ScreenType.BOARD_LIST,
        6000,
        false
      );
      return await this._collectBoardListPages(3);
    });
  }

  /**
   * Fetch Hot Boards (即時熱門看板)
   */
  getHotBoards() {
    return this.enqueue(async () => {
      await this.goMainMenu();
      this.sendText('c\r');
      const classScreen = await this.waitFor(
        (s) => s.type === ScreenType.CLASS_MENU || s.type === ScreenType.BOARD_LIST,
        8000,
        false
      );

      if (classScreen.type === ScreenType.CLASS_MENU) {
        // Find which numbered item is "即時熱門看板" (usually 1)
        const lines = this.term.getLines();
        let targetNum = '1';
        for (const line of lines) {
          const m = line.match(/^\s*[●>]?\s*(\d+)\s+.*熱門看板/);
          if (m) {
            targetNum = m[1];
            break;
          }
        }
        this.sendText(`${targetNum}\r`);
        await this.waitFor((s) => s.type === ScreenType.BOARD_LIST, 8000, false);
      }

      return await this._collectBoardListPages(3);
    });
  }

  async _collectBoardListPages(maxPages = 3) {
    const byName = new Map();
    const result = [];

    const mergeCurrent = () => {
      const pageBoards = parseBoardList(this.term);
      let added = 0;
      for (const b of pageBoards) {
        const key = b.isFolder ? `folder:${b.index}:${b.name}` : b.name.toLowerCase();
        if (!byName.has(key)) {
          byName.set(key, b);
          result.push(b);
          added++;
        }
      }
      return added;
    };

    const firstAdded = mergeCurrent();

    // Only paginate with PgDn if page 1 actually filled all 20 rows
    if (firstAdded >= 20) {
      for (let p = 1; p < maxPages; p++) {
        const beforeRev = this.term.revision;
        this.sendText(KEY_PGDN);
        try {
          await this.waitFor((_, t) => t.revision > beforeRev, 1200, false);
        } catch {
          break;
        }
        const added = mergeCurrent();
        if (added === 0) break;
      }
      // Return cursor cleanly back to top of list
      this.sendText(KEY_HOME);
      await sleep(120);
    }

    return result;
  }

  /**
   * Internal (non-enqueued) helper to jump directly into a board by name
   */
  async _enterBoardInternal(boardName) {
    this._abortArticleLoad = true;
    const target = boardName.trim();
    if (!target) throw new Error('請輸入看板名稱');

    // If already in ARTICLE_LIST of the exact target board, no need to re-enter
    const cur0 = detectScreen(this.term);
    if (
      cur0.type === ScreenType.ARTICLE_LIST &&
      cur0.boardName &&
      cur0.boardName.toLowerCase() === target.toLowerCase()
    ) {
      return this._parseCurrentBoardPage(cur0.boardName);
    }

    // Fast direct path: if currently on BOARD_LIST and target board is visible on screen,
    // jump by its index number + RIGHT arrow (completely bypasses 's' prompt quirks!)
    let minRev = this.term.revision;
    let enteredDirectly = false;
    if (cur0.type === ScreenType.BOARD_LIST) {
      const visibleBoards = parseBoardList(this.term);
      const found = visibleBoards.find(
        (b) => !b.isFolder && b.name.toLowerCase() === target.toLowerCase()
      );
      if (found) {
        this.sendText(`${found.index}\r`);
        await sleep(160);
        minRev = this.term.revision;
        this.sendText(KEY_RIGHT);
        enteredDirectly = true;
      }
    }

    if (!enteredDirectly) {
      // Ensure we are on a screen that accepts 's' (Main Menu / Board List / Article List)
      const cur = detectScreen(this.term);
      if (
        cur.type !== ScreenType.MAIN_MENU &&
        cur.type !== ScreenType.BOARD_LIST &&
        cur.type !== ScreenType.ARTICLE_LIST
      ) {
        await this.goMainMenu();
      }

      // 1. Send 's' and wait for PTT to display "請輸入看板名稱" prompt
      const revBeforeS = this.term.revision;
      this.sendText('s');
      try {
        await this.waitFor(
          (sc, t) => t.revision > revBeforeS && sc.type === ScreenType.BOARD_PROMPT,
          2500,
          false
        );
      } catch {
        await sleep(220);
      }

      // 2. Send exact board name + Enter
      minRev = this.term.revision;
      this.sendText(target + '\r');
    }

    // 3. Step through 18+ prompt, custom ANSI welcome banner (進板畫面), until ARTICLE_LIST
    let stayedCount = 0;
    for (let step = 0; step < 10; step++) {
      let s;
      try {
        s = await this.waitFor(
          (sc, t) => t.revision > minRev && sc.type !== ScreenType.BOARD_PROMPT,
          5000,
          false
        );
      } catch {
        // Re-check current screen in case update settled right before waitFor
        s = detectScreen(this.term);
      }

      if (s.type === ScreenType.ARTICLE_LIST) {
        return this._parseCurrentBoardPage(s.boardName || target);
      }

      if (s.type === ScreenType.OVER_18) {
        if (this.autoOver18) {
          minRev = this.term.revision;
          this.sendText('y\r');
          continue;
        } else {
          throw new Error('此看板需年滿 18 歲（請於主選單設定開啟自動確認，或在終端機確認）。');
        }
      }

      if (s.type === ScreenType.PRESS_ANY_KEY || s.type === ScreenType.UNKNOWN) {
        minRev = this.term.revision;
        this.sendText(' ');
        continue;
      }

      // If still on BOARD_LIST: PTT may have cleared 's' prompt first OR moved cursor onto target board
      if (s.type === ScreenType.BOARD_LIST) {
        stayedCount++;
        if (stayedCount === 1) {
          // Wait briefly for board transition packet, then check if cursor landed on target board
          await sleep(320);
          const after = detectScreen(this.term);
          if (after.type === ScreenType.ARTICLE_LIST) {
            return this._parseCurrentBoardPage(after.boardName || target);
          }
          if (after.type === ScreenType.OVER_18 || after.type === ScreenType.PRESS_ANY_KEY || after.type === ScreenType.UNKNOWN) {
            minRev = this.term.revision;
            this.sendText(after.type === ScreenType.OVER_18 ? 'y\r' : ' ');
            continue;
          }
          const rows = parseBoardList(this.term);
          const cursorRow = rows.find((b) => b.hasCursor && !b.isFolder);
          if (cursorRow && cursorRow.name.toLowerCase() === target.toLowerCase()) {
            minRev = this.term.revision;
            this.sendText(KEY_RIGHT);
            continue;
          }
        }
        if (stayedCount >= 2) {
          throw new Error(`找不到看板「${target}」，請點右上角 >_ 查看終端機`);
        }
        minRev = this.term.revision;
        continue;
      }

      // If on MAIN_MENU: 's' in Main Menu may select board without entering -> press 'r' or Enter
      if (s.type === ScreenType.MAIN_MENU) {
        stayedCount++;
        if (stayedCount === 1) {
          await sleep(260);
          const after = detectScreen(this.term);
          if (after.type === ScreenType.ARTICLE_LIST) {
            return this._parseCurrentBoardPage(after.boardName || target);
          }
          // Try entering selected board from Main Menu
          minRev = this.term.revision;
          this.sendText('r\r');
          continue;
        }
        throw new Error(`無法從主選單進入看板「${target}」，請點右上角 >_ 查看終端機`);
      }
    }

    throw new Error(`無法進入看板「${target}」（可點右上角 >_ 查看終端機）`);
  }

  /**
   * Jump directly into any board by English name using PTT's 's' shortcut
   */
  enterBoard(boardName) {
    return this.enqueue(() => this._enterBoardInternal(boardName));
  }

  _parseCurrentBoardPage(boardName) {
    const items = parseArticleList(this.term);
    const pinned = items.filter((a) => a.isPinned);
    const normal = items.filter((a) => !a.isPinned);
    // Sort newest first (highest num, or highest terminal row when >=100k bullet articles have num=-1)
    normal.sort((a, b) => (a.num > 0 && b.num > 0 ? b.num - a.num : b.row - a.row));
    return {
      boardName,
      pinned,
      articles: normal,
      minNum: normal.length ? normal[normal.length - 1].num : 0,
    };
  }

  /**
   * Load older articles in current board (PageUp)
   */
  loadOlderArticles(boardName) {
    return this.enqueue(async () => {
      const s = detectScreen(this.term);
      if (s.type !== ScreenType.ARTICLE_LIST) {
        throw new Error('目前不在文章列表');
      }
      const beforeRev = this.term.revision;
      this.sendText(KEY_PGUP);
      await this.waitFor((_, t) => t.revision > beforeRev, 5000, false);
      return this._parseCurrentBoardPage(s.boardName || boardName);
    });
  }

  /**
   * Refresh current board (jump to latest bottom)
   */
  refreshBoard(boardName) {
    return this.enqueue(async () => {
      const s = detectScreen(this.term);
      if (s.type !== ScreenType.ARTICLE_LIST) {
        // Re-enter board cleanly
        return await this.enterBoard(boardName);
      }
      // If in search mode, exit search first
      const beforeRev = this.term.revision;
      this.sendText(KEY_END);
      try {
        await this.waitFor((_, t) => t.revision > beforeRev, 1500, false);
      } catch {}
      // Toggle refresh with Left + Right or re-enter? Re-entering via 's' guarantees fresh list!
      this.sendText('s');
      await sleep(140);
      this.sendText((s.boardName || boardName) + '\r');
      for (let step = 0; step < 4; step++) {
        const sc = await this.waitFor(
          (x) =>
            x.type === ScreenType.ARTICLE_LIST ||
            x.type === ScreenType.PRESS_ANY_KEY ||
            x.type === ScreenType.OVER_18,
          6000,
          false
        );
        if (sc.type === ScreenType.ARTICLE_LIST) {
          return this._parseCurrentBoardPage(sc.boardName || boardName);
        }
        if (sc.type === ScreenType.OVER_18) this.sendText('y\r');
        else this.sendText(' ');
      }
      return this._parseCurrentBoardPage(boardName);
    });
  }

  /**
   * Search articles inside current board
   * mode: 'title' ('/') | 'author' ('a') | 'push' ('Z')
   */
  searchInBoard(boardName, { mode = 'title', query }) {
    return this.enqueue(async () => {
      const s = detectScreen(this.term);
      if (s.type !== ScreenType.ARTICLE_LIST) {
        throw new Error('請先進入看板再搜尋');
      }
      const key = mode === 'author' ? 'a' : mode === 'push' ? 'Z' : '/';
      this.sendText(key);
      await sleep(140);
      const beforeRev = this.term.revision;
      this.sendText(query.trim() + '\r');
      await this.waitFor((_, t) => t.revision > beforeRev, 6000, false);
      return this._parseCurrentBoardPage(s.boardName || boardName);
    });
  }

  /**
   * Exit search filter in board
   */
  exitBoardSearch(boardName) {
    return this.enqueue(async () => {
      const s = detectScreen(this.term);
      if (s.type === ScreenType.ARTICLE_LIST) {
        const beforeRev = this.term.revision;
        this.sendText(KEY_LEFT);
        try {
          await this.waitFor((_, t) => t.revision > beforeRev, 3000, false);
        } catch {}
        const after = detectScreen(this.term);
        if (after.type === ScreenType.ARTICLE_LIST) {
          return this._parseCurrentBoardPage(after.boardName || boardName);
        }
      }
      // If we accidentally left the board, jump right back in
      this.sendText('s');
      await sleep(140);
      this.sendText(boardName + '\r');
      for (let i = 0; i < 4; i++) {
        const sc = await this.waitFor(
          (x) => x.type === ScreenType.ARTICLE_LIST || x.type === ScreenType.PRESS_ANY_KEY || x.type === ScreenType.OVER_18,
          6000,
          false
        );
        if (sc.type === ScreenType.ARTICLE_LIST) return this._parseCurrentBoardPage(sc.boardName || boardName);
        if (sc.type === ScreenType.OVER_18) this.sendText('y\r');
        else this.sendText(' ');
      }
      return this._parseCurrentBoardPage(boardName);
    });
  }

  /**
   * Internal helper: move cursor onto target article in ARTICLE_LIST
   */
  async _locateArticleCursor(article) {
    if (article.num > 0 && !article.isPinned) {
      this.sendText(`${article.num}\r`);
      await sleep(170);
      return true;
    }

    const findMatch = () => {
      const list = parseArticleList(this.term);
      const match =
        list.find((a) => a.author === article.author && a.titleRaw === article.titleRaw) ||
        list.find((a) => a.author === article.author && a.title === article.title) ||
        list.find((a) => a.title === article.title);
      const cursorItem = list.find((a) => a.hasCursor) || list[0];
      return { match, cursorItem };
    };

    let found = findMatch();
    if (!found.match && article.isPinned) {
      this.sendText('$');
      await sleep(180);
      found = findMatch();
    }
    if (!found.match) {
      for (let tries = 0; tries < 4 && !found.match; tries++) {
        const rev = this.term.revision;
        this.sendText(KEY_PGDN);
        try {
          await this.waitFor((_, t) => t.revision > rev, 1200, false);
        } catch {
          break;
        }
        found = findMatch();
      }
    }
    if (!found.match) {
      for (let tries = 0; tries < 6 && !found.match; tries++) {
        const rev = this.term.revision;
        this.sendText(KEY_PGUP);
        try {
          await this.waitFor((_, t) => t.revision > rev, 1200, false);
        } catch {
          break;
        }
        found = findMatch();
      }
    }

    if (found.match && found.cursorItem) {
      const diff = found.match.row - found.cursorItem.row;
      if (diff < 0) {
        for (let k = 0; k < -diff; k++) this.sendText(KEY_UP);
      } else if (diff > 0) {
        for (let k = 0; k < diff; k++) this.sendText(KEY_DOWN);
      }
      await sleep(160);
      return true;
    }
    return false;
  }

  /**
   * Press Shift+Q on an article in ARTICLE_LIST to instantly get its exact #AID and Web URL!
   * Allows 0.3s 100% full loading of 2,000+ push threads without 90-page BBS pagination limits.
   */
  getArticleInfo(article) {
    return this.enqueue(async () => {
      let cur = detectScreen(this.term);
      if (cur.type === ScreenType.ARTICLE_VIEW) {
        this.sendText(KEY_LEFT);
        try {
          cur = await this.waitFor((s) => s.type === ScreenType.ARTICLE_LIST, 4000, false);
        } catch {
          return { aid: '', href: '' };
        }
      }
      if (cur.type !== ScreenType.ARTICLE_LIST) {
        return { aid: '', href: '' };
      }

      const located = await this._locateArticleCursor(article);
      if (!located) return { aid: '', href: '' };

      const revBeforeQ = this.term.revision;
      this.sendText('Q');
      try {
        await this.waitFor(
          (_, t) =>
            t.revision > revBeforeQ &&
            (t.getScreenText().includes('文章代碼') || t.getScreenText().includes('文章網址')),
          2200,
          false
        );
      } catch {
        // Dismiss any partial popup safely
        this.sendText(' ');
        return { aid: '', href: '' };
      }

      const text = this.term.getScreenText();
      const aidMatch = text.match(/#[0-9A-Za-z\-_]{8}/);
      const urlMatch = text.match(/https?:\/\/www\.ptt\.cc(\/bbs\/[A-Za-z0-9_.\-/]+\.html)/i);

      // Dismiss Shift+Q popup box cleanly back to ARTICLE_LIST
      const revDismiss = this.term.revision;
      this.sendText(' ');
      try {
        await this.waitFor((_, t) => t.revision > revDismiss, 1200, false);
      } catch {}

      return {
        aid: aidMatch ? aidMatch[0] : '',
        href: urlMatch ? urlMatch[1] : '',
      };
    });
  }

  /**
   * Open an article by its article number (or pinned/bullet row) and stream-read all pages!
   * Calls onProgress(parsedArticle, { percent, done, lineCount }) incrementally.
   */
  readArticle(article, { onProgress, maxPages = 240 } = {}) {
    this._abortArticleLoad = true; // abort any previous article streaming
    return this.enqueue(async () => {
      this._abortArticleLoad = false;

      // Ensure we are in ARTICLE_LIST (if currently inside another article, exit first)
      let cur = detectScreen(this.term);
      if (cur.type === ScreenType.ARTICLE_VIEW) {
        this.sendText(KEY_LEFT);
        cur = await this.waitFor((s) => s.type === ScreenType.ARTICLE_LIST, 5000, false);
      }
      if (cur.type !== ScreenType.ARTICLE_LIST) {
        throw new Error('目前不在看板列表，無法開啟文章');
      }

      // Move cursor to the target article
      await this._locateArticleCursor(article);

      // Enter the article
      this.sendText(KEY_RIGHT);

      let firstScreen;
      try {
        firstScreen = await this.waitFor(
          (s) => s.type === ScreenType.ARTICLE_VIEW || s.type === ScreenType.PRESS_ANY_KEY,
          6000,
          false
        );
      } catch {
        throw new Error('文章無法開啟（可能已被刪除或連線逾時）');
      }

      if (firstScreen.type === ScreenType.PRESS_ANY_KEY) {
        this.sendText(' ');
        throw new Error('此文章已不存在或無法閱讀');
      }

      // Stream-collect lines using row 23 line numbers (startLine ~ endLine)
      const lineMap = new Map();

      const captureScreen = () => {
        const meta = parseArticleStatusBar(this.term.getLineText(23));
        if (!meta) return null;

        const count = Math.min(23, meta.endLine - meta.startLine + 1);
        for (let r = 0; r < count; r++) {
          const lineNo = meta.startLine + r;
          lineMap.set(lineNo, {
            lineNo,
            text: this.term.getLineText(r),
            runs: this.term.getLineRuns(r),
          });
        }
        return meta;
      };

      const buildSortedLines = () =>
        Array.from(lineMap.values()).sort((a, b) => a.lineNo - b.lineNo);

      let meta = captureScreen();
      if (!meta) {
        throw new Error('無法解析文章內容');
      }

      let lastEndLine = meta.endLine;
      let done = meta.percent >= 100;

      if (onProgress) {
        onProgress(parseFullArticle(buildSortedLines()), {
          percent: meta.percent,
          done,
          lineCount: lineMap.size,
        });
      }

      // Auto page-down until 100% or aborted
      let pagesFetched = 1;
      while (!done && !this._abortArticleLoad && pagesFetched < maxPages) {
        const beforeRev = this.term.revision;
        this.sendText(KEY_PGDN);

        try {
          await this.waitFor((_, t) => t.revision > beforeRev, 4000, false);
        } catch {
          break;
        }

        if (this._abortArticleLoad) break;

        const nowScreen = detectScreen(this.term);
        if (nowScreen.type !== ScreenType.ARTICLE_VIEW) {
          // Reached past end of article or exited unexpectedly
          done = true;
          break;
        }

        meta = captureScreen();
        if (!meta) break;

        pagesFetched++;
        if (meta.percent >= 100 || meta.endLine <= lastEndLine) {
          done = true;
        }
        lastEndLine = meta.endLine;

        if (onProgress) {
          onProgress(parseFullArticle(buildSortedLines()), {
            percent: done ? 100 : meta.percent,
            done,
            lineCount: lineMap.size,
          });
        }
      }

      const finalParsed = parseFullArticle(buildSortedLines());
      if (onProgress && !done && !this._abortArticleLoad) {
        onProgress(finalParsed, {
          percent: meta.percent,
          done: false,
          truncated: true,
          lineCount: lineMap.size,
        });
      }
      return finalParsed;
    });
  }

  /**
   * Leave current article back to board list
   */
  leaveArticle() {
    this._abortArticleLoad = true;
    return this.enqueue(async () => {
      const s = detectScreen(this.term);
      if (s.type === ScreenType.ARTICLE_VIEW) {
        this.sendText(KEY_LEFT);
        try {
          await this.waitFor((x) => x.type === ScreenType.ARTICLE_LIST, 4000, false);
        } catch {}
      }
    });
  }

  /**
   * Push / Boo / Arrow on ANY open article!
   * Auto-navigates BBS terminal to the board + #AID (or matching row) if not already on that article.
   * type: '1' (推) | '2' (噓) | '3' (→)
   */
  pushArticle({ boardName = '', aid = '', articleMeta = null, alreadyInBbsArticle = false, type = '1', text }) {
    return this.enqueue(async () => {
      const clean = text.replace(/[\r\n]/g, ' ').trim();
      if (!clean) throw new Error('推文內容不可為空');
      if (!this.loggedIn) throw new Error('請先登入 PTT 帳號再推文');

      let cur = detectScreen(this.term);

      // If BBS terminal is NOT currently inside this exact article, auto-locate it!
      if (!alreadyInBbsArticle || cur.type !== ScreenType.ARTICLE_VIEW) {
        if (!boardName) {
          throw new Error('找不到看板資訊，請重新點開文章再試');
        }

        // Leave any other open article first
        if (cur.type === ScreenType.ARTICLE_VIEW) {
          const revLeave = this.term.revision;
          this.sendText(KEY_LEFT);
          try {
            await this.waitFor((s, t) => t.revision > revLeave && s.type === ScreenType.ARTICLE_LIST, 4000, false);
          } catch {}
        }

        // Enter the target board cleanly
        await this._enterBoardInternal(boardName);

        // Locate the exact article via #AID (100% exact even on 700k+ boards!)
        if (aid && aid.startsWith('#')) {
          const revHash = this.term.revision;
          this.sendText('#');
          try {
            await this.waitFor(
              (_, t) => t.revision > revHash && t.getScreenText().includes('文章代碼'),
              2000,
              false
            );
          } catch {
            await sleep(180);
          }
          const revAid = this.term.revision;
          this.sendText(aid.slice(1) + '\r');
          try {
            await this.waitFor(
              (_, t) => t.revision > revAid && !t.getScreenText().includes('搜尋文章代碼'),
              3500,
              false
            );
          } catch {}
          await sleep(150);
          const row23Aid = this.term.getLineText(23);
          if (row23Aid.includes('找不到')) {
            this.sendText(' ');
            throw new Error('PTT 找不到此篇文章（可能已被刪除）');
          }
        } else if (articleMeta && articleMeta.num > 0 && !articleMeta.isPinned) {
          this.sendText(`${articleMeta.num}\r`);
          await sleep(200);
        } else if (articleMeta) {
          // Match by title + author on current board screen
          const list = parseArticleList(this.term);
          const match =
            list.find((a) => a.author === articleMeta.author && a.titleRaw === articleMeta.titleRaw) ||
            list.find((a) => a.author === articleMeta.author && a.title === articleMeta.title) ||
            list.find((a) => a.title === articleMeta.title);
          const cursorItem = list.find((a) => a.hasCursor) || list[0];
          if (!match) {
            throw new Error('無法在看板最新頁定位此文章，請切到終端機或重整後再試');
          }
          if (cursorItem) {
            const diff = match.row - cursorItem.row;
            if (diff < 0) {
              for (let k = 0; k < -diff; k++) this.sendText(KEY_UP);
            } else if (diff > 0) {
              for (let k = 0; k < diff; k++) this.sendText(KEY_DOWN);
            }
            await sleep(180);
          }
        }
      }

      // Now BBS cursor is on the exact target article (in ARTICLE_VIEW or ARTICLE_LIST) -> press Shift+X!
      const beforeRev = this.term.revision;
      this.sendText('X');
      await this.waitFor((_, t) => t.revision > beforeRev, 5000, false);

      let row23 = this.term.getLineText(23).trim();

      // Check for PTT restriction messages (e.g. 禁止快速連續推文 / 本板禁止推文)
      if (
        row23.includes('禁止') ||
        row23.includes('間隔') ||
        row23.includes('權限') ||
        row23.includes('不能') ||
        row23.includes('時間太短') ||
        row23.includes('已達上限')
      ) {
        this.sendText(' ');
        throw new Error(row23);
      }

      // If asked "您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解"
      if (row23.includes('1.值得推薦') || row23.includes('您覺得這篇文章')) {
        const rev2 = this.term.revision;
        this.sendText(String(type));
        await this.waitFor((_, t) => t.revision > rev2, 4000, false);
        row23 = this.term.getLineText(23).trim();
        if (row23.includes('禁止') || row23.includes('無法') || row23.includes('權限')) {
          this.sendText(' ');
          throw new Error(row23);
        }
      }

      // Send push text + Enter
      const rev3 = this.term.revision;
      this.sendText(clean + '\r');
      await this.waitFor((_, t) => t.revision > rev3, 5000, false);

      // Confirm "確定[y/N]:"
      row23 = this.term.getLineText(23).trim();
      if (row23.includes('確定')) {
        const rev4 = this.term.revision;
        this.sendText('y\r');
        await this.waitFor((_, t) => t.revision > rev4, 5000, false);
      }

      return { ok: true };
    });
  }

  /**
   * Start composing a post to fetch real categories from the current board
   */
  fetchBoardPostCategories(boardName = '') {
    return this.enqueue(async () => {
      const cur = detectScreen(this.term);
      if (cur.type !== ScreenType.ARTICLE_LIST) {
        if (boardName) {
          await this._enterBoardInternal(boardName);
        } else {
          throw new Error('請先進入看板');
        }
      }
      const beforeRev = this.term.revision;
      this.sendText('\x10'); // Ctrl+P
      await this.waitFor((_, t) => t.revision > beforeRev, 5000, false);

      const s = detectScreen(this.term);
      const full = this.term.getScreenText();

      // Check posting permission denial
      if (full.includes('無法發表文章') || full.includes('發文權限') || full.includes('退文')) {
        this.sendText(' ');
        throw new Error('您目前沒有此看板的發文權限，請切到終端機查看詳細說明。');
      }

      const categories = s.type === ScreenType.POST_CATEGORY ? s.categories : [];

      // Abort back to ARTICLE_LIST cleanly so user can take their time composing in UI
      // Pressing Ctrl+C or Enter with empty title cancels safely
      if (s.type === ScreenType.POST_CATEGORY) {
        this.sendText('\r'); // skip category -> title
        await sleep(180);
        this.sendText('\r'); // empty title -> cancels post cleanly!
        await sleep(200);
      } else if (s.type === ScreenType.POST_TITLE) {
        this.sendText('\r');
        await sleep(200);
      }

      return categories;
    });
  }

  /**
   * Publish a new article in the current board (Ctrl+P -> category -> title -> body -> Ctrl+X -> s -> 0)
   */
  postNewArticle({ boardName = '', categoryNum = '', title, body }) {
    return this.enqueue(async () => {
      const cleanTitle = title.replace(/[\r\n]/g, ' ').trim();
      if (!cleanTitle) throw new Error('請輸入文章標題');

      const cur = detectScreen(this.term);
      if (cur.type !== ScreenType.ARTICLE_LIST) {
        if (boardName) {
          await this._enterBoardInternal(boardName);
        } else {
          throw new Error('請先回到看板文章列表再發文');
        }
      }

      // 1. Trigger Ctrl+P
      this.sendText('\x10');
      let s = await this.waitFor(
        (sc) =>
          sc.type === ScreenType.POST_CATEGORY ||
          sc.type === ScreenType.POST_TITLE ||
          sc.type === ScreenType.PRESS_ANY_KEY,
        6000,
        false
      );

      if (s.type === ScreenType.PRESS_ANY_KEY) {
        const msg = this.term.getScreenText();
        this.sendText(' ');
        throw new Error(msg.includes('權限') ? '沒有此看板的發文權限' : '無法在此看板發文，請用終端機查看原因');
      }

      // 2. Category selection
      if (s.type === ScreenType.POST_CATEGORY) {
        this.sendText((categoryNum ? String(categoryNum) : '') + '\r');
        s = await this.waitFor((sc) => sc.type === ScreenType.POST_TITLE, 5000, false);
      }

      // 3. Title
      this.sendText(cleanTitle + '\r');
      await this.waitFor((sc) => sc.type === ScreenType.POST_EDITOR, 6000, false);

      // 4. Body (send line by line in safe chunks so PTT doesn't drop characters)
      const lines = (body || '').replace(/\r\n/g, '\n').split('\n');
      for (const line of lines) {
        if (line.length > 0) {
          // Chunk every 30 chars to prevent BBS input buffer overflow
          for (let i = 0; i < line.length; i += 30) {
            this.sendText(line.slice(i, i + 30));
            await sleep(25);
          }
        }
        this.sendText('\r');
        await sleep(30);
      }

      // 5. Ctrl+X -> Save ('s') -> Signature ('0') -> Press any key
      this.sendText('\x18');
      await this.waitFor((sc) => sc.type === ScreenType.POST_SAVE, 6000, false);

      this.sendText('s\r');

      for (let step = 0; step < 5; step++) {
        const next = await this.waitFor(
          (sc) =>
            sc.type === ScreenType.POST_SIGNATURE ||
            sc.type === ScreenType.PRESS_ANY_KEY ||
            sc.type === ScreenType.ARTICLE_LIST,
          6000,
          false
        );

        if (next.type === ScreenType.POST_SIGNATURE) {
          this.sendText('0\r');
          await sleep(180);
          continue;
        }
        if (next.type === ScreenType.PRESS_ANY_KEY) {
          this.sendText(' ');
          await sleep(180);
          continue;
        }
        if (next.type === ScreenType.ARTICLE_LIST) {
          return { ok: true };
        }
      }

      return { ok: true };
    });
  }

  /**
   * Internal helper: ensure BBS terminal is on Favorites (我的最愛)
   */
  async _goFavoritesInternal() {
    const cur = detectScreen(this.term);
    const row23 = this.term.getLineText(23);
    if (
      cur.type === ScreenType.BOARD_LIST &&
      (cur.listKind === 'FAVORITES' ||
        row23.includes('增加看板') ||
        row23.includes('移動位置') ||
        row23.includes('新增目錄'))
    ) {
      return cur;
    }
    await this.goMainMenu();
    const beforeRev = this.term.revision;
    this.sendText('f');
    await sleep(90);
    this.sendText('\r');
    return await this.waitFor(
      (s, t) => t.revision > beforeRev && s.type === ScreenType.BOARD_LIST,
      8000,
      false
    );
  }

  /**
   * Add a board to Favorites from Favorites screen ('a' + boardName + '\r')
   */
  addFavorite(boardName) {
    return this.enqueue(async () => {
      const target = boardName.trim();
      if (!target) throw new Error('請輸入看板名稱');
      await this._goFavoritesInternal();

      const revA = this.term.revision;
      this.sendText('a');
      try {
        await this.waitFor((_, t) => t.revision > revA, 2500, false);
      } catch {
        await sleep(160);
      }

      const revName = this.term.revision;
      this.sendText(target + '\r');
      try {
        await this.waitFor((_, t) => t.revision > revName, 3500, false);
      } catch {
        await sleep(250);
      }

      if (detectScreen(this.term).type === ScreenType.PRESS_ANY_KEY) {
        this.sendText(' ');
        await sleep(180);
      }

      // Return to page 1 and reload full Favorites list
      this.sendText(KEY_HOME);
      await sleep(140);
      return await this._collectBoardListPages(6);
    });
  }

  /**
   * Move a Favorite item from 1-based fromIndex to 1-based toIndex using Shift+M ('M')
   */
  moveFavorite(fromIndex, toIndex) {
    return this.enqueue(async () => {
      const from = Number(fromIndex);
      const to = Number(toIndex);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < 1) {
        throw new Error('無效的位置編號');
      }
      if (from === to) {
        await this._goFavoritesInternal();
        return await this._collectBoardListPages(6);
      }

      await this._goFavoritesInternal();

      // Jump cursor to fromIndex
      this.sendText(`${from}\r`);
      await sleep(170);

      // Press Shift+M ('M') -> PTT prompts "請輸入第 N 項的新位置:"
      const revM = this.term.revision;
      this.sendText('M');
      try {
        await this.waitFor((_, t) => t.revision > revM, 3000, false);
      } catch {
        await sleep(180);
      }

      const revPos = this.term.revision;
      this.sendText(`${to}\r`);
      try {
        await this.waitFor((_, t) => t.revision > revPos, 3500, false);
      } catch {
        await sleep(250);
      }

      // Jump back to top and re-collect fresh ordered Favorites
      this.sendText(KEY_HOME);
      await sleep(150);
      return await this._collectBoardListPages(6);
    });
  }

  /**
   * Remove a Favorite item at 1-based index using 'd' -> 'y\r'
   */
  removeFavorite(index) {
    return this.enqueue(async () => {
      const idx = Number(index);
      if (!Number.isInteger(idx) || idx < 1) throw new Error('無效的看板編號');

      await this._goFavoritesInternal();

      this.sendText(`${idx}\r`);
      await sleep(170);

      const revD = this.term.revision;
      this.sendText('d');
      try {
        await this.waitFor((_, t) => t.revision > revD, 3000, false);
      } catch {
        await sleep(180);
      }

      const row23 = this.term.getLineText(23);
      if (row23.includes('刪除') || row23.includes('[y/N]') || row23.includes('[Y/n]') || row23.includes('確定')) {
        const revY = this.term.revision;
        this.sendText('y\r');
        try {
          await this.waitFor((_, t) => t.revision > revY, 3500, false);
        } catch {
          await sleep(250);
        }
      }

      this.sendText(KEY_HOME);
      await sleep(150);
      return await this._collectBoardListPages(6);
    });
  }

  // ==================== MAIL (站內信箱：讀信 / 寫信 / 刪信) ====================

  /**
   * Internal helper: navigate to Mail Menu (私人信件區)
   */
  async _goMailMenuInternal() {
    const cur = detectScreen(this.term);
    if (cur.type === ScreenType.MAIL_MENU) return cur;
    if (cur.type === ScreenType.MAIL_LIST) {
      const rev = this.term.revision;
      this.sendText(KEY_LEFT);
      try {
        return await this.waitFor((s, t) => t.revision > rev && s.type === ScreenType.MAIL_MENU, 4000, false);
      } catch {}
    }

    await this.goMainMenu();
    const rev = this.term.revision;
    this.sendText('m');
    await sleep(90);
    this.sendText('\r');
    return await this.waitFor(
      (s, t) => t.revision > rev && (s.type === ScreenType.MAIL_MENU || s.type === ScreenType.MAIL_LIST),
      8000,
      false
    );
  }

  /**
   * Internal helper: navigate to Mail Inbox List (讀取所有私人信件)
   */
  async _goMailListInternal() {
    const cur = detectScreen(this.term);
    if (cur.type === ScreenType.MAIL_LIST) return cur;
    if (cur.type === ScreenType.ARTICLE_VIEW) {
      const rev = this.term.revision;
      this.sendText(KEY_LEFT);
      try {
        const after = await this.waitFor(
          (s, t) => t.revision > rev && (s.type === ScreenType.MAIL_LIST || s.type === ScreenType.ARTICLE_LIST),
          4000,
          false
        );
        if (after.type === ScreenType.MAIL_LIST) return after;
      } catch {}
    }

    const menu = await this._goMailMenuInternal();
    if (menu.type === ScreenType.MAIL_LIST) return menu;

    const rev = this.term.revision;
    this.sendText('r');
    await sleep(90);
    this.sendText('\r');

    for (let step = 0; step < 4; step++) {
      const s = await this.waitFor(
        (sc, t) =>
          t.revision > rev &&
          (sc.type === ScreenType.MAIL_LIST ||
            sc.type === ScreenType.PRESS_ANY_KEY ||
            sc.type === ScreenType.MAIL_MENU),
        8000,
        false
      );
      if (s.type === ScreenType.MAIL_LIST) return s;
      if (s.type === ScreenType.PRESS_ANY_KEY) {
        const msg = this.term.getScreenText();
        this.sendText(' ');
        if (msg.includes('沒有信件') || msg.includes('無任何信件')) {
          return { type: ScreenType.MAIL_LIST, empty: true };
        }
        await sleep(150);
        continue;
      }
      if (s.type === ScreenType.MAIL_MENU) {
        // Mailbox might be completely empty
        return { type: ScreenType.MAIL_LIST, empty: true };
      }
    }
    throw new Error('無法開啟站內信箱，請點右上角 >_ 查看終端機');
  }

  /**
   * Load latest page of Mail Inbox
   */
  getMailList() {
    return this.enqueue(async () => {
      const res = await this._goMailListInternal();
      if (res.empty) return { mails: [], header: '' };
      return {
        mails: parseMailList(this.term),
        header: this.term.getLineText(0).trim(),
      };
    });
  }

  /**
   * Load older mails (PageUp in MAIL_LIST)
   */
  loadOlderMails() {
    return this.enqueue(async () => {
      const cur = detectScreen(this.term);
      if (cur.type !== ScreenType.MAIL_LIST) {
        await this._goMailListInternal();
      }
      const beforeRev = this.term.revision;
      this.sendText(KEY_PGUP);
      await this.waitFor((_, t) => t.revision > beforeRev, 5000, false);
      return {
        mails: parseMailList(this.term),
        header: this.term.getLineText(0).trim(),
      };
    });
  }

  /**
   * Read a specific mail by its 1-based index number and collect all pages
   */
  readMail(mail, { onProgress, maxPages = 80 } = {}) {
    this._abortArticleLoad = true;
    return this.enqueue(async () => {
      this._abortArticleLoad = false;

      await this._goMailListInternal();

      // Jump directly to mail number and open it
      this.sendText(`${mail.num}\r`);
      await sleep(170);
      const revEnter = this.term.revision;
      this.sendText(KEY_RIGHT);

      let firstScreen;
      try {
        firstScreen = await this.waitFor(
          (s, t) => t.revision > revEnter && (s.type === ScreenType.ARTICLE_VIEW || s.type === ScreenType.PRESS_ANY_KEY),
          6000,
          false
        );
      } catch {
        throw new Error('信件無法開啟（可能已被刪除或連線逾時）');
      }

      if (firstScreen.type === ScreenType.PRESS_ANY_KEY) {
        this.sendText(' ');
        throw new Error('此信件無法讀取');
      }

      const lineMap = new Map();
      const captureScreen = () => {
        const meta = parseArticleStatusBar(this.term.getLineText(23));
        if (!meta) return null;
        const count = Math.min(23, meta.endLine - meta.startLine + 1);
        for (let r = 0; r < count; r++) {
          const lineNo = meta.startLine + r;
          lineMap.set(lineNo, {
            lineNo,
            text: this.term.getLineText(r),
            runs: this.term.getLineRuns(r),
          });
        }
        return meta;
      };

      const buildSorted = () => Array.from(lineMap.values()).sort((a, b) => a.lineNo - b.lineNo);

      let meta = captureScreen();
      if (!meta) throw new Error('無法解析信件內容');

      let lastEnd = meta.endLine;
      let done = meta.percent >= 100;

      if (onProgress) {
        onProgress(parseFullArticle(buildSorted()), { percent: meta.percent, done, lineCount: lineMap.size });
      }

      let pages = 1;
      while (!done && !this._abortArticleLoad && pages < maxPages) {
        const rev = this.term.revision;
        this.sendText(KEY_PGDN);
        try {
          await this.waitFor((_, t) => t.revision > rev, 4000, false);
        } catch {
          break;
        }
        if (this._abortArticleLoad) break;

        const now = detectScreen(this.term);
        if (now.type !== ScreenType.ARTICLE_VIEW) {
          done = true;
          break;
        }
        meta = captureScreen();
        if (!meta) break;
        pages++;
        if (meta.percent >= 100 || meta.endLine <= lastEnd) done = true;
        lastEnd = meta.endLine;

        if (onProgress) {
          onProgress(parseFullArticle(buildSorted()), {
            percent: done ? 100 : meta.percent,
            done,
            lineCount: lineMap.size,
          });
        }
      }

      return parseFullArticle(buildSorted());
    });
  }

  /**
   * Leave currently open mail back to MAIL_LIST
   */
  leaveMail() {
    this._abortArticleLoad = true;
    return this.enqueue(async () => {
      const s = detectScreen(this.term);
      if (s.type === ScreenType.ARTICLE_VIEW) {
        const rev = this.term.revision;
        this.sendText(KEY_LEFT);
        try {
          await this.waitFor((x, t) => t.revision > rev && x.type === ScreenType.MAIL_LIST, 4000, false);
        } catch {}
      }
    });
  }

  /**
   * Delete a mail by its 1-based index number in MAIL_LIST ('d' -> 'y\r')
   */
  deleteMail(mailNum) {
    return this.enqueue(async () => {
      await this._goMailListInternal();
      this.sendText(`${mailNum}\r`);
      await sleep(170);

      const revDel = this.term.revision;
      this.sendText('d');
      try {
        await this.waitFor((_, t) => t.revision > revDel, 3000, false);
      } catch {}

      const row23 = this.term.getLineText(23);
      if (row23.includes('刪除') || row23.includes('[y/N]') || row23.includes('[Y/n]')) {
        const revConfirm = this.term.revision;
        this.sendText('y\r');
        try {
          await this.waitFor((_, t) => t.revision > revConfirm, 4000, false);
        } catch {}
      }

      return {
        mails: parseMailList(this.term),
        header: this.term.getLineText(0).trim(),
      };
    });
  }

  /**
   * Send a private PTT mail (站內寄信):
   * MAIL_MENU -> s\r -> recipient\r -> title\r -> body -> Ctrl+X -> s\r -> saveCopy(y/n)\r -> signature 0\r
   */
  sendMail({ to, title, body, saveCopy = true }) {
    return this.enqueue(async () => {
      const cleanTo = to.trim();
      const cleanTitle = title.replace(/[\r\n]/g, ' ').trim();
      if (!cleanTo) throw new Error('請輸入收件人 PTT 帳號');
      if (!cleanTitle) throw new Error('請輸入信件主旨');

      await this._goMailMenuInternal();

      // 1. Trigger (S)end 站內寄信
      let minRev = this.term.revision;
      this.sendText('s');
      await sleep(90);
      this.sendText('\r');

      const toScreen = await this.waitFor(
        (sc, t) =>
          t.revision > minRev &&
          (sc.type === ScreenType.MAIL_TO || sc.type === ScreenType.PRESS_ANY_KEY),
        6000,
        false
      );

      if (toScreen.type === ScreenType.PRESS_ANY_KEY) {
        const msg = this.term.getScreenText();
        this.sendText(' ');
        throw new Error(msg.includes('權限') ? '目前沒有寄信權限' : '目前無法使用站內寄信，請點 >_ 查看終端機');
      }

      // 2. Send recipient ID
      minRev = this.term.revision;
      this.sendText(cleanTo + '\r');

      const afterTo = await this.waitFor(
        (sc, t) =>
          t.revision > minRev &&
          (sc.type === ScreenType.MAIL_TITLE ||
            sc.type === ScreenType.PRESS_ANY_KEY ||
            sc.type === ScreenType.MAIL_MENU),
        7000,
        false
      );

      if (afterTo.type !== ScreenType.MAIL_TITLE) {
        const full = this.term.getScreenText();
        if (afterTo.type === ScreenType.PRESS_ANY_KEY) this.sendText(' ');
        if (full.includes('拒收')) throw new Error(`對方（${cleanTo}）目前拒收站內信`);
        if (full.includes('已滿')) throw new Error(`對方（${cleanTo}）信箱已滿`);
        throw new Error(`找不到收件人「${cleanTo}」，請確認 PTT 帳號拼字（區分大小寫或空白）`);
      }

      // 3. Send Subject / Title
      minRev = this.term.revision;
      this.sendText(cleanTitle + '\r');
      await this.waitFor((sc, t) => t.revision > minRev && sc.type === ScreenType.POST_EDITOR, 6000, false);

      // 4. Send Body line by line in safe chunks
      const lines = (body || '').replace(/\r\n/g, '\n').split('\n');
      for (const line of lines) {
        if (line.length > 0) {
          for (let i = 0; i < line.length; i += 30) {
            this.sendText(line.slice(i, i + 30));
            await sleep(25);
          }
        }
        this.sendText('\r');
        await sleep(30);
      }

      // 5. Ctrl+X -> Save ('s')
      minRev = this.term.revision;
      this.sendText('\x18');
      await this.waitFor((sc, t) => t.revision > minRev && sc.type === ScreenType.POST_SAVE, 6000, false);

      minRev = this.term.revision;
      this.sendText('s\r');

      // 6. Handle saveCopy (自存底稿), signature (簽名檔), press any key until back to MAIL_MENU
      for (let step = 0; step < 7; step++) {
        const next = await this.waitFor(
          (sc, t) =>
            t.revision > minRev &&
            (sc.type === ScreenType.MAIL_SAVE_COPY ||
              sc.type === ScreenType.POST_SIGNATURE ||
              sc.type === ScreenType.PRESS_ANY_KEY ||
              sc.type === ScreenType.MAIL_MENU ||
              sc.type === ScreenType.MAIL_LIST ||
              sc.type === ScreenType.MAIN_MENU),
          7000,
          false
        );

        if (next.type === ScreenType.MAIL_SAVE_COPY) {
          minRev = this.term.revision;
          this.sendText((saveCopy ? 'y' : 'n') + '\r');
          continue;
        }
        if (next.type === ScreenType.POST_SIGNATURE) {
          minRev = this.term.revision;
          this.sendText('0\r');
          continue;
        }
        if (next.type === ScreenType.PRESS_ANY_KEY) {
          minRev = this.term.revision;
          this.sendText(' ');
          continue;
        }
        if (
          next.type === ScreenType.MAIL_MENU ||
          next.type === ScreenType.MAIL_LIST ||
          next.type === ScreenType.MAIN_MENU
        ) {
          return { ok: true };
        }
      }

      return { ok: true };
    });
  }
}
