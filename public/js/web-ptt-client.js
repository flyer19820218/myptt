/**
 * Read-only Web PTT Client (via /api/webptt -> https://www.ptt.cc/bbs/...)
 * Powers the "免帳號直接逛" mode with identical data models to PttClient!
 */

import { extractMediaUrls } from './ptt-parser.js?v=27';

const FAV_STORAGE_KEY = 'myptt_guest_favs';
const DEFAULT_FAVS = ['Gossiping', 'Stock', 'C_Chat', 'Baseball', 'NBA', 'Lifeismoney', 'Tech_Job'];

async function fetchDoc(bbsPath) {
  const resp = await fetch(`/api/webptt?path=${encodeURIComponent(bbsPath)}`);
  if (!resp.ok) {
    if (resp.status === 404) throw new Error('找不到該看板或文章（404）');
    throw new Error(`PTT 網頁版連線失敗（HTTP ${resp.status}）`);
  }
  const html = await resp.text();
  return new DOMParser().parseFromString(html, 'text/html');
}

function parsePushCount(str) {
  const pushStr = (str || '').trim();
  if (pushStr === '爆') return { pushStr: '爆', pushNum: 100, pushLevel: 'boom' };
  if (pushStr === 'XX') return { pushStr: 'XX', pushNum: -100, pushLevel: 'xx' };
  if (/^X\d$/.test(pushStr)) {
    return { pushStr, pushNum: -parseInt(pushStr[1], 10) * 10, pushLevel: 'boo' };
  }
  if (/^\d+$/.test(pushStr)) {
    const n = parseInt(pushStr, 10);
    return { pushStr, pushNum: n, pushLevel: n >= 10 ? 'warm' : 'cool' };
  }
  return { pushStr: '', pushNum: 0, pushLevel: 'none' };
}

export class WebPttClient {
  constructor() {
    this.prevPageHref = null;
    this.currentBoard = '';
  }

  _loadFavNames() {
    try {
      const arr = JSON.parse(localStorage.getItem(FAV_STORAGE_KEY) || 'null');
      if (Array.isArray(arr) && arr.length > 0) return arr;
    } catch {}
    return [...DEFAULT_FAVS];
  }

  _saveFavNames(names) {
    localStorage.setItem(FAV_STORAGE_KEY, JSON.stringify(names));
  }

  async getFavorites() {
    const favNames = this._loadFavNames();
    let hotMap = new Map();
    try {
      const hot = await this.getHotBoards();
      for (const b of hot) hotMap.set(b.name.toLowerCase(), b);
    } catch {}

    return favNames.map((name, idx) => {
      const match = hotMap.get(name.toLowerCase());
      if (match) return { ...match, index: idx + 1 };
      return {
        index: idx + 1,
        isFolder: false,
        name,
        category: '收藏',
        title: '本機收藏看板',
        popularity: '',
        popNum: 0,
        unread: false,
      };
    });
  }

  async addFavorite(boardName) {
    const clean = boardName.trim();
    if (!clean) return this.getFavorites();
    const names = this._loadFavNames();
    if (!names.some((n) => n.toLowerCase() === clean.toLowerCase())) {
      names.unshift(clean);
      this._saveFavNames(names);
    }
    return this.getFavorites();
  }

  async moveFavorite(fromIndex, toIndex) {
    const names = this._loadFavNames();
    const from = Math.max(0, Math.min(names.length - 1, Number(fromIndex) - 1));
    const to = Math.max(0, Math.min(names.length - 1, Number(toIndex) - 1));
    if (from !== to && names[from]) {
      const [item] = names.splice(from, 1);
      names.splice(to, 0, item);
      this._saveFavNames(names);
    }
    return this.getFavorites();
  }

  async removeFavorite(index) {
    const names = this._loadFavNames();
    const idx = Number(index) - 1;
    if (idx >= 0 && idx < names.length) {
      names.splice(idx, 1);
      this._saveFavNames(names);
    }
    return this.getFavorites();
  }

  async getHotBoards() {
    const doc = await fetchDoc('/bbs/hotboards.html');
    const items = [];
    const nodes = doc.querySelectorAll('.b-ent a.board');
    nodes.forEach((a, idx) => {
      const name = (a.querySelector('.board-name')?.textContent || '').trim();
      const popRaw = (a.querySelector('.board-nuser')?.textContent || '').trim();
      const category = (a.querySelector('.board-class')?.textContent || '').trim();
      const title = (a.querySelector('.board-title')?.textContent || '').replace(/^[◎Σ●]\s*/, '').trim();
      if (!name) return;

      let popularity = popRaw;
      let popNum = parseInt(popRaw, 10) || 0;
      if (popRaw.includes('爆')) {
        popularity = '爆';
        popNum = 99999;
      } else if (popRaw.toUpperCase() === 'HOT') {
        popularity = 'HOT';
        popNum = 500;
      }

      items.push({
        index: idx + 1,
        isFolder: false,
        name,
        category,
        title,
        popularity,
        popNum,
        unread: false,
      });
    });
    return items;
  }

  _parseBoardDoc(doc, boardName, updateState = true) {
    const container = doc.querySelector('.r-list-container');
    const normal = [];
    const pinned = [];
    let afterSep = false;

    if (container) {
      for (const child of container.children) {
        if (child.classList.contains('r-list-sep')) {
          afterSep = true;
          continue;
        }
        if (!child.classList.contains('r-ent')) continue;

        const nrec = child.querySelector('.nrec')?.textContent || '';
        const titleEl = child.querySelector('.title a');
        const titleText = (titleEl ? titleEl.textContent : child.querySelector('.title')?.textContent || '').trim();
        const href = titleEl ? titleEl.getAttribute('href') : '';
        const author = (child.querySelector('.meta .author')?.textContent || '').trim();
        const date = (child.querySelector('.meta .date')?.textContent || '').trim();

        const isDeleted = !href || author === '-';
        const { pushStr, pushNum, pushLevel } = parsePushCount(nrec);

        let prefix = '';
        let title = titleText;
        const pm = titleText.match(/^(Re:|Fw:|R:|□)\s*(.*)$/);
        if (pm) {
          prefix = pm[1];
          title = pm[2];
        }

        const item = {
          num: 0,
          href,
          isPinned: afterSep,
          pushStr,
          pushNum,
          pushLevel,
          date,
          author,
          prefix,
          title,
          titleRaw: titleText,
          isDeleted,
        };

        if (afterSep) pinned.push(item);
        else normal.push(item);
      }
    }

    // Newest first (PTT Web lists oldest at top, newest at bottom)
    normal.reverse();

    // Find "‹ 上頁" link for pagination
    let prevHref = null;
    doc.querySelectorAll('.btn-group-paging a.btn').forEach((btn) => {
      if (btn.textContent.includes('上頁') && !btn.classList.contains('disabled')) {
        prevHref = btn.getAttribute('href');
      }
    });
    if (updateState) {
      this.prevPageHref = prevHref;
    }

    // Extract actual canonical board name from topbar if available
    const boardLink = doc.querySelector('#topbar a.board');
    const canonical = boardLink
      ? boardLink.textContent.replace(/^看板\s*/, '').trim()
      : boardName;

    if (updateState) {
      this.currentBoard = canonical || boardName;
    }
    return {
      boardName: canonical || boardName,
      pinned,
      articles: normal,
      prevHref,
    };
  }

  /**
   * Aggregate live Hot Articles across PTT's hottest boards in parallel!
   */
  async getHotArticles() {
    let targetBoards = ['Gossiping', 'Stock', 'C_Chat', 'Baseball', 'NBA', 'Lifeismoney'];
    try {
      const hotBoards = await this.getHotBoards();
      if (hotBoards.length >= 6) {
        targetBoards = hotBoards.slice(0, 7).map((b) => b.name);
      }
    } catch {}

    const results = await Promise.all(
      targetBoards.map(async (boardName) => {
        try {
          const doc = await fetchDoc(`/bbs/${encodeURIComponent(boardName)}/index.html`);
          const parsed = this._parseBoardDoc(doc, boardName, false);
          const list = [...parsed.articles];

          // Fetch one previous page too so we get plenty of hot posts even if index just rolled over
          if (parsed.prevHref) {
            try {
              const prevDoc = await fetchDoc(parsed.prevHref);
              const prevParsed = this._parseBoardDoc(prevDoc, boardName, false);
              list.push(...prevParsed.articles);
            } catch {}
          }

          return list
            .filter((a) => !a.isDeleted && a.href && a.pushNum >= 10)
            .map((a) => ({ ...a, boardName: parsed.boardName || boardName }));
        } catch {
          return [];
        }
      })
    );

    const seen = new Set();
    const merged = [];
    for (const arr of results) {
      for (const a of arr) {
        if (seen.has(a.href)) continue;
        seen.add(a.href);
        merged.push(a);
      }
    }

    // Sort by push heat descending (爆 first, then higher pushNum)
    merged.sort((a, b) => b.pushNum - a.pushNum);
    return merged.slice(0, 60);
  }

  async enterBoard(boardName) {
    const clean = encodeURIComponent(boardName.trim());
    const doc = await fetchDoc(`/bbs/${clean}/index.html`);
    const first = this._parseBoardDoc(doc, boardName.trim());

    // If the newest PTT index page just rolled over (< 15 articles), auto-fetch previous page
    if (first.articles.length < 15 && this.prevPageHref) {
      try {
        const prevDoc = await fetchDoc(this.prevPageHref);
        const prev = this._parseBoardDoc(prevDoc, first.boardName);
        const seen = new Set(first.articles.map((a) => a.href || a.titleRaw));
        for (const a of prev.articles) {
          const k = a.href || a.titleRaw;
          if (!seen.has(k)) {
            seen.add(k);
            first.articles.push(a);
          }
        }
      } catch {}
    }

    return first;
  }

  async refreshBoard(boardName) {
    return this.enterBoard(boardName);
  }

  async loadOlderArticles(boardName) {
    if (!this.prevPageHref) {
      return { boardName, pinned: [], articles: [] };
    }
    const doc = await fetchDoc(this.prevPageHref);
    return this._parseBoardDoc(doc, boardName);
  }

  async searchInBoard(boardName, { mode = 'title', query }) {
    const q = query.trim();
    const expr = mode === 'author' ? `author:${q}` : mode === 'push' ? `recommend:${q}` : q;
    const doc = await fetchDoc(
      `/bbs/${encodeURIComponent(boardName)}/search?q=${encodeURIComponent(expr)}`
    );
    return this._parseBoardDoc(doc, boardName);
  }

  async exitBoardSearch(boardName) {
    return this.enterBoard(boardName);
  }

  async readArticle(articleMeta, { onProgress } = {}) {
    if (!articleMeta?.href) {
      throw new Error('找不到文章連結');
    }
    const doc = await fetchDoc(articleMeta.href);
    const main = doc.querySelector('#main-content');
    if (!main) throw new Error('無法解析文章內容');

    // Parse header meta lines
    let author = '';
    let board = this.currentBoard;
    let title = articleMeta.titleRaw || articleMeta.title || '';
    let time = '';

    main.querySelectorAll('.article-metaline, .article-metaline-right').forEach((el) => {
      const tag = (el.querySelector('.article-meta-tag')?.textContent || '').trim();
      const val = (el.querySelector('.article-meta-value')?.textContent || '').trim();
      if (tag === '作者') author = val;
      else if (tag === '看板') board = val;
      else if (tag === '標題') title = val;
      else if (tag === '時間') time = val;
    });

    const authorId = author.split(/[\s(]/)[0] || articleMeta.author || '';

    // Parse pushes
    const pushes = [];
    let pushCount = 0;
    let booCount = 0;
    let arrowCount = 0;

    main.querySelectorAll('.push').forEach((el, idx) => {
      const tag = (el.querySelector('.push-tag')?.textContent || '').trim();
      const user = (el.querySelector('.push-userid')?.textContent || '').trim();
      const content = (el.querySelector('.push-content')?.textContent || '').replace(/^:\s*/, '').trim();
      const ipdatetime = (el.querySelector('.push-ipdatetime')?.textContent || '').trim();
      if (!user) return;

      if (tag === '推') pushCount++;
      else if (tag === '噓') booCount++;
      else arrowCount++;

      pushes.push({
        floor: idx + 1,
        tag: tag || '→',
        user,
        content,
        ip: '',
        time: ipdatetime,
        isOp: Boolean(authorId && user.toLowerCase() === authorId.toLowerCase()),
        media: extractMediaUrls(content),
      });
    });

    // Extract body text cleanly by cloning main-content and removing metalines & pushes
    const clone = main.cloneNode(true);
    clone
      .querySelectorAll('.article-metaline, .article-metaline-right, .push, .richcontent')
      .forEach((n) => n.remove());

    const rawLines = (clone.textContent || '').replace(/\r\n/g, '\n').split('\n');
    const bodyLines = [];
    const metaLines = [];
    let inMeta = false;

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i].trimEnd();
      const trimmed = line.trimStart();
      if (trimmed.startsWith('※ 發信站:') || trimmed.startsWith('※ 文章網址:') || trimmed.startsWith('※ 編輯:')) {
        inMeta = true;
      }
      if (inMeta && (trimmed.startsWith('※') || trimmed === '--')) {
        metaLines.push(trimmed);
      } else {
        bodyLines.push({
          lineNo: i + 1,
          text: line,
          runs: [{ text: line, fg: 7, bg: 0, bold: false }],
          media: extractMediaUrls(line),
        });
      }
    }

    // Trim leading/trailing empty lines
    while (bodyLines.length && bodyLines[0].text.trim() === '') bodyLines.shift();
    while (bodyLines.length && bodyLines[bodyLines.length - 1].text.trim() === '') bodyLines.pop();

    const parsed = {
      author,
      authorId,
      board,
      title,
      time,
      bodyLines,
      metaLines,
      pushes,
      stats: {
        total: pushes.length,
        push: pushCount,
        boo: booCount,
        arrow: arrowCount,
        score: pushCount - booCount,
      },
    };

    if (onProgress) {
      onProgress(parsed, { percent: 100, done: true, lineCount: bodyLines.length });
    }
    return parsed;
  }
}
