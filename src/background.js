/* Service worker: context menu, download orchestration, duplicate history. */
importScripts('shared/settings.js');

const MENU_SINGLE = 'rmd-single';
const MENU_ALL = 'rmd-all';
const MENU_PATTERNS = ['*://*.reddit.com/*', '*://*.redgifs.com/*'];
const OFFSCREEN_URL = 'src/offscreen/offscreen.html';
const HKEY = (k) => 'h:' + k;

// ------------------------------------------------------------------ setup

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    const base = { contexts: ['all'], documentUrlPatterns: MENU_PATTERNS, visible: false };
    chrome.contextMenus.create({ ...base, id: MENU_SINGLE, title: 'Download media' });
    chrome.contextMenus.create({ ...base, id: MENU_ALL, title: 'Download all media in post' });
  });
});

// The toolbar button opens the popup download manager (src/popup).

// ------------------------------------------------------------------ helpers

function sendTab(tabId, msg, frameId = 0) {
  if (tabId == null || tabId < 0) return Promise.resolve(undefined);
  return chrome.tabs.sendMessage(tabId, msg, { frameId }).catch(() => undefined);
}

async function getHistory(key) {
  const r = await chrome.storage.local.get(HKEY(key));
  return r[HKEY(key)] || null;
}
const setHistory = (key, v) => chrome.storage.local.set({ [HKEY(key)]: v });
const delHistory = (key) => chrome.storage.local.remove(HKEY(key));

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
  await chrome.storage.session.set({ rgTok: { token, exp: Date.now() + 12 * 3600e3 } });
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
    chrome.storage.session.set({ [AKEY(item.key)]: rec }),
    chrome.storage.local.remove(FKEY(item.key)),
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
    });
  }
}

function emit(job, payload) {
  if (payload.key && (payload.state === 'progress' || payload.state === 'saving')) trackProgress(payload.key, payload.pct, payload.stage);
  if (job.silent) return;
  sendTab(job.tabId, { type: 'job', jobId: job.id, ...payload }, job.frameId);
}

function finishItem(job, key, status, extra = {}) {
  if (job.results.has(key)) return;
  job.results.set(key, status);
  inflight.delete(key);
  trackEnd(job, key, status, extra);
  emit(job, { key, state: status, ...extra });
  if (job.results.size === job.total) {
    const sum = { done: 0, skipped: 0, failed: 0 };
    for (const s of job.results.values()) sum[s === 'done' ? 'done' : s === 'skipped' ? 'skipped' : 'failed']++;
    emit(job, { state: 'end', summary: sum });
    if (job.silent) {
      chrome.action.setBadgeBackgroundColor({ color: sum.failed ? '#dc2626' : '#16a34a' });
      chrome.action.setBadgeText({ text: sum.failed ? '!' : '✓' });
      setTimeout(() => chrome.action.setBadgeText({ text: '' }), 4000);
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
    finishItem(job, key, 'error', { reason: String(e?.message || e) });
  }
}

async function runJob({ tabId, frameId, jobId, post, items, silent }) {
  const settings = await RMD.getSettings();
  const job = {
    id: jobId || crypto.randomUUID(),
    tabId, frameId, post, settings, silent,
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
  for (const item of items) await processItem(job, item);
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
    finishItem(job, key, 'error', { reason: String(e?.message || e) });
  }
}

async function completeDownload(a, id) {
  active.delete(id);
  revokeBlob(a.blobUrl);
  const h = await getHistory(a.key);
  if (h) await setHistory(a.key, { ...h, downloadId: id, tDone: Date.now() });
  finishItem(a.job, a.key, 'done', { downloadId: id });
  offscreenMaybeClose();
  maybeRestoreBrowserUi();
}

async function failDownload(a, id, err) {
  active.delete(id);
  revokeBlob(a.blobUrl);
  const userCanceled = err === 'USER_CANCELED';
  const h = await getHistory(a.key);
  await delHistory(a.key);
  finishItem(a.job, a.key, 'error', {
    reason: userCanceled ? 'Canceled' : `Download failed (${err})${a.retryUrl ? ' for ' + String(a.retryUrl).split('?')[0] : ''}`,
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
      if (!job) { await chrome.storage.session.remove(k); continue; }
      inflight.add(rec.key);
      activeMeta.set(rec.key, { ...rec });
      const reason = d ? `Download failed (${d.error || 'INTERRUPTED'})` : 'Interrupted: the extension was restarted before the download started';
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
    case 'reveal': {
      getHistory(msg.key).then(async (h) => {
        if (h?.downloadId != null) {
          const [d] = await chrome.downloads.search({ id: h.downloadId });
          if (d && d.exists !== false && d.state === 'complete') {
            chrome.downloads.show(h.downloadId);
            return sendResponse({ ok: true });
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
          if (!k.startsWith('f:') || !v?.item) continue;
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
      const keys = msg.keys || [...activeMeta.keys()];
      for (const k of keys) {
        let found = false;
        for (const [id, a] of active) if (a.key === k) { chrome.downloads.cancel(id).catch(() => {}); found = true; }
        if (!found) cancelReq.add(k);
      }
      sendResponse({ ok: true });
      return;
    }
    case 'clearFailed': {
      const p = msg.keys ? Promise.resolve(msg.keys.map(FKEY))
        : chrome.storage.local.get(null).then((all) => Object.keys(all).filter((k) => k.startsWith('f:')));
      p.then((ks) => chrome.storage.local.remove(ks)).then(() => sendResponse({ ok: true }));
      return true;
    }
    case 'forget': {
      Promise.all(msg.keys.map(delHistory)).then(() => sendResponse({ ok: true }));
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
