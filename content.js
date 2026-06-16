// Content script — runs on riskpro.vn pages

const lessonCache = {}; // lessonId -> { title, duration }

const originalFetch = window.fetch;
window.fetch = async function (...args) {
  const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
  const response = await originalFetch.apply(this, args);

  if (!url) return response;

  // Intercept lesson detail to cache section_title
  const detailMatch = url.match(/\/api\/lesson\/(\d+)\/detail/);
  if (detailMatch) {
    const lessonId = detailMatch[1];
    response.clone().json().then(data => {
      if (data.section_title || data.title) {
        lessonCache[lessonId] = {
          title: data.section_title || data.title,
          duration: data.video_duration || 0,
        };
        Logger.info(`Cached title cho lesson ${lessonId}: "${lessonCache[lessonId].title}"`);
      }
    }).catch(err => Logger.error(`Lỗi parse lesson detail (id=${lessonId})`, err));
  }

  // Intercept video-data to extract playlist URL and pair with cached title
  const videoDataMatch = url.match(/\/hoc\/video-data\/(\d+)/);
  if (videoDataMatch) {
    const lessonId = videoDataMatch[1];
    response.clone().json().then(data => {
      if (data.playlist && data.playlist.includes('/api/hls/playlist')) {
        const cached = lessonCache[lessonId] || {};
        const title = cached.title || `video-${lessonId}`;
        const duration = cached.duration || 0;
        Logger.info(`Phát hiện playlist cho lesson ${lessonId}: "${title}"`);
        chrome.runtime.sendMessage({ type: 'ADD_PLAYLIST', url: data.playlist, title, duration });
      }
    }).catch(err => Logger.error(`Lỗi parse video-data (id=${lessonId})`, err));
  }

  return response;
};

// XHR fallback in case the page uses XMLHttpRequest instead of fetch
const originalXHROpen = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (method, url, ...rest) {
  if (url && url.includes('/hoc/video-data/')) {
    this.addEventListener('load', function () {
      try {
        const data = JSON.parse(this.responseText);
        const lessonId = url.match(/\/hoc\/video-data\/(\d+)/)?.[1];
        if (data.playlist && data.playlist.includes('/api/hls/playlist') && lessonId) {
          const cached = lessonCache[lessonId] || {};
          const title = cached.title || `video-${lessonId}`;
          const duration = cached.duration || 0;
          chrome.runtime.sendMessage({ type: 'ADD_PLAYLIST', url: data.playlist, title, duration });
        }
      } catch (_) {}
    });
  }
  return originalXHROpen.call(this, method, url, ...rest);
};
