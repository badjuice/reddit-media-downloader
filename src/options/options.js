'use strict';
const $ = (id) => document.getElementById(id);
const TOKENS = ['subreddit', 'title', 'id', 'author', 'date', 'time', 'index', 'mediaid'];
const SAMPLE = { subreddit: 'aww', title: 'My cat discovered the printer', id: '1h2x3yz', author: 'someone', date: '2026-11-29', time: '143005', index: '01', mediaid: 'k9f2ab7c' };
let settings;
let flagTimer;

function flashSaved() {
  $('savedFlag').textContent = 'Saved';
  $('savedFlag').classList.add('on');
  clearTimeout(flagTimer);
  flagTimer = setTimeout(() => $('savedFlag').classList.remove('on'), 1200);
}

async function save(patch) {
  Object.assign(settings, patch);
  await chrome.storage.sync.set(patch);
  flashSaved();
  syncUi();
}

function renderPreview() {
  const clean = (s) => s.replace(/[<>:"\\|?*]/g, ' ').trim();
  const name = (settings.template || '').replace(/\{(\w+)\}/g, (m, k) => (k in SAMPLE ? SAMPLE[k] : m));
  const parts = [settings.folder, name].map((s) => clean(s || '')).filter(Boolean);
  $('preview').textContent = 'Downloads/' + parts.join('/').replace(/\/+/g, '/') + '.mp4';
}

function syncUi() {
  for (const id of ['preventDuplicates', 'allowIfDeleted', 'hoverButton', 'saveAs']) $(id).checked = !!settings[id];
  $('allowIfDeleted').disabled = !settings.preventDuplicates;
  for (const seg of document.querySelectorAll('.seg')) {
    for (const b of seg.querySelectorAll('button')) b.setAttribute('aria-checked', String(settings[seg.dataset.key] === b.dataset.v));
  }
  renderPreview();
}

async function init() {
  settings = await RMD.getSettings();
  $('folder').value = settings.folder;
  $('template').value = settings.template;
  syncUi();

  let t;
  for (const id of ['folder', 'template']) {
    $(id).addEventListener('input', () => {
      settings[id] = $(id).value;
      renderPreview();
      clearTimeout(t);
      t = setTimeout(() => save({ [id]: $(id).value.trim() || (id === 'template' ? RMD.DEFAULTS.template : '') }), 400);
    });
  }
  for (const id of ['preventDuplicates', 'allowIfDeleted', 'hoverButton', 'saveAs']) {
    $(id).addEventListener('change', () => save({ [id]: $(id).checked }));
  }
  for (const seg of document.querySelectorAll('.seg')) {
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) save({ [seg.dataset.key]: b.dataset.v });
    });
  }
  for (const tok of TOKENS) {
    const c = document.createElement('button');
    c.type = 'button';
    c.className = 'chip';
    c.textContent = `{${tok}}`;
    c.addEventListener('click', () => {
      const el = $('template');
      const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? s;
      el.setRangeText(`{${tok}}`, s, e, 'end');
      el.focus();
      el.dispatchEvent(new Event('input'));
    });
    $('chips').appendChild(c);
  }
  initHistory();
}

// ---------------------------------------------------------------- history

let all = [];
let shown = 100;

async function loadHistory() {
  const data = await chrome.storage.local.get(null);
  all = Object.entries(data)
    .filter(([k]) => k.startsWith('h:'))
    .map(([k, v]) => ({ key: k.slice(2), ...v }))
    .sort((a, b) => (b.t || 0) - (a.t || 0));
  renderHistory();
}

function renderHistory() {
  const q = $('search').value.trim().toLowerCase();
  const list = q ? all.filter((h) => `${h.title} ${h.sub} ${h.file} ${h.key}`.toLowerCase().includes(q)) : all;
  $('hCount').textContent = all.length ? String(all.length) : '';
  $('empty').hidden = list.length > 0;
  $('empty').textContent = all.length ? 'No matches.' : 'Nothing downloaded yet.';
  const ul = $('history');
  ul.textContent = '';
  for (const h of list.slice(0, shown)) {
    const li = document.createElement('li');
    const kind = h.kind || (h.key.startsWith('img:') ? 'image' : 'video');
    const k = document.createElement('span');
    k.className = 'k ' + kind;
    k.textContent = kind === 'video' ? 'VID' : kind === 'gif' ? 'GIF' : 'IMG';
    const meta = document.createElement('div');
    meta.className = 'meta';
    const a = document.createElement('a');
    a.textContent = h.title || h.key;
    if (h.permalink) { a.href = 'https://www.reddit.com' + h.permalink; a.target = '_blank'; a.rel = 'noopener'; }
    const small = document.createElement('small');
    const when = h.t ? new Date(h.t).toLocaleString() : '';
    small.textContent = [h.sub && 'r/' + h.sub, when, h.file].filter(Boolean).join(' · ');
    small.title = h.path || h.file || '';
    meta.append(a, small);
    const rm = document.createElement('button');
    rm.className = 'rm';
    rm.textContent = 'Forget';
    rm.title = 'Remove from history so it can be downloaded again';
    rm.addEventListener('click', () => chrome.storage.local.remove('h:' + h.key));
    li.append(k, meta, rm);
    ul.appendChild(li);
  }
  $('more').hidden = list.length <= shown;
}

function initHistory() {
  loadHistory();
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && Object.keys(ch).some((k) => k.startsWith('h:'))) loadHistory();
  });
  $('search').addEventListener('input', () => { shown = 100; renderHistory(); });
  $('more').addEventListener('click', () => { shown += 200; renderHistory(); });
  $('clear').addEventListener('click', () => {
    if (!all.length) return;
    $('cCount').textContent = String(all.length);
    $('confirm').hidden = false;
  });
  $('cNo').addEventListener('click', () => ($('confirm').hidden = true));
  $('cYes').addEventListener('click', async () => {
    await chrome.storage.local.remove(all.map((h) => 'h:' + h.key));
    $('confirm').hidden = true;
  });
  $('export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(all, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    chrome.downloads.download({ url, filename: `${stamp}_reddit-media-downloader-history.json`, saveAs: true })
      .finally(() => setTimeout(() => URL.revokeObjectURL(url), 60000));
  });
}

init();
