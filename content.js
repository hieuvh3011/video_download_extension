// Runs in ISOLATED world — has chrome APIs, listens for postMessage from content_main.js.
const lessonCache = {};

window.addEventListener('message', (event) => {
  if (!event.data || !event.data.__riskpro) return;

  if (event.data.type === 'LESSON_DETAIL') {
    const { lessonId, title, duration } = event.data;
    lessonCache[lessonId] = { title, duration };
    Logger.info(`Cached title cho lesson ${lessonId}: "${title}"`);
  }

  if (event.data.type === 'VIDEO_DATA') {
    const { lessonId, playlist } = event.data;
    const cached = lessonCache[lessonId] || {};
    const title = cached.title || `video-${lessonId}`;
    const duration = cached.duration || 0;
    Logger.info(`Phát hiện playlist cho lesson ${lessonId}: "${title}"`);
    chrome.runtime.sendMessage({ type: 'ADD_PLAYLIST', url: playlist, title, duration });
  }
});
