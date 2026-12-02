/**
 * Music Box 背景光：只有新版 Music Box 頁面明確選擇即時 MV 並完成握手後才取樣。
 * 只讀播放器畫面，縮成 16×9 色塊傳給父頁，不連網、不儲存任何東西。
 */
(() => {
  /** 本機與正式頁面以外一律不碰；自行架設時把來源加進此清單。 */
  const HOST_PAGE = /^(http:\/\/(localhost|127\.0\.0\.1)(:\d+)?|https:\/\/music-box-two-ecru\.vercel\.app)$/;
  const PAGES_ORIGIN = 'https://douobb.github.io';
  const PROTOCOL_VERSION = 2;
  const COLS = 16;
  const ROWS = 9;
  const TICK_MS = 100;
  const PAUSED_EVERY = 10;

  const hostOrigin = location.ancestorOrigins?.[0] ?? '';
  const onPages = hostOrigin === PAGES_ORIGIN && window.parent === window.top;
  if (window.top === window || (!onPages && !HOST_PAGE.test(hostOrigin))) return;

  let requested = false;
  let timer = 0;
  let tick = 0;
  let session = '';
  let generation = -1;
  let context = null;
  let videoWaiters = null;
  let pagesRequest = 0;

  async function authorizePages() {
    try {
      return (await chrome.runtime.sendMessage({ type: 'music-box-check-pages' })) === true;
    } catch {
      return false;
    }
  }

  function post(message, transfer = []) {
    window.parent.postMessage({ musicBoxAmbient: message }, hostOrigin, transfer);
  }

  async function announceHello() {
    if (onPages && !(await authorizePages())) return;
    post({
      type: 'hello',
      version: PROTOCOL_VERSION,
      capabilities: { 'rgba-frames': true, modeControl: true },
    });
  }

  function clearVideoWaiters() {
    for (const [target, type, listener] of videoWaiters ?? []) target.removeEventListener(type, listener, true);
    videoWaiters = null;
  }

  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = 0;
  }

  function stopSampling() {
    requested = false;
    stopTimer();
    clearVideoWaiters();
  }

  function ensureContext() {
    if (context) return context;
    const surface =
      typeof OffscreenCanvas === 'function'
        ? new OffscreenCanvas(COLS, ROWS)
        : Object.assign(document.createElement('canvas'), { width: COLS, height: ROWS });
    context = surface.getContext('2d', { willReadFrequently: true });
    return context;
  }

  function sample() {
    if (!requested) return;
    const video = document.querySelector('video');
    tick += 1;
    if (!video || video.readyState < 2 || !video.videoWidth) return;
    if (video.paused && tick % PAUSED_EVERY) return;

    try {
      const ctx = ensureContext();
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.drawImage(video, 0, 0, COLS, ROWS);
      const rgba = ctx.getImageData(0, 0, COLS, ROWS).data.buffer;
      post(
        { type: 'frame', version: PROTOCOL_VERSION, session, generation, w: COLS, h: ROWS, rgba },
        [rgba],
      );
    } catch {
      post({ type: 'unsupported', version: PROTOCOL_VERSION, session, generation, reason: 'unreadable' });
      context = null;
      waitForNextVideo(video);
    }
  }

  function startTimer() {
    if (!requested || timer) return;
    timer = setInterval(sample, TICK_MS);
  }

  function startSampling() {
    requested = true;
    clearVideoWaiters();
    startTimer();
  }

  function waitForNextVideo(video) {
    stopTimer();
    clearVideoWaiters();
    let waiting = true;
    const resume = () => {
      if (!waiting) return;
      waiting = false;
      clearVideoWaiters();
      startTimer();
    };
    videoWaiters = [];
    if (video) {
      for (const type of ['emptied', 'loadeddata']) {
        video.addEventListener(type, resume, true);
        videoWaiters.push([video, type, resume]);
      }
    }
    document.addEventListener('loadeddata', resume, true);
    videoWaiters.push([document, 'loadeddata', resume]);
  }

  window.addEventListener('message', async (event) => {
    if (event.source !== window.parent || event.origin !== hostOrigin) return;
    const message = event.data?.musicBoxAmbient;
    if (message?.type === 'probe' && message.version === PROTOCOL_VERSION) {
      announceHello();
      return;
    }
    if (
      message?.type !== 'mode' ||
      message.version !== PROTOCOL_VERSION ||
      typeof message.session !== 'string' ||
      !Number.isInteger(message.generation) ||
      !['live', 'off'].includes(message.mode)
    )
      return;
    if (message.session === session && message.generation < generation) return;

    session = message.session;
    generation = message.generation;
    const request = ++pagesRequest;
    if (message.mode === 'off') {
      stopSampling();
      return;
    }
    const allowed = !onPages || (await authorizePages());
    if (request !== pagesRequest) return;
    if (allowed) startSampling();
    else stopSampling();
  });

  if (onPages) {
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (sender.id !== chrome.runtime.id || message?.type !== 'music-box-stop-pages') return;
      pagesRequest += 1;
      stopSampling();
    });
  }
  window.addEventListener('pagehide', () => {
    pagesRequest += 1;
    stopSampling();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) announceHello();
  });
  announceHello();
})();
