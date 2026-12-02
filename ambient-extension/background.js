// Chrome 提供的分頁網址才是授權依據；iframe 傳入的網頁路徑不可信。
const PAGES_ORIGIN = 'https://douobb.github.io';
const PAGES_PATHS = new Set(['/MusicBox', '/MusicBox/', '/MusicBox/index.html']);

function allowedPagesUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === PAGES_ORIGIN && PAGES_PATHS.has(url.pathname);
  } catch {
    return false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== 'music-box-check-pages') return;
  if (!Number.isInteger(sender.tab?.id) || !(sender.frameId > 0) || !sender.url?.startsWith('https://www.youtube.com/embed/'))
    return;
  chrome.tabs.get(sender.tab.id).then((tab) => respond(allowedPagesUrl(tab.url)), () => respond(false));
  return true;
});

// pushState 可以改網址但保留影片 iframe；離開專案路徑時撤銷已開始的取樣。
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url?.startsWith(`${PAGES_ORIGIN}/`) && !allowedPagesUrl(change.url)) {
    chrome.tabs.sendMessage(tabId, { type: 'music-box-stop-pages' }).catch(() => {});
  }
});
