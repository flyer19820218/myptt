/**
 * PTT Screen State Detector & Structured Parser
 * Parses 80x24 VT100 screens from wss://ws.ptt.cc/bbs into clean JS objects.
 */

export const ScreenType = {
  UNKNOWN: 'UNKNOWN',
  LOGIN_USER: 'LOGIN_USER',
  LOGIN_PASS: 'LOGIN_PASS',
  LOGIN_ERROR: 'LOGIN_ERROR',
  GUEST_DISABLED: 'GUEST_DISABLED',
  KICK_DUPLICATE: 'KICK_DUPLICATE',
  DELETE_BAD_LOGIN: 'DELETE_BAD_LOGIN',
  UNFINISHED_POST: 'UNFINISHED_POST',
  OVER_18: 'OVER_18',
  PRESS_ANY_KEY: 'PRESS_ANY_KEY',
  MAIN_MENU: 'MAIN_MENU',
  CLASS_MENU: 'CLASS_MENU',
  BOARD_LIST: 'BOARD_LIST',
  ARTICLE_LIST: 'ARTICLE_LIST',
  ARTICLE_VIEW: 'ARTICLE_VIEW',
  PUSH_PROMPT: 'PUSH_PROMPT',
  POST_CATEGORY: 'POST_CATEGORY',
  POST_TITLE: 'POST_TITLE',
  POST_EDITOR: 'POST_EDITOR',
  POST_SAVE: 'POST_SAVE',
  POST_SIGNATURE: 'POST_SIGNATURE',
  BOARD_PROMPT: 'BOARD_PROMPT',
  MAIL_MENU: 'MAIL_MENU',
  MAIL_LIST: 'MAIL_LIST',
  MAIL_TO: 'MAIL_TO',
  MAIL_TITLE: 'MAIL_TITLE',
  MAIL_SAVE_COPY: 'MAIL_SAVE_COPY',
};

/**
 * Inspect the 80x24 screen and identify what PTT screen we are currently on.
 */
export function detectScreen(term) {
  const lines = term.getLines();
  const row0 = lines[0] || '';
  const row1 = lines[1] || '';
  const row2 = lines[2] || '';
  const row22 = lines[22] || '';
  const row23 = lines[23] || '';
  const full = lines.join('\n');

  // 1. Login & Post-login prompts (order matters: later prompts appear below earlier ones!)
  if (full.includes('請改用網頁版')) {
    return { type: ScreenType.GUEST_DISABLED, raw: full };
  }
  if (
    full.includes('密碼不對') ||
    full.includes('無此帳號') ||
    full.includes('請檢查大小寫及有無輸入錯誤')
  ) {
    return { type: ScreenType.LOGIN_ERROR, raw: full };
  }
  if (full.includes('重複登入')) {
    return { type: ScreenType.KICK_DUPLICATE };
  }
  if (full.includes('錯誤嘗試的記錄') || full.includes('錯誤嘗試的紀錄')) {
    return { type: ScreenType.DELETE_BAD_LOGIN };
  }
  if (full.includes('有一篇文章尚未完成')) {
    return { type: ScreenType.UNFINISHED_POST };
  }
  if (full.includes('請輸入您的密碼') || full.includes('請輸入密碼')) {
    return { type: ScreenType.LOGIN_PASS };
  }
  if (full.includes('請輸入代號')) {
    return { type: ScreenType.LOGIN_USER };
  }

  // 2. Post editor / save / signature / category prompts
  if (row23.includes('編輯文章') || (row23.includes('Ctrl-Z') && row23.includes('輔助說明'))) {
    return { type: ScreenType.POST_EDITOR };
  }
  if (full.includes('檔案處理') && (full.includes('儲存檔案') || full.includes('(S)'))) {
    return { type: ScreenType.POST_SAVE };
  }
  if (full.includes('是否自存底稿') || full.includes('自存底稿')) {
    return { type: ScreenType.MAIL_SAVE_COPY };
  }
  if (full.includes('請選擇簽名檔')) {
    return { type: ScreenType.POST_SIGNATURE };
  }
  if (full.includes('請選擇文章分類') || (full.includes('發表文章於【') && full.includes('分類'))) {
    return { type: ScreenType.POST_CATEGORY, categories: parsePostCategories(lines) };
  }
  if (full.includes('發表文章於【') && (full.includes('標題：') || full.includes('標題:'))) {
    return { type: ScreenType.POST_TITLE };
  }
  // Check MAIL_TITLE BEFORE MAIL_TO because PTT keeps recipient info above the subject line!
  if (
    (/主\s*題\s*[:：]|標\s*題\s*[:：]|請輸入標題/.test(full)) &&
    !full.includes('發表文章於【') &&
    !row2.includes('編號') &&
    !row23.includes('編輯文章')
  ) {
    return { type: ScreenType.MAIL_TITLE };
  }
  if (
    full.includes('使用者代號') ||
    full.includes('請輸入收信人') ||
    full.includes('收信人：') ||
    full.includes('收信人:')
  ) {
    return { type: ScreenType.MAIL_TO };
  }

  // 3. Push prompt on row 23 (takes precedence over ARTICLE_VIEW / ARTICLE_LIST)
  if (
    row23.includes('您覺得這篇文章') ||
    row23.includes('1.值得推薦') ||
    row23.includes('確定[y/N]') ||
    row23.includes('確定[Y/n]')
  ) {
    return { type: ScreenType.PUSH_PROMPT, promptLine: row23.trim() };
  }

  // 3.5 Board jump prompt ('s' -> "請輸入看板名稱(按空白鍵自動搜尋):") — printed on Row 0 in pttbbs!
  if (full.includes('請輸入看板名稱')) {
    return { type: ScreenType.BOARD_PROMPT };
  }

  // 4. Over-18 age verification screen
  if (
    full.includes('您是否已滿十八歲') ||
    full.includes('已滿十八歲') ||
    full.includes('本看板內容涉及成人') ||
    full.includes('滿18歲')
  ) {
    return { type: ScreenType.OVER_18 };
  }

  // 5. Article View
  const articleMeta = parseArticleStatusBar(row23);
  if (articleMeta) {
    return { type: ScreenType.ARTICLE_VIEW, ...articleMeta };
  }

  // 5.5 Mail Inbox List (私人信件列表 — check BEFORE Article List / Board List!)
  if (
    (row2.includes('編號') && row2.includes('信') && row2.includes('標')) ||
    ((row0.includes('【郵件選單】') || row0.includes('私人信件')) && row2.includes('編號') && row2.includes('作'))
  ) {
    return { type: ScreenType.MAIL_LIST, header: row0.trim() };
  }

  // 5.6 Mail Submenu (電子郵件選單)
  if (
    row0.includes('【電子郵件】') ||
    (row0.includes('【郵件選單】') && !row2.includes('編號')) ||
    (full.includes('(R)ead') && full.includes('(S)end') && full.includes('站內寄信'))
  ) {
    return { type: ScreenType.MAIL_MENU };
  }

  // 6. Article List (Board view)
  if (
    (row0.includes('看板《') || row0.includes('【板主:')) &&
    row2.includes('編號') &&
    row2.includes('作')
  ) {
    const boardMatch = row0.match(/看板《([^》]+)》?/);
    const boardName = boardMatch ? boardMatch[1].trim() : '';
    const isSearchMode = row23.includes('搜尋') || row0.includes('搜尋');
    return { type: ScreenType.ARTICLE_LIST, boardName, isSearchMode };
  }

  // 6.5 Class Menu (分組討論區 — check BEFORE Board List!)
  if (
    row0.includes('【分類看板】') ||
    row0.includes('【分類討論區】') ||
    (full.includes('即時熱門看板') && (full.includes('分類看板') || full.includes('分組討論區')))
  ) {
    return { type: ScreenType.CLASS_MENU };
  }

  // 7. Board List (Favorites, Hot Boards, All Boards, Sub-class)
  if (
    row0.includes('【看板列表】') ||
    row23.includes('我的最愛') ||
    (row2.includes('編號') && row2.includes('看') && row2.includes('板'))
  ) {
    let listKind = 'BOARD_LIST';
    if (
      row23.includes('增加看板') ||
      row23.includes('移動位置') ||
      row23.includes('新增目錄') ||
      row0.includes('我的最愛') ||
      row0.includes('Favorite')
    ) {
      listKind = 'FAVORITES';
    } else if (row0.includes('熱門看板') || row0.includes('Hot') || row23.includes('選擇看板')) {
      listKind = 'HOT_BOARDS';
    }
    return { type: ScreenType.BOARD_LIST, listKind, header: row0.trim() };
  }

  // 9. Main Menu
  if (
    row0.includes('【主功能表】') ||
    (full.includes('(F)avorite') && full.includes('(C)lass')) ||
    (full.includes('我的最愛') && full.includes('分組討論區') && full.includes('私人信件區'))
  ) {
    return { type: ScreenType.MAIN_MENU };
  }

  // 10. Press any key / welcome banner / board welcome screen
  if (
    full.includes('請按任意鍵繼續') ||
    full.includes('按任意鍵繼續') ||
    row23.includes('任意鍵') ||
    row22.includes('任意鍵') ||
    (row1.includes('批踢踢實業坊') && row23.includes('繼續'))
  ) {
    return { type: ScreenType.PRESS_ANY_KEY };
  }

  return { type: ScreenType.UNKNOWN, row0: row0.trim(), row23: row23.trim() };
}

/**
 * Parse article reading bottom bar (Row 23)
 * Example: " 瀏覽 第 1/5 頁 ( 18%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開 "
 */
export function parseArticleStatusBar(row23) {
  if (!row23) return null;
  if (!row23.includes('瀏覽') && !row23.includes('目前顯示:')) return null;

  const pageMatch = row23.match(/第\s*(\d+)(?:\/(\d+))?\s*頁/);
  const pctMatch = row23.match(/\(\s*(\d+)%\)/);
  const lineMatch = row23.match(/第\s*(\d+)\s*~\s*(\d+)\s*行/);

  if (!lineMatch && !pctMatch) return null;

  return {
    page: pageMatch ? parseInt(pageMatch[1], 10) : 1,
    totalPages: pageMatch && pageMatch[2] ? parseInt(pageMatch[2], 10) : null,
    percent: pctMatch ? parseInt(pctMatch[1], 10) : 0,
    startLine: lineMatch ? parseInt(lineMatch[1], 10) : 1,
    endLine: lineMatch ? parseInt(lineMatch[2], 10) : 23,
  };
}

/**
 * Parse post category selection screen
 */
export function parsePostCategories(lines) {
  const cats = [];
  for (const line of lines) {
    const re = /(\d+)\.\s*\[([^\]]+)\]/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      cats.push({ num: m[1], label: m[2].trim() });
    }
  }
  return cats;
}

/**
 * Parse a Board List screen (Favorites / Hot Boards / Sub-boards)
 * Rows 3..22 — resilient regex-based parser (immune to 1-col vs 2-col symbol shifts)
 */
export function parseBoardList(term) {
  const boards = [];
  for (let r = 3; r <= 22; r++) {
    const raw = term.getLineText(r);
    if (!raw || !raw.trim()) continue;
    if (/^\s*[-─=]+/.test(raw)) continue;

    // Match optional cursor (● or >), index number, and rest of row
    const m = raw.match(/^\s*([●>])?\s*(\d+)\s+(.*)$/);
    if (!m) continue;

    const hasCursor = Boolean(m[1]);
    const index = parseInt(m[2], 10);
    if (Number.isNaN(index)) continue;

    const rest = m[3];

    // Skip favorite divider lines like "-----------"
    if (/^[-─=]{4,}/.test(rest.trim())) continue;

    // Folder entry in favorites (e.g. "◆ 我的資料夾  目錄" or "我的最愛目錄")
    if (rest.includes('◆') || /\s目錄\s/.test(rest) || rest.includes('我的最愛目錄')) {
      const folderName = rest
        .replace(/[ˇ●◆]/g, '')
        .replace(/目錄.*$/, '')
        .trim();
      boards.push({
        row: r,
        index,
        hasCursor,
        isFolder: true,
        name: folderName || `資料夾 #${index}`,
        category: '目錄',
        title: folderName || '點擊展開資料夾',
        popularity: '',
        popNum: 0,
        unread: false,
      });
      continue;
    }

    // Optional unread marker before board name (any non-alphanumeric symbol like ˇ, ●, ♥, ★)
    const trimmedRest = rest.trimStart();
    const firstChar = trimmedRest[0] || '';
    const unread = firstChar !== '' && !/[A-Za-z0-9]/.test(firstChar);
    const cleaned = trimmedRest.replace(/^[^A-Za-z0-9]+/, '');

    // Board English name (first ASCII token)
    const nameMatch = cleaned.match(/^([A-Za-z0-9_.\-]+)\s*(.*)$/);
    if (!nameMatch) continue;

    const name = nameMatch[1];
    const tail = nameMatch[2] || '';

    // Parse category + title (e.g. "綜合 ◎[八又翻]... 爆!ubcs/re" or "棒球 ◎[棒球]... HOTGre")
    let category = '';
    let title = '';
    let popularity = '';
    let popNum = 0;
    let boomColor = ''; // white | red | yellow | green | blue | cyan | purple

    // Helper: read actual ANSI fg color of the '爆' cell on row r for authentic PTT 7-color boom!
    const detectBoomColor = () => {
      const rowCells = term.grid?.[r];
      if (!rowCells) return 'red';
      for (let c = rowCells.length - 1; c >= 0; c--) {
        if (rowCells[c].ch === '爆') {
          const fg = rowCells[c].fg;
          if (fg === 5) return 'purple'; // 紫爆 (100k+)
          if (fg === 6) return 'cyan';   // 青爆 (60k+)
          if (fg === 4) return 'blue';   // 藍爆 (30k+)
          if (fg === 2) return 'green';  // 綠爆 (10k+)
          if (fg === 3) return 'yellow'; // 黃爆 (5k+)
          if (fg === 1) return 'red';    // 紅爆 (2k+)
          if (fg === 7) return 'white';  // 白爆 (1k+)
          return 'red';
        }
      }
      return 'red';
    };

    // Split around the board icon marker ◎ or Σ or ● if present
    const markerIdx = tail.search(/[◎Σ●]/);
    if (markerIdx !== -1) {
      category = tail.slice(0, markerIdx).trim();
      const afterMarker = tail.slice(markerIdx + 1).trim();

      // Match popularity glued or spaced before moderator column (or right at end of line):
      // "爆!ra", "爆!", "HOThaseb/...", "HOTGreenCham...", "靜 k", "...48 g", "22 dennis/..."
      let matched = null;
      if ((matched = afterMarker.match(/(爆)!?(?:.*)?$/))) {
        popularity = '爆';
        popNum = 0;
        boomColor = detectBoomColor();
        title = afterMarker.slice(0, matched.index).trim();
      } else if ((matched = afterMarker.match(/\s(HOT)(?:.*)?$/))) {
        popularity = 'HOT';
        popNum = 0;
        title = afterMarker.slice(0, matched.index).trim();
      } else if ((matched = afterMarker.match(/(?:^|\s)(靜)(?:\s+.*)?$/))) {
        popularity = '靜';
        popNum = 0;
        title = afterMarker.slice(0, matched.index).trim();
      } else if ((matched = afterMarker.match(/(?:^|\s|\.\.\.)(\d{1,5})(?:\s+.*)?$/))) {
        popularity = matched[1];
        popNum = parseInt(matched[1], 10) || 0;
        title = afterMarker.slice(0, matched.index).trim();
      } else {
        title = afterMarker;
      }
    } else {
      // Fallback: extract popularity from right edge if no ◎ marker
      category = term.getSlice(r, 23, 28).trim();
      title = tail.trim();
      const popSlice = term.getSlice(r, 58, 70);
      if (popSlice.includes('爆')) {
        popularity = '爆';
        popNum = 0;
        boomColor = detectBoomColor();
      } else if (popSlice.includes('HOT')) {
        popularity = 'HOT';
        popNum = 0;
      } else if (popSlice.includes('靜')) {
        popularity = '靜';
        popNum = 0;
      } else {
        const nm = popSlice.match(/\b(\d{1,5})\b/);
        if (nm) {
          popularity = nm[1];
          popNum = parseInt(nm[1], 10) || 0;
        }
      }
    }

    boards.push({
      row: r,
      index,
      hasCursor,
      isFolder: false,
      name,
      category,
      title,
      popularity,
      popNum,
      boomColor,
      moderators: '',
      unread,
    });
  }
  return boards;
}

/**
 * Parse an Article List screen (rows 3..22)
 * Handles:
 *  - numbered articles (1..99999)
 *  - >=100,000 articles shown as bullet (● / • / ‧ / ○) on big boards (Stock, Gossiping, NBA...)
 *  - pinned announcements (★)
 */
export function parseArticleList(term) {
  const articles = [];
  const rowRe =
    /^\s*(?:([>●])(?=\s+(?:★|[●•‧○◆]|\d+)))?\s*(★|[●•‧○◆]|\d+)\s*([+msM!~DS=LB*gGrRt])?\s*(爆|XX|X\d|\d{1,2})??\s*((?:1[0-2]|(?<!\d)[1-9])\/\d{2})\s+(\S+)\s+(.*)$/;

  for (let r = 3; r <= 22; r++) {
    const raw = term.getLineText(r);
    if (!raw || !raw.trim()) continue;

    let hasCursor = false;
    let isPinned = false;
    let num = -1;
    let status = '';
    let pushStr = '';
    let date = '';
    let author = '';
    let titleRaw = '';

    const m = raw.match(rowRe);
    if (m) {
      hasCursor = Boolean(m[1]);
      const idxToken = m[2];
      isPinned = idxToken === '★';
      num = /^\d+$/.test(idxToken) ? parseInt(idxToken, 10) : -1;
      status = (m[3] || '').trim();
      pushStr = (m[4] || '').trim();
      date = (m[5] || '').trim();
      author = (m[6] || '').trim();
      titleRaw = (m[7] || '').trim();
    } else {
      const cursorPart = term.getSlice(r, 0, 2);
      hasCursor = cursorPart.includes('●') || cursorPart.includes('>');
      const idxSlice = term.getSlice(r, 1, 8).replace(/[>]/g, '').trim();
      isPinned = idxSlice.includes('★');
      const hasBullet = /[●•‧○◆]/.test(idxSlice);
      num = /^\d+$/.test(idxSlice) ? parseInt(idxSlice, 10) : -1;
      if (!isPinned && !hasBullet && num <= 0) continue;
      status = term.getSlice(r, 8, 9).trim();
      pushStr = term.getSlice(r, 9, 11).trim();
      date = term.getSlice(r, 11, 16).trim();
      author = term.getSlice(r, 17, 30).trim();
      titleRaw = term.getSlice(r, 30, 80).trim();
      if (!date || !titleRaw) continue;
    }

    // Check push color from cell style for accurate 爆 / XX / 10+ / 1-9 badges
    let pushNum = 0;
    let pushLevel = 'none';
    if (pushStr === '爆') {
      pushNum = 100;
      pushLevel = 'boom';
    } else if (pushStr === 'XX') {
      pushNum = -100;
      pushLevel = 'xx';
    } else if (/^X\d$/.test(pushStr)) {
      pushNum = -parseInt(pushStr[1], 10) * 10;
      pushLevel = 'boo';
    } else if (/^\d+$/.test(pushStr)) {
      pushNum = parseInt(pushStr, 10);
      pushLevel = pushNum >= 10 ? 'warm' : 'cool';
    }

    const isDeleted = author === '-' || titleRaw.startsWith('(本文已被刪除)') || titleRaw.startsWith('(已被');

    // Separate prefix (□, R:, 轉, Fw:) and clean title
    let prefix = '';
    let title = titleRaw;
    const prefixMatch = titleRaw.match(/^(□|R:|轉|Fw:|◇)\s*(.*)$/);
    if (prefixMatch) {
      prefix = prefixMatch[1];
      title = prefixMatch[2];
    }

    articles.push({
      row: r,
      num,
      isPinned,
      hasCursor,
      status,
      pushStr,
      pushNum,
      pushLevel,
      date,
      author,
      prefix,
      title,
      titleRaw,
      isDeleted,
    });
  }
  return articles;
}

/**
 * Parse Mail Inbox rows (rows 3..22)
 * Example rows:
 *   ">  123 + 12/07 senderID     ◇ 信件標題..."
 *   "   124   12/08 senderID     R: Re: 回覆標題..."
 */
export function parseMailList(term) {
  const mails = [];
  const rowRe =
    /^\s*(?:([>●])(?=\s+\d+))?\s*(\d+)\s*([+msM!~DNrR*])?\s*((?:1[0-2]|(?<!\d)[1-9])\/\d{2})\s+(\S+)\s+(.*)$/;

  for (let r = 3; r <= 22; r++) {
    const raw = term.getLineText(r);
    if (!raw || !raw.trim()) continue;

    let hasCursor = false;
    let num = -1;
    let status = '';
    let date = '';
    let sender = '';
    let titleRaw = '';

    const m = raw.match(rowRe);
    if (m) {
      hasCursor = Boolean(m[1]);
      num = parseInt(m[2], 10);
      status = (m[3] || '').trim();
      date = (m[4] || '').trim();
      sender = (m[5] || '').trim();
      titleRaw = (m[6] || '').trim();
    } else {
      const idxSlice = term.getSlice(r, 1, 7).replace(/[>●]/g, '').trim();
      num = parseInt(idxSlice, 10);
      if (Number.isNaN(num)) continue;
      hasCursor = term.getSlice(r, 0, 2).includes('>') || term.getSlice(r, 0, 2).includes('●');
      status = term.getSlice(r, 7, 9).trim();
      date = term.getSlice(r, 9, 15).trim();
      sender = term.getSlice(r, 15, 29).trim();
      titleRaw = term.getSlice(r, 29, 80).trim();
      if (!date || !titleRaw) continue;
    }

    if (Number.isNaN(num) || num <= 0) continue;

    let prefix = '';
    let title = titleRaw;
    const pm = titleRaw.match(/^(◇|□|R:|Re:|Fw:|轉)\s*(.*)$/);
    if (pm) {
      prefix = pm[1];
      title = pm[2];
    }

    const unread = status === '+' || status === 'N' || status === 'M';

    mails.push({
      row: r,
      num,
      hasCursor,
      status,
      unread,
      date,
      sender,
      prefix,
      title,
      titleRaw,
    });
  }

  // Newest mail first (highest num first)
  mails.sort((a, b) => b.num - a.num);
  return mails;
}

/**
 * Parse collected full article lines into structured header, body blocks, pushes, and media.
 * @param {Array<{lineNo: number, text: string, runs: Array}>} lineList
 */
export function parseFullArticle(lineList) {
  let author = '';
  let authorId = '';
  let board = '';
  let title = '';
  let time = '';
  let bodyStartIdx = 0;

  // Check standard PTT 3-line header at the top
  if (lineList.length >= 3) {
    const l0 = (lineList[0]?.text || '').trim();
    const l1 = (lineList[1]?.text || '').trim();
    const l2 = (lineList[2]?.text || '').trim();

    const authorMatch = l0.match(/^作者\s+(.+?)(?:\s+看板\s+(\S+))?\s*$/);
    if (authorMatch) {
      author = authorMatch[1].trim();
      authorId = author.split(/[\s(]/)[0] || '';
      board = authorMatch[2] ? authorMatch[2].trim() : '';
      bodyStartIdx = 1;

      const titleMatch = l1.match(/^標題\s+(.*)$/);
      if (titleMatch) {
        title = titleMatch[1].trim();
        bodyStartIdx = 2;
      }

      const timeMatch = l2.match(/^時間\s+(.*)$/);
      if (timeMatch) {
        time = timeMatch[1].trim();
        bodyStartIdx = 3;
      }

      // Skip horizontal divider line right below header (───────)
      if (lineList[bodyStartIdx] && /^[─━\-=\s]+$/.test(lineList[bodyStartIdx].text)) {
        bodyStartIdx++;
      }
    }
  }

  // Find where signature/pushes start ("※ 發信站: 批踢踢實業坊" or first push line)
  let footerIdx = -1;
  for (let i = bodyStartIdx; i < lineList.length; i++) {
    const t = lineList[i].text.trim();
    if (t.startsWith('※ 發信站:') || t.startsWith('※ 發信站：')) {
      footerIdx = i;
      break;
    }
  }

  const pushRegex = /^(推|噓|→)\s+([A-Za-z0-9_]+)\s*:(.*?)(?:\s+(\d{1,3}(?:\.\d{1,3}){3}))?\s+(\d{2}\/\d{2}\s+\d{2}:\d{2})\s*$/;
  const pushLooseRegex = /^(推|噓|→)\s+([A-Za-z0-9_]+)\s*:(.*)$/;

  const bodyLines = [];
  const metaLines = [];
  const pushes = [];
  let inPushes = false;
  let floor = 0;
  let pushCount = 0;
  let booCount = 0;
  let arrowCount = 0;

  for (let i = bodyStartIdx; i < lineList.length; i++) {
    const entry = lineList[i];
    const trimmed = entry.text.trimEnd();
    const trimmedStart = trimmed.trimStart();

    if (footerIdx !== -1 && i >= footerIdx) {
      const m = trimmedStart.match(pushRegex);
      if (m) {
        inPushes = true;
        floor++;
        const tag = m[1];
        const user = m[2];
        const content = m[3].trim();
        const ip = m[4] || '';
        const pushTime = m[5] || '';

        if (tag === '推') pushCount++;
        else if (tag === '噓') booCount++;
        else arrowCount++;

        pushes.push({
          floor,
          tag,
          user,
          content,
          ip,
          time: pushTime,
          isOp: Boolean(authorId && user.toLowerCase() === authorId.toLowerCase()),
          media: extractMediaUrls(content),
        });
        continue;
      }

      if (!inPushes && (trimmedStart.startsWith('※') || trimmedStart.startsWith('--'))) {
        metaLines.push(trimmedStart);
        continue;
      }

      // Loose push match after pushes started
      if (inPushes) {
        const ml = trimmedStart.match(pushLooseRegex);
        if (ml) {
          floor++;
          const tag = ml[1];
          const user = ml[2];
          const content = ml[3].trim();
          if (tag === '推') pushCount++;
          else if (tag === '噓') booCount++;
          else arrowCount++;

          pushes.push({
            floor,
            tag,
            user,
            content,
            ip: '',
            time: '',
            isOp: Boolean(authorId && user.toLowerCase() === authorId.toLowerCase()),
            media: extractMediaUrls(content),
          });
          continue;
        }
      }
    } else if (footerIdx === -1) {
      // Fallback if article had no standard signature line
      const m = trimmedStart.match(pushRegex);
      if (m) {
        inPushes = true;
        floor++;
        const tag = m[1];
        const user = m[2];
        const content = m[3].trim();
        const ip = m[4] || '';
        const pushTime = m[5] || '';
        if (tag === '推') pushCount++;
        else if (tag === '噓') booCount++;
        else arrowCount++;

        pushes.push({
          floor,
          tag,
          user,
          content,
          ip,
          time: pushTime,
          isOp: Boolean(authorId && user.toLowerCase() === authorId.toLowerCase()),
          media: extractMediaUrls(content),
        });
        continue;
      }
    }

    if (!inPushes) {
      bodyLines.push({
        lineNo: entry.lineNo,
        text: trimmed,
        runs: entry.runs,
        media: extractMediaUrls(trimmed),
      });
    }
  }

  // Trim trailing empty lines from body
  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].text.trim() === '') {
    bodyLines.pop();
  }

  return {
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
}

const PTT_AID_TABLE = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';

/**
 * Convert PTT article filename/URL (e.g. "M.1796622759.A.3DD.html") into official PTT AID ("#1xxxxxxx")
 */
export function filenameToAid(urlOrFilename) {
  if (!urlOrFilename) return '';
  const m = String(urlOrFilename).match(/([MG])\.(\d+)\.A\.([0-9A-Fa-f]{1,3})/);
  if (!m) return '';
  const type = m[1] === 'G' ? 1n : 0n;
  const v1 = BigInt(parseInt(m[2], 10));
  const v2 = BigInt(parseInt(m[3], 16));
  let aidu = (type << 44n) | (v1 << 12n) | v2;
  let out = '';
  for (let i = 0; i < 8; i++) {
    out = PTT_AID_TABLE[Number(aidu & 63n)] + out;
    aidu >>= 6n;
  }
  return '#' + out;
}

/**
 * Extract image and YouTube media URLs from a text line
 */
export function extractMediaUrls(text) {
  if (!text || !text.includes('http')) return [];
  const urlRegex = /https?:\/\/[^\s<>"'()[\]{}]+/gi;
  const matches = text.match(urlRegex) || [];
  const media = [];
  const seen = new Set();

  for (let rawUrl of matches) {
    // Strip trailing punctuation
    rawUrl = rawUrl.replace(/[.,;!?。，！？）】》]+$/, '');
    if (seen.has(rawUrl)) continue;
    seen.add(rawUrl);

    // 1. Direct image extensions
    if (/\.(?:jpg|jpeg|png|gif|webp)(?:\?.*)?$/i.test(rawUrl)) {
      media.push({
        type: 'image',
        url: rawUrl,
        src: toProxiedImage(rawUrl),
      });
      continue;
    }

    // 2. Imgur single-image page (https://imgur.com/abc1234 or https://m.imgur.com/abc1234)
    const imgurMatch = rawUrl.match(/^https?:\/\/(?:m\.|www\.)?imgur\.com\/([A-Za-z0-9]{5,10})(?:\/)?$/i);
    if (imgurMatch) {
      const direct = `https://i.imgur.com/${imgurMatch[1]}.jpg`;
      media.push({
        type: 'image',
        url: rawUrl,
        src: toProxiedImage(direct),
      });
      continue;
    }

    // 3. YouTube video / shorts
    const ytMatch =
      rawUrl.match(/(?:youtube\.com\/watch\?[^#\s]*v=|youtu\.be\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/i);
    if (ytMatch) {
      const videoId = ytMatch[1];
      media.push({
        type: 'youtube',
        url: rawUrl,
        videoId,
        thumb: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      });
      continue;
    }
  }

  return media;
}

const PROXY_HOSTS = [
  'i.imgur.com',
  'imgur.com',
  'm.imgur.com',
  'pbs.twimg.com',
  'i.redd.it',
  'preview.redd.it',
  'i.ibb.co',
  'i.postimg.cc',
  'upload.cc',
  'meee.com.tw',
  'i.meee.com.tw',
];

function toProxiedImage(url) {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    if (PROXY_HOSTS.some((ph) => h === ph || h.endsWith('.' + ph))) {
      return `/api/img?url=${encodeURIComponent(url)}`;
    }
  } catch {}
  return url;
}
