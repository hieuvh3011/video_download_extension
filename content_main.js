// Runs in MAIN world — can intercept page's window.fetch but has no chrome APIs.
// Communicates to the isolated-world content.js via window.postMessage.
(function () {
  const _fetch = window.fetch;
  window.fetch = async function (...args) {
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
    const response = await _fetch.apply(this, args);
    if (!url) return response;

    const detailMatch = url.match(/\/api\/lesson\/(\d+)\/detail/);
    if (detailMatch) {
      response.clone().json().then(data => {
        const title = data.section_title || data.title;
        if (title) {
          window.postMessage({
            __riskpro: true,
            type: 'LESSON_DETAIL',
            lessonId: detailMatch[1],
            title,
            duration: data.video_duration || 0,
          }, '*');
        }
      }).catch(() => {});
    }

    const videoMatch = url.match(/\/hoc\/video-data\/(\d+)/);
    if (videoMatch) {
      response.clone().json().then(data => {
        if (data.playlist && data.playlist.includes('/api/hls/playlist')) {
          window.postMessage({
            __riskpro: true,
            type: 'VIDEO_DATA',
            lessonId: videoMatch[1],
            playlist: data.playlist,
          }, '*');
        }
      }).catch(() => {});
    }

    return response;
  };
  // XHR fallback — same logic, but for XMLHttpRequest
  const _xhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.addEventListener('load', function () {
      try {
        const detailMatch = url.match(/\/api\/lesson\/(\d+)\/detail/);
        if (detailMatch) {
          const data = JSON.parse(this.responseText);
          const title = data.section_title || data.title;
          if (title) {
            window.postMessage({ __riskpro: true, type: 'LESSON_DETAIL',
              lessonId: detailMatch[1], title, duration: data.video_duration || 0 }, '*');
          }
        }
        const videoMatch = url.match(/\/hoc\/video-data\/(\d+)/);
        if (videoMatch) {
          const data = JSON.parse(this.responseText);
          if (data.playlist && data.playlist.includes('/api/hls/playlist')) {
            window.postMessage({ __riskpro: true, type: 'VIDEO_DATA',
              lessonId: videoMatch[1], playlist: data.playlist }, '*');
          }
        }
      } catch (_) {}
    });
    return _xhrOpen.call(this, method, url, ...rest);
  };
})();
