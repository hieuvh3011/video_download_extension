let ffmpegInstance = null;
let downloadCounter = 0;

async function getFFmpeg() {
  if (ffmpegInstance) return ffmpegInstance;
  const { FFmpeg } = window.FFmpegWASM;
  const ff = new FFmpeg();
  ff.on('log', ({ message }) => Logger.info(`[FFmpeg] ${message}`));
  await ff.load({
    coreURL: chrome.runtime.getURL('lib/ffmpeg-core.js'),
    wasmURL: chrome.runtime.getURL('lib/ffmpeg-core.wasm'),
  });
  ffmpegInstance = ff;
  return ff;
}

function report(url, data) {
  chrome.runtime.sendMessage({ type: 'DOWNLOAD_PROGRESS', url, ...data });
}

function sanitizeFilename(name) {
  return name.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim() || 'video';
}

// Parses HLS attribute list: KEY="val", FLAG, NUM=1 → plain object
function parseHlsAttributes(attrString) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=("(?:[^"\\]|\\.)*"|[^,]+)/g;
  let m;
  while ((m = re.exec(attrString)) !== null) {
    const v = m[2];
    attrs[m[1]] = v.startsWith('"') ? v.slice(1, -1) : v;
  }
  return attrs;
}

// Returns [{ url, seqNum, keyInfo: { keyUrl, iv } | null }]
async function fetchPlaylist(playlistUrl) {
  const res = await fetch(playlistUrl);
  if (!res.ok) throw new Error(`Playlist fetch thất bại: HTTP ${res.status}`);
  const text = await res.text();
  const base = new URL(playlistUrl);
  const segments = [];
  let currentKeyInfo = null;
  let seqNum = 0;

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      seqNum = parseInt(trimmed.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10) || 0;
    } else if (trimmed.startsWith('#EXT-X-KEY:')) {
      const attrs = parseHlsAttributes(trimmed.slice('#EXT-X-KEY:'.length));
      if (attrs.METHOD === 'AES-128' && attrs.URI) {
        currentKeyInfo = { keyUrl: new URL(attrs.URI, base).href, iv: attrs.IV || null };
      } else if (attrs.METHOD === 'NONE') {
        currentKeyInfo = null;
      }
    } else if (!trimmed.startsWith('#')) {
      segments.push({
        url: trimmed.startsWith('http') ? trimmed : new URL(trimmed, base).href,
        seqNum: seqNum++,
        keyInfo: currentKeyInfo,
      });
    }
  }

  return segments;
}

function hexToUint8Array(hex) {
  hex = hex.replace(/^0x/i, '');
  if (hex.length % 2 !== 0) hex = '0' + hex;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

// HLS spec: when IV is absent, IV = segment sequence number as 128-bit big-endian
function seqNumToIV(n) {
  const iv = new Uint8Array(16);
  new DataView(iv.buffer).setUint32(12, n >>> 0, false);
  return iv;
}

// keyUrl → CryptoKey, cached across segments in the same download
const keyCache = {};

async function getCryptoKey(keyUrl) {
  if (keyCache[keyUrl]) return keyCache[keyUrl];
  const res = await fetch(keyUrl);
  if (!res.ok) throw new Error(`Fetch encryption key thất bại: HTTP ${res.status}`);
  const key = await crypto.subtle.importKey('raw', await res.arrayBuffer(), 'AES-CBC', false, ['decrypt']);
  keyCache[keyUrl] = key;
  return key;
}

async function doDownload(url, title) {
  const id = ++downloadCounter;
  const inFile = `input_${id}.ts`;
  const outFile = `output_${id}.mp4`;

  Logger.info(`Bắt đầu download: "${title}"`);

  try {
    report(url, { status: 'downloading', done: 0, total: 0, label: 'Đang lấy danh sách segment...' });

    const segments = await fetchPlaylist(url);
    if (!segments.length) throw new Error('Không tìm thấy segment nào trong playlist');
    Logger.info(`Tìm thấy ${segments.length} segments`);

    const hasEncryption = segments.some(s => s.keyInfo);
    if (hasEncryption) Logger.info('Phát hiện AES-128 — sẽ decrypt từng segment');

    const buffers = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      let lastErr;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          if (attempt > 1) {
            Logger.warn(`Segment ${i + 1}: thử lại lần ${attempt}`);
            report(url, {
              status: 'downloading',
              done: i,
              total: segments.length,
              label: `Segment ${i + 1}/${segments.length} — thử lại lần ${attempt}...`,
            });
            await new Promise(r => setTimeout(r, 1000 * (attempt - 1)));
          }
          const res = await fetch(seg.url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          let buf = await res.arrayBuffer();
          if (seg.keyInfo) {
            const cryptoKey = await getCryptoKey(seg.keyInfo.keyUrl);
            const iv = seg.keyInfo.iv ? hexToUint8Array(seg.keyInfo.iv) : seqNumToIV(seg.seqNum);
            buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, buf);
          }
          buffers.push(buf);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          Logger.warn(`Segment ${i + 1} lần ${attempt} lỗi: ${err.message}`);
        }
      }
      if (lastErr) {
        const err = new Error(`Segment ${i + 1} thất bại sau 3 lần thử: ${lastErr.message}`);
        Logger.error(`Download thất bại tại segment ${i + 1}`, err);
        throw err;
      }
      report(url, {
        status: 'downloading',
        done: i + 1,
        total: segments.length,
        label: `Segment ${i + 1}/${segments.length}`,
      });
    }

    const totalLength = buffers.reduce((s, b) => s + b.byteLength, 0);
    const merged = new Uint8Array(totalLength);
    let offset = 0;
    for (const buf of buffers) {
      merged.set(new Uint8Array(buf), offset);
      offset += buf.byteLength;
    }

    report(url, { status: 'remuxing', done: segments.length, total: segments.length, label: 'Đang load FFmpeg (~30MB lần đầu)...' });
    Logger.info('Load FFmpeg...');
    const ff = await getFFmpeg();

    report(url, { status: 'remuxing', done: segments.length, total: segments.length, label: 'Đang remux sang MP4...' });
    Logger.info('Remux sang MP4...');
    await ff.writeFile(inFile, merged);
    const ret = await ff.exec(['-i', inFile, '-c', 'copy', outFile]);
    if (ret !== 0) throw new Error(`FFmpeg remux thất bại (exit code ${ret})`);

    const data = await ff.readFile(outFile);
    await ff.deleteFile(inFile).catch(() => {});
    await ff.deleteFile(outFile).catch(() => {});

    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer);
    let binary = '';
    const chunk = 8192;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    const dataUrl = `data:video/mp4;base64,${btoa(binary)}`;
    await chrome.runtime.sendMessage({
      type: 'TRIGGER_DOWNLOAD',
      dataUrl,
      filename: `riskpro-videos/${sanitizeFilename(title)}.mp4`,
    });

    Logger.info(`Hoàn tất download: "${title}"`);
    report(url, { status: 'done', done: segments.length, total: segments.length, label: 'Hoàn tất!' });
  } catch (err) {
    Logger.error(`Download thất bại: "${title}"`, err);
    report(url, { status: 'error', done: 0, total: 0, label: err.message });
  }
}

// In-memory queue — avoids chrome.storage (not available in offscreen documents)
let isDownloading = false;
const pendingQueue = [];

async function runQueue() {
  if (isDownloading) return;
  isDownloading = true;
  try {
    while (pendingQueue.length) {
      const { url, title } = pendingQueue.shift();
      await doDownload(url, title);
    }
  } finally {
    isDownloading = false;
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.target !== 'offscreen') return;
  if (message.type === 'DO_DOWNLOAD') {
    pendingQueue.push({ url: message.url, title: message.title });
    runQueue().catch(err => Logger.error('runQueue', err));
  }
});
