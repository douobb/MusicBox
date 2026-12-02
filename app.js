'use strict';

/**
 * Music Box：用 YouTube 官方播放器播自己建的歌單。
 * 資料存在這個瀏覽器的 localStorage，沒有帳號、沒有雲端。
 *
 * 歌單另外同步一份到電腦上的 serve.pyw，手機和電腦共用；其餘設定（播到哪、隨機、循環）各台自己記。
 *
 * 段落順序：常數 → 小工具 → 狀態 → 畫面 → 歌單操作 → 播放 → YouTube 播放器 → 找歌
 *           → 拖曳 → 備份 → 睡眠定時 → 跨裝置同步 → 螢幕常亮 → 視窗配色 → 即時背景 → 歌詞 → 版面調整
 *           → 事件綁定與啟動
 *
 * @typedef {{id: string, title: string, channel: string}} Track  id 是 YouTube 影片代碼
 * @typedef {{id: string, name: string, tracks: Track[]}} Playlist
 * @typedef {{listId: string, vid: string}} Playing  哪個歌單的哪一首
 * @typedef {{playlists: Playlist[], current: ?string, shuffle?: boolean, repeat?: boolean, keepAwake?: boolean, last?: Playing, lyrics?: boolean, lyricOffsets?: Record<string, number>}} State
 */

/* ========== 常數 ========== */

// 同一個 GitHub Pages 網域可能有多個專案，依 app.js 所在目錄區分鍵名；既有本機與舊站保持原鍵名。
const ON_GITHUB_PAGES = location.hostname.endsWith('.github.io');
const STORAGE_PREFIX = ON_GITHUB_PAGES
  ? `musicbox.pages.${encodeURIComponent(new URL('./', document.currentScript.src).pathname)}.`
  : 'musicbox.';
const STORE_KEY = `${STORAGE_PREFIX}v1`;
const API_KEY_STORE = `${STORAGE_PREFIX}ytkey`;
const SYNC_REV_STORE = `${STORAGE_PREFIX}syncrev`;
/** 這台裝置上自己排的版面（不跟別台同步，每台螢幕大小不同） */
const LAYOUT_STORE = `${STORAGE_PREFIX}layout2`;
/** 第一版的版面設定：格子的排法不同（上下疊的那欄在右邊），不沿用，讀到就清掉 */
const LAYOUT_STORE_OLD = `${STORAGE_PREFIX}layout`;
/** 這個瀏覽器的背景光擴充功能運作過（'1'）：頂列的安裝入口就不再顯示 */
const AMBIENT_SEEN_STORE = `${STORAGE_PREFIX}ambient`;
/** 外觀偏好獨立儲存，不改動歌單與播放狀態的既有結構 */
const APPEARANCE_STORE = `${STORAGE_PREFIX}appearance`;
const APPEARANCE_MODES = ['live', 'cover', 'solid'];
const DEFAULT_APPEARANCE = { background: 'live', glass: true, blur: true };

// 歌單在電腦上的共用存檔（serve.pyw 提供）
const SYNC_URL = 'api/playlists';
const SYNC_POLL_MS = 60_000;

// 停止播放多久之後才放掉「先別關螢幕」
const WAKE_RELEASE_MS = 10_000;

const VIDEO_ID = /^[\w-]{11}$/;
const VIDEO_ID_IN_URL = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/;
const PLAYLIST_ID_IN_URL = /[?&]list=([\w-]+)/;
// 貼播放清單連結時最多列出幾首（每 50 首呼叫一次 YouTube API）
const PLAYLIST_MAX = 500;
const NAME_MAX = 40;
const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
const SLEEP_TICK_MS = 15_000;

// 背景（#amb）的組成，算視窗配色時要照樣疊一次：這裡的數字要跟 style.css 的 #amb、#art 一致
const AMBIENT_BASE = '#080a18';
/** 由下往上疊的光暈：[圓心 x 比例, 圓心 y 比例, 半徑（vmax 的倍數）, 顏色 r,g,b] */
const AMBIENT_GLOWS = [
  [0.6, 1.05, 0.6, '14,154,168'],
  [0.92, 0.15, 0.5, '168,54,207'],
  [0.1, 0.05, 0.6, '56,72,214'],
];
const ART_OPACITY = 0.8;
const ART_OVERSCAN = 0.15;
/** 算配色用的小畫布相對於視窗縮小幾倍（只取平均色，不需要解析度） */
const TINT_SCALE = 8;
const TINT_DEBOUNCE_MS = 200;
// 即時背景：背景光擴充功能（ambient-extension 資料夾）從播放器的框裡傳畫面顏色出來
const LIVE_ORIGIN = 'https://www.youtube.com';
const AMBIENT_PROTOCOL_VERSION = 2;
const AMBIENT_FRAME_CAPABILITY = 'rgba-frames';
/** 一張畫面最多收幾個色塊，超過就當成不是擴充功能傳的 */
const LIVE_MAX_CELLS = 64 * 64;
/** 多久沒收到就當作斷了，退回用封面 */
const LIVE_STALE_MS = 3000;
/** 每張新畫面疊上去的比例；越小顏色變得越慢越滑順 */
const LIVE_BLEND = 0.35;
/** 視窗按鈕那一塊的顏色多久跟一次 */
const LIVE_TINT_MS = 400;
// 歌詞：LRCLIB 是社群維護的公開歌詞庫，不用金鑰
const LYRICS_API = 'https://lrclib.net/api/search';
/** 多久看一次現在唱到哪一句 */
const LYRICS_TICK_MS = 250;
/** 歌詞時間一次調幾秒 */
const LYRICS_OFFSET_STEP = 0.5;
/** 歌詞庫連不上或限流時，等多久再試一次 */
const LYRICS_RETRY_MS = 4000;
/** 歌詞時間軸的標記，像 [01:23.45] */
const LRC_STAMP = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
/** 寬視窗的四個格子，依序是左欄上、左欄下、中欄、右欄（對應 style.css 的格線區域名） */
const SLOTS = ['a', 'b', 'c', 'd'];
/** 預設排法：照 SLOTS 的順序，各格放哪個面板 */
const DEFAULT_ORDER = ['lists', 'find', 'player', 'tracks'];
/** 用鍵盤左右鍵調欄寬時一次移幾 px */
const LAYOUT_KEY_STEP = 16;

/* ========== 小工具 ========== */

const $ = (selector) => document.querySelector(selector);

function createAmbientSession() {
  const values = new Uint32Array(4);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(values);
  else for (let i = 0; i < values.length; i++) values[i] = Math.floor(Math.random() * 0xffffffff);
  return [...values].map((value) => value.toString(16)).join('-');
}

/** 建一個元素：props 直接設成屬性，children 接在裡面。文字一律走 textContent，不碰 innerHTML。 */
const el = (tag, props, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const thumb = (videoId) => `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
const emptyRow = (text) => el('li', { className: 'empty', textContent: text });
const decodeEntities = (html) => new DOMParser().parseFromString(html, 'text/html').documentElement.textContent;

/** 在右側顯示一行訊息；不給文字就是清掉 */
function say(text) {
  $('#msg').textContent = text || '';
}

/* ========== 狀態 ========== */

/** @type {State} */
let state = loadState();
/** @type {{background: string, glass: boolean, blur: boolean, restore?: object}} */
let appearancePrefs = loadAppearanceSettings();
/** @type {?Playing} 正在播的那首 */
let now = null;
/** true 代表 now 是上次關掉前留下的，播放器只先備好、不自動出聲 */
let resumed = false;
/** @type {?{listId: string, ids: string[]}} 隨機播放時這一輪的順序 */
let shuffleOrder = null;
/** 歌單內找歌的關鍵字（已轉小寫） */
let filterText = '';
/** @type {?{listId: string, vid: string, track: Track}} 正在拖的那首 */
let drag = null;
/** @type {Map<Track, HTMLButtonElement>} 目前顯示的歌曲操作鈕，對話框關閉時用來還焦點 */
const trackActionButtons = new Map();
/** @type {?{list: Playlist, track: Track, trigger: HTMLElement}} 共用歌曲操作對話框的目標 */
let trackActionSelection = null;
/** 睡眠定時的到期時間（毫秒時間戳），0 是沒開 */
let sleepAt = 0;
/** 原生 dialog 關閉時要還焦點的入口 */
const dialogReturnFocus = new WeakMap();
let settingsActiveTab = 0;
/** 由版面綁定時設定，提供「還原設定預設值」共用 */
let resetLayoutPreferences = () => {};

let player = null;
let playerReady = false;
let isPlaying = false;
let isVideoPlaying = false;
let errorStreak = 0;

/** 同步工作排成一條隊伍，前一個做完才做下一個 */
let syncQueue = Promise.resolve();
/** 這台有修改還沒送到電腦上 */
let unsynced = false;
/** 電腦上的同步功能有回應過（舊版伺服器沒有這個功能） */
let syncSeen = false;
/** @type {?Promise<?WakeLockSentinel>} 已經跟系統要的「先別關螢幕」；null 是沒在要 */
let wakeLock = null;
let wakeReleaseTimer = 0;
/** @type {?Event} 瀏覽器通知「這一頁可以安裝成 App」時給的事件，按下安裝鈕才拿來用 */
let installPrompt = null;
/** 上次算視窗配色時的條件（哪首歌、視窗多大），一樣就不重算 */
let tintKey = '';
let tintTimer = 0;
let tintRevision = 0;
let tintImage = null;
let tintImageResolve = null;
/** 上次收到即時畫面的時間（performance.now()）；0 是沒在收 */
let liveAt = 0;
let liveTintAt = 0;
/** @type {?OffscreenCanvas} 剛收到的那張畫面，還沒跟背景混在一起 */
let liveFrame = null;
/** 背景光擴充功能 v2 握手與影格世代；世代改變會丟棄在途影格 */
let ambientSession = createAmbientSession();
let ambientGeneration = 0;
let ambientRequestedMode = 'off';
let ambientProtocolReady = false;
let ambientIframe = null;
let ambientStaleTimer = 0;
let legacyAmbientDetected = false;
/**
 * @typedef {{t: number, text: string}} LyricLine t 是這一句從第幾秒開始唱
 * @typedef {{synced: boolean, lines: LyricLine[]}} Lyrics synced 是有沒有時間軸
 */
/** @type {?Lyrics} 目前顯示的歌詞；null 是沒有（查詢中、找不到或關掉了） */
let lyrics = null;
/** 歌詞是幫哪一首查的（查詢中也算）：避免重複查，也用來丟掉換歌前才回來的結果 */
let lyricsFor = '';
/** 現在亮的是第幾句；-1 是還沒唱到 */
let lyricsLine = -1;
let lyricsAbortController = null;
let lyricsRequestId = 0;
let lyricsTickTimer = 0;
let lyricsDirtyWhileHidden = false;
let hiddenLyricsNote = '';

/** @returns {State} */
function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY));
    if (saved && Array.isArray(saved.playlists)) return saved;
  } catch {
    // 存壞了就當作沒有資料
  }
  return { playlists: [], current: null };
}

/** @param {?object} saved @returns {{background: string, glass: boolean, blur: boolean, restore?: object}} */
function normalizeAppearance(saved) {
  const source = saved && typeof saved === 'object' ? saved : {};
  const normalizeSnapshot = (value) => {
    if (!value || typeof value !== 'object' || !APPEARANCE_MODES.includes(value.background)) return null;
    if (typeof value.glass !== 'boolean' || typeof value.blur !== 'boolean') return null;
    return { background: value.background, glass: value.glass, blur: value.blur };
  };
  const restore = normalizeSnapshot(source.restore);
  return {
    background: APPEARANCE_MODES.includes(source.background) ? source.background : DEFAULT_APPEARANCE.background,
    glass: typeof source.glass === 'boolean' ? source.glass : DEFAULT_APPEARANCE.glass,
    blur: typeof source.blur === 'boolean' ? source.blur : DEFAULT_APPEARANCE.blur,
    ...(restore && { restore }),
  };
}

/** @returns {{background: string, glass: boolean, blur: boolean, restore?: object}} */
function loadAppearanceSettings() {
  try {
    return normalizeAppearance(JSON.parse(localStorage.getItem(APPEARANCE_STORE)));
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

function saveAppearanceSettings() {
  localStorage.setItem(APPEARANCE_STORE, JSON.stringify(appearancePrefs));
}

function saveState() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
}

/** 歌單內容有變時用這個：存在這台，再同步到電腦上的共用存檔 */
function savePlaylists() {
  saveState();
  queueSync(true);
}

/** @returns {Playlist | undefined} */
function findList(id) {
  return state.playlists.find((p) => p.id === id);
}

/** @returns {Track | undefined} 正在播的那首的資料；歌被刪掉或還沒播就是 undefined */
function playingTrack() {
  return now ? findList(now.listId)?.tracks.find((t) => t.id === now.vid) : undefined;
}

/* ========== 畫面 ========== */

function render() {
  renderLists();
  renderTracks();
  renderNow();
}

function renderLists() {
  const current = findList(state.current);
  const rows = state.playlists.map((p) =>
    el(
      'li',
      { className: 'row' + (p === current ? ' on' : ''), ...listDropProps(p) },
      el(
        'button',
        { className: 'main', type: 'button', onclick: () => selectList(p.id) },
        el('span', { className: 't', textContent: p.name }),
        el('span', { className: 'c', textContent: p.tracks.length }),
      ),
      el('button', {
        className: 'x',
        type: 'button',
        ariaLabel: `刪除歌單 ${p.name}`,
        textContent: '✕',
        onclick: () => deleteList(p),
      }),
    ),
  );
  if (!rows.length) rows.push(emptyRow('還沒有歌單，上面輸入名稱建一個。'));
  $('#lists').replaceChildren(...rows);
}

function renderTracks() {
  trackActionButtons.clear();
  const current = findList(state.current);
  const all = current ? current.tracks : [];
  const shown = filterText ? all.filter(matchesFilter) : all;

  const rows = shown.map((t) => trackRow(current, t));
  if (!current) rows.push(emptyRow('先選一個歌單。'));
  else if (!all.length) rows.push(emptyRow('這個歌單還是空的，從右邊找歌加進來。'));
  else if (!shown.length) rows.push(emptyRow('這個歌單裡沒有符合的歌。'));
  $('#tracks').replaceChildren(...rows);

  $('#listName').textContent = current ? current.name : '歌曲';
  $('#listMeta').textContent = !current ? '' : filterText ? `${shown.length} / ${all.length} 首` : `${all.length} 首`;
  $('#renameBtn').hidden = !current;
  $('#filter').disabled = !all.length;
  $('#playAll').disabled = !all.length;
  $('#playLabel').textContent = state.shuffle ? '隨機播放' : '播放';
  if ($('#trackActionsDlg')?.open) syncTrackActionsDialog();
}

/** @param {Track | undefined} track */
function syncBackgroundLayers(track = playingTrack()) {
  const mode = appearancePrefs.background;
  const showLive = mode === 'live' && Boolean(liveAt);
  $('#amb').dataset.mode = mode;
  $('#art').style.opacity = track && mode !== 'solid' && !showLive ? String(ART_OPACITY) : '0';
  $('#live').style.opacity = showLive ? String(ART_OPACITY) : '0';
}

function renderNow() {
  const track = playingTrack();
  $('#nowT').textContent = track ? track.title : '還沒播放';
  $('#nowC').textContent = track?.channel ?? '';
  document.title = track ? `${track.title} · Music Box` : 'Music Box';
  $('#art').style.backgroundImage = track && appearancePrefs.background !== 'solid' ? `url("${thumb(track.id)}")` : 'none';
  // 即時模式尚未連上或剛失聯時退回封面，純色模式則不顯示封面或畫面。
  syncBackgroundLayers(track);
  $('#shuffleBtn').ariaPressed = String(Boolean(state.shuffle));
  $('#repeatBtn').ariaPressed = String(Boolean(state.repeat));
  $('#awake').checked = keepAwake();
  $('#lyricsOn').checked = lyricsOn();
  syncWindowTint();
  syncLyrics();
}

/** 播放鍵的圖示跟著播放狀態換 */
function renderPlayState() {
  $('#toggleBtn').toggleAttribute('data-playing', isPlaying);
  $('#toggleBtn').ariaLabel = isPlaying ? '暫停' : '播放';
}

/** @param {Playlist} list @param {Track} track */
function trackRow(list, track) {
  const playing = now?.listId === list.id && now.vid === track.id;
  const row = el(
    'li',
    {
      className: 'row' + (playing ? ' on' : ''),
      draggable: true,
      title: '拖曳可調整順序；歌曲操作可排序、搬移或移除',
      ...trackDragProps(list, track),
    },
    el(
      'button',
      { className: 'main', type: 'button', onclick: () => playFrom(list.id, track.id) },
      el('img', { src: thumb(track.id), alt: '', loading: 'lazy', width: 64, height: 36, draggable: false }),
      trackText(track),
    ),
    el('button', {
      className: 'track-actions-trigger',
      type: 'button',
      ariaLabel: `歌曲操作：${track.title}`,
      ariaHasPopup: 'dialog',
      ariaControls: 'trackActionsDlg',
      title: '排序、移至其他歌單或移除',
      textContent: '⋯',
      onclick: (event) => openTrackActions(list, track, event.currentTarget),
    }),
  );
  trackActionButtons.set(track, row.lastElementChild);
  return row;
}

/** @param {Track} track 歌名加上傳者兩行字 */
function trackText(track) {
  return el(
    'div',
    { className: 'txt' },
    el('div', { className: 't', textContent: track.title }),
    el('div', { className: 't c', textContent: track.channel || '' }),
  );
}

/** @param {Track} track */
function matchesFilter(track) {
  return `${track.title} ${track.channel}`.toLowerCase().includes(filterText);
}

/** 歌曲清單自己會捲時，把正在播的那首捲進來。窄視窗是整頁在捲，硬捲會把播放器推出畫面，所以不動。 */
function revealPlaying(block = 'nearest') {
  const box = $('#tracks');
  if (box.scrollHeight > box.clientHeight) box.querySelector('.on')?.scrollIntoView({ block });
}

/* ========== 歌單操作 ========== */

function selectList(id) {
  state.current = id;
  filterText = '';
  $('#filter').value = '';
  saveState();
  render();
}

/** 歌單名稱不能重複：跨裝置同步和備份匯入都是用名稱認歌單 */
function nameTaken(name, except) {
  return state.playlists.some((p) => p.name === name && p !== except);
}

function createList(name) {
  if (nameTaken(name)) {
    say('已經有同名的歌單。');
    return;
  }
  const list = { id: crypto.randomUUID(), name, tracks: [] };
  state.playlists.push(list);
  selectList(list.id);
  queueSync(true);
}

/** @param {Playlist} list */
function deleteList(list) {
  if (!confirm(`刪除歌單「${list.name}」？裡面 ${list.tracks.length} 首歌會一起移除。`)) return;
  state.playlists = state.playlists.filter((p) => p !== list);
  if (state.current === list.id) state.current = state.playlists[0]?.id ?? null;
  savePlaylists();
  render();
}

function renameCurrentList(name) {
  const list = findList(state.current);
  if (!list || !name) return;
  if (nameTaken(name, list)) {
    say('已經有同名的歌單，名稱沒有改。');
    return;
  }
  list.name = name;
  savePlaylists();
  render();
}

/** @param {Playlist} list @param {Track} track */
function addTrack(list, track) {
  list.tracks.push(track);
  savePlaylists();
  render();
}

/** @param {Playlist} list @param {Track} track */
function removeTrack(list, track) {
  list.tracks = list.tracks.filter((t) => t !== track);
  savePlaylists();
  render();
}

/** 開啟單一歌曲操作對話框，讓觸控與鍵盤使用同一組排序、移動和移除功能。 */
function openTrackActions(list, track, trigger) {
  trackActionSelection = { list, track, trigger };
  $('#trackMoveTarget').value = '';
  syncTrackActionsDialog();
  if (!showSafeDialog($('#trackActionsDlg'), trigger)) return;
  $('#trackActionsCloseBtn').focus();
}

/** 歌單更新時同步操作狀態；保留仍有效的目的歌單選擇。 */
function syncTrackActionsDialog() {
  const selection = trackActionSelection;
  const list = selection && findList(selection.list.id) === selection.list ? selection.list : null;
  const track = list?.tracks.includes(selection.track) ? selection.track : null;
  const title = $('#trackActionsTitle');
  const detail = $('#trackActionsDetail');
  const up = $('#trackUpBtn');
  const down = $('#trackDownBtn');
  const orderNote = $('#trackOrderNote');
  const target = $('#trackMoveTarget');
  const move = $('#trackMoveBtn');
  const status = $('#trackActionStatus');

  title.textContent = track ? track.title : '歌曲已更新';
  detail.textContent = track ? `目前在「${list.name}」` : '這首歌已不在原歌單，請關閉後重新選擇。';

  const index = track ? list.tracks.indexOf(track) : -1;
  const canSort = Boolean(track && !filterText);
  up.disabled = !canSort || index <= 0;
  down.disabled = !canSort || index < 0 || index >= list.tracks.length - 1;
  orderNote.textContent = filterText
    ? '搜尋中無法判斷完整順序；先清除搜尋，再調整排列。'
    : '排序會直接套用到目前歌單。';

  const previousTarget = target.value;
  const options = [el('option', { value: '', textContent: '選擇歌單' })];
  if (track) {
    for (const playlist of state.playlists) {
      if (playlist === list) continue;
      options.push(el('option', { value: playlist.id, textContent: playlist.name }));
    }
  }
  target.replaceChildren(...options);
  if ([...target.options].some((option) => option.value === previousTarget)) target.value = previousTarget;
  target.disabled = !track || options.length === 1;
  move.disabled = target.disabled || !target.value;

  const selectedDestination = findList(target.value);
  const duplicate = Boolean(track && selectedDestination?.tracks.some((item) => item.id === track.id));
  status.textContent = !track
    ? '歌單資料已更新。'
    : !state.playlists.some((playlist) => playlist !== list)
      ? '請先建立另一個歌單，才能移動這首歌。'
      : duplicate
        ? `「${selectedDestination.name}」已經有這首歌。`
        : '';
  move.disabled ||= duplicate;
  $('#trackDeleteBtn').disabled = !track;
}

/** 對話框內以相鄰歌曲定位，維持與拖曳相同的先後順序。 */
function shiftSelectedTrack(direction) {
  const selection = trackActionSelection;
  const list = selection && findList(selection.list.id) === selection.list ? selection.list : null;
  const track = list?.tracks.includes(selection.track) ? selection.track : null;
  if (!track || filterText) return;
  const index = list.tracks.indexOf(track);
  const target = list.tracks[index + direction];
  if (!target) return;
  if (reorderTrack(list, track, target, direction > 0)) {
    const next = $('#trackUpBtn').disabled ? $('#trackDownBtn') : $('#trackUpBtn');
    if (!next.disabled) next.focus();
  }
}

/** 對話框關閉時，焦點回到原列；若歌曲已移走或刪除，回到搜尋欄。 */
function restoreTrackActionFocus() {
  const selection = trackActionSelection;
  trackActionSelection = null;
  const button = selection && trackActionButtons.get(selection.track);
  if (button?.isConnected) button.focus();
  else if (selection?.trigger?.isConnected && !selection.trigger.disabled) selection.trigger.focus();
  else if (!$('#renameBtn').hidden && !$('#renameBtn').disabled) $('#renameBtn').focus();
  else if (!$('#filter').disabled) $('#filter').focus();
  else $('#newList input').focus();
}

/** 在同一個歌單裡把一首歌搬到另一首的前面或後面 */
function reorderTrack(list, track, target, after) {
  if (!track || !target || track === target) return false;
  const from = list.tracks.indexOf(track);
  if (from < 0 || !list.tracks.includes(target)) return false;
  list.tracks.splice(from, 1);
  const targetIndex = list.tracks.indexOf(target);
  if (targetIndex < 0) return false;
  const to = targetIndex + (after ? 1 : 0);
  list.tracks.splice(to, 0, track);
  savePlaylists();
  render();
  return true;
}

/** 把一首歌從一個歌單搬到另一個歌單的最後面 */
function moveTrack(fromId, vid, toId, selectedTrack) {
  const from = findList(fromId);
  const to = findList(toId);
  const track = selectedTrack ?? from?.tracks.find((t) => t.id === vid);
  if (!track || !from?.tracks.includes(track) || track.id !== vid || !to || from === to) return false;
  if (to.tracks.some((t) => t.id === vid)) {
    say(`「${to.name}」裡已經有這首，沒有搬動。`);
    return false;
  }
  from.tracks = from.tracks.filter((t) => t !== track);
  to.tracks.push(track);
  if (now?.listId === fromId && now.vid === vid && !from.tracks.some((t) => t.id === vid)) {
    // 正在播的歌被搬走，播放進度跟著它到新歌單
    now.listId = toId;
    state.last = { ...now };
  }
  savePlaylists();
  render();
  say(`已搬到「${to.name}」。`);
  return true;
}

/* ========== 播放 ========== */

function play(listId, vid) {
  now = { listId, vid };
  resumed = false;
  state.last = { listId, vid }; // 記下來，下次開啟接著這首
  saveState();
  if (playerReady) player.loadVideoById(vid);
  render();
  revealPlaying();
}

/** 使用者自己點了某一首：隨機播放從這首重新洗牌 */
function playFrom(listId, vid) {
  shuffleOrder = null;
  play(listId, vid);
}

/** 從頭播目前這個歌單（隨機播放開著就從隨機一首開始） */
function playAll() {
  const list = findList(state.current);
  if (!list?.tracks.length) return;
  now = null;
  shuffleOrder = null;
  play(list.id, playOrder(list)[0]);
}

/**
 * 這個歌單現在該照什麼順序播。
 * @param {Playlist} list
 * @returns {string[]} 影片代碼
 */
function playOrder(list) {
  const ids = list.tracks.map((t) => t.id);
  if (!state.shuffle) return ids;

  const shuffled = new Set(shuffleOrder?.ids);
  const stale =
    shuffleOrder?.listId !== list.id || shuffled.size !== ids.length || !ids.every((id) => shuffled.has(id));
  if (stale) {
    // 還沒洗過牌，或歌單內容變了：洗一次（Fisher–Yates）
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    // 正在播的那首排第一，這一輪其他歌各播一次
    const playingAt = ids.indexOf(now?.vid);
    if (playingAt > 0) [ids[0], ids[playingAt]] = [ids[playingAt], ids[0]];
    shuffleOrder = { listId: list.id, ids };
  }
  return shuffleOrder.ids;
}

/** 往後（+1）或往前（-1）換一首 */
function step(delta) {
  const list = now && findList(now.listId);
  if (!list?.tracks.length) return;
  let ids = playOrder(list);
  let index = ids.indexOf(now.vid) + delta;
  const count = ids.length;
  if (state.shuffle && index >= count) {
    // 整輪播完重新洗牌，接著播新順序的第二首（第一首是剛播完的）
    shuffleOrder = null;
    ids = playOrder(list);
    index = 1;
  }
  // 照順序播時，最後一首之後繞回第一首
  play(list.id, ids[((index % count) + count) % count]);
}

function togglePlay() {
  if (!now) {
    playAll();
    return;
  }
  if (!playerReady) return;
  const s = player.getPlayerState();
  if (s === YT.PlayerState.PLAYING || s === YT.PlayerState.BUFFERING) player.pauseVideo();
  else player.playVideo();
}

/* ========== YouTube 播放器 ========== */

// 官方播放器的程式載完會呼叫這個函式（名稱是 YouTube 規定的）
window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player('player', {
    playerVars: { playsinline: 1, rel: 0 },
    events: { onReady: onPlayerReady, onStateChange: onPlayerStateChange, onError: onPlayerError },
  });
  repositionOpenDialogs();
};

function onPlayerReady() {
  playerReady = true;
  bindAmbientIframe();
  if (!now) return;
  if (resumed) player.cueVideoById(now.vid);
  else player.loadVideoById(now.vid);
}

function onPlayerStateChange(event) {
  isPlaying = event.data === YT.PlayerState.PLAYING || event.data === YT.PlayerState.BUFFERING;
  isVideoPlaying = event.data === YT.PlayerState.PLAYING;
  updateAmbientSampling();
  syncLyricsTicker();
  if (!isVideoPlaying && !document.hidden) tickLyrics(true);
  renderPlayState();
  updateWakeLock();
  if (event.data === YT.PlayerState.PLAYING) {
    errorStreak = 0;
    say('');
  }
  if (event.data === YT.PlayerState.ENDED) {
    if (state.repeat) {
      player.seekTo(0, true);
      player.playVideo();
    } else {
      step(1);
    }
  }
}

function onPlayerError() {
  isVideoPlaying = false;
  updateAmbientSampling();
  syncLyricsTicker();
  const count = (now && findList(now.listId)?.tracks.length) || 0;
  say('這首無法在這裡播放（上傳者不開放嵌入或已下架），跳下一首。');
  // 整個歌單都壞時停下來，不無限跳
  if (++errorStreak < count) step(1);
}

/* ========== 找歌 ========== */

/** 貼連結時用 oEmbed 抓標題，不用金鑰也不扣搜尋額度 */
async function lookupVideo(id) {
  try {
    const watchUrl = encodeURIComponent(`https://www.youtube.com/watch?v=${id}`);
    const response = await fetch(`https://www.youtube.com/oembed?format=json&url=${watchUrl}`);
    if (response.ok) {
      const info = await response.json();
      return { id, title: info.title, channel: info.author_name };
    }
  } catch {
    // 抓不到標題不影響加歌，下面用影片代碼頂著
  }
  return { id, title: id, channel: '' };
}

/**
 * 呼叫 YouTube Data API。失敗時把原因顯示出來並回傳 null。
 * @param {string} resource 例如 'search'、'playlistItems'
 * @param {Record<string, string>} params
 * @param {string} key
 */
async function youtubeApi(resource, params, key) {
  const url = new URL(`https://www.googleapis.com/youtube/v3/${resource}`);
  url.search = new URLSearchParams(params);
  // 金鑰走標頭，不放在網址裡
  const response = await fetch(url, { headers: { 'X-Goog-Api-Key': key } });
  const body = await response.json();
  if (response.ok) return body;
  const reason = body.error?.errors?.[0]?.reason;
  const known = {
    quotaExceeded: '今天的搜尋額度用完了，台灣時間下午 4 點左右重算。貼連結加歌不受影響。',
    playlistNotFound: '讀不到這份播放清單。只有公開或「不公開（有連結就能看）」的讀得到，私人的不行。',
  };
  say(known[reason] ?? `搜尋失敗：${body.error?.message || response.status}`);
  return null;
}

/**
 * 把一份播放清單裡的歌全部列出來。每 50 首呼叫一次 API，最多列 PLAYLIST_MAX 首。
 * @returns {Promise<Track[]>}
 */
async function fetchPlaylist(listId, key) {
  const tracks = [];
  let pageToken = '';
  do {
    const body = await youtubeApi(
      'playlistItems',
      { part: 'snippet', maxResults: '50', playlistId: listId, ...(pageToken && { pageToken }) },
      key,
    );
    if (!body) return [];
    for (const { snippet } of body.items) {
      // 被刪掉或設成私人的影片沒有上傳者欄位，播不了，跳過
      if (!snippet.videoOwnerChannelTitle) continue;
      tracks.push({ id: snippet.resourceId.videoId, title: snippet.title, channel: snippet.videoOwnerChannelTitle });
    }
    pageToken = body.nextPageToken ?? '';
  } while (pageToken && tracks.length < PLAYLIST_MAX);
  if (pageToken) say(`這份播放清單太長，只列出前 ${tracks.length} 首。`);
  else say(tracks.length ? `這份播放清單有 ${tracks.length} 首。` : '這份播放清單裡沒有可以播的歌。');
  return tracks;
}

/** @returns {Promise<Track[]>} */
async function searchVideos(query) {
  const id = query.match(VIDEO_ID_IN_URL)?.[1];
  const listId = query.match(PLAYLIST_ID_IN_URL)?.[1];
  const key = localStorage.getItem(API_KEY_STORE);

  // 連結裡帶播放清單就整份列出來。RD 開頭是 YouTube 自動產生的合輯，API 查不到，當成單支影片
  if (listId && !listId.startsWith('RD')) {
    if (key) {
      const tracks = await fetchPlaylist(listId, key);
      if (tracks.length || !id) return tracks;
    } else {
      say('要整份播放清單得先設定金鑰（右上角「⋯」裡的金鑰設定）。單支影片的連結不用金鑰。');
      if (!id) return [];
    }
  }
  if (id) return [await lookupVideo(id)];

  if (!key) {
    say('還沒設定金鑰，按右上角「⋯」裡的金鑰設定。貼 YouTube 連結則不用金鑰。');
    return [];
  }
  const body = await youtubeApi(
    'search',
    { part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: '12', q: query },
    key,
  );
  if (!body) return [];
  if (!body.items.length) say('找不到結果。');
  return body.items.map((item) => ({
    id: item.id.videoId,
    title: decodeEntities(item.snippet.title),
    channel: decodeEntities(item.snippet.channelTitle),
  }));
}

/** 把搜尋結果一次全加進目前的歌單，已經在歌單裡的（和結果裡重複的）不重複加 */
function addAllResults(tracks) {
  const list = findList(state.current);
  if (!list) return say('先在左邊建一個歌單。');
  const have = new Set(list.tracks.map((t) => t.id));
  const fresh = tracks.filter((t) => !have.has(t.id) && have.add(t.id));
  list.tracks.push(...fresh);
  savePlaylists();
  render();
  for (const button of document.querySelectorAll('#results button')) {
    button.disabled = true;
    if (button.className === 'add') button.textContent = '已加入';
  }
  const skipped = tracks.length - fresh.length;
  say(`加了 ${fresh.length} 首到「${list.name}」${skipped ? `，另外 ${skipped} 首本來就有` : ''}。`);
}

/**
 * @param {Track[]} tracks
 * @param {boolean} [bulk] 多一顆「全部加入」（貼播放清單連結時用）
 */
function showResults(tracks, bulk = false) {
  const rows = tracks.map((track) =>
    el(
      'li',
      { className: 'row' },
      el('img', { src: thumb(track.id), alt: '', loading: 'lazy', width: 64, height: 36 }),
      trackText(track),
      el('button', {
        className: 'add',
        type: 'button',
        textContent: '加入',
        onclick: (event) => {
          const list = findList(state.current);
          if (!list) return say('先在左邊建一個歌單。');
          if (list.tracks.some((t) => t.id === track.id)) return say('這首已經在歌單裡。');
          addTrack(list, track);
          event.target.textContent = '已加入';
          event.target.disabled = true;
          say('');
        },
      }),
    ),
  );
  if (bulk) {
    const all = el('button', {
      className: 'pri all',
      type: 'button',
      textContent: `全部加入（${tracks.length} 首）`,
      onclick: () => addAllResults(tracks),
    });
    rows.unshift(el('li', { className: 'row' }, all));
  }
  $('#results').replaceChildren(...rows);
}

/* ========== 拖曳（調整順序、搬到別的歌單） ========== */

const inLowerHalf = (event) => {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientY > box.top + box.height / 2;
};

function endDrag() {
  drag = null;
  document.body.classList.remove('dragging');
  for (const node of document.querySelectorAll('.drop-before, .drop-after, .drop-into')) {
    node.classList.remove('drop-before', 'drop-after', 'drop-into');
  }
}

/** 歌曲列：可以被拖，也可以當放下的位置 */
function trackDragProps(list, track) {
  return {
    ondragstart: (event) => {
      drag = { listId: list.id, vid: track.id, track };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', track.title);
      // 等下一拍再加：在這裡馬上改樣式，瀏覽器會取消這次拖曳
      setTimeout(() => document.body.classList.add('dragging'));
    },
    ondragend: endDrag,
    ondragover: (event) => {
      // 找歌篩選中看到的不是完整順序，這時不給排
      if (!drag || filterText) return;
      event.preventDefault();
      const after = inLowerHalf(event);
      event.currentTarget.classList.toggle('drop-before', !after);
      event.currentTarget.classList.toggle('drop-after', after);
    },
    ondragleave: (event) => event.currentTarget.classList.remove('drop-before', 'drop-after'),
    ondrop: (event) => {
      event.preventDefault();
      const dropped = drag;
      const after = inLowerHalf(event);
      endDrag();
      if (dropped?.listId === list.id && !filterText) reorderTrack(list, dropped.track, track, after);
    },
  };
}

/** 歌單列：把歌拖上來就搬進這個歌單 */
function listDropProps(list) {
  return {
    ondragover: (event) => {
      if (!drag || drag.listId === list.id) return;
      event.preventDefault();
      event.currentTarget.classList.add('drop-into');
    },
    ondragleave: (event) => event.currentTarget.classList.remove('drop-into'),
    ondrop: (event) => {
      event.preventDefault();
      const dropped = drag;
      endDrag();
      if (dropped && dropped.listId !== list.id) moveTrack(dropped.listId, dropped.vid, list.id, dropped.track);
    },
  };
}

/* ========== 備份 ========== */

/** 把所有歌單存成一個檔下載。金鑰不放進備份。 */
function exportBackup() {
  if (!state.playlists.length) {
    say('還沒有歌單可以備份。');
    return;
  }
  const backup = {
    app: 'music-box',
    version: 1,
    exported: new Date().toISOString(),
    playlists: state.playlists.map(({ name, tracks }) => ({ name, tracks })),
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 1)], { type: 'application/json' }));
  const today = new Date().toLocaleDateString('sv'); // 瑞典格式剛好是 2026-11-29
  el('a', { href: url, download: `music-box-backup-${today}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  say('備份檔已下載，在瀏覽器的下載資料夾裡。');
}

/**
 * 把一批歌單合併進 target：同名歌單補上缺的歌，沒有的歌單新建，不會刪掉 target 原有的內容。
 * 來源可能是外來資料（備份檔、別台裝置），每個欄位都檢查過才收。
 * @param {Playlist[]} target 會被直接修改
 * @param {unknown[]} sourceLists
 * @returns {{newLists: number, newTracks: number}}
 */
function mergeLists(target, sourceLists) {
  let newLists = 0;
  let newTracks = 0;
  for (const source of sourceLists) {
    const name = typeof source?.name === 'string' ? source.name.trim().slice(0, NAME_MAX) : '';
    if (!name || !Array.isArray(source.tracks)) continue;

    let list = target.find((p) => p.name === name);
    if (!list) {
      // 來源帶著代碼就沿用（跨裝置時同一個歌單要是同一個代碼），沒有或撞號才發新的
      const idFree = typeof source.id === 'string' && source.id && !target.some((p) => p.id === source.id);
      list = { id: idFree ? source.id : crypto.randomUUID(), name, tracks: [] };
      target.push(list);
      newLists++;
    }
    const have = new Set(list.tracks.map((t) => t.id));
    for (const track of source.tracks) {
      if (typeof track?.id !== 'string' || !VIDEO_ID.test(track.id) || have.has(track.id)) continue;
      have.add(track.id);
      list.tracks.push({
        id: track.id,
        title: typeof track.title === 'string' ? track.title.slice(0, 300) : track.id,
        channel: typeof track.channel === 'string' ? track.channel.slice(0, 200) : '',
      });
      newTracks++;
    }
  }
  return { newLists, newTracks };
}

/**
 * 讀進備份檔，合併到現有歌單。也收匯入工具產生的格式（最外層直接是陣列）。
 * @param {File} file
 */
async function importBackup(file) {
  if (file.size > IMPORT_MAX_BYTES) {
    say('這個檔案太大，不像歌單備份。');
    return;
  }
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    say('讀不出這個檔案的內容，它不是歌單備份。');
    return;
  }
  const lists = Array.isArray(data) ? data : data?.playlists;
  if (!Array.isArray(lists)) {
    say('這個檔案不是歌單備份。');
    return;
  }

  const { newLists, newTracks } = mergeLists(state.playlists, lists);
  state.current ??= state.playlists[0]?.id ?? null;
  savePlaylists();
  render();
  say(`匯入完成：新建 ${newLists} 個歌單、加入 ${newTracks} 首歌。`);
}

/* ========== 睡眠定時 ========== */

/** 設定睡眠時間並同步彈窗選項、狀態說明與頂列剩餘時間。 */
function updateSleep(minutes) {
  if (Number.isFinite(minutes)) {
    sleepAt = minutes ? Date.now() + minutes * 60_000 : 0;
    $('#sleep').value = String(minutes);
  }
  if (!sleepAt) $('#sleep').value = '0';
  const remaining = Math.max(0, Math.ceil((sleepAt - Date.now()) / 60_000));
  $('#sleepInfo').textContent = remaining ? `${remaining} 分鐘後停止` : '';
  $('#sleepStatus').textContent = remaining ? `${remaining} 分鐘後停止播放` : '目前沒有睡眠定時。';
}

/** 每隔一小段時間檢查一次：時間到就暫停，沒到就更新剩餘時間。 */
function tickSleep() {
  if (sleepAt && Date.now() >= sleepAt) {
    updateSleep(0);
    if (playerReady) player.pauseVideo();
    say('睡眠定時到了，已暫停播放。');
    return;
  }
  updateSleep();
}

/* ========== 跨裝置同步 ========== */
// 歌單除了存在這台的瀏覽器，另外存一份在電腦上（serve.pyw），手機和電腦才看得到同一份。
// 那份存檔有版本號：送出修改時帶著「我上次看到的版本號」，對不上代表別台裝置先改過，
// 這時不覆蓋對方，改成載入對方的版本。

/** @returns {?number} 這台裝置上次跟電腦對齊時的版本號；null 是從沒同步過 */
function syncRev() {
  const saved = localStorage.getItem(SYNC_REV_STORE);
  return saved === null ? null : Number(saved);
}

/** 把歌單整理成標準樣子（只留認得的欄位），用來比對兩邊是否相同，也是送給電腦的內容 */
function canonical(lists) {
  const out = [];
  mergeLists(out, lists);
  return out;
}

async function fetchShared() {
  const response = await fetch(SYNC_URL, { cache: 'no-store' });
  if (!response.ok) throw new Error(`讀不到共用歌單（${response.status}）`);
  const body = await response.json();
  syncSeen = true;
  return { rev: body.rev, playlists: canonical(body.playlists) };
}

/** @returns {Promise<boolean>} false 代表版本號對不上（別台裝置先改過），什麼都沒寫入 */
async function pushShared(baseRev) {
  const response = await fetch(SYNC_URL, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'If-Match': String(baseRev) },
    body: JSON.stringify(canonical(state.playlists)),
  });
  if (response.status === 409) return false;
  if (!response.ok) throw new Error(`共用歌單存不進去（${response.status}）`);
  const { rev } = await response.json();
  localStorage.setItem(SYNC_REV_STORE, String(rev));
  unsynced = false;
  return true;
}

/** 這台的歌單整份換成電腦上的版本 */
function adoptShared(shared) {
  state.playlists = shared.playlists;
  if (!findList(state.current)) state.current = state.playlists[0]?.id ?? null;
  localStorage.setItem(SYNC_REV_STORE, String(shared.rev));
  unsynced = false;
  saveState();
  render();
}

/** @param {boolean} afterEdit 這次同步是不是因為使用者剛改了歌單 */
async function syncNow(afterEdit) {
  try {
    const rev = syncRev();
    if (afterEdit && rev !== null && (await pushShared(rev))) return;

    const shared = await fetchShared();
    const sharedJson = JSON.stringify(shared.playlists);
    if (rev === null || shared.rev < rev) {
      // 這台第一次同步，或電腦上的版本號比這台記得的還小（版本號只會增加，變小代表存檔被刪掉或重置過）：
      // 兩邊合併再送回去，誰的歌都不丟
      const mine = state.playlists;
      state.playlists = shared.playlists;
      mergeLists(state.playlists, mine);
      if (!findList(state.current)) state.current = state.playlists[0]?.id ?? null;
      saveState();
      render();
      if (JSON.stringify(state.playlists) === sharedJson) localStorage.setItem(SYNC_REV_STORE, String(shared.rev));
      else await pushShared(shared.rev);
      // 合併只會補歌不會刪歌，所以剛才如果是刪除或搬動，可能被合併回原樣
      if (afterEdit && rev !== null)
        say('電腦上的歌單存檔被重置過，已和這台的合併。剛才的修改如果沒生效，請再做一次。');
    } else if (shared.rev !== rev) {
      // 別台裝置改過：以電腦上的為準
      const lostEdit = afterEdit || unsynced;
      adoptShared(shared);
      if (lostEdit) say('另一台裝置剛改過歌單，已換成最新版。這台剛才的修改沒有存進去，請再做一次。');
    } else if (JSON.stringify(canonical(state.playlists)) !== sharedJson) {
      // 版本號一樣但內容不同：這台有還沒送出去的修改，補送
      await pushShared(rev);
    }
  } catch {
    if (!afterEdit) return;
    unsynced = true;
    // 伺服器從來沒回應過同步（例如還是舊版）就不吵使用者
    if (syncSeen) say('歌單暫時沒同步到電腦，連上後會自動補送。');
  }
}

/** 排隊同步，一次只跑一個，版本號才不會互相踩到 */
function queueSync(afterEdit = false) {
  if (ON_GITHUB_PAGES) return syncQueue;
  syncQueue = syncQueue.then(() => syncNow(afterEdit));
  return syncQueue;
}

/* ========== 螢幕常亮 ========== */
// 手機螢幕一關，瀏覽器就會把 YouTube 播放器停下來，所以播放中請系統先別關螢幕。
// 瀏覽器只在加密連線（https）或 localhost 才提供這個功能。

const canKeepAwake = 'wakeLock' in navigator;

/** 這台裝置播放時要不要保持螢幕亮著：沒設定過的話，觸控裝置預設開、電腦預設關 */
function keepAwake() {
  return state.keepAwake ?? matchMedia('(pointer: coarse)').matches;
}

function updateWakeLock() {
  if (!canKeepAwake) return;
  clearTimeout(wakeReleaseTimer);
  const allowed = keepAwake() && !document.hidden;
  if (allowed && isPlaying) {
    if (!wakeLock) requestWakeLock();
  } else if (wakeLock) {
    // 換歌的空檔播放器會短暫回報「沒在播」。這時就放掉的話，手機可能馬上關螢幕、音樂跟著停，
    // 所以等一下，確定真的停了才放。選項被關掉或頁面被切走則立刻放。
    wakeReleaseTimer = setTimeout(releaseWakeLock, allowed ? WAKE_RELEASE_MS : 0);
  }
}

function requestWakeLock() {
  const request = navigator.wakeLock.request('screen').then(
    (lock) => {
      // 切到別的分頁或 app 時系統會自己收回；記下來，回到這頁才會重新要
      lock.addEventListener('release', () => {
        if (wakeLock === request) wakeLock = null;
      });
      return lock;
    },
    () => {
      // 省電模式等情況系統會拒絕，照常播放
      if (wakeLock === request) wakeLock = null;
      return null;
    },
  );
  wakeLock = request;
}

function releaseWakeLock() {
  if (!wakeLock || (isPlaying && keepAwake() && !document.hidden)) return;
  const request = wakeLock;
  wakeLock = null;
  request.then((lock) => lock?.release());
}

function applyAppearanceSettings() {
  const root = document.documentElement;
  root.dataset.glass = appearancePrefs.glass ? 'on' : 'off';
  root.dataset.backgroundBlur = appearancePrefs.blur ? 'on' : 'off';
  $('#backgroundMode').value = appearancePrefs.background;
  $('#glassEffect').checked = appearancePrefs.glass;
  $('#backgroundBlur').checked = appearancePrefs.blur;
  const lowResourceActive = Boolean(appearancePrefs.restore);
  $('#lowResourceBtn').ariaPressed = String(lowResourceActive);
  $('#lowResourceBtn').textContent = lowResourceActive ? '還原低資源前設定' : '套用低資源設定';
  syncBackgroundLayers();
}

/** @param {string} previousMode */
function finishAppearanceChange(previousMode) {
  if (previousMode !== appearancePrefs.background) {
    updateAmbientSampling(true);
    queueWindowTint();
  } else {
    syncBackgroundLayers();
    queueWindowTint();
  }
}

function updateAppearance(partial) {
  const previousMode = appearancePrefs.background;
  appearancePrefs = { ...appearancePrefs, ...partial };
  delete appearancePrefs.restore;
  saveAppearanceSettings();
  applyAppearanceSettings();
  finishAppearanceChange(previousMode);
}

function resetAppearancePreferences() {
  const previousMode = appearancePrefs.background;
  appearancePrefs = { ...DEFAULT_APPEARANCE };
  saveAppearanceSettings();
  applyAppearanceSettings();
  finishAppearanceChange(previousMode);
}

function bindAppearanceSettings() {
  applyAppearanceSettings();
  $('#backgroundMode').onchange = (event) => updateAppearance({ background: event.target.value });
  $('#glassEffect').onchange = (event) => updateAppearance({ glass: event.target.checked });
  $('#backgroundBlur').onchange = (event) => updateAppearance({ blur: event.target.checked });
  $('#lowResourceBtn').onclick = () => {
    const previousMode = appearancePrefs.background;
    if (appearancePrefs.restore) {
      appearancePrefs = { ...appearancePrefs.restore };
    } else {
      const restore = {
        background: appearancePrefs.background,
        glass: appearancePrefs.glass,
        blur: appearancePrefs.blur,
      };
      appearancePrefs = { background: 'cover', glass: false, blur: false, restore };
    }
    saveAppearanceSettings();
    applyAppearanceSettings();
    finishAppearanceChange(previousMode);
  };
}

/* ========== 視窗配色 ==========
   安裝成 App 後，右上角視窗按鈕那一塊（沒收標題列時是整條標題列）由瀏覽器照 theme-color 塗成單一顏色。
   背景會跟著封面變色，所以把背景那幾層在小畫布上照樣疊一次，取那一塊的平均色交給瀏覽器。 */

/**
 * @param {string} videoId
 * @returns {Promise<?HTMLImageElement>} 可以讀像素的封面；載不到就是 null
 */
function loadCover(videoId) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    tintImage = img;
    tintImageResolve = resolve;
    img.onload = () => {
      if (tintImage === img) {
        tintImage = null;
        tintImageResolve = null;
      }
      resolve(img);
    };
    img.onerror = () => {
      if (tintImage === img) {
        tintImage = null;
        tintImageResolve = null;
      }
      resolve(null);
    };
    img.src = thumb(videoId);
  });
}

function cancelPendingTintImage() {
  if (!tintImage) return;
  const image = tintImage;
  const resolve = tintImageResolve;
  tintImage = null;
  tintImageResolve = null;
  image.onload = null;
  image.onerror = null;
  image.removeAttribute('src');
  resolve?.(null);
}

/** @param {?HTMLCanvasElement} live 即時背景的畫布；有給就照它算，沒給照目前模式算 */
async function syncWindowTint(live = null, revision = tintRevision) {
  if (document.hidden) return;
  const mode = appearancePrefs.background;
  if (live && mode !== 'live') return;
  const overlay = navigator.windowControlsOverlay;
  const bar = overlay?.visible ? overlay.getTitlebarAreaRect() : null;
  const w = innerWidth;
  const h = innerHeight;
  // 要對色的那一塊：收了標題列就是視窗按鈕佔的右上角，否則取整條頂邊
  const left = bar ? bar.x + bar.width : 0;
  const stripH = bar?.height || 32;
  const track = playingTrack();
  if (w - left < 1) return;
  if (mode === 'solid') {
    $('meta[name="theme-color"]').content = AMBIENT_BASE;
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--tint', AMBIENT_BASE);
    rootStyle.setProperty('--wco-w', `${w - left}px`);
    rootStyle.setProperty('--wco-h', `${stripH}px`);
    return;
  }
  if (typeof OffscreenCanvas !== 'function') return;
  let cover = live;
  if (!live) {
    // 即時畫面在跑時由影格負責；背景模式、畫面大小或選項改變會讓舊計算失效。
    const key = `${revision}|${mode}|${track?.id ?? ''}|${w}x${h}|${left}|${appearancePrefs.blur}`;
    if ((mode === 'live' && liveAt) || key === tintKey) return;
    cancelPendingTintImage();
    tintKey = key;
    cover = mode !== 'solid' && track ? await loadCover(track.id) : null;
    if (
      (mode === 'live' && liveAt) ||
      mode !== appearancePrefs.background ||
      revision !== tintRevision ||
      key !== tintKey
    )
      return; // 等封面時又換歌、模式或視窗尺寸，丟掉過期配色
  }

  const k = 1 / TINT_SCALE;
  const ctx = new OffscreenCanvas(Math.ceil(w * k), Math.ceil(h * k)).getContext('2d', { willReadFrequently: true });
  if (!('filter' in ctx)) return; // 這個瀏覽器的畫布不會模糊，算出來的顏色不對，維持預設色
  ctx.fillStyle = AMBIENT_BASE;
  ctx.fillRect(0, 0, w * k, h * k);
  if (mode !== 'solid') {
    const vmax = Math.max(w, h) * k;
    for (const [cx, cy, radius, rgb] of AMBIENT_GLOWS) {
      const glow = ctx.createRadialGradient(cx * w * k, cy * h * k, 0, cx * w * k, cy * h * k, radius * vmax);
      glow.addColorStop(0, `rgb(${rgb})`);
      glow.addColorStop(0.6, `rgba(${rgb},0)`);
      glow.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w * k, h * k);
    }
  }
  if (cover) {
    // 跟 #art 一樣：比視窗大一圈、封面等比填滿置中，再套同一組濾鏡（模糊半徑跟著畫布縮小）
    const boxW = w * (1 + ART_OVERSCAN * 2);
    const boxH = h * (1 + ART_OVERSCAN * 2);
    const coverW = cover.naturalWidth ?? cover.width;
    const coverH = cover.naturalHeight ?? cover.height;
    const fit = Math.max(boxW / coverW, boxH / coverH);
    const srcW = boxW / fit;
    const srcH = boxH / fit;
    ctx.globalAlpha = ART_OPACITY;
    ctx.filter = getComputedStyle($('#art')).filter.replace(/blur\(([\d.]+)px\)/, (_, px) => `blur(${px * k}px)`);
    ctx.drawImage(
      cover,
      (coverW - srcW) / 2,
      (coverH - srcH) / 2,
      srcW,
      srcH,
      -ART_OVERSCAN * w * k,
      -ART_OVERSCAN * h * k,
      boxW * k,
      boxH * k,
    );
  }
  const x0 = Math.floor(left * k);
  const { data } = ctx.getImageData(x0, 0, Math.max(1, Math.ceil(w * k) - x0), Math.max(1, Math.round(stripH * k)));
  const sum = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c];
  const hex = sum
    .map((v) =>
      Math.round(v / (data.length / 4))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');
  $('meta[name="theme-color"]').content = `#${hex}`;
  // 樣式那邊會在視窗按鈕周圍鋪一片同色再淡出（見 style.css 的 #amb::after），需要顏色和那一塊的大小
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--tint', `#${hex}`);
  rootStyle.setProperty('--wco-w', `${w - left}px`);
  rootStyle.setProperty('--wco-h', `${stripH}px`);
}

function queueWindowTint() {
  clearTimeout(tintTimer);
  tintTimer = 0;
  tintRevision += 1;
  tintKey = '';
  cancelPendingTintImage();
  if (document.hidden) return;
  const revision = tintRevision;
  tintTimer = setTimeout(() => syncWindowTint(null, revision), TINT_DEBOUNCE_MS);
}

function suspendWindowTint() {
  clearTimeout(tintTimer);
  tintTimer = 0;
  tintRevision += 1;
  tintKey = '';
  cancelPendingTintImage();
}

/** 視窗收掉標題列、只剩右上角視窗按鈕時，在 <html> 掛 .wco：樣式靠它把頂列變成拖曳把手並讓出按鈕的位置 */
function syncOverlayMode() {
  document.documentElement.classList.toggle('wco', Boolean(navigator.windowControlsOverlay?.visible));
  queueWindowTint();
}

/* ========== 即時背景 ==========
   只有新版擴充功能完成握手、且目前選了即時 MV，才接收播放器影格。 */

function sendAmbientMessage(message) {
  const target = player?.getIframe?.().contentWindow;
  if (target) target.postMessage({ musicBoxAmbient: message }, LIVE_ORIGIN);
}

function sendAmbientMode() {
  if (!ambientProtocolReady) return;
  sendAmbientMessage({
    type: 'mode',
    version: AMBIENT_PROTOCOL_VERSION,
    session: ambientSession,
    generation: ambientGeneration,
    mode: ambientRequestedMode,
  });
}

function ambientShouldSample() {
  return appearancePrefs.background === 'live' && isVideoPlaying && !document.hidden;
}

function updateAmbientSampling(force = false) {
  const nextMode = ambientShouldSample() ? 'live' : 'off';
  if (!force && nextMode === ambientRequestedMode) return;
  ambientRequestedMode = nextMode;
  ambientGeneration += 1;
  if (nextMode === 'off') setLive(false);
  sendAmbientMode();
}

function beginAmbientFrameSession() {
  ambientSession = createAmbientSession();
  ambientGeneration += 1;
  ambientRequestedMode = 'off';
  ambientProtocolReady = false;
  setLive(false);
  sendAmbientMessage({ type: 'probe', version: AMBIENT_PROTOCOL_VERSION });
}

function onAmbientIframeLoad() {
  beginAmbientFrameSession();
}

function bindAmbientIframe() {
  const iframe = player?.getIframe?.();
  if (!iframe || iframe === ambientIframe) return;
  ambientIframe?.removeEventListener('load', onAmbientIframeLoad);
  ambientIframe = iframe;
  ambientIframe.addEventListener('load', onAmbientIframeLoad);
  beginAmbientFrameSession();
}

function showAmbientUpdatePrompt() {
  if (legacyAmbientDetected) return;
  legacyAmbientDetected = true;
  $('#ambientUpdateNote').hidden = false;
  $('#ambBtn').hidden = false;
  $('#ambBtn').textContent = '更新背景光';
  $('#ambBtn').title = '偵測到舊版背景光擴充功能，開啟新版安裝步驟';
}

function clearAmbientUpdatePrompt() {
  legacyAmbientDetected = false;
  $('#ambientUpdateNote').hidden = true;
  $('#ambBtn').textContent = '安裝背景光';
  $('#ambBtn').title = '裝一個 Chrome 擴充功能，背景就會即時跟著 MV 變色';
  $('#ambBtn').hidden = localStorage.getItem(AMBIENT_SEEN_STORE) === '1';
}

function validAmbientPixels(frame) {
  const { w, h, rgba } = frame;
  return (
    Number.isInteger(w) &&
    Number.isInteger(h) &&
    w > 0 &&
    h > 0 &&
    w * h <= LIVE_MAX_CELLS &&
    rgba instanceof ArrayBuffer &&
    rgba.byteLength === w * h * 4
  );
}

function validAmbientGeneration(message) {
  return (
    message.version === AMBIENT_PROTOCOL_VERSION &&
    message.session === ambientSession &&
    message.generation === ambientGeneration
  );
}

function scheduleLiveStaleCheck() {
  clearTimeout(ambientStaleTimer);
  ambientStaleTimer = setTimeout(() => {
    if (liveAt && performance.now() - liveAt >= LIVE_STALE_MS) setLive(false);
  }, LIVE_STALE_MS);
}

/** @param {boolean} on */
function setLive(on) {
  if (!on) {
    clearTimeout(ambientStaleTimer);
    ambientStaleTimer = 0;
    liveAt = 0;
    liveTintAt = 0;
    liveFrame = null;
    tintKey = '';
  }
  renderNow();
}

/** @param {MessageEvent} event */
function onLiveFrame(event) {
  const message = event.data?.musicBoxAmbient;
  // 只處理目前 YouTube iframe 的訊息，擴充也會驗證父頁來源。
  if (!message || event.origin !== LIVE_ORIGIN || event.source !== player?.getIframe?.().contentWindow) return;

  if (message.type === 'hello') {
    if (message.version !== AMBIENT_PROTOCOL_VERSION) {
      showAmbientUpdatePrompt();
      return;
    }
    if (message.capabilities?.[AMBIENT_FRAME_CAPABILITY] !== true || message.capabilities?.modeControl !== true) {
      ambientProtocolReady = false;
      setLive(false);
      return;
    }
    ambientProtocolReady = true;
    clearAmbientUpdatePrompt();
    updateAmbientSampling(true);
    return;
  }

  if (message.type === 'unsupported') {
    if (ambientProtocolReady && validAmbientGeneration(message)) setLive(false);
    return;
  }

  if (message.type === undefined && validAmbientPixels(message)) {
    // 舊版沒有模式控制：只提醒更新，不繪製，也不碰「曾安裝」旗標。
    showAmbientUpdatePrompt();
    return;
  }

  if (
    message.type !== 'frame' ||
    !ambientProtocolReady ||
    appearancePrefs.background !== 'live' ||
    ambientRequestedMode !== 'live' ||
    !isVideoPlaying ||
    document.hidden ||
    !validAmbientGeneration(message) ||
    !validAmbientPixels(message)
  )
    return;

  const { w, h, rgba } = message;
  const canvas = $('#live');
  const fresh = !liveAt || canvas.width !== w || canvas.height !== h;
  if (fresh) {
    canvas.width = w;
    canvas.height = h;
    liveFrame = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : document.createElement('canvas');
    liveFrame.width = w;
    liveFrame.height = h;
  }
  liveFrame.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  // 新畫面只疊上去一部分，顏色是滑過去的，不會一格一格跳
  const ctx = canvas.getContext('2d');
  ctx.globalAlpha = fresh ? 1 : LIVE_BLEND;
  ctx.drawImage(liveFrame, 0, 0);

  const started = !liveAt;
  liveAt = performance.now();
  scheduleLiveStaleCheck();
  if (started) {
    setLive(true);
    localStorage.setItem(AMBIENT_SEEN_STORE, '1');
    $('#ambBtn').hidden = true;
  }
  if (liveAt - liveTintAt > LIVE_TINT_MS) {
    liveTintAt = liveAt;
    syncWindowTint(canvas);
  }
}

/* ========== 歌詞 ==========
   用歌名和歌手名去 LRCLIB（社群維護的公開歌詞庫，不用金鑰）查歌詞；有帶時間軸的就跟著播放進度一句一句亮。
   每播一首歌會把歌名和歌手名傳給 lrclib.net；選單的「顯示歌詞」關掉就不查。 */

function lyricsOn() {
  return state.lyrics ?? true;
}

/**
 * YouTube 的標題常帶「(Official Video)」「(feat. X)」這類附註，歌詞庫的歌名沒有，查之前拿掉。
 * @param {string} title
 * @returns {string}
 */
function cleanTitle(title) {
  return (
    title
      .replace(/\s*[([（【［][^)\]）】］]*[)\]）】］]/g, '')
      // 結尾的版本註記，像「 - Dark Version」「 - 2011 Remaster」「 - Live」
      .replace(/\s+-\s+[^-]*\b(version|remaster(ed)?|edit|mix|live|acoustic|demo)\b[^-]*$/i, '')
      .trim() || title
  );
}

/**
 * 頻道名當歌手名用：拿掉「- Topic」「VEVO」，多位歌手只取第一位。
 * @param {string} channel
 * @returns {string}
 */
function cleanArtist(channel) {
  return channel
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .split(/\s*[,，、]\s*/)[0]
    .trim();
}

/**
 * @param {string} lrc 帶時間軸的歌詞，每行像「[01:23.45] 歌詞」
 * @returns {LyricLine[]}
 */
function parseLrc(lrc) {
  const lines = [];
  for (const raw of lrc.split('\n')) {
    const text = raw.replace(LRC_STAMP, '').trim();
    for (const [, min, sec] of raw.matchAll(LRC_STAMP)) lines.push({ t: Number(min) * 60 + Number(sec), text });
  }
  return lines.sort((a, b) => a.t - b.t);
}

function lyricsAbortError() {
  return new DOMException('歌詞查詢已取消', 'AbortError');
}

/** @param {AbortSignal} signal */
function waitForLyricsRetry(signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? lyricsAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, LYRICS_RETRY_MS);
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason ?? lyricsAbortError());
    };
    signal.addEventListener('abort', cancel, { once: true });
  });
}

/**
 * @param {Record<string, string>} params
 * @param {boolean} retry 連不上或被限流時要不要等一下再試一次
 * @param {AbortSignal} signal 停用歌詞或換歌時取消請求與重試等待
 * @returns {Promise<object[]>} 歌詞庫查到的幾筆
 */
async function searchLyrics(params, retry, signal) {
  let res = null;
  try {
    res = await fetch(`${LYRICS_API}?${new URLSearchParams(params)}`, { signal });
  } catch (error) {
    if (signal.aborted || error?.name === 'AbortError') throw error;
  }
  if (signal.aborted) throw signal.reason ?? lyricsAbortError();
  if (!res?.ok) {
    if (!retry) throw new Error(`lyrics ${res?.status ?? 'offline'}`);
    await waitForLyricsRetry(signal);
    return searchLyrics(params, false, signal);
  }
  const list = await res.json();
  if (signal.aborted) throw signal.reason ?? lyricsAbortError();
  return Array.isArray(list) ? list : [];
}

/**
 * 從查到的幾筆裡挑一筆：先要有時間軸的，再挑長度最接近這支影片的。
 * @param {object[]} list
 * @param {number} duration 影片長度（秒）；還不知道就給 0
 * @returns {?Lyrics}
 */
function pickLyrics(list, duration) {
  const having = (field) => list.filter((item) => typeof item?.[field] === 'string' && item[field].trim());
  const synced = having('syncedLyrics');
  const pool = synced.length ? synced : having('plainLyrics');
  if (!pool.length) return null;
  if (duration > 0) pool.sort((a, b) => Math.abs(a.duration - duration) - Math.abs(b.duration - duration));
  const [best] = pool;
  if (synced.length) return { synced: true, lines: parseLrc(best.syncedLyrics) };
  return { synced: false, lines: best.plainLyrics.split('\n').map((text) => ({ t: 0, text: text.trim() })) };
}

/**
 * @param {Track} track
 * @param {AbortSignal} signal
 * @returns {Promise<?Lyrics>} 歌詞庫沒有這首是 null；連不上歌詞庫會丟出錯誤
 */
async function findLyrics(track, signal) {
  const artist = cleanArtist(track.channel ?? '');
  let list = await searchLyrics({ track_name: cleanTitle(track.title), ...(artist && { artist_name: artist }) }, true, signal);
  // 拿掉附註後查不到，再用原本的標題整句找一次
  if (!list.length) list = await searchLyrics({ q: `${track.title} ${artist}`.trim() }, true, signal);
  return pickLyrics(list, (playerReady && player.getDuration?.()) || 0);
}

function cancelLyricsRequest() {
  lyricsRequestId += 1;
  lyricsAbortController?.abort();
  lyricsAbortController = null;
}

/** @param {Track} track */
async function loadLyrics(track) {
  cancelLyricsRequest();
  const requestId = lyricsRequestId;
  const controller = new AbortController();
  lyricsAbortController = controller;
  lyricsFor = track.id;
  lyrics = null;
  renderLyrics('歌詞查詢中…');
  try {
    const found = await findLyrics(track, controller.signal);
    if (requestId !== lyricsRequestId || controller.signal.aborted || lyricsFor !== track.id) return;
    lyrics = found;
    renderLyrics('找不到這首歌的歌詞（純音樂不會有）');
  } catch (error) {
    if (requestId !== lyricsRequestId || controller.signal.aborted || error?.name === 'AbortError') return;
    if (lyricsFor === track.id) renderLyrics('現在連不上歌詞庫');
  } finally {
    if (requestId === lyricsRequestId) {
      lyricsAbortController = null;
      syncLyricsTicker();
    }
  }
}

/** 換歌或開關歌詞時叫這個：需要就去查，不需要就收起來 */
function syncLyrics() {
  const track = playingTrack();
  if (lyricsOn() && track) {
    if (track.id !== lyricsFor) loadLyrics(track);
    syncLyricsTicker();
    return;
  }
  cancelLyricsRequest();
  lyricsFor = '';
  lyrics = null;
  renderLyrics();
  syncLyricsTicker();
}

/** @param {string} note 沒有歌詞時顯示的那句話 */
function renderLyrics(note = '') {
  if (document.hidden) {
    lyricsDirtyWhileHidden = true;
    hiddenLyricsNote = note;
    syncLyricsTicker();
    return;
  }
  lyricsDirtyWhileHidden = false;
  hiddenLyricsNote = '';
  const box = $('#lyrics');
  const bar = $('#lyricsBar');
  lyricsLine = -1;
  setLyricsAlign(false);
  box.hidden = !lyricsOn() || !playingTrack();
  bar.hidden = box.hidden || !lyrics;
  if (box.hidden) return;
  box.classList.toggle('plain', !lyrics?.synced);
  bar.classList.toggle('plain', !lyrics?.synced);
  if (lyrics) box.replaceChildren(...lyrics.lines.map((line) => el('p', { textContent: line.text || '♪' })));
  else box.replaceChildren(el('p', { className: 'note', textContent: note }));
  box.scrollTop = 0;
  renderLyricsOffset();
  tickLyrics(true);
  syncLyricsTicker();
}

/** @returns {number} 這首歌的歌詞要比影片時間快幾秒（負的是慢） */
function lyricsOffset() {
  return state.lyricOffsets?.[lyricsFor] ?? 0;
}

/** @param {number} seconds */
function setLyricsOffset(seconds) {
  const offsets = (state.lyricOffsets ??= {});
  const rounded = Math.round(seconds * 10) / 10;
  if (rounded) offsets[lyricsFor] = rounded;
  else delete offsets[lyricsFor];
  saveState();
  renderLyricsOffset();
  tickLyrics(true);
}

function renderLyricsOffset() {
  const offset = lyricsOffset();
  $('#lyricsReset').textContent = `歌詞時間 ${offset > 0 ? '+' : ''}${offset} 秒`;
}

/** @param {boolean} on 「對時」模式：下一次點歌詞是把那一句對到現在，不是跳過去 */
function setLyricsAlign(on) {
  $('#lyricsAlign').ariaPressed = String(on);
  $('#lyricsAlign').classList.toggle('pri', on);
}

function syncLyricsTicker() {
  const shouldTick = lyricsOn() && lyrics?.synced && playerReady && isVideoPlaying && !document.hidden;
  if (!shouldTick) {
    clearInterval(lyricsTickTimer);
    lyricsTickTimer = 0;
    return;
  }
  if (lyricsTickTimer) return;
  tickLyrics(true);
  lyricsTickTimer = setInterval(() => tickLyrics(), LYRICS_TICK_MS);
}

function highlightLyricLine(index) {
  if (index === lyricsLine) return;
  const box = $('#lyrics');
  box.children[lyricsLine]?.classList.remove('on');
  lyricsLine = index;
  const line = box.children[index];
  if (!line) return;
  line.classList.add('on');
  box.scrollTo({
    top: line.offsetTop - (box.clientHeight - line.clientHeight) / 2,
    behavior: document.hidden ? 'auto' : 'smooth',
  });
}

/** 定時叫：只在可見且播放中更新；暫停後的一次定位則由明確操作要求 force。 */
function tickLyrics(force = false) {
  if (!lyricsOn() || !lyrics?.synced || !playerReady || (!force && (!isVideoPlaying || document.hidden))) return;
  const at = (player.getCurrentTime?.() ?? 0) + lyricsOffset();
  let index = lyrics.lines.length - 1;
  while (index >= 0 && lyrics.lines[index].t > at) index -= 1;
  highlightLyricLine(index);
}

/** @param {MouseEvent} event 點了歌詞裡的某一句 */
function onLyricsClick(event) {
  const box = $('#lyrics');
  const line = event.target.closest('p');
  const index = [...box.children].indexOf(line);
  if (index < 0 || !lyrics?.synced || !playerReady) return;
  const { t } = lyrics.lines[index];
  if ($('#lyricsAlign').ariaPressed === 'true') {
    setLyricsAlign(false);
    setLyricsOffset(t - (player.getCurrentTime?.() ?? 0));
  } else {
    player.seekTo(Math.max(0, t - lyricsOffset()), true);
  }
  highlightLyricLine(index);
}

/* ========== 版面調整 ==========
   寬視窗時可以自己排：欄與欄中間的空隙拖了調左欄、右欄的寬度（中欄吃剩下的）；
   面板頂端的把手拖到另一個面板上，兩個交換位置。只記在這台裝置。 */

/**
 * @typedef {{lists?: number, side?: number, order?: string[]}} Layout
 * lists、side 是左欄與右欄的寬度（px），沒調過就沒有值；order 是四個格子各放哪個面板
 */

/** @returns {Layout} 這台裝置存下來的版面 */
function loadLayout() {
  localStorage.removeItem(LAYOUT_STORE_OLD);
  try {
    const saved = JSON.parse(localStorage.getItem(LAYOUT_STORE));
    if (saved && typeof saved === 'object') return saved;
  } catch {
    // 存壞了就當作沒調過
  }
  return {};
}

/**
 * @param {Layout} layout
 * @returns {string[]} 四個格子各放哪個面板；存的資料不完整就用預設排法
 */
function panelOrder(layout) {
  const order = layout.order;
  const complete =
    Array.isArray(order) && order.length === SLOTS.length && DEFAULT_ORDER.every((name) => order.includes(name));
  return complete ? order : DEFAULT_ORDER;
}

/** @param {Layout} layout */
function applyLayout(layout) {
  for (const col of ['lists', 'side']) {
    const px = Number(layout[col]);
    if (px > 0) $('main').style.setProperty(`--col-${col}`, `${Math.round(px)}px`);
    else $('main').style.removeProperty(`--col-${col}`);
  }
  const order = panelOrder(layout);
  order.forEach((name, i) => {
    $(`#${name}Panel`).dataset.slot = SLOTS[i];
  });
  // 左欄上下兩格怎麼分高度：播放器的高度跟著畫面走，其他面板吃剩下的；兩格都不是播放器就上面四成、下面六成
  const [top, bottom] = order;
  const rows =
    top === 'player'
      ? 'auto minmax(0, 1fr)'
      : bottom === 'player'
        ? 'minmax(0, 1fr) auto'
        : 'minmax(0, 2fr) minmax(0, 3fr)';
  $('main').style.setProperty('--rows', rows);
}

/**
 * 拖把手的期間讓 YouTube 的框暫時不接滑鼠（見 style.css 的 .layout-drag）：
 * 滑鼠一經過影片，移動和放開的事件會被那個框吃掉，拖到一半就卡住。
 * @param {boolean} on
 */
function setLayoutDrag(on) {
  document.body.classList.toggle('layout-drag', on);
}

/**
 * 欄與欄中間的把手：拖它調整左欄、右欄的寬度。
 * @param {Layout} layout
 * @param {() => void} save
 */
function bindSplitters(layout, save) {
  for (const handle of document.querySelectorAll('.split')) {
    const col = handle.dataset.col;
    // 量寬度要量「現在排在那一欄」的面板（面板可以換位置）
    const columnWidth = () =>
      $(`main > section[data-slot="${col === 'lists' ? 'a' : 'd'}"]`).getBoundingClientRect().width;
    // 右邊那欄的把手在它左側，往左拖是變寬
    const sign = col === 'lists' ? 1 : -1;
    const resize = (px) => {
      layout[col] = Math.max(1, px);
      applyLayout(layout);
      // 記實際排出來的寬度：拖過頭會被樣式的上下限擋住，存擋住之後的值
      layout[col] = Math.round(columnWidth());
    };
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      handle.classList.add('dragging');
      setLayoutDrag(true);
      const startX = event.clientX;
      const startWidth = columnWidth();
      const onMove = (e) => resize(startWidth + sign * (e.clientX - startX));
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener(
        'lostpointercapture',
        () => {
          handle.removeEventListener('pointermove', onMove);
          handle.classList.remove('dragging');
          setLayoutDrag(false);
          save();
        },
        { once: true },
      );
    });
    handle.addEventListener('dblclick', () => {
      delete layout[col];
      applyLayout(layout);
      save();
    });
    handle.addEventListener('keydown', (event) => {
      const dir = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!dir) return;
      event.preventDefault();
      resize(columnWidth() + sign * dir * LAYOUT_KEY_STEP);
      save();
    });
  }
}

/**
 * 面板頂端的把手：按住拖到另一個面板上放開，兩個面板交換位置。
 * @param {Layout} layout
 * @param {() => void} save
 */
function bindGrips(layout, save) {
  const nameOf = (panel) => panel.id.replace('Panel', '');
  for (const grip of document.querySelectorAll('.grip')) {
    const from = grip.closest('section');
    grip.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      grip.setPointerCapture(event.pointerId);
      from.classList.add('swap-from');
      setLayoutDrag(true);
      let target = null;
      const onMove = (e) => {
        const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('main > section');
        const next = over && over !== from ? over : null;
        if (next === target) return;
        target?.classList.remove('swap-to');
        target = next;
        target?.classList.add('swap-to');
      };
      grip.addEventListener('pointermove', onMove);
      grip.addEventListener(
        'lostpointercapture',
        () => {
          grip.removeEventListener('pointermove', onMove);
          from.classList.remove('swap-from');
          setLayoutDrag(false);
          target?.classList.remove('swap-to');
          if (!target) return;
          const order = [...panelOrder(layout)];
          const i = order.indexOf(nameOf(from));
          const j = order.indexOf(nameOf(target));
          [order[i], order[j]] = [order[j], order[i]];
          layout.order = order;
          applyLayout(layout);
          save();
        },
        { once: true },
      );
    });
  }
}

function bindLayout() {
  const layout = loadLayout();
  const save = () => localStorage.setItem(LAYOUT_STORE, JSON.stringify(layout));
  resetLayoutPreferences = () => {
    for (const key of Object.keys(layout)) delete layout[key];
    applyLayout(layout);
    save();
    repositionOpenDialogs();
  };
  applyLayout(layout);
  bindSplitters(layout, save);
  bindGrips(layout, save);
  $('#layoutResetBtn').onclick = resetLayoutPreferences;
}

/* ========== 事件綁定與啟動 ========== */

const SETTINGS_TABS = [
  ['settingsTabAppearance', 'settingsPanelAppearance'],
  ['settingsTabPlayback', 'settingsPanelPlayback'],
  ['settingsTabYoutube', 'settingsPanelYoutube'],
  ['settingsTabData', 'settingsPanelData'],
];

function visibleVideoRect() {
  if (document.hidden) return null;
  const frame = player?.getIframe?.() ?? $('#playerBox iframe');
  if (!frame?.isConnected) return null;
  for (let node = frame; node && node !== document.documentElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return null;
  }
  const rect = frame.getBoundingClientRect();
  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const right = Math.min(window.innerWidth, rect.right);
  const bottom = Math.min(window.innerHeight, rect.bottom);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

function syncBackdropVideoHole(videoRect = visibleVideoRect()) {
  const root = document.documentElement.style;
  root.setProperty('--video-hole-x', `${videoRect?.left ?? 0}px`);
  root.setProperty('--video-hole-y', `${videoRect?.top ?? 0}px`);
  root.setProperty('--video-hole-width', `${videoRect ? videoRect.right - videoRect.left : 0}px`);
  root.setProperty('--video-hole-height', `${videoRect ? videoRect.bottom - videoRect.top : 0}px`);
}

function safeDialogPlacement(dialog, videoRect = visibleVideoRect()) {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const margin = 12;
  if (!videoRect) return { x: 0, y: 0, width, height, margin };

  // 遮罩避開 YouTube 畫面，對話框放在影片周圍可容納它的最大區域。
  const regions = [
    { x: 0, y: 0, width, height: videoRect.top },
    { x: 0, y: videoRect.bottom, width, height: height - videoRect.bottom },
    { x: 0, y: 0, width: videoRect.left, height },
    { x: videoRect.right, y: 0, width: width - videoRect.right, height },
  ];
  const minimum = dialog.id === 'menu' ? [264, 250] : dialog.id === 'trackActionsDlg' ? [280, 220] : [240, 170];
  return regions
    .filter((area) => area.width >= minimum[0] + margin * 2 && area.height >= minimum[1] + margin * 2)
    .sort((a, b) => b.width * b.height - a.width * a.height)[0] ?? null;
}

function applyDialogPlacement(dialog, area) {
  const margin = area.margin ?? 12;
  const availableWidth = area.width - margin * 2;
  const availableHeight = area.height - margin * 2;
  const maxWidth = dialog.id === 'menu' ? 760 : dialog.id === 'sleepDlg' ? 360 : dialog.id === 'trackActionsDlg' ? 400 : 440;
  const width = Math.min(maxWidth, window.innerWidth * (dialog.id === 'menu' ? 0.96 : 0.92), availableWidth);
  dialog.style.width = `${width}px`;
  dialog.style.maxHeight = `${availableHeight}px`;
  dialog.style.left = `${area.x + (area.width - width) / 2}px`;
  dialog.style.top = `${area.y + margin}px`;
  if (dialog.open) {
    const dialogHeight = dialog.getBoundingClientRect().height;
    dialog.style.top = `${area.y + (area.height - dialogHeight) / 2}px`;
  }
}

function lockPageScroll() {
  const root = document.documentElement;
  if (root.classList.contains('dialog-scroll-lock')) return;
  const gap = Math.max(0, window.innerWidth - root.clientWidth);
  root.style.setProperty('--dialog-scrollbar-gap', `${gap}px`);
  root.classList.add('dialog-scroll-lock');
}

function unlockPageScroll() {
  const root = document.documentElement;
  root.classList.remove('dialog-scroll-lock');
  root.style.removeProperty('--dialog-scrollbar-gap');
}

function showSafeDialog(dialog, trigger = document.activeElement) {
  if (dialog.open) return true;
  const videoRect = visibleVideoRect();
  const area = safeDialogPlacement(dialog, videoRect);
  if (!area) {
    say('影片目前沒有足夠的安全空間可開啟視窗，請先離開全螢幕或調整視窗大小。');
    return false;
  }
  if (trigger instanceof HTMLElement) dialogReturnFocus.set(dialog, trigger);
  syncBackdropVideoHole(videoRect);
  applyDialogPlacement(dialog, area);
  lockPageScroll();
  dialog.returnValue = '';
  dialog.showModal();
  applyDialogPlacement(dialog, area);
  return true;
}

function restoreDialogFocus(dialog) {
  if (dialog.id === 'trackActionsDlg') {
    dialogReturnFocus.delete(dialog);
    return;
  }
  const target = dialogReturnFocus.get(dialog);
  dialogReturnFocus.delete(dialog);
  if (target?.isConnected && !target.hidden && !target.disabled) target.focus({ preventScroll: true });
}

function onDialogClose(dialog) {
  if (dialog.id === 'menu') $('#menuBtn').ariaExpanded = 'false';
  if (dialog.id === 'sleepDlg') {
    $('#sleepQuickBtn').ariaExpanded = 'false';
    $('#sleepSettingsBtn').ariaExpanded = 'false';
  }
  restoreDialogFocus(dialog);
  if (!document.querySelector('dialog[open]')) unlockPageScroll();
}

function repositionOpenDialogs() {
  const dialogs = [...document.querySelectorAll('dialog[open]')];
  if (!dialogs.length) return;
  const videoRect = visibleVideoRect();
  syncBackdropVideoHole(videoRect);
  for (const dialog of dialogs) {
    const area = safeDialogPlacement(dialog, videoRect);
    if (!area) {
      for (const openDialog of dialogs.reverse()) openDialog.close('unsafe');
      say('視窗尺寸改變後，影片沒有安全的設定空間。請先離開全螢幕或調整視窗大小。');
      return;
    }
    applyDialogPlacement(dialog, area);
  }
}

function bindDialogSafety() {
  for (const dialog of document.querySelectorAll('dialog')) {
    let pointerDownOutside = false;
    dialog.addEventListener('pointerdown', (event) => {
      const rect = dialog.getBoundingClientRect();
      pointerDownOutside =
        event.target === dialog &&
        (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
    });
    dialog.addEventListener('click', (event) => {
      const rect = dialog.getBoundingClientRect();
      const clickOutside =
        event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
      if (event.target === dialog && pointerDownOutside && clickOutside && dialog.open) dialog.close('outside');
      pointerDownOutside = false;
    });
    dialog.addEventListener('close', () => onDialogClose(dialog));
  }
  window.addEventListener('resize', repositionOpenDialogs);
  window.visualViewport?.addEventListener('resize', repositionOpenDialogs);
  window.visualViewport?.addEventListener('scroll', repositionOpenDialogs);
  new ResizeObserver(repositionOpenDialogs).observe($('#playerBox'));
}

function setSettingsTab(index, focus = false) {
  settingsActiveTab = (index + SETTINGS_TABS.length) % SETTINGS_TABS.length;
  SETTINGS_TABS.forEach(([tabId, panelId], i) => {
    const selected = i === settingsActiveTab;
    const tab = $(`#${tabId}`);
    tab.ariaSelected = String(selected);
    tab.tabIndex = selected ? 0 : -1;
    $(`#${panelId}`).hidden = !selected;
    if (focus && selected) tab.focus();
  });
  $('#settingsPanels').scrollTop = 0;
  if (settingsOpen()) requestAnimationFrame(repositionOpenDialogs);
}

function syncSettingsTabOrientation() {
  const horizontal = matchMedia('(max-width: 620px), (pointer: coarse) and (orientation: landscape) and (max-height: 520px)').matches;
  $('#settingsTabs').ariaOrientation = horizontal ? 'horizontal' : 'vertical';
}

function bindSettingsTabs() {
  SETTINGS_TABS.forEach(([tabId], index) => {
    const tab = $(`#${tabId}`);
    tab.onclick = () => setSettingsTab(index);
    tab.onkeydown = (event) => {
      const horizontal = $('#settingsTabs').ariaOrientation === 'horizontal';
      let next = index;
      if ((horizontal && event.key === 'ArrowRight') || (!horizontal && event.key === 'ArrowDown')) next += 1;
      else if ((horizontal && event.key === 'ArrowLeft') || (!horizontal && event.key === 'ArrowUp')) next -= 1;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = SETTINGS_TABS.length - 1;
      else return;
      event.preventDefault();
      setSettingsTab(next, true);
    };
  });
  syncSettingsTabOrientation();
  setSettingsTab(settingsActiveTab);
  window.addEventListener('resize', syncSettingsTabOrientation);
}

function settingsOpen() {
  return $('#menu').open;
}

/** @param {HTMLElement} trigger */
function openSettings(trigger) {
  if (settingsOpen() || !showSafeDialog($('#menu'), trigger)) return;
  $('#menuBtn').ariaExpanded = 'true';
  syncSettingsTabOrientation();
  setSettingsTab(settingsActiveTab);
  $(`#${SETTINGS_TABS[settingsActiveTab][0]}`).focus({ preventScroll: true });
}

function closeSettings() {
  if (settingsOpen()) $('#menu').close('close');
}

function openSleepDialog(trigger) {
  if (!showSafeDialog($('#sleepDlg'), trigger)) return;
  $('#sleepQuickBtn').ariaExpanded = 'true';
  $('#sleepSettingsBtn').ariaExpanded = 'true';
  updateSleep();
  $('#sleep').focus({ preventScroll: true });
}

function settingsHasFocus(event) {
  return Boolean(event.target.closest?.('#menu, #menuBtn, #sleepQuickBtn, #sleepDlg'));
}

function onSpaceKey(event) {
  if (event.code !== 'Space') return;
  // 設定區、打字欄或對話框內，空白鍵保留元件自己的操作。
  if (event.target.closest?.('input, select, textarea')) return;
  if (settingsHasFocus(event) || document.querySelector('dialog[open]')) return;
  // 讓按鈕保留原生 Space 操作，不要同時觸發播放器快捷鍵。
  if (event.target.closest?.('button, a, [contenteditable="true"], [role="button"]')) return;
  // 按下和放開都攔，避免播放快捷鍵同時觸發瀏覽器的空白鍵動作。
  event.preventDefault();
  if (event.type === 'keydown' && !event.repeat) togglePlay();
}

// 影片全螢幕：放大的是頁面自己的 #playerBox，不是 YouTube 的框，換歌時不會掉出全螢幕
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else
    $('#playerBox')
      .requestFullscreen()
      .catch(() => say('這裡不能把影片放到全螢幕。'));
}

function onFullscreenKey(event) {
  if (event.code !== 'KeyF' || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest?.('input, select, textarea')) return;
  if (settingsHasFocus(event) || document.querySelector('dialog[open]')) return;
  toggleFullscreen();
}

function bindEvents() {
  bindDialogSafety();
  bindSettingsTabs();

  $('#newList').onsubmit = (event) => {
    event.preventDefault();
    const name = event.target.n.value.trim();
    if (name) createList(name);
    event.target.reset();
  };

  $('#search').onsubmit = async (event) => {
    event.preventDefault();
    say('搜尋中…');
    showResults([]);
    try {
      const query = event.target.q.value.trim();
      const tracks = await searchVideos(query);
      if ($('#msg').textContent === '搜尋中…') say('');
      showResults(tracks, tracks.length > 1 && PLAYLIST_ID_IN_URL.test(query));
    } catch {
      say('連不上 YouTube，檢查網路後再試。');
    }
  };

  $('#filter').oninput = (event) => {
    filterText = event.target.value.trim().toLowerCase();
    renderTracks();
  };

  $('#trackActionsCloseBtn').onclick = () => $('#trackActionsDlg').close('cancel');
  $('#trackActionsDlg').onclose = restoreTrackActionFocus;
  $('#trackUpBtn').onclick = () => shiftSelectedTrack(-1);
  $('#trackDownBtn').onclick = () => shiftSelectedTrack(1);
  $('#trackMoveTarget').onchange = syncTrackActionsDialog;
  $('#trackMoveBtn').onclick = () => {
    const selection = trackActionSelection;
    if (!selection) return;
    if (moveTrack(selection.list.id, selection.track.id, $('#trackMoveTarget').value, selection.track)) {
      $('#trackActionsDlg').close('moved');
    }
  };
  $('#trackDeleteBtn').onclick = () => {
    const selection = trackActionSelection;
    const list = selection && findList(selection.list.id) === selection.list ? selection.list : null;
    if (!list || !list.tracks.includes(selection.track)) return;
    if (!confirm(`從「${list.name}」移除「${selection.track.title}」？`)) return;
    removeTrack(list, selection.track);
    $('#trackActionsDlg').close('deleted');
  };

  $('#playAll').onclick = playAll;
  $('#toggleBtn').onclick = togglePlay;
  $('#prevBtn').onclick = () => step(-1);
  $('#nextBtn').onclick = () => step(1);
  $('#shuffleBtn').onclick = () => {
    state.shuffle = !state.shuffle;
    shuffleOrder = null;
    saveState();
    render();
  };
  $('#repeatBtn').onclick = () => {
    state.repeat = !state.repeat;
    saveState();
    render();
  };

  // 右上角選單
  bindLayout();
  bindAppearanceSettings();
  $('#menuBtn').onclick = () => {
    if (settingsOpen()) closeSettings();
    else openSettings($('#menuBtn'));
  };
  $('#settingsCloseBtn').onclick = closeSettings;
  $('#sleepQuickBtn').onclick = () => openSleepDialog($('#sleepQuickBtn'));
  $('#sleepSettingsBtn').onclick = () => openSleepDialog($('#sleepSettingsBtn'));
  window.addEventListener('message', onLiveFrame);
  // 視窗大小變了、或收起/展開標題列時，要對色的那一塊也跟著變
  window.addEventListener('resize', queueWindowTint);
  navigator.windowControlsOverlay?.addEventListener('geometrychange', syncOverlayMode);
  syncOverlayMode();
  // 安裝成獨立 App：瀏覽器判斷可以安裝（且還沒裝）才會發這個事件，這時才把安裝鈕秀出來
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
    $('#installBtn').hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    $('#installBtn').hidden = true;
    say('已安裝成 App，之後從桌面或工作列的 Music Box 圖示開啟。');
  });
  $('#installBtn').onclick = () => {
    closeSettings();
    installPrompt?.prompt();
  };
  $('#exportBtn').onclick = () => {
    closeSettings();
    exportBackup();
  };
  $('#importBtn').onclick = () => {
    closeSettings();
    $('#importFile').click();
  };
  $('#importFile').onchange = (event) => {
    const file = event.target.files[0];
    event.target.value = ''; // 清掉才能連續選同一個檔
    if (file) importBackup(file);
  };
  $('#sleep').onchange = (event) => updateSleep(Number(event.target.value));
  $('#awake').onchange = (event) => {
    state.keepAwake = event.target.checked;
    saveState();
    updateWakeLock();
  };
  $('#lyricsOn').onchange = (event) => {
    state.lyrics = event.target.checked;
    saveState();
    syncLyrics();
  };
  $('#settingsResetBtn').onclick = () => {
    state.shuffle = false;
    state.repeat = false;
    delete state.keepAwake;
    state.lyrics = true;
    shuffleOrder = null;
    saveState();
    $('#sleep').value = '0';
    updateSleep(0);
    resetLayoutPreferences();
    resetAppearancePreferences();
    $('#shuffleBtn').ariaPressed = 'false';
    $('#repeatBtn').ariaPressed = 'false';
    $('#playLabel').textContent = '播放';
    $('#awake').checked = keepAwake();
    $('#lyricsOn').checked = true;
    setLyricsAlign(false);
    updateWakeLock();
    syncLyrics();
    $('#settingsStatus').textContent = '已還原設定預設值；歌單、播放位置、API 金鑰及逐曲歌詞對時都已保留。';
  };
  $('#lyrics').onclick = onLyricsClick;
  $('#lyricsSlower').onclick = () => setLyricsOffset(lyricsOffset() - LYRICS_OFFSET_STEP);
  $('#lyricsFaster').onclick = () => setLyricsOffset(lyricsOffset() + LYRICS_OFFSET_STEP);
  $('#lyricsReset').onclick = () => setLyricsOffset(0);
  $('#lyricsAlign').onclick = () => setLyricsAlign($('#lyricsAlign').ariaPressed !== 'true');
  $('#ambBtn').hidden = localStorage.getItem(AMBIENT_SEEN_STORE) === '1';
  $('#ambientPagesInstall').hidden = !ON_GITHUB_PAGES;
  $('#ambientLocalInstall').hidden = ON_GITHUB_PAGES;
  $('#ambBtn').onclick = () => showSafeDialog($('#ambDlg'), $('#ambBtn'));
  $('#keyBtn').onclick = () => {
    $('#keyIn').value = localStorage.getItem(API_KEY_STORE) || '';
    showSafeDialog($('#keyDlg'), $('#keyBtn'));
  };

  // 對話框：按了「儲存」才動資料
  $('#keyDlg').onclose = () => {
    if ($('#keyDlg').returnValue !== 'save') return;
    const key = $('#keyIn').value.trim();
    if (key) localStorage.setItem(API_KEY_STORE, key);
    else localStorage.removeItem(API_KEY_STORE);
    const message = key ? '金鑰已儲存。' : '金鑰已清除。';
    $('#settingsKeyStatus').textContent = message;
    say(message);
  };
  $('#renameBtn').onclick = () => {
    $('#nameIn').value = findList(state.current)?.name ?? '';
    showSafeDialog($('#nameDlg'), $('#renameBtn'));
  };
  $('#nameDlg').onclose = () => {
    if ($('#nameDlg').returnValue === 'save') renameCurrentList($('#nameIn').value.trim());
  };

  // iPhone 的瀏覽器不給網頁元素全螢幕，那裡就不顯示這顆
  $('#fsBtn').hidden = !document.fullscreenEnabled;
  $('#fsBtn').onclick = toggleFullscreen;
  document.addEventListener('keydown', onFullscreenKey);
  document.addEventListener('keydown', onSpaceKey);
  document.addEventListener('keyup', onSpaceKey);

  // 回到這一頁時：補要「別關螢幕」（離開時系統會收回），順便看別台裝置有沒有改歌單
  document.addEventListener('visibilitychange', () => {
    updateWakeLock();
    if (document.hidden) suspendWindowTint();
    else queueWindowTint();
    updateAmbientSampling();
    syncLyricsTicker();
    if (!document.hidden) {
      if (lyricsDirtyWhileHidden) renderLyrics(hiddenLyricsNote);
      else tickLyrics(true);
      queueSync();
    }
  });

  // 另一個視窗改了歌單就重新讀進來，避免兩個視窗互相蓋掉對方的修改
  window.addEventListener('storage', (event) => {
    if (event.key !== STORE_KEY) return;
    state = loadState();
    render();
  });
}

function start() {
  // 接回上次播到的那首（只先備好，等使用者按播放）
  const last = state.last;
  if (last && findList(last.listId)?.tracks.some((t) => t.id === last.vid)) {
    now = { ...last };
    resumed = true;
  }
  bindEvents();
  render();
  revealPlaying('center');
  $('#awake').disabled = !canKeepAwake;
  $('#awakeNote').hidden = canKeepAwake;
  setInterval(tickSleep, SLEEP_TICK_MS);

  queueSync();
  setInterval(() => {
    if (!document.hidden) queueSync();
  }, SYNC_POLL_MS);
}

start();
