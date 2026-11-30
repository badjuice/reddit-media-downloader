/* Service worker: context menu, download orchestration, duplicate history. */
importScripts('shared/settings.js', 'shared/errors.js');

const MENU_SINGLE = 'rmd-single';
const MENU_ALL = 'rmd-all';
const MENU_PATTERNS = ['*://*.reddit.com/*', '*://*.redgifs.com/*'];
const OFFSCREEN_URL = 'src/offscreen/offscreen.html';
const HKEY = (k) => 'h:' + k;

// ------------------------------------------------------------------ setup

chrome.runtime.onInstalled.addListener(({ reason }) => {
  // Tabs opened before an install, reload or update don't get the page script by themselves.
  if (reason === 'install' || reason === 'update') injectIntoOpenTabs();
  chrome.contextMenus.removeAll(() => {
    const base = { contexts: ['all'], documentUrlPatterns: MENU_PATTERNS, visible: false };
    chrome.contextMenus.create({ ...base, id: MENU_SINGLE, title: 'Download media' });
    chrome.contextMenus.create({ ...base, id: MENU_ALL, title: 'Download all media in post' });
  });
});

// The toolbar button opens the popup download manager (src/popup).

async function injectIntoOpenTabs() {
  const cs = chrome.runtime.getManifest().content_scripts?.[0];
  if (!cs) return;
  const tabs = await chrome.tabs.query({ url: cs.matches }).catch(() => []);
  for (const tab of tabs) {
    if (tab.discarded || tab.status === 'unloaded') continue;
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: cs.js }).catch(() => {});
  }
}

// ------------------------------------------------------------------ toolbar badge
// Red number while failed downloads wait in the popup (until retried or cleared), so they aren't
// missed; otherwise a blue number while files are downloading; a short green check after a clean
// finish. Counts follow the failed (f:) and in-progress (a:) records as they change.
const badge = { failed: 0, active: 0, flash: false };
function drawBadge() {
  const n = (x) => (x > 99 ? '99+' : String(x));
  let text = '', color = '#16a34a';
  if (badge.failed) { text = n(badge.failed); color = '#dc2626'; }
  else if (badge.active) { text = n(badge.active); color = '#2563eb'; }
  else if (badge.flash) text = '✓';
  const parts = [chrome.runtime.getManifest().name];
  if (badge.active) parts.push(`${badge.active} downloading`);
  if (badge.failed) parts.push(`${badge.failed} failed: open to retry`);
  chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
  chrome.action.setBadgeText({ text }).catch(() => {});
  chrome.action.setTitle({ title: parts.join(' · ') }).catch(() => {});
}
async function initBadge() {
  try {
    const [loc, ses] = await Promise.all([chrome.storage.local.get(null), chrome.storage.session.get(null)]);
    badge.failed = Object.keys(loc).filter((k) => k.startsWith('f:')).length;
    badge.active = Object.keys(ses).filter((k) => k.startsWith('a:')).length;
  } catch { /* storage unavailable: leave the badge empty */ }
  drawBadge();
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local' && area !== 'session') return;
  const [prefix, field] = area === 'local' ? ['f:', 'failed'] : ['a:', 'active'];
  let d = 0;
  for (const [k, v] of Object.entries(ch)) {
    if (!k.startsWith(prefix)) continue;
    if (v.newValue !== undefined && v.oldValue === undefined) d++;
    else if (v.newValue === undefined && v.oldValue !== undefined) d--;
  }
  if (!d) return;
  badge[field] = Math.max(0, badge[field] + d);
  drawBadge();
});
initBadge();

// A file path on disk as a file:// address (a Windows "C:\x\y z.jpg" or POSIX "/x/y z.jpg" path).
function fileUrl(path) {
  const parts = String(path).split(/[\\/]+/);
  const enc = parts.map((p, i) => (i === 0 && /^[A-Za-z]:$/.test(p) ? p : encodeURIComponent(p)));
  return 'file:///' + enc.filter((p, i) => p || i > 0).join('/').replace(/^\/+/, '');
}

// ------------------------------------------------------------------ helpers

function sendTab(tabId, msg, frameId = 0) {
  if (tabId == null || tabId < 0) return Promise.resolve(undefined);
  return chrome.tabs.sendMessage(tabId, msg, { frameId }).catch(() => undefined);
}

async function getHistory(key) {
  const r = await chrome.storage.local.get(HKEY(key));
  return r[HKEY(key)] || null;
}
// Storage writes never throw: a failure (e.g. the disk is full) is reported instead.
const setHistory = (key, v) => chrome.storage.local.set({ [HKEY(key)]: v }).catch(noteError);
const delHistory = (key) => chrome.storage.local.remove(HKEY(key)).catch(noteError);

// ------------------------------------------------------------------ problems & errors
// Problems that affect every download (a full disk) are shown as a banner in the popup.
// Nothing is left as an "Uncaught (in promise)" error: it's logged and, if it matters, reported.

let diskFullAt = 0; // when a download last failed because the disk is full
function reportProblem(kind, msg) {
  chrome.storage.session.set({ problem: { kind, msg, t: Date.now() } }).catch(() => {});
}
function clearProblem(kind) {
  chrome.storage.session.get('problem').then((r) => {
    if (r.problem?.kind === kind) chrome.storage.session.remove('problem').catch(() => {});
  }).catch(() => {});
}
function noteError(e) {
  console.warn('[downloader]', e);
  if (RMD.errors.isDiskFull(e) || /IO error|FILE_ERROR/i.test(String(e?.message || e))) {
    diskFullAt = Date.now();
    reportProblem('disk', RMD.errors.DISK_FULL);
  }
}
self.addEventListener('unhandledrejection', (ev) => { ev.preventDefault(); noteError(ev.reason); });
self.addEventListener('error', (ev) => { noteError(ev.error || ev.message); });


function sanitize(s, max = 120) {
  s = String(s ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*​-‏‪-‮﻿]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s~]+/, '')
    .replace(/[.\s]+$/, '');
  if (s.length > max) s = s.slice(0, max).replace(/[.\s]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = '_' + s;
  return s;
}

function buildFilename(settings, post, item, count) {
  const d = post.created ? new Date(post.created * 1000) : new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const idx = count > 1 ? pad(item.index, String(count).length < 2 ? 2 : String(count).length) : '';
  const tokens = {
    subreddit: post.subreddit || 'reddit',
    title: sanitize(post.title || '', settings.maxTitle),
    id: post.id || '',
    author: post.author || 'unknown',
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`,
    index: idx,
    count: String(count),
    mediaid: item.mediaId || '',
    type: { video: 'Videos', gif: 'GIFs', image: 'Images' }[item.kind] || 'Other',
  };
  let tpl;
  if (settings.organize === 'custom') tpl = settings.template || RMD.DEFAULTS.template;
  else {
    const dir = RMD.ORGANIZE[settings.organize] ?? RMD.ORGANIZE.subreddit;
    tpl = [dir, settings.fileName || RMD.DEFAULTS.fileName].filter(Boolean).join('/');
  }
  if (count > 1 && !tpl.includes('{index}')) tpl += '_{index}';
  const rendered = tpl.replace(/\{(\w+)\}/g, (m, k) => (k in tokens ? sanitize(tokens[k]) : m));
  const segs = [...String(settings.folder || '').split(/[\\/]+/), ...rendered.split(/[\\/]+/)]
    .map((s) => sanitize(s.replace(/_{2,}/g, '_').replace(/^[_\-\s]+|[_\-\s]+$/g, '')))
    .filter(Boolean);
  if (!segs.length) segs.push(post.id || 'media');
  return segs.join('/') + '.' + (item.ext || 'bin');
}

// ------------------------------------------------------------------ redgifs

async function redgifsToken(force) {
  if (!force) {
    const { rgTok } = await chrome.storage.session.get('rgTok');
    if (rgTok && rgTok.exp > Date.now()) return rgTok.token;
  }
  const r = await fetch('https://api.redgifs.com/v2/auth/temporary');
  if (!r.ok) throw new Error(`RedGIFs auth failed (HTTP ${r.status})`);
  const { token } = await r.json();
  await chrome.storage.session.set({ rgTok: { token, exp: Date.now() + 12 * 3600e3 } }).catch(noteError);
  return token;
}

async function redgifsUrl(id) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await redgifsToken(attempt > 0);
    const r = await fetch(`https://api.redgifs.com/v2/gifs/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (r.status === 401 || r.status === 403) continue;
    if (r.status === 404 || r.status === 410) throw new Error('This RedGIFs video was removed');
    if (!r.ok) throw new Error(`RedGIFs API error (HTTP ${r.status}) for ${id}`);
    const j = await r.json();
    const u = j?.gif?.urls;
    const url = u?.hd || u?.sd;
    if (!url) throw new Error('RedGIFs returned no video URL');
    return url;
  }
  throw new Error('RedGIFs refused the request');
}

// ------------------------------------------------------------------ offscreen

let offscreenCreating = null;
let offscreenIdleTimer = null;
let offscreenBusy = 0;
const offscreenReqs = new Map(); // reqId -> {job, key}

async function ensureOffscreen() {
  clearTimeout(offscreenIdleTimer);
  const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (ctx.length) return;
  offscreenCreating ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: ['BLOBS'],
      justification: 'Merge Reddit video and audio streams and hand the file to the downloads API',
    })
    .finally(() => (offscreenCreating = null));
  await offscreenCreating;
}

function offscreenMaybeClose() {
  clearTimeout(offscreenIdleTimer);
  if (offscreenBusy > 0) return;
  for (const a of active.values()) if (a.blobUrl) return;
  offscreenIdleTimer = setTimeout(() => chrome.offscreen.closeDocument().catch(() => {}), 30000);
}

async function offscreenCall(msg, job, key) {
  await ensureOffscreen();
  const reqId = crypto.randomUUID();
  offscreenReqs.set(reqId, { job, key });
  offscreenBusy++;
  try {
    const res = await chrome.runtime.sendMessage({ target: 'offscreen', reqId, ...msg });
    if (!res) throw new Error('Background worker did not respond');
    if (!res.ok) throw new Error(res.error || 'Processing failed');
    return res;
  } finally {
    offscreenBusy--;
    offscreenReqs.delete(reqId);
  }
}

function revokeBlob(url) {
  if (!url) return;
  chrome.runtime.sendMessage({ target: 'offscreen', type: 'revoke', url }).catch(() => {});
}

// ------------------------------------------------------------------ jobs

const jobs = new Map(); // jobId -> job
const active = new Map(); // downloadId -> {job, key, blobUrl, retryUrl}
const inflight = new Set(); // media keys being processed right now
let pollTimer = null;

// ------------------------------------------------------------------ status store (popup)
// a:<key> in storage.session = in progress (gone after a browser restart)
// f:<key> in storage.local   = failed, with everything needed to retry it
// h:<key> in storage.local   = downloaded (the duplicate history)
const AKEY = (k) => 'a:' + k;
const FKEY = (k) => 'f:' + k;
const activeMeta = new Map(); // key -> record mirrored to storage.session
const cancelReq = new Set(); // keys the user asked to cancel before their download started

// How many files download at the same time (setting "Downloads at once", 1-5). A file holds its
// slot from the moment it starts until it is saved, fails or is skipped; the rest wait in order.
let maxSlots = 2, slotsUsed = 0;
const slotWaiters = []; // {key, start, stop}
const slotHeld = new Set(); // keys holding a slot
const slotLimit = (v) => Math.min(5, Math.max(1, Number(v) || 2));
RMD.getSettings().then((s) => { maxSlots = slotLimit(s.maxDownloads); });
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'sync' && 'maxDownloads' in ch) { maxSlots = slotLimit(ch.maxDownloads.newValue); pumpSlots(); }
});
function pumpSlots() {
  while (slotsUsed < maxSlots && slotWaiters.length) { slotsUsed++; slotWaiters.shift().start(); }
}
function acquireSlot(key) {
  return new Promise((resolve, reject) => {
    slotWaiters.push({ key, start: () => { slotHeld.add(key); resolve(); }, stop: reject });
    pumpSlots();
  });
}
// Cancel a file still waiting for its turn. Returns true if it was waiting.
function cancelWaiting(key) {
  const i = slotWaiters.findIndex((w) => w.key === key);
  if (i < 0) return false;
  slotWaiters.splice(i, 1)[0].stop(new Error('Canceled'));
  return true;
}
function releaseSlot(key) {
  if (!slotHeld.delete(key)) return;
  slotsUsed = Math.max(0, slotsUsed - 1);
  pumpSlots();
}

function itemRecord(job, item) {
  const p = job.post;
  return {
    key: item.key, t: Date.now(), title: p.title || '', sub: p.subreddit || '', author: p.author || '',
    permalink: p.permalink || '', post: p.id, kind: item.kind, thumb: item.thumb || p.thumb || null,
    index: item.index, count: job.count,
  };
}

async function trackStart(job, item, dlIds = []) {
  const rec = { ...itemRecord(job, item), pct: 0, stage: 'Preparing', w: 0, item, postMeta: job.post, dlIds: [...dlIds] };
  activeMeta.set(item.key, rec);
  await Promise.all([
    chrome.storage.session.set({ [AKEY(item.key)]: rec }).catch(noteError),
    chrome.storage.local.remove(FKEY(item.key)).catch(noteError),
  ]);
}

function trackProgress(key, pct, stage) {
  const rec = activeMeta.get(key);
  if (!rec) return;
  if (pct != null && isFinite(pct)) rec.pct = pct;
  if (stage) rec.stage = stage;
  const now = Date.now();
  if (now - rec.w < 400 && pct < 1) return; // throttle storage writes
  rec.w = now;
  chrome.storage.session.set({ [AKEY(key)]: rec }).catch(() => {});
}

// Remember which browser downloads belong to an item, so a download resumed later from the
// browser's own download list (or still running after a worker restart) can be matched back.
function trackDownloadId(key, id, file) {
  const rec = activeMeta.get(key);
  if (!rec) return;
  if (!rec.dlIds.includes(id)) rec.dlIds.push(id);
  if (file) rec.file = file;
  chrome.storage.session.set({ [AKEY(key)]: rec }).catch(() => {});
}

async function trackEnd(job, key, status, extra = {}) {
  const live = activeMeta.get(key);
  activeMeta.delete(key);
  cancelReq.delete(key);
  await chrome.storage.session.remove(AKEY(key)).catch(() => {});
  if (status === 'error') {
    const item = job.items.get(key);
    if (!item) return;
    await chrome.storage.local.set({
      [FKEY(key)]: {
        ...itemRecord(job, item), t: Date.now(), reason: extra.reason || 'Unknown error', item, postMeta: job.post,
        dlIds: live?.dlIds || job.dlIds || [], file: extra.file || live?.file || null,
      },
    }).catch(noteError);
  }
}

function emit(job, payload) {
  if (payload.key && (payload.state === 'progress' || payload.state === 'saving')) trackProgress(payload.key, payload.pct, payload.stage);
  if (job.silent) return;
  sendTab(job.tabId, { type: 'job', jobId: job.id, ...payload }, job.frameId);
}

function finishItem(job, key, status, extra = {}) {
  releaseSlot(key);
  if (job.results.has(key)) return;
  job.results.set(key, status);
  inflight.delete(key);
  trackEnd(job, key, status, extra);
  emit(job, { key, state: status, ...extra });
  if (job.results.size === job.total) {
    const sum = { done: 0, skipped: 0, failed: 0 };
    for (const s of job.results.values()) sum[s === 'done' ? 'done' : s === 'skipped' ? 'skipped' : 'failed']++;
    emit(job, { state: 'end', summary: sum });
    if (!sum.failed && sum.done) { // a short green check after a clean finish
      badge.flash = true; drawBadge();
      setTimeout(() => { badge.flash = false; drawBadge(); }, 4000);
    }
    jobs.delete(job.id);
  }
}

async function isDuplicate(key, settings) {
  if (!settings.preventDuplicates) return null;
  const h = await getHistory(key);
  if (!h) return null;
  if (settings.allowIfDeleted && h.downloadId != null) {
    const [d] = await chrome.downloads.search({ id: h.downloadId });
    if (d && (d.state === 'interrupted' || (d.state === 'complete' && d.exists === false))) {
      await delHistory(key);
      return null;
    }
  }
  return h;
}

// ------------------------------------------------------------------ browser download bubble
// The browser's own download bubble/shelf pops open after every finished file. Modes:
//   'during' - hidden while our downloads run, turned back on a little after the last one ends
//   'always' - kept hidden as long as the extension is enabled (all downloads)
//   'show'   - left alone
// Any failure is stored in session storage (uiErr) so the settings page can show it.
let uiHidden = null; // unknown until the first call
let uiRestoreT = 0;
let bubbleMode = RMD.DEFAULTS.bubble;

async function setBrowserUi(enabled) {
  if (uiHidden === !enabled) return true;
  try {
    if (!chrome.downloads.setUiOptions) throw new Error('This browser has no chrome.downloads.setUiOptions');
    await chrome.downloads.setUiOptions({ enabled });
    uiHidden = !enabled;
    chrome.storage.session.remove('uiErr').catch(() => {});
    return true;
  } catch (e) {
    chrome.storage.session.set({ uiErr: String(e?.message || e) }).catch(() => {});
    return false;
  }
}
async function hideBrowserUi() {
  clearTimeout(uiRestoreT);
  if (bubbleMode !== 'show') await setBrowserUi(false);
}
function maybeRestoreBrowserUi() {
  clearTimeout(uiRestoreT);
  if (bubbleMode === 'always') return;
  uiRestoreT = setTimeout(() => {
    if (!active.size && bubbleMode !== 'always') setBrowserUi(true);
  }, 4000); // a delay so a gallery's next file doesn't flash the bubble in between
}
async function applyBubbleMode() {
  bubbleMode = (await RMD.getSettings()).bubble;
  if (bubbleMode === 'always') { clearTimeout(uiRestoreT); await setBrowserUi(false); }
  else if (!active.size) await setBrowserUi(true);
}
applyBubbleMode();
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'sync' && ('bubble' in ch || 'hideBrowserUi' in ch)) applyBubbleMode();
});

async function startDownload(job, item, url, filename, extra = {}) {
  if (cancelReq.has(item.key)) { if (extra.blobUrl) revokeBlob(extra.blobUrl); throw new Error('Canceled'); }
  bubbleMode = job.settings.bubble || bubbleMode;
  await hideBrowserUi();
  const id = await chrome.downloads.download({
    url,
    filename,
    saveAs: job.settings.saveAs,
    conflictAction: 'uniquify',
  });
  if (id === undefined) { maybeRestoreBrowserUi(); throw new Error(chrome.runtime.lastError?.message || 'Download was blocked'); }
  active.set(id, { job, key: item.key, ...extra });
  trackDownloadId(item.key, id, filename);
  const h = await getHistory(item.key);
  if (h) await setHistory(item.key, { ...h, downloadId: id });
  emit(job, { key: item.key, state: 'saving', pct: extra.blobUrl ? 1 : 0, stage: 'Saving' });
  ensurePoll();
  return id;
}

// Probe candidate URLs (cheap HEAD, falling back to a 1-byte GET) and return the first that exists.
async function firstAvailable(cands) {
  const statuses = [];
  for (const c of cands) {
    try {
      let r = await fetch(c.url, { method: 'HEAD', credentials: 'omit', headers: { accept: 'image/*,video/*,*/*;q=0.8' } });
      if (r.status === 405 || r.status === 403) {
        r = await fetch(c.url, { credentials: 'omit', headers: { range: 'bytes=0-0', accept: 'image/*,video/*,*/*;q=0.8' } });
      }
      const type = r.headers.get('content-type') || '';
      if (r.ok && !type.startsWith('text/html')) return c;
      statuses.push(`${r.status} ${c.url.split('?')[0]}`);
    } catch (e) {
      statuses.push(`${e.message} ${c.url.split('?')[0]}`);
    }
  }
  throw new Error(`No working file URL (tried ${statuses.length}: ${statuses[0]}${statuses.length > 1 ? ', …' : ''})`);
}

// File size without downloading anything: the server's headers only. Used for the sizes shown on
// the buttons before a download. A v.redd.it video is its best video stream plus its sound, as
// listed in the post's DASH playlist; a RedGIFs video is its HD file.
const sizeCache = new Map(); // url -> bytes
async function headSize(url) {
  if (sizeCache.has(url)) return sizeCache.get(url);
  for (let attempt = 0; attempt < 3; attempt++) {
    let r = await fetch(url, { method: 'HEAD', credentials: 'omit' });
    if (r.status === 405 || r.status === 403) r = await fetch(url, { credentials: 'omit', headers: { range: 'bytes=0-0' } });
    if ([429, 502, 503, 504].includes(r.status)) { await new Promise((res) => setTimeout(res, 2000 * (attempt + 1))); continue; }
    const type = r.headers.get('content-type') || '';
    if (!r.ok || type.startsWith('text/html')) return null;
    const range = /\/(\d+)$/.exec(r.headers.get('content-range') || '');
    const n = range ? Number(range[1]) : Number(r.headers.get('content-length')) || 0;
    r.body?.cancel?.().catch(() => {});
    if (n > 0) sizeCache.set(url, n);
    return n || null;
  }
  return null;
}
async function vredditSize(item) {
  const base = `https://v.redd.it/${item.vid}/`;
  const mpdUrl = item.dashUrl || base + 'DASHPlaylist.mpd';
  const r = await fetch(mpdUrl, { credentials: 'omit' });
  if (!r.ok) return item.fallbackUrl ? headSize(item.fallbackUrl) : null;
  const xml = await r.text();
  // Pick the representation with the highest bandwidth of each kind (as the download does).
  const best = { video: null, audio: null };
  for (const set of xml.split(/<AdaptationSet\b/).slice(1)) {
    const kind = /contentType="audio"|mimeType="audio|audio/i.test(set.slice(0, 300)) ? 'audio' : 'video';
    for (const rep of set.split(/<Representation\b/).slice(1)) {
      const bw = Number(/bandwidth="(\d+)"/.exec(rep)?.[1]) || 0;
      const file = /<BaseURL>([^<]+)<\/BaseURL>/.exec(rep)?.[1];
      if (file && (!best[kind] || bw > best[kind].bw)) best[kind] = { bw, url: new URL(file.trim(), mpdUrl).href };
    }
  }
  if (!best.video) return item.fallbackUrl ? headSize(item.fallbackUrl) : null;
  const [v, a] = await Promise.all([headSize(best.video.url), best.audio && item.hasAudio !== false ? headSize(best.audio.url).catch(() => 0) : 0]);
  return v ? v + (a || 0) : null;
}
async function itemSizeNow(item) {
  if (item.source === 'vreddit') return vredditSize(item);
  if (item.source === 'redgifs') return headSize(await redgifsUrl(item.rgId));
  const cands = item.urls?.length ? item.urls : [{ url: item.url }];
  for (const c of cands) {
    const n = await headSize(c.url).catch(() => null);
    if (n) return n;
  }
  return null;
}
// Size checks run 4 at a time: a whole page of them is otherwise hundreds of requests at once.
let sizeRunning = 0;
const sizeWaiting = [];
async function itemSize(item) {
  if (sizeRunning >= 4) await new Promise((r) => sizeWaiting.push(r));
  sizeRunning++;
  try { return await itemSizeNow(item); } finally { sizeRunning--; sizeWaiting.shift()?.(); }
}

async function processItem(job, item) {
  const { settings, post } = job;
  const key = item.key;

  if (inflight.has(key)) return finishItem(job, key, 'skipped', { reason: 'busy' });
  const dup = await isDuplicate(key, settings);
  if (dup) return finishItem(job, key, 'skipped', { reason: 'duplicate', file: dup.file });

  inflight.add(key);
  const filename = buildFilename(settings, post, item, job.count);
  await setHistory(key, {
    t: Date.now(),
    file: filename,
    downloadId: null,
    post: post.id,
    title: post.title || '',
    sub: post.subreddit || '',
    permalink: post.permalink || '',
    kind: item.kind,
    thumb: item.thumb || post.thumb || null,
    index: item.index,
    count: job.count,
  });
  await trackStart(job, item);

  try {
    emit(job, { key, state: 'progress', pct: 0, stage: 'Preparing' });
    if (item.source === 'vreddit') {
      const res = await offscreenCall({ type: 'vreddit', item }, job, key);
      const fn = res.ext && res.ext !== item.ext ? filename.replace(/\.[^.]+$/, '.' + res.ext) : filename;
      if (res.warning) emit(job, { key, state: 'warn', message: res.warning });
      await startDownload(job, item, res.url, fn, { blobUrl: res.url });
    } else if (item.source === 'redgifs') {
      emit(job, { key, state: 'progress', pct: 0, stage: 'Contacting RedGIFs' });
      const url = await redgifsUrl(item.rgId);
      await startDownload(job, item, url, filename, { retryUrl: url });
    } else {
      const cands = item.urls?.length ? item.urls : [{ url: item.url, ext: item.ext }];
      const pick = cands.length > 1 ? await firstAvailable(cands) : cands[0];
      const fn = pick.ext && pick.ext !== item.ext ? filename.replace(/\.[^.]+$/, '.' + pick.ext) : filename;
      if (fn !== filename) { const h = await getHistory(key); if (h) await setHistory(key, { ...h, file: fn }); }
      await startDownload(job, item, pick.url, fn, { retryUrl: pick.url });
    }
  } catch (e) {
    await delHistory(key);
    finishItem(job, key, 'error', { reason: RMD.errors.friendly(e) });
  }
}

async function runJob({ tabId, frameId, jobId, post, items, silent }) {
  const settings = await RMD.getSettings();
  const job = {
    id: jobId || crypto.randomUUID(),
    tabId, frameId, post, settings, silent, started: Date.now(),
    total: items.length,
    count: post.count || items.length,
    results: new Map(),
    items: new Map(items.map((i) => [i.key, i])),
  };
  jobs.set(job.id, job);
  if (!items.length) {
    emit(job, { state: 'end', summary: { done: 0, skipped: 0, failed: 0 } });
    return;
  }
  for (const item of items) {
    // The disk filled up during this job: don't try the rest, say why.
    if (diskFullAt > job.started) { finishItem(job, item.key, 'error', { reason: RMD.errors.DISK_FULL }); continue; }
    // Wait for a free download slot (in order), then start it and move on to the next file.
    // Canceled while waiting: straight to the failed list, so it can be retried later.
    try { await acquireSlot(item.key); } catch { finishItem(job, item.key, 'error', { reason: 'Canceled' }); continue; }
    if (diskFullAt > job.started) { finishItem(job, item.key, 'error', { reason: RMD.errors.DISK_FULL }); continue; }
    if (cancelReq.has(item.key)) { finishItem(job, item.key, 'error', { reason: 'Canceled' }); continue; }
    processItem(job, item).catch((e) => {
      noteError(e);
      inflight.delete(item.key);
      finishItem(job, item.key, 'error', { reason: RMD.errors.friendly(e) });
    });
  }
}

// Retry a failed direct download through the offscreen document (fetch -> blob),
// which helps with hosts that refuse the browser's download request.
async function retryViaBlob(a, filename) {
  const { job, key } = a;
  try {
    emit(job, { key, state: 'progress', pct: 0, stage: 'Retrying' });
    const res = await offscreenCall({ type: 'fetchBlob', url: a.retryUrl }, job, key);
    await startDownload(job, { key }, res.url, filename, { blobUrl: res.url });
  } catch (e) {
    await delHistory(key);
    finishItem(job, key, 'error', { reason: RMD.errors.friendly(e) });
  }
}

async function completeDownload(a, id) {
  active.delete(id);
  revokeBlob(a.blobUrl);
  if (diskFullAt) { diskFullAt = 0; clearProblem('disk'); }
  const h = await getHistory(a.key);
  if (h) await setHistory(a.key, { ...h, downloadId: id, tDone: Date.now() });
  finishItem(a.job, a.key, 'done', { downloadId: id });
  offscreenMaybeClose();
  maybeRestoreBrowserUi();
}

async function failDownload(a, id, err) {
  active.delete(id);
  if (err === 'FILE_NO_SPACE') { diskFullAt = Date.now(); reportProblem('disk', RMD.errors.DISK_FULL); }
  revokeBlob(a.blobUrl);
  const userCanceled = err === 'USER_CANCELED';
  const h = await getHistory(a.key);
  await delHistory(a.key);
  finishItem(a.job, a.key, 'error', {
    reason: userCanceled ? 'Canceled' : RMD.errors.downloadReason(err),
    file: h?.file,
  });
  offscreenMaybeClose();
  maybeRestoreBrowserUi();
}

chrome.downloads.onChanged.addListener(async (delta) => {
  const a = active.get(delta.id);
  if (!a) return adoptDownload(delta.id, delta.state?.current, delta.error?.current);
  const state = delta.state?.current;
  if (delta.filename?.current) {
    const h = await getHistory(a.key);
    if (h) await setHistory(a.key, { ...h, path: delta.filename.current });
  }
  if (state === 'complete') {
    await completeDownload(a, delta.id);
  } else if (state === 'interrupted') {
    const err = delta.error?.current || 'INTERRUPTED';
    // A dropped connection: let the browser continue the file where it stopped, a few times.
    if (/^NETWORK_|^SERVER_FAILED$/.test(err) && (a.resumes || 0) < 5) {
      const [d] = await chrome.downloads.search({ id: delta.id });
      if (d?.canResume) {
        a.resumes = (a.resumes || 0) + 1;
        setTimeout(() => {
          chrome.downloads.resume(delta.id).catch(() => failDownload(a, delta.id, err));
        }, 1500 * a.resumes);
        return;
      }
    }
    if (err !== 'USER_CANCELED' && a.retryUrl && !a.retried) {
      active.delete(delta.id);
      const [d] = await chrome.downloads.search({ id: delta.id });
      const h = await getHistory(a.key);
      retryViaBlob({ ...a, retried: true }, h?.file || d?.filename?.split(/[\\/]/).pop() || 'media');
      return;
    }
    await failDownload(a, delta.id, err);
  }
});

// ------------------------------------------------------------------ re-attaching downloads
// A browser download this worker isn't tracking: either a failed one the user resumed from the
// browser's download list, or one that kept running while the worker was restarted.

async function findRecordByDownload(id) {
  const [sess, loc] = await Promise.all([chrome.storage.session.get(null), chrome.storage.local.get(null)]);
  for (const [k, v] of Object.entries(sess)) if (k.startsWith('a:') && v?.dlIds?.includes(id)) return { where: 'a', rec: v };
  for (const [k, v] of Object.entries(loc)) if (k.startsWith('f:') && v?.dlIds?.includes(id)) return { where: 'f', rec: v };
  return null;
}

function rebuildJob(rec) {
  if (!rec?.item) return null;
  return {
    id: crypto.randomUUID(), tabId: null, frameId: 0, silent: true,
    post: rec.postMeta || { id: rec.post, title: rec.title, subreddit: rec.sub, permalink: rec.permalink },
    settings: { ...RMD.DEFAULTS }, total: 1, count: rec.count || 1, dlIds: rec.dlIds || [],
    results: new Map(), items: new Map([[rec.key, rec.item]]),
  };
}

const adopting = new Set();
async function adoptDownload(id, state, err) {
  if (!state || adopting.has(id)) return;
  adopting.add(id);
  try {
    const hit = await findRecordByDownload(id);
    if (!hit) return;
    const { rec } = hit;
    const key = rec.key;
    if (activeMeta.has(key) && hit.where === 'f') return; // a fresh job for this item is already running
    const job = rebuildJob(rec);
    if (!job) return;
    const a = { job, key, adopted: true };

    if (state === 'interrupted') {
      if (hit.where !== 'a') return; // already listed as failed
      inflight.add(key);
      activeMeta.set(key, { ...rec });
      await failDownload(a, id, err || 'INTERRUPTED');
      return;
    }
    // in_progress (resumed) or complete: put it back in progress, restore its history entry
    inflight.add(key);
    active.set(id, a);
    if (hit.where === 'f') await trackStart(job, rec.item, rec.dlIds);
    else activeMeta.set(key, { ...rec });
    const [d] = await chrome.downloads.search({ id });
    const h = await getHistory(key);
    await setHistory(key, {
      ...(h || {}),
      t: h?.t || rec.t || Date.now(), file: h?.file || rec.file || d?.filename?.split(/[\\/]/).pop() || '',
      downloadId: id, post: rec.post, title: rec.title, sub: rec.sub, permalink: rec.permalink,
      kind: rec.kind, thumb: rec.thumb, index: rec.index, count: rec.count, path: d?.filename || h?.path, hidden: false,
    });
    if (state === 'complete' || d?.state === 'complete') await completeDownload(a, id);
    else ensurePoll();
  } finally {
    adopting.delete(id);
  }
}

// On every worker start: in-progress records belong to jobs from a previous worker instance.
// Re-attach the ones whose browser download is still alive; mark the rest as failed.
(async function reconcile() {
  const sess = await chrome.storage.session.get(null);
  for (const [k, rec] of Object.entries(sess)) {
    if (!k.startsWith('a:') || activeMeta.has(rec?.key)) continue;
    const lastId = rec.dlIds?.[rec.dlIds.length - 1];
    const [d] = lastId != null ? await chrome.downloads.search({ id: lastId }) : [];
    if (d && (d.state === 'in_progress' || d.state === 'complete')) {
      await adoptDownload(lastId, d.state);
    } else {
      const job = rebuildJob(rec);
      if (!job) { await chrome.storage.session.remove(k).catch(noteError); continue; }
      inflight.add(rec.key);
      activeMeta.set(rec.key, { ...rec });
      const reason = d ? RMD.errors.downloadReason(d.error || 'INTERRUPTED') : 'Interrupted: the extension was restarted before the download started. Retry.';
      if (d) await failDownload({ job, key: rec.key }, lastId, d.error || 'INTERRUPTED');
      else { await delHistory(rec.key); finishItem(job, rec.key, 'error', { reason }); }
    }
  }
})();

function ensurePoll() {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    if (!active.size) { clearInterval(pollTimer); pollTimer = null; return; }
    const list = await chrome.downloads.search({ state: 'in_progress' });
    for (const d of list) {
      const a = active.get(d.id);
      if (a && d.totalBytes > 0 && !a.blobUrl) {
        emit(a.job, { key: a.key, state: 'saving', pct: d.bytesReceived / d.totalBytes, stage: 'Downloading' });
      }
    }
  }, 500);
}

// ------------------------------------------------------------------ context menu

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const which = info.menuItemId === MENU_ALL ? 'all' : 'single';
  const rg = /redgifs\.com\/(?:ifr|watch)\/([a-z0-9]+)/i.exec(info.frameUrl || info.pageUrl || '');
  const onRedgifs = /^https?:\/\/([^/]+\.)?redgifs\.com\//i.test(info.frameUrl || info.pageUrl || '');
  if (onRedgifs) {
    if (!rg) return;
    const id = rg[1].toLowerCase();
    // Ask the Reddit page that embeds this frame to handle it, so the file gets the post's name.
    const res = info.frameId ? await sendTab(tab.id, { type: 'menuClick', which, redgifsId: id }, 0) : null;
    if (!res?.handled) {
      runJob({
        tabId: tab.id, frameId: 0, silent: !res,
        post: { id, title: id, subreddit: 'redgifs' },
        items: [{ key: 'redgifs:' + id, kind: 'video', source: 'redgifs', rgId: id, ext: 'mp4', index: 1 }],
      });
    }
    return;
  }
  sendTab(tab.id, { type: 'menuClick', which }, info.frameId || 0);
});

// ------------------------------------------------------------------ messages

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return;
  const tabId = sender.tab?.id;
  switch (msg.type) {
    case 'menuState': {
      chrome.contextMenus.update(MENU_SINGLE, { visible: !!msg.single, title: msg.single || 'Download media' }, () => void chrome.runtime.lastError);
      chrome.contextMenus.update(MENU_ALL, { visible: !!msg.all, title: msg.all || 'Download all media in post' }, () => void chrome.runtime.lastError);
      return;
    }
    case 'download': {
      runJob({ tabId, frameId: sender.frameId, jobId: msg.jobId, post: msg.post, items: msg.items });
      sendResponse({ ok: true });
      return;
    }
    case 'check': {
      chrome.storage.local.get(msg.keys.map(HKEY)).then((r) => {
        const saved = {};
        for (const k of msg.keys) if (r[HKEY(k)]) saved[k] = true;
        for (const k of msg.keys) if (inflight.has(k)) saved[k] = 'busy';
        sendResponse({ saved });
      });
      return true;
    }
    case 'gifBytes': {
      // An animated GIF for the playback bar (src/content/gifbar.js): fetched here because the page
      // may not be allowed to read files from other hosts. Sent back as base64.
      (async () => {
        const r = await fetch(msg.url, { credentials: 'omit' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const MAX = 30 * 1048576;
        if (Number(r.headers.get('content-length')) > MAX) throw new Error('too big');
        const buf = new Uint8Array(await r.arrayBuffer());
        if (buf.length > MAX) throw new Error('too big');
        if (buf[0] !== 0x47 || buf[1] !== 0x49 || buf[2] !== 0x46) throw new Error('not a GIF');
        let s = '';
        for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        return { b64: btoa(s) };
      })().then(sendResponse, (e) => sendResponse({ error: String(e?.message || e) }));
      return true;
    }
    case 'reveal': {
      getHistory(msg.key).then(async (h) => {
        if (h?.downloadId != null) {
          const [d] = await chrome.downloads.search({ id: h.downloadId });
          if (d && d.exists !== false && d.state === 'complete') {
            // "Saved" buttons open the file: with the computer's own app if the browser allows it
            // (it can refuse when the click didn't come straight from the user), else in a tab.
            if (msg.open) {
              try {
                const p = chrome.downloads.open(h.downloadId);
                if (p?.then) await p;
                if (chrome.runtime.lastError) throw new Error(chrome.runtime.lastError.message);
                return sendResponse({ ok: true, how: 'app' });
              } catch { /* fall back to a browser tab */ }
              try {
                await chrome.tabs.create({ url: fileUrl(d.filename) });
                return sendResponse({ ok: true, how: 'tab' });
              } catch { /* fall back to the folder */ }
            }
            chrome.downloads.show(h.downloadId);
            return sendResponse({ ok: true, how: 'folder' });
          }
        }
        sendResponse({ ok: false, file: h?.file });
      });
      return true;
    }
    case 'retry': {
      // Retry failed items (from the popup). Grouped per post so file names stay consistent.
      const keys = msg.keys;
      chrome.storage.local.get(keys ? keys.map(FKEY) : null).then((all) => {
        const groups = new Map();
        for (const [k, v] of Object.entries(all)) {
          if (!k.startsWith('f:') || !v?.item || RMD.errors.isPermanent(v.reason)) continue;
          const pid = v.postMeta?.id || v.post || v.key;
          if (!groups.has(pid)) groups.set(pid, { post: v.postMeta || { id: pid, title: v.title, subreddit: v.sub }, items: [] });
          groups.get(pid).items.push(v.item);
        }
        for (const g of groups.values()) runJob({ tabId: null, frameId: 0, silent: true, post: g.post, items: g.items });
        sendResponse({ ok: true, count: [...groups.values()].reduce((a, g) => a + g.items.length, 0) });
      });
      return true;
    }
    case 'cancel': {
      const keys = msg.keys || [...activeMeta.keys(), ...slotWaiters.map((w) => w.key)];
      for (const k of keys) {
        let found = false;
        for (const [id, a] of active) if (a.key === k) { chrome.downloads.cancel(id).catch(() => {}); found = true; }
        if (!found && cancelWaiting(k)) found = true;
        if (!found) {
          // Still being fetched (a v.redd.it video being downloaded and merged): stop it now.
          cancelReq.add(k);
          for (const [reqId, r] of offscreenReqs) if (r.key === k) chrome.runtime.sendMessage({ target: 'offscreen', type: 'abort', reqId }).catch(() => {});
        }
      }
      sendResponse({ ok: true });
      return;
    }
    case 'clearFailed': {
      const p = msg.keys ? Promise.resolve(msg.keys.map(FKEY))
        : chrome.storage.local.get(null).then((all) => Object.keys(all).filter((k) => k.startsWith('f:')));
      p.then((ks) => chrome.storage.local.remove(ks)).then(() => sendResponse({ ok: true }), (e) => { noteError(e); sendResponse({ ok: false, error: RMD.errors.friendly(e) }); });
      return true;
    }
    case 'forget': {
      Promise.all(msg.keys.map(delHistory)).then(() => sendResponse({ ok: true }));
      return true;
    }
    case 'size': {
      itemSize(msg.item).then((size) => sendResponse({ size }), () => sendResponse({ size: null }));
      return true;
    }
    case 'offscreenProgress': {
      const r = offscreenReqs.get(msg.reqId);
      if (r) emit(r.job, { key: r.key, state: 'progress', pct: msg.pct, stage: msg.stage });
      return;
    }
    case 'openOptions': {
      chrome.runtime.openOptionsPage();
      return;
    }
  }
});
