let pollInterval = null;
let currentPlaylists = [];

function formatDuration(seconds) {
  if (!seconds) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2500);
}

function applyState(index, state) {
  const dlBtn = document.getElementById(`dl-${index}`);
  const cpBtn = document.getElementById(`cp-${index}`);
  const progressWrap = document.getElementById(`pw-${index}`);
  const progressBar = document.getElementById(`pb-${index}`);
  const progressLabel = document.getElementById(`pl-${index}`);
  const progressPct = document.getElementById(`pp-${index}`);
  if (!dlBtn) return;

  if (!state || state.status === 'idle') {
    dlBtn.disabled = false;
    dlBtn.textContent = '⬇ Download';
    dlBtn.dataset.action = '';
    if (cpBtn) cpBtn.disabled = false;
    if (progressWrap) progressWrap.style.display = 'none';
    return;
  }

  const { status, done, total, label } = state;

  if (status === 'starting' || status === 'downloading' || status === 'remuxing') {
    dlBtn.disabled = true;
    dlBtn.textContent = '⏳ Đang tải...';
    if (cpBtn) cpBtn.disabled = true;
    if (progressWrap) progressWrap.style.display = 'block';
    if (progressLabel) progressLabel.textContent = label || 'Đang tải...';
    if (status === 'remuxing' || status === 'starting') {
      if (progressBar) progressBar.classList.add('indeterminate');
      if (progressPct) progressPct.textContent = '';
    } else {
      if (progressBar) progressBar.classList.remove('indeterminate');
      if (total > 0) {
        const pct = Math.round((done / total) * 100);
        if (progressBar) progressBar.style.width = pct + '%';
        if (progressPct) progressPct.textContent = pct + '%';
      }
    }
  } else if (status === 'done') {
    dlBtn.disabled = false;
    dlBtn.textContent = '📂 Mở thư mục';
    dlBtn.dataset.action = 'show';
    if (cpBtn) cpBtn.disabled = false;
    if (progressWrap) progressWrap.style.display = 'block';
    if (progressBar) { progressBar.classList.remove('indeterminate'); progressBar.style.width = '100%'; }
    if (progressPct) progressPct.textContent = '100%';
    if (progressLabel) progressLabel.textContent = 'Hoàn tất!';
  } else if (status === 'error') {
    dlBtn.disabled = false;
    dlBtn.textContent = '❌ Thử lại';
    if (cpBtn) cpBtn.disabled = false;
    if (progressWrap) progressWrap.style.display = 'block';
    if (progressLabel) progressLabel.textContent = label || 'Lỗi không xác định';
    if (progressPct) progressPct.textContent = '';
  }
}

function startPolling() {
  if (pollInterval) return;
  pollInterval = setInterval(() => {
    chrome.runtime.sendMessage({ type: 'GET_DOWNLOAD_STATES' }, (res) => {
      const states = res?.states || {};
      let anyActive = false;
      currentPlaylists.forEach((item, i) => {
        const state = states[item.url];
        applyState(i, state);
        if (state && (state.status === 'starting' || state.status === 'downloading' || state.status === 'remuxing')) {
          anyActive = true;
        }
      });
      if (!anyActive) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
    });
  }, 500);
}

function renderVideoItem({ url: playlistUrl, title, duration }, index, initialState) {
  const card = document.createElement('div');
  card.className = 'video-card';

  const durationStr = formatDuration(duration);
  card.innerHTML = `
    <div class="video-thumb">
      <span class="thumb-icon">▶️</span>
      ${durationStr ? `<span class="thumb-duration">${durationStr}</span>` : ''}
    </div>
    <div class="video-info">
      <div class="video-title">${title}</div>
      <div class="video-actions">
        <button class="btn-download" id="dl-${index}">⬇ Download</button>
        <button class="btn-copy" id="cp-${index}">📋</button>
        <button class="btn-delete" id="rm-${index}">🗑</button>
      </div>
      <div class="progress-wrap" id="pw-${index}">
        <div class="progress-label">
          <span id="pl-${index}">Đang tải...</span>
          <span id="pp-${index}">0%</span>
        </div>
        <div class="progress-bar-bg">
          <div class="progress-bar" id="pb-${index}"></div>
        </div>
      </div>
    </div>
  `;

  if (initialState) applyState(index, initialState);

  card.querySelector(`#cp-${index}`).addEventListener('click', () => {
    navigator.clipboard.writeText(playlistUrl);
    showToast('Đã copy URL!');
  });

  card.querySelector(`#rm-${index}`).addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'REMOVE_PLAYLIST', url: playlistUrl });
    card.remove();
    const list = document.getElementById('list');
    if (!list.querySelector('.video-card')) {
      list.innerHTML = `<div class="empty"><span class="icon">🎥</span>Chưa phát hiện video nào<br/><small>Mở trang video trên RiskPro và play thử</small></div>`;
      document.getElementById('count').style.display = 'none';
    } else {
      document.getElementById('count').textContent = list.querySelectorAll('.video-card').length;
    }
  });

  card.querySelector(`#dl-${index}`).addEventListener('click', () => {
    const btn = document.getElementById(`dl-${index}`);
    if (btn.dataset.action === 'show') {
      chrome.runtime.sendMessage({ type: 'SHOW_DOWNLOAD', url: playlistUrl });
      return;
    }
    chrome.runtime.sendMessage({ type: 'START_DOWNLOAD', url: playlistUrl, title }, () => {
      applyState(index, { status: 'starting', done: 0, total: 0, label: 'Đang khởi động...' });
      startPolling();
    });
  });

  return card;
}

// Load playlists and download states together when popup opens
chrome.runtime.sendMessage({ type: 'GET_PLAYLISTS' }, (playlistsRes) => {
  chrome.runtime.sendMessage({ type: 'GET_DOWNLOAD_STATES' }, (statesRes) => {
    const list = document.getElementById('list');
    const playlists = playlistsRes?.playlists || [];
    const states = statesRes?.states || {};
    currentPlaylists = playlists;

    if (!playlists.length) {
      list.innerHTML = `<div class="empty"><span class="icon">🎥</span>Chưa phát hiện video nào<br/><small>Mở trang video trên RiskPro và play thử</small></div>`;
      return;
    }

    const countEl = document.getElementById('count');
    countEl.textContent = playlists.length;
    countEl.style.display = 'inline';

    list.innerHTML = '';
    playlists.forEach((item, i) => list.appendChild(renderVideoItem(item, i, states[item.url])));

    // Resume polling if a download was already in progress before popup opened
    const anyActive = playlists.some(item => {
      const s = states[item.url];
      return s && (s.status === 'starting' || s.status === 'downloading' || s.status === 'remuxing');
    });
    if (anyActive) startPolling();
  });
});
