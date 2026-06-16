const Logger = (() => {
  // chrome.runtime.getManifest is unavailable in offscreen documents — default to dev mode
  const isDev = (() => {
    try { return !('update_url' in chrome.runtime.getManifest()); } catch (_) { return true; }
  })();

  function ts() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  // Lấy vị trí từ stack trace
  function loc(err) {
    // Nếu có err thật → dùng stack của nó (điểm throw)
    const stack = err?.stack || new Error().stack || '';
    for (const line of stack.split('\n').slice(1)) {
      if (line.includes('logger.js')) continue;
      // "at funcName (chrome-extension://id/file.js:line:col)"
      let m = line.match(/^\s+at (.+?) \(chrome-extension:[^/]+\/(.+?):(\d+):\d+\)/);
      if (m) return `${m[1]} @ ${m[2]}:${m[3]}`;
      // "at chrome-extension://id/file.js:line:col"
      m = line.match(/^\s+at chrome-extension:[^/]+\/(.+?):(\d+):\d+/);
      if (m) return `${m[1]}:${m[2]}`;
    }
    return 'unknown';
  }

  function info(msg, ...args) {
    if (isDev) console.log(`[${ts()}] ℹ ${msg}`, ...args);
  }

  function warn(msg, ...args) {
    if (isDev) console.warn(`[${ts()}] ⚠ ${msg}`, ...args);
  }

  function error(msg, err, ...args) {
    if (!isDev) return;
    const where = loc(err instanceof Error ? err : undefined);
    console.error(`[${ts()}] ✖ ${msg}`, `\n  at: ${where}`, ...(err ? ['\n ', err] : []), ...args);
  }

  // Bọc async function — tự catch và log lỗi nếu có
  async function safe(label, fn) {
    try {
      return await fn();
    } catch (err) {
      error(label, err);
      throw err;
    }
  }

  // Bắt unhandledrejection toàn cục
  if (isDev) {
    const g = typeof self !== 'undefined' ? self : window;
    g.addEventListener('unhandledrejection', e => {
      const err = e.reason instanceof Error ? e.reason : new Error(String(e.reason));
      error('Unhandled Promise rejection', err);
    });
  }

  return { isDev, info, warn, error, safe };
})();
