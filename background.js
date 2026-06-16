importScripts('logger.js');

// Track detected playlists per tab: [{ url, title, duration }]
const playlistMap = {};

// Restore playlistMap from session storage on service worker startup
chrome.storage.session.get('playlistMap', (result) => {
  if (result.playlistMap) Object.assign(playlistMap, result.playlistMap);
});

function savePlaylistMap() {
  chrome.storage.session.set({ playlistMap });
}

function addPlaylist(tabId, url, title, duration = 0, fromContent = false) {
  if (!playlistMap[tabId]) playlistMap[tabId] = [];
  const existing = playlistMap[tabId].find(item => item.url === url);
  if (existing) {
    // Content script has the accurate section_title; webRequest fallback only has tab.title.
    // Only overwrite when the update comes from the content script.
    if (fromContent) {
      if (title) existing.title = title;
      if (duration) existing.duration = duration;
      savePlaylistMap();
    }
    return;
  }
  playlistMap[tabId].push({ url, title, duration });
  savePlaylistMap();
  chrome.action.setBadgeText({ text: String(playlistMap[tabId].length), tabId });
  chrome.action.setBadgeBackgroundColor({ color: '#e74c3c', tabId });
}

// Fallback: catch HLS playlist via webRequest if content script misses it
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const { url, tabId } = details;
    if (tabId >= 0 && url.includes('/api/hls/playlist') && url.includes('token=')) {
      chrome.tabs.get(tabId, (tab) => {
        Logger.info(`webRequest caught playlist, tab.title="${tab?.title}"`);
        addPlaylist(tabId, url, tab?.title || `video-${tabId}`);
      });
    }
  },
  { urls: ['https://riskpro.vn/*'] },
  ['requestBody']
);

// Clear playlist state when tab reloads or closes
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    playlistMap[tabId] = [];
    savePlaylistMap();
    chrome.action.setBadgeText({ text: '', tabId });
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  delete playlistMap[tabId];
  savePlaylistMap();
});

async function ensureOffscreenDocument() {
  const existing = await chrome.offscreen.hasDocument();
  if (!existing) {
    await chrome.offscreen.createDocument({
      url: chrome.runtime.getURL('offscreen.html'),
      reasons: ['BLOBS'],
      justification: 'Download and remux HLS video segments using FFmpeg WASM',
    });
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'ADD_PLAYLIST') {
    const tabId = sender.tab?.id;
    Logger.info(`ADD_PLAYLIST from content script: title="${message.title}" tabId=${tabId}`);
    if (tabId) addPlaylist(tabId, message.url, message.title, message.duration, true);
    return;
  }

  if (message.type === 'REMOVE_PLAYLIST') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      if (!tabId || !playlistMap[tabId]) return;
      playlistMap[tabId] = playlistMap[tabId].filter(item => item.url !== message.url);
      savePlaylistMap();
      const count = playlistMap[tabId].length;
      chrome.action.setBadgeText({ text: count > 0 ? String(count) : '', tabId });
    });
    return;
  }

  if (message.type === 'GET_PLAYLISTS') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      sendResponse({ playlists: playlistMap[tabId] || [] });
    });
    return true;
  }

  if (message.type === 'START_DOWNLOAD') {
    const { url, title } = message;
    Logger.info(`START_DOWNLOAD: "${title}"`);
    chrome.storage.session.get('downloadStates', async (result) => {
      await Logger.safe('background/START_DOWNLOAD', async () => {
        const states = result.downloadStates || {};
        states[url] = { status: 'starting', done: 0, total: 0, label: 'Đang khởi động...' };
        await chrome.storage.session.set({ downloadStates: states });

        // createDocument() resolves only after offscreen scripts have loaded,
        // so the DO_DOWNLOAD message is guaranteed to arrive after the listener is registered.
        await ensureOffscreenDocument();
        await chrome.runtime.sendMessage({ target: 'offscreen', type: 'DO_DOWNLOAD', url, title });
        sendResponse({ ok: true });
      });
    });
    return true;
  }

  if (message.type === 'DOWNLOAD_PROGRESS') {
    const { url, status, done, total, label } = message;
    chrome.storage.session.get('downloadStates', (result) => {
      const states = result.downloadStates || {};
      states[url] = { ...states[url], status, done, total, label };
      chrome.storage.session.set({ downloadStates: states });
    });
    return;
  }

  if (message.type === 'TRIGGER_DOWNLOAD') {
    chrome.downloads.download({ url: message.blobUrl, filename: message.filename }, (downloadId) => {
      if (chrome.runtime.lastError || !downloadId) return;
      chrome.storage.session.get('downloadStates', (result) => {
        const states = result.downloadStates || {};
        if (states[message.url]) {
          states[message.url].downloadId = downloadId;
          chrome.storage.session.set({ downloadStates: states });
        }
      });
    });
    return;
  }

  if (message.type === 'SHOW_DOWNLOAD') {
    chrome.storage.session.get('downloadStates', (result) => {
      const downloadId = result.downloadStates?.[message.url]?.downloadId;
      if (downloadId) chrome.downloads.show(downloadId);
    });
    return;
  }

  if (message.type === 'GET_DOWNLOAD_STATES') {
    chrome.storage.session.get('downloadStates', (result) => {
      sendResponse({ states: result.downloadStates || {} });
    });
    return true;
  }
});
