/**
 * MyPTT Main Application Controller (Mo PTT Compact Zero-Overlap Web UI)
 */

import { PttClient } from './ptt-client.js?v=27';
import { WebPttClient } from './web-ptt-client.js?v=27';
import { filenameToAid } from './ptt-parser.js?v=27';
import { TerminalView, renderRunsHtml } from './terminal-view.js?v=27';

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
  PASS: 'myptt_pass_local',
  AUTO_LOGIN: 'myptt_auto_login',
  LAST_STATE: 'myptt_last_state',
  RECENT: 'myptt_recent_boards',
  SETTINGS: 'myptt_settings',
};

const STATE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

function saveLastSessionState() {
  if (!isSessionActive() || state.currentView === 'login' || state.currentView === 'terminal') {
    return;
  }
  try {
    const snap = {
      view: state.currentView,
      webMode: state.webMode,
      activeTopTab: state.activeTopTab,
      boardListMode: state.boardListMode,
      currentBoard: state.currentBoard,
      readerSource: state.readerSource,
      articleMeta: state.currentArticleMeta
        ? {
            href: state.currentArticleMeta.href || '',
            aid: state.currentArticleMeta.aid || '',
            num: state.currentArticleMeta.num || 0,
            isPinned: Boolean(state.currentArticleMeta.isPinned),
            title: state.currentArticleMeta.title || '',
            titleRaw: state.currentArticleMeta.titleRaw || '',
            author: state.currentArticleMeta.author || '',
            date: state.currentArticleMeta.date || '',
            boardName: state.currentArticleMeta.boardName || state.currentBoard || '',
          }
        : null,
      scrollTop: Math.round(els.mainContent?.scrollTop || 0),
      savedAt: Date.now(),
    };
    localStorage.setItem(STORAGE_KEYS.LAST_STATE, JSON.stringify(snap));
  } catch {}
}

function loadLastSessionState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.LAST_STATE);
    if (!raw) return null;
    const snap = JSON.parse(raw);
    if (!snap || !snap.view || !snap.savedAt) return null;
    if (Date.now() - snap.savedAt > STATE_TTL_MS) return null;
    return snap;
  } catch {
    return null;
  }
}

function clearLastSessionState() {
  localStorage.removeItem(STORAGE_KEYS.LAST_STATE);
}

function saveLocalCreds(username, password) {
  try {
    localStorage.setItem(STORAGE_KEYS.USER, username.trim());
    localStorage.setItem(STORAGE_KEYS.PASS, btoa(unescape(encodeURIComponent(password))));
    localStorage.setItem(STORAGE_KEYS.AUTO_LOGIN, '1');
  } catch {}
}

function loadLocalPass() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.PASS);
    if (!raw) return '';
    return decodeURIComponent(escape(atob(raw)));
  } catch {
    return '';
  }
}

function clearLocalPass() {
  localStorage.removeItem(STORAGE_KEYS.PASS);
  localStorage.setItem(STORAGE_KEYS.AUTO_LOGIN, '0');
}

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
  currentView: 'login', // login | boards | hotArticles | menu | articles | reader | mail | mailReader | terminal
  prevViewBeforeTerm: 'login',
  activeTopTab: 'favorites', // favorites | hotArticles | menu
  boardListMode: 'favorites', // favorites | hot
  boards: [],
  hotArticles: [],
  mails: [],
  mailHeader: '',
  currentMailMeta: null,
  currentMailData: null,
  currentBoard: '',
  boardViaWeb: false,
  articles: [],
  pinned: [],
  inBoardSearch: false,
  readerSource: 'articles', // articles | hotArticles
  readerOpenedViaBbs: false,
  currentArticleMeta: null,
  currentArticleData: null,
  ansiMode: false,
  pushFilter: 'all', // all | op | 推 | 噓
  pushUserFilter: '',
  pushType: '1', // 1=推, 2=噓, 3=→
  loading: false,
  reconnecting: false,
  hadLoggedInSession: false,
  scrollPositions: {},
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
  topNav: $('topNav'),
  progressBar: $('progressBar'),
  mainContent: $('mainContent'),
  readerBottomBar: $('readerBottomBar'),

  viewLogin: $('viewLogin'),
  viewBoards: $('viewBoards'),
  viewHotArticles: $('viewHotArticles'),
  viewMenu: $('viewMenu'),
  viewArticles: $('viewArticles'),
  viewReader: $('viewReader'),
  viewMail: $('viewMail'),
  viewMailReader: $('viewMailReader'),
  viewTerminal: $('viewTerminal'),

  loginForm: $('loginForm'),
  inputUser: $('inputUser'),
  inputPass: $('inputPass'),
  chkUtf8: $('chkUtf8'),
  chkRememberUser: $('chkRememberUser'),
  chkAutoLogin: $('chkAutoLogin'),
  loginError: $('loginError'),
  btnLoginSubmit: $('btnLoginSubmit'),
  btnGuestLogin: $('btnGuestLogin'),

  boardFilterInput: $('boardFilterInput'),
  btnAddFav: $('btnAddFav'),
  boardListContainer: $('boardListContainer'),

  hotArticleFilterInput: $('hotArticleFilterInput'),
  btnReloadHotArticles: $('btnReloadHotArticles'),
  hotArticleListContainer: $('hotArticleListContainer'),

  btnMenuMail: $('btnMenuMail'),
  btnMenuComposeMail: $('btnMenuComposeMail'),
  btnMenuHotBoards: $('btnMenuHotBoards'),
  btnMenuFavorites: $('btnMenuFavorites'),
  btnMenuHotArticles: $('btnMenuHotArticles'),
  btnMenuTerminal: $('btnMenuTerminal'),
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

  btnReaderPrevPage: $('btnReaderPrevPage'),
  btnReaderNextPage: $('btnReaderNextPage'),
  btnReaderBottom: $('btnReaderBottom'),
  btnReaderShare: $('btnReaderShare'),
  btnReaderRefresh: $('btnReaderRefresh'),

  mailFilterInput: $('mailFilterInput'),
  btnComposeMail: $('btnComposeMail'),
  mailListContainer: $('mailListContainer'),
  btnLoadOlderMails: $('btnLoadOlderMails'),

  mailReaderHeader: $('mailReaderHeader'),
  mailReaderStreamStatus: $('mailReaderStreamStatus'),
  mailReaderBody: $('mailReaderBody'),
  mailReaderMeta: $('mailReaderMeta'),

  modalMail: $('modalMail'),
  mailModalTitle: $('mailModalTitle'),
  btnCloseMailModal: $('btnCloseMailModal'),
  btnCancelMail: $('btnCancelMail'),
  mailForm: $('mailForm'),
  mailToInput: $('mailToInput'),
  mailTitleInput: $('mailTitleInput'),
  mailBodyInput: $('mailBodyInput'),
  chkMailSaveCopy: $('chkMailSaveCopy'),
  btnSubmitMail: $('btnSubmitMail'),

  modalBoardAction: $('modalBoardAction'),
  boardActionTitle: $('boardActionTitle'),
  btnCloseBoardAction: $('btnCloseBoardAction'),
  boardActionSubtitle: $('boardActionSubtitle'),
  boardActionList: $('boardActionList'),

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

  swipeBackPill: $('swipeBackPill'),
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

function activeClient() {
  return state.webMode ? webClient : client;
}

function isSessionActive() {
  return state.webMode || client.loggedIn || state.hadLoggedInSession;
}

function currentUserLabel() {
  if (state.webMode) return '免帳號模式（唯讀）';
  if (state.reconnecting) return `${client.username || localStorage.getItem(STORAGE_KEYS.USER) || ''} · 重連中…`;
  if (!client.loggedIn && state.hadLoggedInSession) return `${client.username || ''} · 待重連`;
  return client.username;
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

// ---------- View Switching ----------
function setActiveTopTab(tab) {
  state.activeTopTab = tab;
  document.querySelectorAll('.top-nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.topTab === tab);
  });
}

function canGoBack() {
  return (
    state.currentView === 'articles' ||
    state.currentView === 'reader' ||
    state.currentView === 'mail' ||
    state.currentView === 'mailReader' ||
    state.currentView === 'terminal' ||
    (state.currentView === 'boards' && state.boardListMode === 'hot')
  );
}

function showView(viewName, { restoreScroll = false } = {}) {
  if (state.currentView && state.currentView !== 'terminal') {
    state.scrollPositions[state.currentView] = els.mainContent.scrollTop;
  }
  if (viewName !== 'terminal') {
    state.prevViewBeforeTerm = viewName;
  }
  state.currentView = viewName;

  const map = {
    login: els.viewLogin,
    boards: els.viewBoards,
    hotArticles: els.viewHotArticles,
    menu: els.viewMenu,
    articles: els.viewArticles,
    reader: els.viewReader,
    mail: els.viewMail,
    mailReader: els.viewMailReader,
    terminal: els.viewTerminal,
  };

  for (const [k, el] of Object.entries(map)) {
    el.classList.toggle('hidden', k !== viewName);
  }

  terminalView.setVisible(viewName === 'terminal');
  els.btnTerminalToggle.classList.toggle('active', viewName === 'terminal');

  // Show slim Top 3-Tab bar whenever logged in / guest active (and not in login)
  const showTopNav = isSessionActive() && viewName !== 'login';
  els.topNav.classList.toggle('hidden', !showTopNav);

  // Show slim Reader Footer ONLY in reader (never overlaps text!)
  els.readerBottomBar.classList.toggle('hidden', viewName !== 'reader');

  // Topbar buttons
  els.btnBack.classList.toggle('hidden', !canGoBack());

  const showRefresh =
    viewName === 'boards' ||
    viewName === 'articles' ||
    viewName === 'hotArticles' ||
    viewName === 'mail';
  els.btnRefresh.classList.toggle('hidden', !showRefresh);

  els.btnToggleAnsi.classList.toggle('hidden', viewName !== 'reader');
  els.btnToggleAnsi.classList.toggle('active', state.ansiMode);

  if (viewName === 'reader') {
    els.pushInput.placeholder = state.webMode
      ? '免帳號唯讀模式（點主選單登入即可推文）'
      : '輸入推文內容…';
  }

  updateTopbar();

  if (viewName !== 'terminal') {
    const targetTop = restoreScroll ? state.scrollPositions[viewName] || 0 : 0;
    requestAnimationFrame(() => {
      els.mainContent.scrollTop = targetTop;
    });
    saveLastSessionState();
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
  if (state.currentView === 'hotArticles') {
    els.topbarTitle.textContent = '熱門文章';
    els.topbarSub.textContent = `${currentUserLabel()} · 即時高推文 ${state.hotArticles.length} 篇`;
    return;
  }
  if (state.currentView === 'menu') {
    els.topbarTitle.textContent = '主選單';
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
  if (state.currentView === 'mail') {
    els.topbarTitle.textContent = '站內信箱';
    els.topbarSub.textContent = `${currentUserLabel()} · 已載入 ${state.mails.length} 封`;
    return;
  }
  if (state.currentView === 'mailReader') {
    els.topbarTitle.textContent = '讀取站內信';
    els.topbarSub.textContent =
      state.currentMailMeta?.title || state.currentMailData?.title || '';
    return;
  }
  if (state.currentView === 'reader') {
    els.topbarTitle.textContent = state.currentBoard || '閱讀文章';
    els.topbarSub.textContent =
      state.currentArticleMeta?.title || state.currentArticleData?.title || '';
  }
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
async function handleLogin(username, password, { silent = false } = {}) {
  state.webMode = false;
  els.loginError.classList.add('hidden');
  els.btnLoginSubmit.disabled = true;
  els.btnGuestLogin.disabled = true;
  setLoading(true);
  if (!silent) {
    els.topbarSub.textContent = '正在連線至 PTT…';
  }

  try {
    await client.login({
      username,
      password,
      utf8Mode: els.chkUtf8.checked,
      onPromptKick: silent ? async () => true : askKickDuplicate,
    });

    state.hadLoggedInSession = true;

    if (els.chkAutoLogin.checked) {
      saveLocalCreds(username, password);
    } else {
      clearLocalPass();
      if (els.chkRememberUser.checked) {
        localStorage.setItem(STORAGE_KEYS.USER, username.trim());
      } else {
        localStorage.removeItem(STORAGE_KEYS.USER);
      }
    }

    els.settingsAccountInfo.textContent = `目前登入帳號：${client.username}（完整模式）`;
    els.btnLogout.textContent = '登出';
    els.btnLogout.classList.remove('hidden');

    if (!silent) {
      showToast(`歡迎回來，${client.username}！`);
    }
    await openFavorites();
  } catch (err) {
    els.loginError.textContent = err.message || '登入失敗，請稍後再試。';
    els.loginError.classList.remove('hidden');
    els.topbarSub.textContent = '登入失敗';
    if (silent) {
      showView('login');
    }
  } finally {
    els.btnLoginSubmit.disabled = false;
    els.btnGuestLogin.disabled = false;
    setLoading(false);
  }
}

/**
 * Silently reconnect in the background after iOS PWA freezes & drops WebSocket.
 * Keeps the user's current view (article/board/favorites) intact without kicking to login!
 */
let _reconnectPromise = null;
async function ensureBbsConnected({ showSuccessToast = false } = {}) {
  if (state.webMode) return false;
  if (client.connected && client.loggedIn) return true;
  if (_reconnectPromise) return _reconnectPromise;

  const savedUser = (localStorage.getItem(STORAGE_KEYS.USER) || els.inputUser.value || '').trim();
  const savedPass = loadLocalPass() || els.inputPass.value;
  const allowAuto = localStorage.getItem(STORAGE_KEYS.AUTO_LOGIN) === '1' || els.chkAutoLogin.checked;

  if (!allowAuto || !savedUser || !savedPass) {
    return false;
  }

  _reconnectPromise = (async () => {
    state.reconnecting = true;
    updateTopbar();
    try {
      await client.login({
        username: savedUser,
        password: savedPass,
        utf8Mode: els.chkUtf8.checked,
        // On background resume, any duplicate session is almost always our own frozen iOS socket
        onPromptKick: async () => true,
      });
      state.hadLoggedInSession = true;
      els.settingsAccountInfo.textContent = `目前登入帳號：${client.username}（完整模式）`;
      els.btnLogout.textContent = '登出';
      els.btnLogout.classList.remove('hidden');
      if (showSuccessToast) {
        showToast('已自動重新連線 PTT', 1800);
      }
      return true;
    } catch (err) {
      console.warn('[AutoReconnect failed]', err?.message);
      return false;
    } finally {
      state.reconnecting = false;
      _reconnectPromise = null;
      updateTopbar();
    }
  })();

  return _reconnectPromise;
}

async function startGuestWebMode() {
  client.disconnect(true);
  state.webMode = true;
  els.loginError.classList.add('hidden');
  els.settingsAccountInfo.textContent = '免帳號試逛模式（唯讀）';
  els.btnLogout.textContent = '登入 PTT';
  els.btnLogout.classList.remove('hidden');
  showToast('已進入免帳號模式');
  await openHotArticles();
}

// ---------- Boards (Favorites / Hot Boards) ----------
async function enrichBoardPopularity(boards) {
  try {
    const hot = await webClient.getHotBoards();
    const map = new Map();
    for (const h of hot) {
      map.set(h.name.toLowerCase(), h.popNum || 0);
    }
    let changed = false;
    for (const b of boards) {
      if (b.isFolder) continue;
      const liveNum = map.get(b.name.toLowerCase());
      if (typeof liveNum === 'number' && liveNum > 0) {
        b.livePopNum = liveNum;
        b.popNum = liveNum;
        changed = true;
      }
    }
    if (changed && state.currentView === 'boards') {
      renderBoardList();
    }
  } catch {}
}

async function openFavorites() {
  setActiveTopTab('favorites');
  state.boardListMode = 'favorites';
  els.btnAddFav.classList.remove('hidden');
  els.boardFilterInput.value = '';
  showView('boards');
  els.boardListContainer.innerHTML = '<div class="empty-state">正在載入我的最愛…</div>';
  setLoading(true);

  try {
    if (!state.webMode && !client.loggedIn) {
      const ok = await ensureBbsConnected();
      if (!ok) {
        showToast('連線已中斷，請重新登入');
        showView('login');
        return;
      }
    }
    state.boards = await activeClient().getFavorites();
    renderBoardList();
    updateTopbar();
    // Enrich with exact live online counts from PTT hotboards (non-blocking)
    enrichBoardPopularity(state.boards);
  } catch (err) {
    els.boardListContainer.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    showToast(err.message);
  } finally {
    setLoading(false);
  }
}

async function openHotBoards() {
  setActiveTopTab('menu');
  state.boardListMode = 'hot';
  els.btnAddFav.classList.add('hidden');
  els.boardFilterInput.value = '';
  showView('boards');
  els.boardListContainer.innerHTML = '<div class="empty-state">正在載入即時熱門看板…</div>';
  setLoading(true);

  try {
    // Load live 128 Hot Boards via fast Web PTT hotboards.html (exact live counts, ~0.3s, never hangs on BBS class menu)
    state.boards = await webClient.getHotBoards();
    renderBoardList();
    updateTopbar();
  } catch (err) {
    if (!state.webMode) {
      try {
        if (!client.loggedIn) await ensureBbsConnected();
        if (client.loggedIn) {
          state.boards = await client.getHotBoards();
          renderBoardList();
          updateTopbar();
          return;
        }
      } catch {}
    }
    els.boardListContainer.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    showToast(err.message);
  } finally {
    setLoading(false);
  }
}

function formatCompactCount(n) {
  if (n >= 100000) return `${Math.floor(n / 1000)}k`;
  if (n >= 10000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function getBoardHeatBadge(b) {
  const n = b.livePopNum || (b.popNum > 0 ? b.popNum : 0);

  // 1. Authentic PTT 7-color 爆 spectrum (by exact live count OR BBS ANSI color!)
  const isBoom = b.popularity === '爆' || n >= 1000;
  if (isBoom) {
    let color = b.boomColor || '';
    if (n >= 100000) color = 'purple';      // 紫爆
    else if (n >= 60000) color = 'cyan';    // 青爆
    else if (n >= 30000) color = 'blue';    // 藍爆
    else if (n >= 10000) color = 'green';   // 綠爆
    else if (n >= 5000) color = 'yellow';   // 黃爆
    else if (n >= 2000) color = 'red';      // 紅爆
    else if (n >= 1000) color = 'white';    // 白爆
    if (!color) color = 'red';

    const labelMap = {
      purple: '紫爆',
      cyan: '青爆',
      blue: '藍爆',
      green: '綠爆',
      yellow: '黃爆',
      red: '紅爆',
      white: '白爆',
    };
    const topLabel = labelMap[color] || '爆';
    const subCount = n >= 1000 ? `<span class="pop-sub">${formatCompactCount(n)}</span>` : '';
    return { cls: `pop-boom-${color}`, html: `<span>${topLabel}</span>${subCount}` };
  }

  // 2. Real numeric counts (avoid falsely screaming "HOT" for 100-user boards like home-sale!)
  if (n >= 500) {
    return { cls: 'pop-hot', html: `<span>${n}</span>` };
  }
  if (n >= 100) {
    return { cls: 'pop-mid', html: `<span>${n}</span>` };
  }
  if (n > 0) {
    return { cls: 'pop-low', html: `<span>${n}</span>` };
  }

  // 3. Fallback when only BBS marker is available
  if (b.popularity === 'HOT') {
    return { cls: 'pop-mid', html: '<span>100+</span>' };
  }
  if (b.popularity === '靜') {
    return { cls: 'pop-quiet', html: '<span>靜</span>' };
  }
  if (b.popularity) {
    return { cls: 'pop-low', html: `<span>${escapeHtml(b.popularity)}</span>` };
  }
  return { cls: 'pop-quiet', html: '<span>靜</span>' };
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
    const hint = !state.webMode && state.boardListMode === 'favorites'
      ? '<div class="empty-state">目前沒有顯示看板（若你的 PTT 帳號尚未設定我的最愛，可點右上「＋收藏」新增，或點「&gt;_」終端機查看原始畫面）</div>'
      : '<div class="empty-state">沒有符合的看板（可到「主選單」直達任意看板）</div>';
    els.boardListContainer.innerHTML = hint;
    return;
  }

  els.boardListContainer.innerHTML = filtered
    .map((b) => {
      const origIdx = state.boards.indexOf(b);
      if (b.isFolder) {
        return `
          <div class="board-item" data-board-list-idx="${origIdx}" data-folder-idx="${b.index}" data-folder-name="${escapeHtml(b.name)}">
            <div class="board-pop">📁</div>
            <div class="board-info">
              <div class="board-name-row">
                <span class="board-name">${escapeHtml(b.name)}</span>
                <span class="board-cat">資料夾</span>
              </div>
              <div class="board-desc">點擊展開 · 長按可調整位置或移除</div>
            </div>
          </div>
        `;
      }

      const heat = getBoardHeatBadge(b);

      return `
        <div class="board-item" data-board-list-idx="${origIdx}" data-board="${escapeHtml(b.name)}">
          <div class="board-pop ${heat.cls}">${heat.html}</div>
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

// ---------- Favorites Long-Press Action Sheet (排序 / 加入 / 移除) ----------
let suppressBoardClickUntil = 0;

function closeBoardActionSheet() {
  els.modalBoardAction.classList.add('hidden');
}

async function openFavoriteFolderByIndex(folderIndex, folderName = '資料夾') {
  setLoading(true);
  try {
    if (!state.webMode && !client.loggedIn) {
      const ok = await ensureBbsConnected();
      if (!ok) {
        showToast('連線已中斷，請重新登入');
        showView('login');
        return;
      }
    }
    state.boards = await client.openFavoriteFolder(Number(folderIndex));
    renderBoardList();
    els.topbarTitle.textContent = folderName || '資料夾';
    els.topbarSub.textContent = `共 ${state.boards.length} 個項目`;
  } catch (err) {
    showToast(err.message);
  } finally {
    setLoading(false);
  }
}

async function addBoardToFavorites(boardName) {
  const clean = (boardName || '').trim();
  if (!clean) return;
  setLoading(true);
  try {
    if (!state.webMode && !client.loggedIn) {
      const ok = await ensureBbsConnected();
      if (!ok) {
        showToast('連線已中斷，請重新登入');
        showView('login');
        return;
      }
    }
    const updatedFavs = await activeClient().addFavorite(clean);
    if (state.currentView === 'boards' && state.boardListMode === 'favorites') {
      state.boards = updatedFavs;
      renderBoardList();
      updateTopbar();
      enrichBoardPopularity(state.boards);
    }
    showToast(`★ 已將 ${clean} 加入我的最愛！`);
  } catch (err) {
    showToast(err.message || '加入我的最愛失敗', 3400);
  } finally {
    setLoading(false);
  }
}

async function moveFavoriteBoardTo(board, targetPos) {
  const fromIdx = Number(board.index);
  const toIdx = Number(targetPos);
  if (!Number.isInteger(fromIdx) || !Number.isInteger(toIdx) || toIdx < 1) return;
  if (fromIdx === toIdx) return;

  setLoading(true);
  try {
    if (!state.webMode && !client.loggedIn) {
      const ok = await ensureBbsConnected();
      if (!ok) {
        showToast('連線已中斷，請重新登入');
        showView('login');
        return;
      }
    }
    state.boards = await activeClient().moveFavorite(fromIdx, toIdx);
    renderBoardList();
    updateTopbar();
    enrichBoardPopularity(state.boards);
    showToast(`已將 ${board.name} 移到第 ${toIdx} 位`);
  } catch (err) {
    showToast(err.message || '調整位置失敗', 3400);
  } finally {
    setLoading(false);
  }
}

async function removeFavoriteBoard(board) {
  const label = board.isFolder ? `資料夾「${board.name}」` : `看板「${board.name}」`;
  if (!confirm(`確定要從我的最愛移除${label}嗎？`)) return;

  setLoading(true);
  try {
    if (!state.webMode && !client.loggedIn) {
      const ok = await ensureBbsConnected();
      if (!ok) {
        showToast('連線已中斷，請重新登入');
        showView('login');
        return;
      }
    }
    state.boards = await activeClient().removeFavorite(board.index);
    renderBoardList();
    updateTopbar();
    enrichBoardPopularity(state.boards);
    showToast(`已從我的最愛移除 ${board.name}`);
  } catch (err) {
    showToast(err.message || '移除最愛失敗', 3400);
  } finally {
    setLoading(false);
  }
}

function openBoardActionSheet(board, mode = state.boardListMode) {
  if (!board || !board.name) return;

  const isFav = mode === 'favorites';
  const total = state.boards.length;
  const idx = Number(board.index) || 1;

  els.boardActionTitle.textContent = board.isFolder ? `📁 ${board.name}` : board.name;
  if (isFav) {
    els.boardActionSubtitle.textContent = `目前在我的最愛第 ${idx} 位（共 ${total} 項）${board.title ? ` · ${board.title}` : ''}`;
  } else {
    els.boardActionSubtitle.textContent = board.title
      ? `${board.title} · 可加入我的最愛`
      : '快速加入我的最愛或直接進入看板';
  }

  const actions = [];

  if (isFav) {
    if (idx > 1) {
      actions.push({
        label: '⬆ 移到第 1 位（置頂）',
        cls: 'is-accent',
        run: () => moveFavoriteBoardTo(board, 1),
      });
      actions.push({
        label: `▲ 往上移 1 格（第 ${idx - 1} 位）`,
        cls: '',
        run: () => moveFavoriteBoardTo(board, idx - 1),
      });
    }
    if (idx < total) {
      actions.push({
        label: `▼ 往下移 1 格（第 ${idx + 1} 位）`,
        cls: '',
        run: () => moveFavoriteBoardTo(board, idx + 1),
      });
    }
    if (total > 1) {
      actions.push({
        label: '↕ 移到指定位置…',
        cls: '',
        run: () => {
          const raw = prompt(`要將「${board.name}」移到第幾位？（請輸入 1～${total}）`, String(idx));
          if (raw === null) return;
          const n = parseInt(raw.trim(), 10);
          if (!Number.isInteger(n) || n < 1 || n > total) {
            showToast(`請輸入 1 到 ${total} 之間的整數`);
            return;
          }
          moveFavoriteBoardTo(board, n);
        },
      });
    }
    actions.push({
      label: '🗑 從我的最愛移除',
      cls: 'is-danger',
      run: () => removeFavoriteBoard(board),
    });
    actions.push({
      label: board.isFolder ? '📁 展開此資料夾' : '→ 進入看板',
      cls: '',
      run: () => {
        if (board.isFolder) openFavoriteFolderByIndex(board.index, board.name);
        else openBoard(board.name);
      },
    });
  } else {
    actions.push({
      label: '★ 加入我的最愛',
      cls: 'is-accent',
      run: () => addBoardToFavorites(board.name),
    });
    actions.push({
      label: '→ 進入看板',
      cls: '',
      run: () => openBoard(board.name),
    });
  }

  els.boardActionList.innerHTML = '';
  for (const act of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `action-sheet-btn ${act.cls}`.trim();
    btn.textContent = act.label;
    btn.addEventListener('click', () => {
      closeBoardActionSheet();
      act.run();
    });
    els.boardActionList.appendChild(btn);
  }

  els.modalBoardAction.classList.remove('hidden');
}

function bindLongPressHandler(container, selector, onLongPress) {
  let timer = null;
  let startX = 0;
  let startY = 0;

  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  container.addEventListener(
    'touchstart',
    (e) => {
      cancel();
      if (e.touches.length !== 1) return;
      const target = e.target.closest(selector);
      if (!target) return;
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      timer = setTimeout(() => {
        timer = null;
        suppressBoardClickUntil = Date.now() + 520;
        if (navigator.vibrate) {
          try {
            navigator.vibrate(15);
          } catch {}
        }
        onLongPress(target);
      }, 460);
    },
    { passive: true }
  );

  container.addEventListener(
    'touchmove',
    (e) => {
      if (!timer || e.touches.length !== 1) {
        cancel();
        return;
      }
      const t = e.touches[0];
      if (Math.abs(t.clientX - startX) > 10 || Math.abs(t.clientY - startY) > 10) {
        cancel();
      }
    },
    { passive: true }
  );

  container.addEventListener('touchend', cancel, { passive: true });
  container.addEventListener('touchcancel', cancel, { passive: true });

  // Desktop right-click support
  container.addEventListener('contextmenu', (e) => {
    const target = e.target.closest(selector);
    if (!target) return;
    e.preventDefault();
    cancel();
    onLongPress(target);
  });
}

// ---------- Hot Articles View (熱門文章) ----------
async function openHotArticles(forceReload = false) {
  setActiveTopTab('hotArticles');
  els.hotArticleFilterInput.value = '';
  showView('hotArticles');

  if (!forceReload && state.hotArticles.length > 0) {
    renderHotArticles();
    updateTopbar();
    return;
  }

  els.hotArticleListContainer.innerHTML =
    '<div class="empty-state">正在即時匯整 PTT 熱門高推文…</div>';
  setLoading(true);

  try {
    state.hotArticles = await webClient.getHotArticles();
    renderHotArticles();
    updateTopbar();
  } catch (err) {
    els.hotArticleListContainer.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    showToast(err.message);
  } finally {
    setLoading(false);
  }
}

function renderHotArticles() {
  const q = els.hotArticleFilterInput.value.trim().toLowerCase();
  const list = state.hotArticles.filter((a) => {
    if (!q) return true;
    return (
      (a.titleRaw || '').toLowerCase().includes(q) ||
      (a.boardName || '').toLowerCase().includes(q) ||
      (a.author || '').toLowerCase().includes(q)
    );
  });

  if (list.length === 0) {
    els.hotArticleListContainer.innerHTML = '<div class="empty-state">目前沒有符合的熱門文章</div>';
    return;
  }

  els.hotArticleListContainer.innerHTML = list
    .map((a) => {
      const origIdx = state.hotArticles.indexOf(a);
      return `
        <div class="article-item" data-hot-idx="${origIdx}">
          <div class="push-badge level-${a.pushLevel}">${escapeHtml(a.pushStr || '·')}</div>
          <div class="article-main">
            <div class="article-title">
              <span class="article-board-pill">${escapeHtml(a.boardName)}</span>${a.prefix ? `<span class="article-prefix">${escapeHtml(a.prefix)}</span>` : ''}${escapeHtml(a.title)}
            </div>
            <div class="article-meta">
              <span>${escapeHtml(a.author)}</span>
              <span>${escapeHtml(a.date)}</span>
            </div>
          </div>
        </div>
      `;
    })
    .join('');
}

// ---------- Main Menu View (主選單) ----------
function openMainMenu() {
  setActiveTopTab('menu');
  renderMenuChips();
  showView('menu');
}

function renderMenuChips() {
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
  state.boardViaWeb = state.webMode;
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
    if (!state.webMode && !client.loggedIn) {
      await ensureBbsConnected();
    }
    let res = await activeClient().enterBoard(target);
    // Safety net: if logged-in BBS returned 0 normal articles, fallback to Web PTT view
    if (!state.webMode && (!res.articles || res.articles.length === 0)) {
      res = await webClient.enterBoard(target);
      state.boardViaWeb = true;
    }
    state.currentBoard = res.boardName || target;
    state.articles = res.articles;
    state.pinned = res.pinned;
    pushRecentBoard(state.currentBoard);
    renderArticles();
    updateTopbar();
  } catch (err) {
    // Fallback to webClient read view if BBS board entry timed out on exotic welcome screen
    if (!state.webMode) {
      try {
        const webRes = await webClient.enterBoard(target);
        state.boardViaWeb = true;
        state.currentBoard = webRes.boardName || target;
        state.articles = webRes.articles;
        state.pinned = webRes.pinned;
        pushRecentBoard(state.currentBoard);
        renderArticles();
        updateTopbar();
        showToast('已改用網頁列表載入此看板');
        return;
      } catch {}
    }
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
    const boardClient = state.boardViaWeb ? webClient : activeClient();
    const res = await boardClient.loadOlderArticles(state.currentBoard);
    const keyOf = (a) => a.href || (a.num > 0 ? String(a.num) : `${a.date}:${a.author}:${a.titleRaw}`);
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
async function openArticle(articleMeta, { source = 'articles' } = {}) {
  if (!articleMeta || articleMeta.isDeleted) return;

  state.readerSource = source;
  if (articleMeta.boardName) {
    state.currentBoard = articleMeta.boardName;
  }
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
  els.readerStreamStatus.textContent = '讀取中…';
  setLoading(true);

  // Fast 100% full-article loader:
  // If logged-in on a BBS board and articleMeta has no href yet, press Shift+Q (~0.15s) to get
  // exact #AID + Web URL so even 2,000-push threads load 100% in ~0.4s without 90-page truncation!
  let useWebReader = source === 'hotArticles' || Boolean(articleMeta.href);
  if (!useWebReader && !state.webMode && client.loggedIn && !state.ansiMode) {
    try {
      const info = await client.getArticleInfo(articleMeta);
      if (info.aid) articleMeta.aid = info.aid;
      if (info.href) {
        articleMeta.href = info.href;
        useWebReader = true;
      }
    } catch {}
  }

  let readerClient = useWebReader ? webClient : activeClient();
  state.readerOpenedViaBbs = readerClient === client;

  try {
    let parsed;
    try {
      parsed = await readerClient.readArticle(articleMeta, {
        onProgress: (partial, info) => {
          state.currentArticleData = partial;
          renderArticleContent(partial);
          if (info.done) {
            els.readerStreamStatus.classList.add('hidden');
          } else if (info.truncated) {
            els.readerStreamStatus.textContent = `文章極長，已載入前 ${info.lineCount} 行（${info.percent}%）；完整內容可切終端機檢視。`;
          } else {
            els.readerStreamStatus.textContent = `載入中 ${info.percent}%（已讀取 ${info.lineCount} 行）…`;
          }
        },
      });
    } catch (firstErr) {
      // If web reader failed (e.g. hidden/private board not on www.ptt.cc), fallback cleanly to BBS
      if (readerClient === webClient && !state.webMode && client.loggedIn && source === 'articles') {
        readerClient = client;
        state.readerOpenedViaBbs = true;
        parsed = await client.readArticle(articleMeta, {
          onProgress: (partial, info) => {
            state.currentArticleData = partial;
            renderArticleContent(partial);
            if (info.done) els.readerStreamStatus.classList.add('hidden');
            else els.readerStreamStatus.textContent = `載入中 ${info.percent}%（已讀取 ${info.lineCount} 行）…`;
          },
        });
      } else {
        throw firstErr;
      }
    }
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

  const authorId = data.authorId || (author || '').split(/[\s(]/)[0] || '';
  const showMailAuthor = !state.webMode && authorId && authorId !== '-';

  els.readerHeader.innerHTML = `
    <div class="reader-board-tag">${escapeHtml(board)}</div>
    <h1 class="reader-title">${escapeHtml(title)}</h1>
    <div class="reader-info-grid">
      <span>作者：<strong>${escapeHtml(author)}</strong></span>
      <span>時間：${escapeHtml(time)}</span>
    </div>
    ${
      showMailAuthor
        ? `<div class="reader-head-actions"><button type="button" class="btn-mini-action" data-mail-author="${escapeHtml(authorId)}" data-mail-subject="${escapeHtml(title)}">✉ 寄信給作者</button></div>`
        : ''
    }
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

// ---------- Reader Footer Actions (上頁 / 下頁 / 置底 / 轉發 / 重整) ----------
let bottomPinObserver = null;
let bottomPinTimer = null;

function stopBottomPin() {
  if (bottomPinObserver) {
    bottomPinObserver.disconnect();
    bottomPinObserver = null;
  }
  if (bottomPinTimer) {
    clearTimeout(bottomPinTimer);
    bottomPinTimer = null;
  }
}

function scrollReaderToBottom() {
  stopBottomPin();

  const pinNow = () => {
    if (state.currentView !== 'reader') return;
    els.mainContent.scrollTop = els.mainContent.scrollHeight;
  };

  pinNow();
  requestAnimationFrame(pinNow);

  // Keep pinned to true bottom briefly while lazy images near bottom decode & expand height!
  // Automatically releases the instant user touches/wheels/pages up.
  if (typeof ResizeObserver !== 'undefined') {
    bottomPinObserver = new ResizeObserver(() => pinNow());
    bottomPinObserver.observe(els.viewReader);
  }
  bottomPinTimer = setTimeout(stopBottomPin, 1800);
}

function scrollReaderPage(direction) {
  stopBottomPin();
  const step = Math.max(180, Math.floor(els.mainContent.clientHeight * 0.88));
  const target = Math.max(
    0,
    Math.min(
      els.mainContent.scrollHeight - els.mainContent.clientHeight,
      els.mainContent.scrollTop + direction * step
    )
  );
  els.mainContent.scrollTo({ top: target, behavior: 'smooth' });
}

function extractCurrentArticleUrl() {
  if (state.currentArticleMeta?.href) {
    return `https://www.ptt.cc${state.currentArticleMeta.href}`;
  }
  const metaLines = state.currentArticleData?.metaLines || [];
  for (const line of metaLines) {
    const m = line.match(/https?:\/\/www\.ptt\.cc\/bbs\/[^\s]+/i);
    if (m) return m[0];
  }
  return '';
}

async function handleShareArticle() {
  const title =
    state.currentArticleData?.title ||
    state.currentArticleMeta?.titleRaw ||
    state.currentArticleMeta?.title ||
    'PTT 文章';
  const board = state.currentArticleData?.board || state.currentBoard || 'PTT';
  const url = extractCurrentArticleUrl();
  const shareText = `[${board}] ${title}${url ? '\n' + url : ''}`;

  if (navigator.share) {
    try {
      await navigator.share({
        title: `[${board}] ${title}`,
        text: `[${board}] ${title}`,
        url: url || undefined,
      });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }

  try {
    await navigator.clipboard.writeText(shareText);
    showToast('已複製文章標題與網址，可直接貼上轉發！');
  } catch {
    prompt('請手動複製以下文章連結轉發：', shareText);
  }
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
    showToast('免帳號模式無法推文，請點上方「主選單 → 登入 PTT」', 3200);
    return;
  }

  els.btnPushSend.disabled = true;
  setLoading(true);

  if (!client.loggedIn) {
    showToast('正在自動重連 PTT…', 1800);
    const ok = await ensureBbsConnected();
    if (!ok) {
      els.btnPushSend.disabled = false;
      setLoading(false);
      showToast('連線已中斷，請重新登入後再推文', 3200);
      showView('login');
      return;
    }
  }

  const boardName = state.currentArticleData?.board || state.currentBoard || '';
  const articleUrl = extractCurrentArticleUrl();
  const aid = state.currentArticleMeta?.aid || filenameToAid(articleUrl);

  try {
    await client.pushArticle({
      boardName,
      aid,
      articleMeta: state.currentArticleMeta,
      alreadyInBbsArticle: state.readerOpenedViaBbs,
      type: state.pushType,
      text,
    });
    els.pushInput.value = '';
    showToast('推文成功！正在更新留言…');
    await openArticle(state.currentArticleMeta, { source: state.readerSource });
    setTimeout(scrollReaderToBottom, 240);
  } catch (err) {
    showToast(err.message || '推文失敗', 3800);
  } finally {
    els.btnPushSend.disabled = false;
    setLoading(false);
  }
}

// ---------- Mail Inbox / Reader / Compose (站內信箱) ----------
async function openMailInbox() {
  if (state.webMode) {
    showToast('免帳號模式無法使用站內信，請先登入 PTT 帳號', 3200);
    return;
  }
  setActiveTopTab('menu');
  els.mailFilterInput.value = '';
  showView('mail');
  els.mailListContainer.innerHTML = '<div class="empty-state">正在開啟站內信箱…</div>';
  setLoading(true);

  try {
    if (!client.loggedIn) {
      const ok = await ensureBbsConnected();
      if (!ok) {
        showToast('連線已中斷，請重新登入');
        showView('login');
        return;
      }
    }
    const res = await client.getMailList();
    state.mails = res.mails || [];
    state.mailHeader = res.header || '';
    renderMailList();
    updateTopbar();
  } catch (err) {
    els.mailListContainer.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    showToast(err.message, 3500);
  } finally {
    setLoading(false);
  }
}

function renderMailList() {
  const q = els.mailFilterInput.value.trim().toLowerCase();
  const list = state.mails.filter((m) => {
    if (!q) return true;
    return (
      (m.titleRaw || '').toLowerCase().includes(q) ||
      (m.sender || '').toLowerCase().includes(q)
    );
  });

  if (list.length === 0) {
    els.mailListContainer.innerHTML =
      '<div class="empty-state">信箱裡沒有符合的信件（可點右上「✎寫信」寄出站內信）</div>';
    return;
  }

  els.mailListContainer.innerHTML = list
    .map((m) => {
      const origIdx = state.mails.indexOf(m);
      return `
        <div class="article-item ${m.unread ? 'mail-item-unread' : ''}" data-mail-idx="${origIdx}">
          <div class="push-badge ${m.unread ? 'level-warm' : ''}">${m.unread ? '新' : '✉'}</div>
          <div class="article-main">
            <div class="article-title">
              ${m.prefix ? `<span class="article-prefix">${escapeHtml(m.prefix)}</span>` : ''}${escapeHtml(m.title)}
            </div>
            <div class="article-meta">
              <span>${escapeHtml(m.sender)}</span>
              <span>${escapeHtml(m.date)}</span>
              <span class="mono">#${m.num}</span>
            </div>
          </div>
        </div>
      `;
    })
    .join('');
}

async function loadOlderMails() {
  if (state.loading) return;
  setLoading(true);
  els.btnLoadOlderMails.disabled = true;
  els.btnLoadOlderMails.textContent = '載入中…';

  try {
    const res = await client.loadOlderMails();
    const existing = new Set(state.mails.map((m) => m.num));
    const added = (res.mails || []).filter((m) => !existing.has(m.num));
    if (added.length === 0) {
      showToast('已經是最早的信件了');
    } else {
      state.mails = [...state.mails, ...added];
      renderMailList();
      updateTopbar();
    }
  } catch (err) {
    showToast(err.message);
  } finally {
    setLoading(false);
    els.btnLoadOlderMails.disabled = false;
    els.btnLoadOlderMails.textContent = '載入更早信件';
  }
}

async function openMail(mailMeta) {
  if (!mailMeta) return;
  state.currentMailMeta = mailMeta;
  state.currentMailData = null;
  mailMeta.unread = false;

  showView('mailReader');
  els.mailReaderHeader.innerHTML = `
    <div class="reader-board-tag">站內信 #${mailMeta.num}</div>
    <h1 class="reader-title">${escapeHtml(mailMeta.titleRaw || mailMeta.title)}</h1>
    <div class="reader-info-grid">
      <span>寄件人：<strong>${escapeHtml(mailMeta.sender)}</strong></span>
      <span>日期：${escapeHtml(mailMeta.date)}</span>
    </div>
  `;
  els.mailReaderBody.innerHTML = '<div class="empty-state">正在讀取信件內容…</div>';
  els.mailReaderMeta.innerHTML = '';
  els.mailReaderStreamStatus.classList.remove('hidden');
  els.mailReaderStreamStatus.textContent = '讀取中…';
  setLoading(true);

  try {
    if (!client.loggedIn) {
      await ensureBbsConnected();
    }
    const parsed = await client.readMail(mailMeta, {
      onProgress: (partial, info) => {
        state.currentMailData = partial;
        renderMailContent(partial);
        if (info.done) els.mailReaderStreamStatus.classList.add('hidden');
        else els.mailReaderStreamStatus.textContent = `載入中 ${info.percent}%…`;
      },
    });
    state.currentMailData = parsed;
    els.mailReaderStreamStatus.classList.add('hidden');
    renderMailContent(parsed);
  } catch (err) {
    els.mailReaderStreamStatus.classList.add('hidden');
    els.mailReaderBody.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    showToast(err.message, 3400);
  } finally {
    setLoading(false);
  }
}

function renderMailContent(data) {
  if (!data) return;
  const meta = state.currentMailMeta;
  const title = data.title || meta?.title || '';
  const sender = data.author || meta?.sender || '';
  const senderId = data.authorId || (sender || '').split(/[\s(]/)[0] || meta?.sender || '';
  const time = data.time || meta?.date || '';

  els.mailReaderHeader.innerHTML = `
    <div class="reader-board-tag">站內信 #${meta?.num || ''}</div>
    <h1 class="reader-title">${escapeHtml(title)}</h1>
    <div class="reader-info-grid">
      <span>寄件人：<strong>${escapeHtml(sender)}</strong></span>
      <span>時間：${escapeHtml(time)}</span>
    </div>
    <div class="reader-head-actions">
      <button type="button" class="btn-mini-action" id="btnReplyCurrentMail" data-reply-to="${escapeHtml(senderId)}" data-reply-title="${escapeHtml(title)}">↩ 回信</button>
      <button type="button" class="btn-mini-action btn-mini-danger" id="btnDeleteCurrentMail">🗑 刪除信件</button>
    </div>
  `;

  els.mailReaderBody.innerHTML = data.bodyLines
    .map((line) => {
      const isQuote = line.text.startsWith('※ 引述') || line.text.startsWith(':');
      const htmlLine = `<div class="body-line ${isQuote ? 'quote-line' : ''}">${linkifyText(line.text)}</div>`;
      return htmlLine + renderMediaBlock(line.media);
    })
    .join('');

  els.mailReaderMeta.innerHTML = data.metaLines
    .map((m) => `<div>${linkifyText(m)}</div>`)
    .join('');
}

function openComposeMail({ to = '', title = '', body = '' } = {}) {
  if (state.webMode) {
    showToast('免帳號模式無法寄站內信，請先登入 PTT 帳號', 3200);
    return;
  }
  const replyTitle =
    title && !/^Re:/i.test(title.trim()) ? `Re: ${title.trim()}` : title.trim();
  els.mailModalTitle.textContent = to ? `寫信給 ${to}` : '撰寫站內信';
  els.mailToInput.value = to;
  els.mailTitleInput.value = to && title ? replyTitle : title;
  els.mailBodyInput.value = body;
  els.chkMailSaveCopy.checked = true;
  els.modalMail.classList.remove('hidden');
  setTimeout(() => {
    if (!to) els.mailToInput.focus();
    else if (!els.mailTitleInput.value) els.mailTitleInput.focus();
    else els.mailBodyInput.focus();
  }, 60);
}

async function handleSubmitMail(e) {
  e.preventDefault();
  const to = els.mailToInput.value.trim();
  const title = els.mailTitleInput.value.trim();
  const body = els.mailBodyInput.value;
  const saveCopy = els.chkMailSaveCopy.checked;
  if (!to || !title) return;

  els.btnSubmitMail.disabled = true;
  els.btnSubmitMail.textContent = '寄送中…';
  setLoading(true);

  try {
    if (!client.loggedIn) {
      const ok = await ensureBbsConnected();
      if (!ok) throw new Error('連線已中斷，請重新登入後再寄信');
    }
    await client.sendMail({ to, title, body, saveCopy });
    els.modalMail.classList.add('hidden');
    showToast(`站內信已成功寄給 ${to}！`, 3200);
    if (state.currentView === 'mail') {
      await openMailInbox();
    }
  } catch (err) {
    showToast(err.message || '寄信失敗，請點右上角 >_ 查看終端機', 4000);
  } finally {
    els.btnSubmitMail.disabled = false;
    els.btnSubmitMail.textContent = '寄出站內信';
    setLoading(false);
  }
}

async function handleDeleteCurrentMail() {
  const meta = state.currentMailMeta;
  if (!meta) return;
  if (!confirm(`確定要刪除這封信嗎？\n「${meta.title || meta.titleRaw}」`)) return;

  setLoading(true);
  try {
    const res = await client.deleteMail(meta.num);
    state.mails = res.mails || state.mails.filter((m) => m.num !== meta.num);
    showToast('已刪除信件');
    showView('mail', { restoreScroll: true });
    renderMailList();
    updateTopbar();
  } catch (err) {
    showToast(err.message || '刪除信件失敗');
  } finally {
    setLoading(false);
  }
}

// ---------- New Post Modal ----------
async function openPostModal() {
  if (state.webMode) {
    showToast('免帳號模式無法發文，請點上方「主選單 → 登入 PTT」', 3200);
    return;
  }
  els.postModalTitle.textContent = `發表文章至《${state.currentBoard}》`;
  els.postTitleInput.value = '';
  els.postBodyInput.value = '';
  els.postCatSelect.innerHTML = '<option value="">（載入分類中…）</option>';
  els.modalPost.classList.remove('hidden');

  try {
    setLoading(true);
    if (!client.loggedIn) {
      const ok = await ensureBbsConnected();
      if (!ok) throw new Error('連線已中斷，請重新登入後再發文');
    }
    const cats = await client.fetchBoardPostCategories(state.currentBoard);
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
    await client.postNewArticle({ boardName: state.currentBoard, categoryNum, title, body });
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
    showView(state.prevViewBeforeTerm || (isSessionActive() ? 'menu' : 'login'), {
      restoreScroll: true,
    });
    return;
  }
  if (state.currentView === 'reader') {
    if (!state.webMode && state.readerSource === 'articles') {
      setLoading(true);
      try {
        await client.leaveArticle();
      } catch {}
      setLoading(false);
    }
    if (state.readerSource === 'hotArticles') {
      if (state.hotArticles.length === 0) {
        await openHotArticles();
      } else {
        showView('hotArticles', { restoreScroll: true });
      }
    } else {
      if (state.articles.length === 0 && state.currentBoard) {
        await openBoard(state.currentBoard);
      } else {
        showView('articles', { restoreScroll: true });
      }
    }
    return;
  }
  if (state.currentView === 'mailReader') {
    setLoading(true);
    try {
      await client.leaveMail();
    } catch {}
    setLoading(false);
    showView('mail', { restoreScroll: true });
    renderMailList();
    return;
  }
  if (state.currentView === 'mail') {
    openMainMenu();
    return;
  }
  if (state.currentView === 'articles') {
    if (state.activeTopTab === 'favorites') {
      if (state.boards.length > 0 && state.boardListMode === 'favorites') {
        showView('boards', { restoreScroll: true });
      } else {
        await openFavorites();
      }
    } else if (state.activeTopTab === 'hotArticles') {
      showView('hotArticles', { restoreScroll: true });
    } else {
      openMainMenu();
    }
    return;
  }
  if (state.currentView === 'boards' && state.boardListMode === 'hot') {
    openMainMenu();
  }
}

async function handleRefresh() {
  if (state.loading) return;
  if (state.currentView === 'boards') {
    if (state.boardListMode === 'favorites') await openFavorites();
    else await openHotBoards();
  } else if (state.currentView === 'hotArticles') {
    await openHotArticles(true);
    showToast('已更新熱門文章');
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
  } else if (state.currentView === 'mail') {
    await openMailInbox();
    showToast('已更新信箱');
  } else if (state.currentView === 'reader' && state.currentArticleMeta) {
    const wasNearBottom =
      els.mainContent.scrollHeight - els.mainContent.scrollTop - els.mainContent.clientHeight < 260;
    await openArticle(state.currentArticleMeta, { source: state.readerSource });
    if (wasNearBottom) {
      scrollReaderToBottom();
    }
    showToast('已更新文章與推文');
  }
}

// ---------- Event Listeners ----------
function bindEvents() {
  client.on('term-update', () => {
    terminalView.scheduleRender();
  });

  client.on('disconnected', () => {
    // Do NOT kick user out of the article/board they are currently reading when iOS freezes background tabs!
    updateTopbar();
    if (document.visibilityState === 'visible' && state.hadLoggedInSession && !state.webMode) {
      const canAuto = localStorage.getItem(STORAGE_KEYS.AUTO_LOGIN) === '1' && loadLocalPass();
      if (canAuto) {
        ensureBbsConnected({ showSuccessToast: true });
      } else {
        showToast('PTT 連線已中斷（可繼續閱讀，互動時將提示重登）', 3200);
      }
    }
  });

  // Save exact reading state right before iOS freezes or closes the PWA, and silently reconnect on resume!
  let scrollSaveTimer = null;
  els.mainContent.addEventListener(
    'scroll',
    () => {
      clearTimeout(scrollSaveTimer);
      scrollSaveTimer = setTimeout(saveLastSessionState, 250);
    },
    { passive: true }
  );

  const handleResume = () => {
    if (document.visibilityState === 'hidden') {
      saveLastSessionState();
      return;
    }
    if (document.visibilityState !== 'visible') return;
    if (state.webMode || state.currentView === 'login') return;
    if (!client.connected || !client.loggedIn) {
      ensureBbsConnected({ showSuccessToast: true });
    }
  };
  document.addEventListener('visibilitychange', handleResume);
  window.addEventListener('pagehide', saveLastSessionState);
  window.addEventListener('pageshow', handleResume);
  window.addEventListener('online', handleResume);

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
      showView(state.prevViewBeforeTerm || (isSessionActive() ? 'menu' : 'login'));
    } else {
      showView('terminal');
    }
  });

  // Slim Top 3-Tab Navigation (我的最愛 / 熱門文章 / 主選單)
  els.topNav.addEventListener('click', async (e) => {
    const btn = e.target.closest('.top-nav-btn');
    if (!btn) return;
    const tab = btn.dataset.topTab;
    if (tab === 'favorites') {
      await openFavorites();
    } else if (tab === 'hotArticles') {
      await openHotArticles();
    } else if (tab === 'menu') {
      openMainMenu();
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

  // Board filter, clicks & long-press Action Sheet
  els.boardFilterInput.addEventListener('input', renderBoardList);
  els.boardListContainer.addEventListener('click', async (e) => {
    if (Date.now() < suppressBoardClickUntil) return;
    const item = e.target.closest('.board-item');
    if (!item) return;
    if (item.dataset.folderIdx) {
      await openFavoriteFolderByIndex(item.dataset.folderIdx, item.dataset.folderName);
      return;
    }
    if (item.dataset.board) {
      openBoard(item.dataset.board);
    }
  });

  bindLongPressHandler(els.boardListContainer, '.board-item', (item) => {
    const idx = Number(item.dataset.boardListIdx);
    const board = Number.isInteger(idx) ? state.boards[idx] : null;
    if (board) {
      openBoardActionSheet(board, state.boardListMode);
    }
  });

  els.btnCloseBoardAction.addEventListener('click', closeBoardActionSheet);
  els.modalBoardAction.addEventListener('click', (e) => {
    if (e.target === els.modalBoardAction) closeBoardActionSheet();
  });

  els.btnAddFav.addEventListener('click', async () => {
    const name = prompt('請輸入要加入我的最愛的英文看板名稱（例：Gossiping）：');
    if (!name || !name.trim()) return;
    await addBoardToFavorites(name.trim());
  });

  // Hot Articles view
  els.hotArticleFilterInput.addEventListener('input', renderHotArticles);
  els.btnReloadHotArticles.addEventListener('click', () => openHotArticles(true));
  els.hotArticleListContainer.addEventListener('click', (e) => {
    const item = e.target.closest('.article-item[data-hot-idx]');
    if (!item) return;
    const idx = Number(item.dataset.hotIdx);
    const meta = state.hotArticles[idx];
    if (meta) {
      openArticle(meta, { source: 'hotArticles' });
    }
  });

  // Main Menu actions
  els.btnMenuMail.addEventListener('click', openMailInbox);
  els.btnMenuComposeMail.addEventListener('click', () => openComposeMail());
  els.btnMenuHotBoards.addEventListener('click', openHotBoards);
  els.btnMenuFavorites.addEventListener('click', openFavorites);
  els.btnMenuHotArticles.addEventListener('click', () => openHotArticles());
  els.btnMenuTerminal.addEventListener('click', () => showView('terminal'));

  els.jumpForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const b = els.jumpBoardInput.value.trim();
    if (b) {
      els.jumpBoardInput.value = '';
      openBoard(b);
    }
  });

  els.viewMenu.addEventListener('click', (e) => {
    if (Date.now() < suppressBoardClickUntil) return;
    const chip = e.target.closest('[data-jump-board]');
    if (chip) openBoard(chip.dataset.jumpBoard);
  });

  bindLongPressHandler(els.viewMenu, '[data-jump-board]', (chip) => {
    const name = chip.dataset.jumpBoard;
    if (name) {
      openBoardActionSheet({ name, isFolder: false, title: '' }, 'chip');
    }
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
      openArticle(list[idx], { source: 'articles' });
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

  // Mail Inbox & Reader & Compose modal events
  els.mailFilterInput.addEventListener('input', renderMailList);
  els.btnComposeMail.addEventListener('click', () => openComposeMail());
  els.btnLoadOlderMails.addEventListener('click', loadOlderMails);
  els.mailListContainer.addEventListener('click', (e) => {
    const item = e.target.closest('.article-item[data-mail-idx]');
    if (!item) return;
    const idx = Number(item.dataset.mailIdx);
    if (state.mails[idx]) openMail(state.mails[idx]);
  });

  els.viewMailReader.addEventListener('click', (e) => {
    const img = e.target.closest('.inline-img');
    if (img) {
      els.lightboxImg.src = img.src;
      els.lightboxLink.href = img.dataset.full || img.src;
      els.lightbox.classList.remove('hidden');
      return;
    }
    const replyBtn = e.target.closest('#btnReplyCurrentMail');
    if (replyBtn) {
      openComposeMail({
        to: replyBtn.dataset.replyTo || '',
        title: replyBtn.dataset.replyTitle || '',
      });
      return;
    }
    if (e.target.closest('#btnDeleteCurrentMail')) {
      handleDeleteCurrentMail();
    }
  });

  els.btnCloseMailModal.addEventListener('click', () => els.modalMail.classList.add('hidden'));
  els.btnCancelMail.addEventListener('click', () => els.modalMail.classList.add('hidden'));
  els.mailForm.addEventListener('submit', handleSubmitMail);

  // Post modal
  els.btnOpenPost.addEventListener('click', openPostModal);
  els.btnClosePost.addEventListener('click', () => els.modalPost.classList.add('hidden'));
  els.btnCancelPost.addEventListener('click', () => els.modalPost.classList.add('hidden'));
  els.postForm.addEventListener('submit', handleSubmitPost);

  // Reader Footer (上頁 / 下頁 / 置底 / 轉發 / 重整)
  els.btnReaderPrevPage.addEventListener('click', () => scrollReaderPage(-1));
  els.btnReaderNextPage.addEventListener('click', () => scrollReaderPage(1));
  els.btnReaderBottom.addEventListener('click', scrollReaderToBottom);
  els.btnReaderShare.addEventListener('click', handleShareArticle);
  els.btnReaderRefresh.addEventListener('click', handleRefresh);

  // Release bottom-pin immediately whenever the user manually touches or scrolls
  els.mainContent.addEventListener('touchstart', stopBottomPin, { passive: true });
  els.mainContent.addEventListener('wheel', stopBottomPin, { passive: true });

  // Reader push filters & clicks
  els.viewReader.addEventListener('click', (e) => {
    const mailAuthorBtn = e.target.closest('[data-mail-author]');
    if (mailAuthorBtn) {
      openComposeMail({
        to: mailAuthorBtn.dataset.mailAuthor || '',
        title: mailAuthorBtn.dataset.mailSubject || '',
      });
      return;
    }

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

  // Push form (inline at bottom of article)
  els.btnPushType.addEventListener('click', cyclePushType);
  els.pushForm.addEventListener('submit', handleSubmitPush);

  // Lightbox
  els.btnCloseLightbox.addEventListener('click', () => els.lightbox.classList.add('hidden'));
  els.lightbox.addEventListener('click', (e) => {
    if (e.target === els.lightbox) els.lightbox.classList.add('hidden');
  });

  // Settings (inside Menu)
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
    state.hadLoggedInSession = false;
    clearLocalPass();
    clearLastSessionState();
    els.inputPass.value = '';
    client.disconnect();
    els.btnLogout.classList.add('hidden');
    els.settingsAccountInfo.textContent = '目前未登入';
    showView('login');
    showToast(wasWeb ? '請輸入 PTT 帳號密碼登入' : '已登出並清除本機自動登入密碼');
  });

  window.addEventListener('resize', () => terminalView.fitFontSize());

  // Full-screen left-to-right swipe-back gesture (strict horizontal check so diagonal scroll never misfires)
  bindSwipeBackGesture();

  // Global keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || state.currentView === 'terminal') {
      return;
    }
    if (e.key === 'Escape') {
      if (!els.lightbox.classList.contains('hidden')) {
        els.lightbox.classList.add('hidden');
      } else if (!els.modalBoardAction.classList.contains('hidden')) {
        closeBoardActionSheet();
      } else if (!els.modalMail.classList.contains('hidden')) {
        els.modalMail.classList.add('hidden');
      } else if (!els.modalPost.classList.contains('hidden')) {
        els.modalPost.classList.add('hidden');
      } else {
        handleBack();
      }
    } else if (e.key === 'r' && !e.metaKey && !e.ctrlKey) {
      handleRefresh();
    } else if (e.key === 'End' && state.currentView === 'reader') {
      scrollReaderToBottom();
    } else if (e.key === 'PageUp' && state.currentView === 'reader') {
      e.preventDefault();
      scrollReaderPage(-1);
    } else if ((e.key === 'PageDown' || e.key === ' ') && state.currentView === 'reader') {
      e.preventDefault();
      scrollReaderPage(1);
    } else if (e.key === '/' && state.currentView === 'articles') {
      e.preventDefault();
      els.articleSearchInput.focus();
    }
  });
}

function bindSwipeBackGesture() {
  const pill = els.swipeBackPill;
  if (!pill) return;

  let active = false;
  let locked = null; // 'horizontal' | 'vertical' | null
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let lastDx = 0;

  const resetPill = () => {
    pill.classList.remove('dragging', 'ready');
    pill.style.transform = 'translate(-110%, -50%)';
    pill.style.opacity = '0';
  };

  document.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1 || !canGoBack()) {
        active = false;
        resetPill();
        return;
      }
      // Do not hijack modal, lightbox, form controls, or horizontally scrollable terminal/ANSI blocks
      const target = e.target;
      if (
        !els.lightbox.classList.contains('hidden') ||
        !els.modalBoardAction.classList.contains('hidden') ||
        !els.modalPost.classList.contains('hidden') ||
        !els.modalMail.classList.contains('hidden') ||
        !els.modalKick.classList.contains('hidden') ||
        target?.closest?.('input, textarea, select, .terminal-screen-box, .reader-body.ansi-mode')
      ) {
        active = false;
        return;
      }
      // Ignore if page is currently pinch-zoomed in so user can pan around zoomed content freely
      if (window.visualViewport && window.visualViewport.scale > 1.05) {
        active = false;
        return;
      }

      const t = e.touches[0];
      active = true;
      locked = null;
      startX = t.clientX;
      startY = t.clientY;
      startTime = Date.now();
      lastDx = 0;
    },
    { passive: true }
  );

  document.addEventListener(
    'touchmove',
    (e) => {
      if (!active) return;
      if (e.touches.length !== 1) {
        // Multi-touch (pinch zoom) -> cancel swipe-back immediately
        active = false;
        resetPill();
        return;
      }

      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;

      if (locked === null) {
        if (Math.abs(dx) < 16 && Math.abs(dy) < 16) return;
        // Require clear left-to-right horizontal intent (dx > |dy| * 1.8)
        if (dx > 16 && dx > Math.abs(dy) * 1.8) {
          locked = 'horizontal';
          pill.classList.add('dragging');
        } else {
          locked = 'vertical';
          active = false;
          return;
        }
      }

      if (locked === 'horizontal') {
        lastDx = Math.max(0, dx);
        const clamped = Math.min(110, lastDx);
        const progress = Math.min(1, lastDx / 88);
        pill.style.opacity = String(Math.min(1, progress * 1.15));
        pill.style.transform = `translate(${Math.round(-100 + clamped * 0.95)}%, -50%)`;
        pill.classList.toggle('ready', lastDx >= 85);
      }
    },
    { passive: true }
  );

  const finishSwipe = () => {
    if (!active) return;
    const elapsed = Math.max(1, Date.now() - startTime);
    const velocity = lastDx / elapsed;
    const shouldBack = locked === 'horizontal' && (lastDx >= 85 || (lastDx >= 55 && velocity >= 0.45));

    active = false;
    locked = null;
    resetPill();

    if (shouldBack) {
      handleBack();
    }
  };

  document.addEventListener('touchend', finishSwipe, { passive: true });
  document.addEventListener('touchcancel', () => {
    active = false;
    locked = null;
    resetPill();
  }, { passive: true });
}

function restoreScrollSmoothly(targetTop) {
  if (!targetTop || targetTop <= 0) return;
  const apply = () => {
    els.mainContent.scrollTop = targetTop;
  };
  requestAnimationFrame(apply);
  setTimeout(apply, 180);
  setTimeout(apply, 550);
}

async function restorePreviousSession(snap, { hasAutoLogin, savedUser, savedPass }) {
  // Restore guest web mode session directly
  if (snap.webMode) {
    state.webMode = true;
    els.settingsAccountInfo.textContent = '免帳號試逛模式（唯讀）';
    els.btnLogout.textContent = '登入 PTT';
    els.btnLogout.classList.remove('hidden');
  } else if (hasAutoLogin) {
    // Mark session active right away so we can render the exact saved page immediately
    // while BBS reconnects silently in the background!
    state.webMode = false;
    state.hadLoggedInSession = true;
    client.username = savedUser;
    els.settingsAccountInfo.textContent = `目前登入帳號：${savedUser}（完整模式）`;
    els.btnLogout.textContent = '登出';
    els.btnLogout.classList.remove('hidden');
  } else {
    return false;
  }

  if (snap.activeTopTab) setActiveTopTab(snap.activeTopTab);

  // 1. Reader view (with Web URL -> opens instantly in 0.3s while BBS reconnects in background!)
  if (snap.view === 'reader' && snap.articleMeta && snap.articleMeta.href) {
    if (!snap.webMode && hasAutoLogin) {
      ensureBbsConnected({ showSuccessToast: false });
    }
    state.currentBoard = snap.currentBoard || snap.articleMeta.boardName || '';
    await openArticle(snap.articleMeta, { source: snap.readerSource || 'articles' });
    restoreScrollSmoothly(snap.scrollTop);
    return true;
  }

  // 2. Hot Articles view
  if (snap.view === 'hotArticles') {
    if (!snap.webMode && hasAutoLogin) {
      ensureBbsConnected({ showSuccessToast: false });
    }
    await openHotArticles();
    restoreScrollSmoothly(snap.scrollTop);
    return true;
  }

  // 3. Board Articles view (e.g. Stock / iOS)
  if (snap.view === 'articles' && snap.currentBoard) {
    if (!snap.webMode && hasAutoLogin) {
      // Load board instantly via Web PTT if BBS isn't connected yet, while reconnecting BBS in background!
      ensureBbsConnected({ showSuccessToast: false });
      state.currentBoard = snap.currentBoard;
      state.boardViaWeb = true;
      showView('articles');
      els.articleListContainer.innerHTML = `<div class="empty-state">正在恢復 ${escapeHtml(snap.currentBoard)} 看板…</div>`;
      setLoading(true);
      try {
        const webRes = await webClient.enterBoard(snap.currentBoard);
        state.currentBoard = webRes.boardName || snap.currentBoard;
        state.articles = webRes.articles;
        state.pinned = webRes.pinned;
        renderArticles();
        updateTopbar();
        restoreScrollSmoothly(snap.scrollTop);
        return true;
      } catch {
        // Fallback to full login -> board
      } finally {
        setLoading(false);
      }
    } else {
      await openBoard(snap.currentBoard);
      restoreScrollSmoothly(snap.scrollTop);
      return true;
    }
  }

  // 4. Main Menu view
  if (snap.view === 'menu') {
    if (!snap.webMode && hasAutoLogin) {
      ensureBbsConnected({ showSuccessToast: false });
    }
    openMainMenu();
    restoreScrollSmoothly(snap.scrollTop);
    return true;
  }

  // 5. Boards view (Favorites / Hot Boards)
  if (snap.view === 'boards') {
    if (snap.webMode) {
      if (snap.boardListMode === 'hot') await openHotBoards();
      else await openFavorites();
      restoreScrollSmoothly(snap.scrollTop);
      return true;
    }
    if (hasAutoLogin) {
      await handleLogin(savedUser, savedPass, { silent: true });
      restoreScrollSmoothly(snap.scrollTop);
      return true;
    }
  }

  return false;
}

// ---------- Init ----------
async function init() {
  applySettings();
  bindEvents();

  const savedUser = localStorage.getItem(STORAGE_KEYS.USER);
  const savedPass = loadLocalPass();
  const autoLoginEnabled = localStorage.getItem(STORAGE_KEYS.AUTO_LOGIN) !== '0';

  if (savedUser) {
    els.inputUser.value = savedUser;
  }
  els.chkAutoLogin.checked = autoLoginEnabled;

  showView('login');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  const hasAutoLogin = Boolean(autoLoginEnabled && savedUser && savedPass);
  if (hasAutoLogin) {
    els.inputPass.value = savedPass;
  }

  // Try restoring the exact page & scroll position the user was viewing before iOS killed/reloaded the PWA!
  const lastSnap = loadLastSessionState();
  if (lastSnap) {
    const restored = await restorePreviousSession(lastSnap, {
      hasAutoLogin,
      savedUser,
      savedPass,
    });
    if (restored) return;
  }

  // Default: auto-login cleanly into Favorites
  if (hasAutoLogin) {
    handleLogin(savedUser, savedPass, { silent: true });
  }
}

init();
