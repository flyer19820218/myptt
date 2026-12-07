/**
 * MyPTT Main Application Controller (Mo PTT Web UI)
 */

import { PttClient } from './ptt-client.js';
import { WebPttClient } from './web-ptt-client.js';
import { TerminalView, renderRunsHtml } from './terminal-view.js';

const QUICK_BOARDS = [
  'Gossiping',
  'Stock',
  'C_Chat',
  'Baseball',
  'NBA',
  'Lifeismoney',
  'Tech_Job',
  'MobileComm',
  'iOS',
  'PC_Shopping',
  'Car',
  'LoL',
  'KoreaStar',
  'Beauty',
  'movie',
];

const STORAGE_KEYS = {
  USER: 'myptt_user',
  RECENT: 'myptt_recent_boards',
  SETTINGS: 'myptt_settings',
};

const defaultSettings = {
  theme: 'dark',
  fontSize: '17',
  autoImage: true,
  autoOver18: true,
};

function loadSettings() {
  try {
    return { ...defaultSettings, ...JSON.parse(localStorage.getItem(STORAGE_KEYS.SETTINGS) || '{}') };
  } catch {
    return { ...defaultSettings };
  }
}

function saveSettings(s) {
  localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(s));
}

function loadRecentBoards() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_KEYS.RECENT) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function pushRecentBoard(boardName) {
  const clean = boardName.trim();
  if (!clean) return;
  const list = loadRecentBoards().filter((b) => b.toLowerCase() !== clean.toLowerCase());
  list.unshift(clean);
  localStorage.setItem(STORAGE_KEYS.RECENT, JSON.stringify(list.slice(0, 12)));
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function linkifyText(text) {
  const urlRe = /(https?:\/\/[^\s<>"'()[\]{}]+)/gi;
  return escapeHtml(text).replace(urlRe, (url) => {
    const clean = url.replace(/[.,;!?。，！？）】》]+$/, '');
    const tail = url.slice(clean.length);
    return `<a class="body-link" href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>${tail}`;
  });
}

// ---------- State ----------
const client = new PttClient();
const webClient = new WebPttClient();
const settings = loadSettings();

const state = {
  webMode: false, // true = 免帳號網頁唯讀模式, false = 完整 WebSocket 登入模式
  currentView: 'login', // login | boards | jump | articles | reader | settings | terminal
  prevViewBeforeTerm: 'login',
  activeTab: 'favorites', // favorites | hot | jump | settings
  boardListMode: 'favorites', // favorites | hot
  boards: [],
  currentBoard: '',
  articles: [],
  pinned: [],
  inBoardSearch: false,
  currentArticleMeta: null,
  currentArticleData: null,
  ansiMode: false,
  pushFilter: 'all', // all | op | 推 | 噓
  pushUserFilter: '',
  pushType: '1', // 1=推, 2=噓, 3=→
  loading: false,
};

// ---------- DOM Elements ----------
const $ = (id) => document.getElementById(id);

const els = {
  btnBack: $('btnBack'),
  topbarTitle: $('topbarTitle'),
  topbarSub: $('topbarSub'),
  btnRefresh: $('btnRefresh'),
  btnToggleAnsi: $('btnToggleAnsi'),
  btnTerminalToggle: $('btnTerminalToggle'),
  progressBar: $('progressBar'),
  mainContent: $('mainContent'),
  bottomNav: $('bottomNav'),

  viewLogin: $('viewLogin'),
  viewBoards: $('viewBoards'),
  viewJump: $('viewJump'),
  viewArticles: $('viewArticles'),
  viewReader: $('viewReader'),
  viewTerminal: $('viewTerminal'),
  viewSettings: $('viewSettings'),

  loginForm: $('loginForm'),
  inputUser: $('inputUser'),
  inputPass: $('inputPass'),
  chkUtf8: $('chkUtf8'),
  chkRememberUser: $('chkRememberUser'),
  loginError: $('loginError'),
  btnLoginSubmit: $('btnLoginSubmit'),
  btnGuestLogin: $('btnGuestLogin'),

  boardFilterInput: $('boardFilterInput'),
  btnAddFav: $('btnAddFav'),
  boardListContainer: $('boardListContainer'),

  jumpForm: $('jumpForm'),
  jumpBoardInput: $('jumpBoardInput'),
  recentBoardsSection: $('recentBoardsSection'),
  recentBoardsChips: $('recentBoardsChips'),
  quickBoardsChips: $('quickBoardsChips'),

  articleSearchMode: $('articleSearchMode'),
  articleSearchForm: $('articleSearchForm'),
  articleSearchInput: $('articleSearchInput'),
  btnClearSearch: $('btnClearSearch'),
  pinnedWrap: $('pinnedWrap'),
  btnTogglePinned: $('btnTogglePinned'),
  pinnedCount: $('pinnedCount'),
  pinnedChevron: $('pinnedChevron'),
  pinnedList: $('pinnedList'),
  articleListContainer: $('articleListContainer'),
  btnLoadOlder: $('btnLoadOlder'),
  btnOpenPost: $('btnOpenPost'),

  readerHeader: $('readerHeader'),
  readerStreamStatus: $('readerStreamStatus'),
  readerBody: $('readerBody'),
  readerMeta: $('readerMeta'),
  pushStats: $('pushStats'),
  btnClearUserFilter: $('btnClearUserFilter'),
  readerPushes: $('readerPushes'),
  pushForm: $('pushForm'),
  btnPushType: $('btnPushType'),
  pushInput: $('pushInput'),
  btnPushSend: $('btnPushSend'),

  modalKick: $('modalKick'),
  btnKickYes: $('btnKickYes'),
  btnKickNo: $('btnKickNo'),

  modalPost: $('modalPost'),
  postModalTitle: $('postModalTitle'),
  btnClosePost: $('btnClosePost'),
  btnCancelPost: $('btnCancelPost'),
  postForm: $('postForm'),
  postCatWrap: $('postCatWrap'),
  postCatSelect: $('postCatSelect'),
  postTitleInput: $('postTitleInput'),
  postBodyInput: $('postBodyInput'),
  btnSubmitPost: $('btnSubmitPost'),

  setTheme: $('setTheme'),
  setFontSize: $('setFontSize'),
  setAutoImage: $('setAutoImage'),
  setAutoOver18: $('setAutoOver18'),
  settingsAccountInfo: $('settingsAccountInfo'),
  btnLogout: $('btnLogout'),

  lightbox: $('lightbox'),
  lightboxImg: $('lightboxImg'),
  lightboxLink: $('lightboxLink'),
  btnCloseLightbox: $('btnCloseLightbox'),

  toast: $('toast'),
};

const terminalView = new TerminalView({
  screenEl: $('terminalScreen'),
  keypadEl: $('termKeypad'),
  textFormEl: $('termTextForm'),
  textInputEl: $('termTextInput'),
  client,
});

// ---------- Utilities ----------
let toastTimer = null;
function showToast(msg, duration = 2600) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, duration);
}

function setLoading(flag) {
  state.loading = flag;
  els.progressBar.classList.toggle('hidden', !flag);
}

function applySettings() {
  document.documentElement.setAttribute('data-theme', settings.theme);
  document.documentElement.style.setProperty('--reader-font', `${settings.fontSize}px`);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute(
      'content',
      settings.theme === 'light' ? '#ffffff' : settings.theme === 'oled' ? '#000000' : '#0d1117'
    );
  }
  client.autoOver18 = settings.autoOver18;

  els.setTheme.value = settings.theme;
  els.setFontSize.value = String(settings.fontSize);
  els.setAutoImage.checked = settings.autoImage;
  els.setAutoOver18.checked = settings.autoOver18;
}

function activeClient() {
  return state.webMode ? webClient : client;
}

function isSessionActive() {
  return state.webMode || client.loggedIn;
}

function currentUserLabel() {
  return state.webMode ? '免帳號模式（唯讀）' : client.username;
}

// ---------- View Switching ----------
function showView(viewName) {
  if (viewName !== 'terminal') {
    state.prevViewBeforeTerm = viewName;
  }
  state.currentView = viewName;

  const map = {
    login: els.viewLogin,
    boards: els.viewBoards,
    jump: els.viewJump,
    articles: els.viewArticles,
    reader: els.viewReader,
    terminal: els.viewTerminal,
    settings: els.viewSettings,
  };

  for (const [k, el] of Object.entries(map)) {
    el.classList.toggle('hidden', k !== viewName);
  }

  terminalView.setVisible(viewName === 'terminal');
  els.btnTerminalToggle.classList.toggle('active', viewName === 'terminal');

  // Topbar buttons visibility
  const showBack =
    viewName === 'articles' ||
    viewName === 'reader' ||
    viewName === 'terminal';
  els.btnBack.classList.toggle('hidden', !showBack);

  const showRefresh =
    viewName === 'boards' || viewName === 'articles' || viewName === 'reader';
  els.btnRefresh.classList.toggle('hidden', !showRefresh);

  els.btnToggleAnsi.classList.toggle('hidden', viewName !== 'reader');
  els.btnToggleAnsi.classList.toggle('active', state.ansiMode);

  // Bottom navigation: visible when logged in (or web guest mode) and not in reader/login
  const showBottomNav =
    isSessionActive() &&
    viewName !== 'login' &&
    viewName !== 'reader' &&
    viewName !== 'terminal';
  els.bottomNav.classList.toggle('hidden', !showBottomNav);

  // Update reader push placeholder for guest mode
  if (viewName === 'reader') {
    els.pushInput.placeholder = state.webMode
      ? '免帳號唯讀模式（登入帳號即可推文）'
      : '輸入推文內容…';
  }

  // Update topbar title/subtitle
  updateTopbar();

  // Scroll to top when changing major views
  if (viewName !== 'terminal') {
    els.mainContent.scrollTop = 0;
  }
}

function updateTopbar() {
  if (state.currentView === 'terminal') {
    els.topbarTitle.textContent = '即時 BBS 終端機';
    els.topbarSub.textContent = client.connected
      ? `已連線（${client.username || '未登入'}）`
      : '未連線';
    return;
  }
  if (state.currentView === 'login') {
    els.topbarTitle.textContent = 'MyPTT';
    els.topbarSub.textContent = client.connected ? '連線中' : '未連線';
    return;
  }
  if (state.currentView === 'boards') {
    els.topbarTitle.textContent =
      state.boardListMode === 'favorites' ? '我的最愛' : '熱門看板';
    els.topbarSub.textContent = `${currentUserLabel()} · 共 ${state.boards.length} 個項目`;
    return;
  }
  if (state.currentView === 'jump') {
    els.topbarTitle.textContent = '找看板';
    els.topbarSub.textContent = currentUserLabel();
    return;
  }
  if (state.currentView === 'articles') {
    els.topbarTitle.textContent = state.currentBoard || '看板';
    els.topbarSub.textContent = state.inBoardSearch
      ? `搜尋結果 · ${state.articles.length} 篇`
      : `最新文章 · 已載入 ${state.articles.length} 篇`;
    return;
  }
  if (state.currentView === 'reader') {
    els.topbarTitle.textContent = state.currentBoard || '閱讀文章';
    els.topbarSub.textContent =
      state.currentArticleMeta?.title || state.currentArticleData?.title || '';
    return;
  }
  if (state.currentView === 'settings') {
    els.topbarTitle.textContent = '設定';
    els.topbarSub.textContent = isSessionActive() ? currentUserLabel() : '未登入';
  }
}

function setActiveTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
}

// ---------- Kick Duplicate Modal ----------
function askKickDuplicate() {
  return new Promise((resolve) => {
    els.modalKick.classList.remove('hidden');
    const cleanup = (ans) => {
      els.modalKick.classList.add('hidden');
      els.btnKickYes.removeEventListener('click', onYes);
      els.btnKickNo.removeEventListener('click', onNo);
      resolve(ans);
    };
    const onYes = () => cleanup(true);
    const onNo = () => cleanup(false);
    els.btnKickYes.addEventListener('click', onYes);
    els.btnKickNo.addEventListener('click', onNo);
  });
}

// ---------- Login Flow ----------
async function handleLogin(username, password) {
  state.webMode = false;
  els.loginError.classList.add('hidden');
  els.btnLoginSubmit.disabled = true;
  els.btnGuestLogin.disabled = true;
  setLoading(true);
  els.topbarSub.textContent = '正在連線至 PTT…';

  try {
    await client.login({
      username,
      password,
      utf8Mode: els.chkUtf8.checked,
      onPromptKick: askKickDuplicate,
    });

    if (els.chkRememberUser.checked) {
      localStorage.setItem(STORAGE_KEYS.USER, username.trim());
    } else {
      localStorage.removeItem(STORAGE_KEYS.USER);
    }

    els.settingsAccountInfo.textContent = `目前登入帳號：${client.username}（完整 WebSocket 模式）`;
    els.btnLogout.textContent = '登出並中斷連線';
    els.btnLogout.classList.remove('hidden');

    showToast(`歡迎回來，${client.username}！`);
    await openFavorites();
  } catch (err) {
    els.loginError.textContent = err.message || '登入失敗，請稍後再試。';
    els.loginError.classList.remove('hidden');
    els.topbarSub.textContent = '登入失敗';
  } finally {
    els.btnLoginSubmit.disabled = false;
    els.btnGuestLogin.disabled = false;
    setLoading(false);
  }
}

async function startGuestWebMode() {
  client.disconnect(true);
  state.webMode = true;
  els.loginError.classList.add('hidden');
  els.settingsAccountInfo.textContent = '免帳號試逛模式（唯讀，可點右側切換登入）';
  els.btnLogout.textContent = '登入 PTT 帳號';
  els.btnLogout.classList.remove('hidden');
  showToast('已進入免帳號瀏覽模式（支援熱門看板與自動開圖）');
  await openHotBoards();
}

// ---------- Boards (Favorites / Hot) ----------
async function openFavorites() {
  setActiveTab('favorites');
  state.boardListMode = 'favorites';
  els.btnAddFav.classList.remove('hidden');
  els.boardFilterInput.value = '';
  showView('boards');
  els.boardListContainer.innerHTML = '<div class="empty-state">正在載入我的最愛…</div>';
  setLoading(true);

  try {
    state.boards = await activeClient().getFavorites();
    renderBoardList();
    updateTopbar();
  } catch (err) {
    els.boardListContainer.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    showToast(err.message);
  } finally {
    setLoading(false);
  }
}

async function openHotBoards() {
  setActiveTab('hot');
  state.boardListMode = 'hot';
  els.btnAddFav.classList.add('hidden');
  els.boardFilterInput.value = '';
  showView('boards');
  els.boardListContainer.innerHTML = '<div class="empty-state">正在載入即時熱門看板…</div>';
  setLoading(true);

  try {
    state.boards = await activeClient().getHotBoards();
    renderBoardList();
    updateTopbar();
  } catch (err) {
    els.boardListContainer.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    showToast(err.message);
  } finally {
    setLoading(false);
  }
}

function renderBoardList() {
  const q = els.boardFilterInput.value.trim().toLowerCase();
  const filtered = state.boards.filter((b) => {
    if (!q) return true;
    return (
      b.name.toLowerCase().includes(q) ||
      (b.title && b.title.toLowerCase().includes(q)) ||
      (b.category && b.category.toLowerCase().includes(q))
    );
  });

  if (filtered.length === 0) {
    els.boardListContainer.innerHTML =
      '<div class="empty-state">沒有符合的看板（也可以到「找看板」直接輸入板名）</div>';
    return;
  }

  els.boardListContainer.innerHTML = filtered
    .map((b) => {
      if (b.isFolder) {
        return `
          <div class="board-item" data-folder="1">
            <div class="board-pop">📁</div>
            <div class="board-info">
              <div class="board-name-row">
                <span class="board-name">${escapeHtml(b.name)}</span>
                <span class="board-cat">資料夾</span>
              </div>
              <div class="board-desc">（我的最愛資料夾，請使用終端機或「找看板」直達）</div>
            </div>
          </div>
        `;
      }

      let popClass = '';
      if (b.popularity === '爆' || b.popNum >= 2000) popClass = 'pop-boom';
      else if (b.popularity === 'HOT' || b.popNum >= 500) popClass = 'pop-hot';
      else if (b.popNum >= 100) popClass = 'pop-mid';

      return `
        <div class="board-item" data-board="${escapeHtml(b.name)}">
          <div class="board-pop ${popClass}">${escapeHtml(b.popularity || '—')}</div>
          <div class="board-info">
            <div class="board-name-row">
              ${b.unread ? '<span class="unread-dot" title="有新文章"></span>' : ''}
              <span class="board-name">${escapeHtml(b.name)}</span>
              ${b.category ? `<span class="board-cat">${escapeHtml(b.category)}</span>` : ''}
            </div>
            <div class="board-desc">${escapeHtml(b.title || '')}</div>
          </div>
        </div>
      `;
    })
    .join('');
}

// ---------- Jump View ----------
function renderJumpView() {
  const recent = loadRecentBoards();
  els.recentBoardsSection.classList.toggle('hidden', recent.length === 0);
  els.recentBoardsChips.innerHTML = recent
    .map((b) => `<button type="button" class="chip" data-jump-board="${escapeHtml(b)}">${escapeHtml(b)}</button>`)
    .join('');

  els.quickBoardsChips.innerHTML = QUICK_BOARDS.map(
    (b) => `<button type="button" class="chip" data-jump-board="${escapeHtml(b)}">${escapeHtml(b)}</button>`
  ).join('');
}

// ---------- Board Articles ----------
async function openBoard(boardName) {
  const target = boardName.trim();
  if (!target) return;

  state.currentBoard = target;
  state.articles = [];
  state.pinned = [];
  state.inBoardSearch = false;
  els.articleSearchInput.value = '';
  els.btnClearSearch.classList.add('hidden');
  els.pinnedList.classList.add('hidden');
  els.pinnedChevron.textContent = '展開 ▾';

  showView('articles');
  els.articleListContainer.innerHTML = `<div class="empty-state">正在進入 ${escapeHtml(target)} 看板…</div>`;
  setLoading(true);

  try {
    const res = await activeClient().enterBoard(target);
    state.currentBoard = res.boardName || target;
    state.articles = res.articles;
    state.pinned = res.pinned;
    pushRecentBoard(state.currentBoard);
    renderArticles();
    updateTopbar();
  } catch (err) {
    els.articleListContainer.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    showToast(err.message, 3500);
  } finally {
    setLoading(false);
  }
}

function renderArticleItemHtml(a, idx, isPinnedList = false) {
  return `
    <div class="article-item ${a.isDeleted ? 'is-deleted' : ''}" data-art-idx="${idx}" data-pinned="${isPinnedList ? '1' : '0'}">
      <div class="push-badge level-${a.pushLevel}">${escapeHtml(a.pushStr || '·')}</div>
      <div class="article-main">
        <div class="article-title">
          ${a.prefix ? `<span class="article-prefix">${escapeHtml(a.prefix)}</span>` : ''}${escapeHtml(a.title)}
        </div>
        <div class="article-meta">
          <span>${escapeHtml(a.author)}</span>
          <span>${escapeHtml(a.date)}</span>
          ${a.isPinned ? '<span>置底</span>' : a.num > 0 ? `<span class="mono">#${a.num}</span>` : ''}
        </div>
      </div>
    </div>
  `;
}

function renderArticles() {
  // Pinned
  if (state.pinned.length > 0 && !state.inBoardSearch) {
    els.pinnedWrap.classList.remove('hidden');
    els.pinnedCount.textContent = String(state.pinned.length);
    els.pinnedList.innerHTML = state.pinned
      .map((a, idx) => renderArticleItemHtml(a, idx, true))
      .join('');
  } else {
    els.pinnedWrap.classList.add('hidden');
  }

  if (state.articles.length === 0) {
    els.articleListContainer.innerHTML = '<div class="empty-state">此頁沒有文章</div>';
    return;
  }

  els.articleListContainer.innerHTML = state.articles
    .map((a, idx) => renderArticleItemHtml(a, idx, false))
    .join('');
}

async function loadOlderArticles() {
  if (state.loading) return;
  setLoading(true);
  els.btnLoadOlder.disabled = true;
  els.btnLoadOlder.textContent = '載入中…';

  try {
    const res = await activeClient().loadOlderArticles(state.currentBoard);
    const keyOf = (a) => a.href || `${a.num}:${a.titleRaw}`;
    const existingKeys = new Set(state.articles.map(keyOf));
    const newlyAdded = res.articles.filter((a) => !existingKeys.has(keyOf(a)));

    if (newlyAdded.length === 0) {
      showToast('已經是最早的文章了');
    } else {
      state.articles = [...state.articles, ...newlyAdded];
      renderArticles();
      updateTopbar();
    }
  } catch (err) {
    showToast(err.message);
  } finally {
    setLoading(false);
    els.btnLoadOlder.disabled = false;
    els.btnLoadOlder.textContent = '載入更早文章';
  }
}

// ---------- Article Reader ----------
async function openArticle(articleMeta) {
  if (!articleMeta || articleMeta.isDeleted) return;

  state.currentArticleMeta = articleMeta;
  state.currentArticleData = null;
  state.pushFilter = 'all';
  state.pushUserFilter = '';
  els.btnClearUserFilter.classList.add('hidden');
  document.querySelectorAll('.filter-chip[data-filter]').forEach((b) => {
    b.classList.toggle('active', b.dataset.filter === 'all');
  });

  showView('reader');
  els.readerHeader.innerHTML = `
    <div class="reader-board-tag">${escapeHtml(state.currentBoard)}</div>
    <h1 class="reader-title">${escapeHtml(articleMeta.titleRaw || articleMeta.title)}</h1>
    <div class="reader-info-grid">
      <span>作者：${escapeHtml(articleMeta.author)}</span>
      <span>日期：${escapeHtml(articleMeta.date)}</span>
    </div>
  `;
  els.readerBody.innerHTML = '<div class="empty-state">正在讀取文章…</div>';
  els.readerMeta.innerHTML = '';
  els.readerPushes.innerHTML = '';
  els.pushStats.innerHTML = '';
  els.readerStreamStatus.classList.remove('hidden');
  els.readerStreamStatus.textContent = '讀取中 0%…';
  setLoading(true);

  try {
    const parsed = await activeClient().readArticle(articleMeta, {
      onProgress: (partial, info) => {
        state.currentArticleData = partial;
        renderArticleContent(partial);
        if (info.done) {
          els.readerStreamStatus.classList.add('hidden');
        } else if (info.truncated) {
          els.readerStreamStatus.textContent = `文章極長，已載入前 ${info.lineCount} 行（${info.percent}%）；完整內容可切換終端機檢視。`;
        } else {
          els.readerStreamStatus.textContent = `載入中 ${info.percent}%（已讀取 ${info.lineCount} 行）…`;
        }
      },
    });
    state.currentArticleData = parsed;
    renderArticleContent(parsed);
  } catch (err) {
    els.readerStreamStatus.classList.add('hidden');
    els.readerBody.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    showToast(err.message, 3200);
  } finally {
    setLoading(false);
  }
}

function renderMediaBlock(mediaList) {
  if (!settings.autoImage || !mediaList || mediaList.length === 0) return '';
  const items = mediaList.map((m) => {
    if (m.type === 'image') {
      return `<img class="inline-img" loading="lazy" src="${escapeHtml(m.src)}" data-full="${escapeHtml(m.url)}" alt="文章圖片" onerror="this.style.display='none'">`;
    }
    if (m.type === 'youtube') {
      return `
        <a class="yt-card" href="${escapeHtml(m.url)}" target="_blank" rel="noopener noreferrer">
          <img class="yt-thumb" loading="lazy" src="${escapeHtml(m.thumb)}" alt="YouTube">
          <div class="yt-info">
            <div class="yt-label">▶ YouTube 影片</div>
            <div class="muted">${escapeHtml(m.url)}</div>
          </div>
        </a>
      `;
    }
    return '';
  });
  return `<div class="media-wrap">${items.join('')}</div>`;
}

function renderArticleContent(data) {
  if (!data) return;

  const board = data.board || state.currentBoard;
  const title = data.title || state.currentArticleMeta?.title || '';
  const author = data.author || state.currentArticleMeta?.author || '';
  const time = data.time || state.currentArticleMeta?.date || '';

  els.readerHeader.innerHTML = `
    <div class="reader-board-tag">${escapeHtml(board)}</div>
    <h1 class="reader-title">${escapeHtml(title)}</h1>
    <div class="reader-info-grid">
      <span>作者：<strong>${escapeHtml(author)}</strong></span>
      <span>時間：${escapeHtml(time)}</span>
    </div>
  `;

  els.readerBody.classList.toggle('ansi-mode', state.ansiMode);

  if (state.ansiMode) {
    els.readerBody.innerHTML = data.bodyLines
      .map((line) => renderRunsHtml(line.runs || []))
      .join('\n');
  } else {
    els.readerBody.innerHTML = data.bodyLines
      .map((line) => {
        const isQuote = line.text.startsWith('※ 引述') || line.text.startsWith(':');
        const htmlLine = `<div class="body-line ${isQuote ? 'quote-line' : ''}">${linkifyText(line.text)}</div>`;
        return htmlLine + renderMediaBlock(line.media);
      })
      .join('');
  }

  els.readerMeta.innerHTML = data.metaLines
    .map((m) => `<div>${linkifyText(m)}</div>`)
    .join('');

  // Push stats
  const st = data.stats;
  els.pushStats.innerHTML = `
    <span>留言 ${st.total}</span>
    <span class="stat-push">推 ${st.push}</span>
    <span class="stat-boo">噓 ${st.boo}</span>
    <span class="stat-arrow">→ ${st.arrow}</span>
  `;

  renderPushes(data.pushes);
}

function renderPushes(pushes) {
  let list = pushes || [];

  if (state.pushUserFilter) {
    const target = state.pushUserFilter.toLowerCase();
    list = list.filter((p) => p.user.toLowerCase() === target);
  } else if (state.pushFilter === 'op') {
    list = list.filter((p) => p.isOp);
  } else if (state.pushFilter === '推' || state.pushFilter === '噓') {
    list = list.filter((p) => p.tag === state.pushFilter);
  }

  if (list.length === 0) {
    els.readerPushes.innerHTML = '<div class="empty-state">尚無符合條件的推文</div>';
    return;
  }

  els.readerPushes.innerHTML = list
    .map((p) => {
      const tagClass = p.tag === '推' ? 't-push' : p.tag === '噓' ? 't-boo' : 't-arrow';
      return `
        <div class="push-item ${p.isOp ? 'is-op' : ''}">
          <div class="push-row-top">
            <span class="push-tag ${tagClass}">${escapeHtml(p.tag)}</span>
            <button type="button" class="push-user" data-filter-user="${escapeHtml(p.user)}" title="只看此 ID 推文">${escapeHtml(p.user)}</button>
            ${p.isOp ? '<span class="op-badge">原PO</span>' : ''}
            <span class="push-floor">${p.floor}F</span>
            <span class="push-time">${escapeHtml(p.time)}</span>
          </div>
          <div class="push-content">${linkifyText(p.content)}</div>
          ${renderMediaBlock(p.media)}
        </div>
      `;
    })
    .join('');
}

// ---------- Push Submission ----------
const PUSH_CYCLE = [
  { code: '1', label: '推', cls: 'type-push' },
  { code: '2', label: '噓', cls: 'type-boo' },
  { code: '3', label: '→', cls: 'type-arrow' },
];

function cyclePushType() {
  const idx = PUSH_CYCLE.findIndex((p) => p.code === state.pushType);
  const next = PUSH_CYCLE[(idx + 1) % PUSH_CYCLE.length];
  state.pushType = next.code;
  els.btnPushType.textContent = next.label;
  els.btnPushType.className = `push-type-btn ${next.cls}`;
}

async function handleSubmitPush(e) {
  e.preventDefault();
  const text = els.pushInput.value.trim();
  if (!text) return;

  if (state.webMode) {
    showToast('免帳號模式無法推文，請點「設定 → 登入 PTT 帳號」', 3200);
    return;
  }

  els.btnPushSend.disabled = true;
  setLoading(true);

  try {
    await client.pushCurrentArticle({ type: state.pushType, text });
    els.pushInput.value = '';
    showToast('推文成功！正在更新留言…');
    // Reload article to display newly pushed comment
    await openArticle(state.currentArticleMeta);
    // Scroll smoothly toward bottom pushes
    setTimeout(() => {
      els.mainContent.scrollTop = els.mainContent.scrollHeight;
    }, 200);
  } catch (err) {
    showToast(err.message || '推文失敗', 3800);
  } finally {
    els.btnPushSend.disabled = false;
    setLoading(false);
  }
}

// ---------- New Post Modal ----------
async function openPostModal() {
  if (state.webMode) {
    showToast('免帳號模式無法發文，請先登入 PTT 帳號', 3200);
    return;
  }
  els.postModalTitle.textContent = `發表文章至《${state.currentBoard}》`;
  els.postTitleInput.value = '';
  els.postBodyInput.value = '';
  els.postCatSelect.innerHTML = '<option value="">（載入分類中…）</option>';
  els.modalPost.classList.remove('hidden');

  try {
    setLoading(true);
    const cats = await client.fetchBoardPostCategories();
    if (cats && cats.length > 0) {
      els.postCatWrap.classList.remove('hidden');
      els.postCatSelect.innerHTML =
        '<option value="">（不選分類）</option>' +
        cats
          .map((c) => `<option value="${escapeHtml(c.num)}">${escapeHtml(c.num)}. [${escapeHtml(c.label)}]</option>`)
          .join('');
    } else {
      els.postCatWrap.classList.add('hidden');
      els.postCatSelect.innerHTML = '<option value=""></option>';
    }
  } catch (err) {
    els.modalPost.classList.add('hidden');
    showToast(err.message, 3800);
  } finally {
    setLoading(false);
  }
}

async function handleSubmitPost(e) {
  e.preventDefault();
  const title = els.postTitleInput.value.trim();
  const body = els.postBodyInput.value;
  const categoryNum = els.postCatSelect.value;
  if (!title) return;

  els.btnSubmitPost.disabled = true;
  els.btnSubmitPost.textContent = '發表中…';
  setLoading(true);

  try {
    await client.postNewArticle({ categoryNum, title, body });
    els.modalPost.classList.add('hidden');
    showToast('文章發表成功！');
    await openBoard(state.currentBoard);
  } catch (err) {
    showToast(err.message || '發表文章失敗，請切到終端機確認', 4000);
  } finally {
    els.btnSubmitPost.disabled = false;
    els.btnSubmitPost.textContent = '發表文章';
    setLoading(false);
  }
}

// ---------- Back & Refresh Actions ----------
async function handleBack() {
  if (state.currentView === 'terminal') {
    showView(state.prevViewBeforeTerm || (client.loggedIn ? 'boards' : 'login'));
    return;
  }
  if (state.currentView === 'reader') {
    if (!state.webMode) {
      setLoading(true);
      try {
        await client.leaveArticle();
      } catch {}
      setLoading(false);
    }
    showView('articles');
    return;
  }
  if (state.currentView === 'articles') {
    if (state.activeTab === 'hot') {
      await openHotBoards();
    } else if (state.activeTab === 'jump') {
      renderJumpView();
      showView('jump');
    } else {
      await openFavorites();
    }
  }
}

async function handleRefresh() {
  if (state.loading) return;
  if (state.currentView === 'boards') {
    if (state.boardListMode === 'favorites') await openFavorites();
    else await openHotBoards();
  } else if (state.currentView === 'articles') {
    setLoading(true);
    try {
      const res = await activeClient().refreshBoard(state.currentBoard);
      state.articles = res.articles;
      state.pinned = res.pinned;
      state.inBoardSearch = false;
      els.btnClearSearch.classList.add('hidden');
      renderArticles();
      updateTopbar();
      showToast('已更新文章列表');
    } catch (err) {
      showToast(err.message);
    } finally {
      setLoading(false);
    }
  } else if (state.currentView === 'reader' && state.currentArticleMeta) {
    await openArticle(state.currentArticleMeta);
    showToast('已更新文章與推文');
  }
}

// ---------- Event Listeners ----------
function bindEvents() {
  client.on('term-update', () => {
    terminalView.scheduleRender();
  });

  client.on('disconnected', () => {
    showToast('PTT 連線已中斷，請重新登入', 3500);
    els.settingsAccountInfo.textContent = '連線已中斷';
    els.btnLogout.classList.add('hidden');
    if (state.currentView !== 'terminal') {
      showView('login');
    }
  });

  // Topbar
  els.btnBack.addEventListener('click', handleBack);
  els.btnRefresh.addEventListener('click', handleRefresh);
  els.btnToggleAnsi.addEventListener('click', () => {
    state.ansiMode = !state.ansiMode;
    els.btnToggleAnsi.classList.toggle('active', state.ansiMode);
    if (state.currentArticleData) {
      renderArticleContent(state.currentArticleData);
    }
  });
  els.btnTerminalToggle.addEventListener('click', () => {
    if (state.currentView === 'terminal') {
      showView(state.prevViewBeforeTerm || (client.loggedIn ? 'boards' : 'login'));
    } else {
      showView('terminal');
    }
  });

  // Login form
  els.loginForm.addEventListener('submit', (e) => {
    e.preventDefault();
    handleLogin(els.inputUser.value.trim(), els.inputPass.value);
  });

  els.btnGuestLogin.addEventListener('click', () => {
    startGuestWebMode();
  });

  // Bottom Navigation
  els.bottomNav.addEventListener('click', async (e) => {
    const btn = e.target.closest('.nav-tab');
    if (!btn) return;
    const tab = btn.dataset.tab;
    if (tab === 'favorites') {
      await openFavorites();
    } else if (tab === 'hot') {
      await openHotBoards();
    } else if (tab === 'jump') {
      setActiveTab('jump');
      renderJumpView();
      showView('jump');
    } else if (tab === 'settings') {
      setActiveTab('settings');
      showView('settings');
    }
  });

  // Board filter & clicks
  els.boardFilterInput.addEventListener('input', renderBoardList);
  els.boardListContainer.addEventListener('click', (e) => {
    const item = e.target.closest('.board-item');
    if (!item) return;
    if (item.dataset.folder) {
      showToast('資料夾請點右上角「>_」終端機展開，或用「找看板」直達');
      return;
    }
    if (item.dataset.board) {
      openBoard(item.dataset.board);
    }
  });

  els.btnAddFav.addEventListener('click', async () => {
    const name = prompt('請輸入要加入我的最愛的英文看板名稱（例：Gossiping）：');
    if (!name || !name.trim()) return;
    setLoading(true);
    try {
      state.boards = await activeClient().addFavorite(name.trim());
      renderBoardList();
      updateTopbar();
      showToast(`已加入看板 ${name.trim()}`);
    } catch (err) {
      showToast(err.message);
    } finally {
      setLoading(false);
    }
  });

  // Jump view
  els.jumpForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const b = els.jumpBoardInput.value.trim();
    if (b) {
      els.jumpBoardInput.value = '';
      openBoard(b);
    }
  });

  els.viewJump.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-jump-board]');
    if (chip) openBoard(chip.dataset.jumpBoard);
  });

  // Articles view
  els.btnTogglePinned.addEventListener('click', () => {
    const hidden = els.pinnedList.classList.toggle('hidden');
    els.pinnedChevron.textContent = hidden ? '展開 ▾' : '收合 ▴';
  });

  const handleArticleClick = (e) => {
    const item = e.target.closest('.article-item');
    if (!item || item.classList.contains('is-deleted')) return;
    const idx = Number(item.dataset.artIdx);
    const list = item.dataset.pinned === '1' ? state.pinned : state.articles;
    if (list[idx]) {
      openArticle(list[idx]);
    }
  };
  els.articleListContainer.addEventListener('click', handleArticleClick);
  els.pinnedList.addEventListener('click', handleArticleClick);
  els.btnLoadOlder.addEventListener('click', loadOlderArticles);

  // Board search
  els.articleSearchForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = els.articleSearchInput.value.trim();
    if (!q) return;
    setLoading(true);
    try {
      const res = await activeClient().searchInBoard(state.currentBoard, {
        mode: els.articleSearchMode.value,
        query: q,
      });
      state.articles = res.articles;
      state.inBoardSearch = true;
      els.btnClearSearch.classList.remove('hidden');
      renderArticles();
      updateTopbar();
    } catch (err) {
      showToast(err.message);
    } finally {
      setLoading(false);
    }
  });

  els.btnClearSearch.addEventListener('click', async () => {
    setLoading(true);
    try {
      const res = await activeClient().exitBoardSearch(state.currentBoard);
      state.articles = res.articles;
      state.pinned = res.pinned;
      state.inBoardSearch = false;
      els.articleSearchInput.value = '';
      els.btnClearSearch.classList.add('hidden');
      renderArticles();
      updateTopbar();
    } catch (err) {
      showToast(err.message);
    } finally {
      setLoading(false);
    }
  });

  // Post modal
  els.btnOpenPost.addEventListener('click', openPostModal);
  els.btnClosePost.addEventListener('click', () => els.modalPost.classList.add('hidden'));
  els.btnCancelPost.addEventListener('click', () => els.modalPost.classList.add('hidden'));
  els.postForm.addEventListener('submit', handleSubmitPost);

  // Reader push filters & clicks
  els.viewReader.addEventListener('click', (e) => {
    const img = e.target.closest('.inline-img');
    if (img) {
      els.lightboxImg.src = img.src;
      els.lightboxLink.href = img.dataset.full || img.src;
      els.lightbox.classList.remove('hidden');
      return;
    }

    const userBtn = e.target.closest('[data-filter-user]');
    if (userBtn) {
      const u = userBtn.dataset.filterUser;
      state.pushUserFilter = u;
      els.btnClearUserFilter.textContent = `只看 ${u} ✕`;
      els.btnClearUserFilter.classList.remove('hidden');
      if (state.currentArticleData) renderPushes(state.currentArticleData.pushes);
      return;
    }

    const filterBtn = e.target.closest('.filter-chip[data-filter]');
    if (filterBtn) {
      state.pushFilter = filterBtn.dataset.filter;
      state.pushUserFilter = '';
      els.btnClearUserFilter.classList.add('hidden');
      document.querySelectorAll('.filter-chip[data-filter]').forEach((b) => {
        b.classList.toggle('active', b === filterBtn);
      });
      if (state.currentArticleData) renderPushes(state.currentArticleData.pushes);
    }
  });

  els.btnClearUserFilter.addEventListener('click', () => {
    state.pushUserFilter = '';
    els.btnClearUserFilter.classList.add('hidden');
    if (state.currentArticleData) renderPushes(state.currentArticleData.pushes);
  });

  // Push bar
  els.btnPushType.addEventListener('click', cyclePushType);
  els.pushForm.addEventListener('submit', handleSubmitPush);

  // Lightbox
  els.btnCloseLightbox.addEventListener('click', () => els.lightbox.classList.add('hidden'));
  els.lightbox.addEventListener('click', (e) => {
    if (e.target === els.lightbox) els.lightbox.classList.add('hidden');
  });

  // Settings
  els.setTheme.addEventListener('change', () => {
    settings.theme = els.setTheme.value;
    saveSettings(settings);
    applySettings();
  });

  els.setFontSize.addEventListener('change', () => {
    settings.fontSize = els.setFontSize.value;
    saveSettings(settings);
    applySettings();
  });

  els.setAutoImage.addEventListener('change', () => {
    settings.autoImage = els.setAutoImage.checked;
    saveSettings(settings);
    if (state.currentView === 'reader' && state.currentArticleData) {
      renderArticleContent(state.currentArticleData);
    }
  });

  els.setAutoOver18.addEventListener('change', () => {
    settings.autoOver18 = els.setAutoOver18.checked;
    saveSettings(settings);
    applySettings();
  });

  els.btnLogout.addEventListener('click', () => {
    const wasWeb = state.webMode;
    state.webMode = false;
    client.disconnect();
    els.btnLogout.classList.add('hidden');
    els.settingsAccountInfo.textContent = '目前未登入';
    showView('login');
    showToast(wasWeb ? '請輸入 PTT 帳號密碼登入' : '已登出並斷開連線');
  });

  // Resize terminal font cleanly
  window.addEventListener('resize', () => terminalView.fitFontSize());

  // Global keyboard shortcuts (when not typing in inputs or terminal)
  window.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || state.currentView === 'terminal') {
      return;
    }
    if (e.key === 'Escape') {
      if (!els.lightbox.classList.contains('hidden')) {
        els.lightbox.classList.add('hidden');
      } else if (!els.modalPost.classList.contains('hidden')) {
        els.modalPost.classList.add('hidden');
      } else {
        handleBack();
      }
    } else if (e.key === 'r' && !e.metaKey && !e.ctrlKey) {
      handleRefresh();
    } else if (e.key === '/' && state.currentView === 'articles') {
      e.preventDefault();
      els.articleSearchInput.focus();
    }
  });
}

// ---------- Init ----------
function init() {
  applySettings();
  bindEvents();

  const savedUser = localStorage.getItem(STORAGE_KEYS.USER);
  if (savedUser) {
    els.inputUser.value = savedUser;
  }

  showView('login');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

init();
