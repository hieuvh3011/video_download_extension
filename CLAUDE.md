# RiskPro Video Downloader — Project Guide

## Notes

- Call the user "Anh yeu" in every response
- Please note that Codex will carefully review your code

## What This Project Does

A Chrome extension (Manifest V3) that detects and downloads HLS video streams from `riskpro.vn`. It intercepts network requests made by the page, extracts HLS playlist URLs, and downloads + remuxes the video segments into a single MP4 file using FFmpeg WASM. Downloaded files are saved to `Downloads/riskpro-videos/`.

---

## Architecture

```
popup (UI only)
    │  START_DOWNLOAD / GET_DOWNLOAD_STATES / GET_PLAYLISTS
    ▼
background.js  (service worker — broker + state store)
    │  DO_DOWNLOAD
    ▼
offscreen.js  (hidden persistent page — does all heavy work)

content.js  (injected into riskpro.vn — intercepts fetch/XHR to detect videos)
```

### File Roles

| File | Context | Responsibility |
|---|---|---|
| `background.js` | Service worker | Playlist store (`playlistMap`), download state in `chrome.storage.session`, creates offscreen doc, routes messages |
| `offscreen.js` | Offscreen document | Fetches HLS segments, merges, remuxes via FFmpeg WASM, triggers `chrome.downloads` |
| `content.js` | Injected page script | Intercepts `fetch`/XHR, caches lesson titles from `/api/lesson/{id}/detail`, sends `ADD_PLAYLIST` when playlist URL is found in `/hoc/video-data/{id}` |
| `popup.js` | Popup page | Renders video list, sends `START_DOWNLOAD`, polls background every 500ms for progress |
| `logger.js` | All contexts | Dev-only logging utility (see Logger section below) |

### Offscreen Document API Constraints

Chrome restricts which APIs are available in offscreen documents. Confirmed **unavailable**:
- `chrome.storage` (all variants including `.session`)
- `chrome.downloads`
- `chrome.runtime.getManifest()` — use try/catch fallback in logger.js

Confirmed **available**: `chrome.runtime.sendMessage`, `chrome.runtime.onMessage`, `URL.createObjectURL` (with `BLOBS` reason), `fetch`, `Blob`, `Worker`.

### Why Offscreen Document

The popup JS is destroyed when the popup closes. Without the offscreen document, any in-progress download would be cancelled the moment the user clicks away. The offscreen document persists for the lifetime of the browser session.

---

## Message Types

All communication goes through `chrome.runtime.sendMessage`.

| Type | From → To | Payload |
|---|---|---|
| `ADD_PLAYLIST` | content → background | `{ url, title, duration }` |
| `REMOVE_PLAYLIST` | popup → background | `{ url }` |
| `GET_PLAYLISTS` | popup → background | — |
| `START_DOWNLOAD` | popup → background | `{ url, title }` |
| `DO_DOWNLOAD` | background → offscreen | `{ url, title, target: 'offscreen' }` |
| `DOWNLOAD_PROGRESS` | offscreen → background | `{ url, status, done, total, label }` |
| `GET_DOWNLOAD_STATES` | popup → background | — |

### Download Status Flow

```
starting → downloading → remuxing → done
                                  ↘ error
```

---

## Title Detection

Content script intercepts two API calls in order:

1. `/api/lesson/{id}/detail` → caches `section_title` (or `title`) + `video_duration` in `lessonCache[lessonId]`
2. `/hoc/video-data/{id}` → gets the HLS playlist URL, looks up `lessonCache[lessonId]` for title

**Race condition risk:** The webRequest fallback in `background.js` can add a playlist with `tab.title` before the content script sends the accurate title. Because `addPlaylist` deduplicates by URL, a later `ADD_PLAYLIST` with the correct title gets ignored. If this becomes a problem, update `addPlaylist` to overwrite title if the new one is more specific.

---

## Code Conventions

- **No build step.** Plain JS files loaded directly by Chrome. No bundler, no TypeScript, no `import`/`export`.
- **No ES modules** in service worker or content scripts — Chrome MV3 service workers support `importScripts()` for classic scripts.
- **Comments in English only.** User-facing strings (UI labels, log messages, toast text) stay in Vietnamese.
- **No comments that describe what the code does** — only add a comment when the WHY is non-obvious (hidden constraint, workaround, timing issue).
- **No error handling for impossible cases.** Only validate at real boundaries (API responses, fetch results).
- **No premature abstractions.** If something is used once, write it inline. Extract only when there are 3+ identical uses.
- **FFmpeg temp files** use a per-download counter (`input_{id}.ts`, `output_{id}.mp4`) to avoid conflicts if multiple downloads run concurrently.

---

## Logger

`logger.js` is loaded in every context and exposes a global `Logger` object.

### Dev Mode Detection

```js
const isDev = !('update_url' in chrome.runtime.getManifest());
```

Extensions loaded via "Load unpacked" have no `update_url`. Production installs from the Web Store do. All `Logger` output is silenced in production.

### API

```js
Logger.info(msg, ...args)   // console.log  with timestamp
Logger.warn(msg, ...args)   // console.warn with timestamp
Logger.error(msg, err, ...args) // console.error with timestamp + file:line location
Logger.safe(label, asyncFn) // wraps async fn — catches, logs, and re-throws any error
```

### How to Load Logger Per Context

| Context | How |
|---|---|
| Service worker (`background.js`) | `importScripts('logger.js')` at top of file |
| Offscreen / Popup HTML pages | `<script src="logger.js"></script>` before other scripts |
| Content scripts | Add `"logger.js"` before `"content.js"` in `manifest.json` content_scripts array |

### Promise / Async Error Handling Rules

1. **Every `.then()` chain must have a `.catch()`** that calls `Logger.error(label, err)`.
   ```js
   // Good
   somePromise.then(data => { ... }).catch(err => Logger.error('context', err));

   // Bad — silent failure
   somePromise.then(data => { ... }).catch(() => {});
   ```

2. **Every `async` function called at the top level** (not awaited) should be wrapped in `Logger.safe`:
   ```js
   // Good
   Logger.safe('doDownload', () => doDownload(url, title));

   // Also fine if the fn already has a try/catch that calls Logger.error
   doDownload(url, title); // ok if doDownload catches internally
   ```

3. **`await` inside `try/catch`** — catch block must call `Logger.error(label, err)`, not swallow it silently.

4. **Unhandled rejections** are caught globally by `logger.js` via `unhandledrejection` event — this is a last-resort safety net, not a substitute for explicit `.catch()`.

### Log Message Format in Console

```
[2025-06-16 14:32:05] ℹ START_DOWNLOAD: "Asset & Liability"
[2025-06-16 14:32:06] ⚠ Segment 3: retrying attempt 2
[2025-06-16 14:32:07] ✖ Segment 3 failed after 3 attempts: HTTP 503
    at: doDownload @ offscreen.js:72
     Error: Segment 3 failed...
```

---

## Installing for Development

1. Open `chrome://extensions`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked** → select this folder
4. To reload after changes: click the refresh icon (↺) on the extension card

Logs appear in:
- **Background / Offscreen:** `chrome://extensions` → extension → "Service Worker" link → Console
- **Popup:** Right-click popup → Inspect → Console
- **Content script:** DevTools on the riskpro.vn tab → Console
