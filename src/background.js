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

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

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
    author: post.author || '',
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`,
    index: idx,
    count: String(count),
    mediaid: item.mediaId || '',
  };
  let tpl = settings.template || RMD.DEFAULTS.template;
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
    if (!r.ok) throw new Error(`RedGIFs API error (HTTP ${r.status})`);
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

function emit(job, payload) {
  if (job.silent) return;
  sendTab(job.tabId, { type: 'job', jobId: job.id, ...payload }, job.frameId);
}

function finishItem(job, key, status, extra = {}) {
  if (job.results.has(key)) return;
  job.results.set(key, status);
  inflight.delete(key);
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

async function startDownload(job, item, url, filename, extra = {}) {
  const id = await chrome.downloads.download({
    url,
    filename,
    saveAs: job.settings.saveAs,
    conflictAction: 'uniquify',
  });
  if (id === undefined) throw new Error(chrome.runtime.lastError?.message || 'Download was blocked');
  active.set(id, { job, key: item.key, ...extra });
  const h = await getHistory(item.key);
  if (h) await setHistory(item.key, { ...h, downloadId: id });
  emit(job, { key: item.key, state: 'saving', pct: extra.blobUrl ? 1 : 0, stage: 'Saving' });
  ensurePoll();
  return id;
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
  });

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
      await startDownload(job, item, item.url, filename, { retryUrl: item.url });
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

chrome.downloads.onChanged.addListener(async (delta) => {
  const a = active.get(delta.id);
  if (!a) return;
  const state = delta.state?.current;
  if (delta.filename?.current) {
    const h = await getHistory(a.key);
    if (h) await setHistory(a.key, { ...h, path: delta.filename.current });
  }
  if (state === 'complete') {
    active.delete(delta.id);
    revokeBlob(a.blobUrl);
    finishItem(a.job, a.key, 'done', { downloadId: delta.id });
    offscreenMaybeClose();
  } else if (state === 'interrupted') {
    active.delete(delta.id);
    revokeBlob(a.blobUrl);
    const err = delta.error?.current || 'INTERRUPTED';
    const userCanceled = err === 'USER_CANCELED';
    if (!userCanceled && a.retryUrl && !a.retried) {
      const [d] = await chrome.downloads.search({ id: delta.id });
      const h = await getHistory(a.key);
      retryViaBlob({ ...a, retried: true }, h?.file || d?.filename?.split(/[\\/]/).pop() || 'media');
      return;
    }
    await delHistory(a.key);
    finishItem(a.job, a.key, 'error', { reason: userCanceled ? 'Canceled' : `Download failed (${err})` });
    offscreenMaybeClose();
  }
});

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
