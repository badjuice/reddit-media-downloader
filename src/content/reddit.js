/* Reddit page logic: finds posts/media under the pointer, drives the hover pill, context menu and jobs. */
(function () {
  'use strict';
  if (window.top !== window) return;

  const { ui } = RMD;
  let settings = { ...RMD.DEFAULTS };
  RMD.getSettings().then((s) => { settings = s; });

  const resolved = new Map(); // postId -> {meta, items} (sync view of resolver results)
  const saved = new Map(); // media key -> true
  const keyState = new Map(); // media key -> {state: 'busy'|'done'|'error', pct, stage, reason}
  const jobs = new Map(); // jobId -> job
  const noMedia = new Set(); // post ids with nothing downloadable
  const mediaCache = new WeakMap(); // post element -> {el, t}

  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => undefined);
  const KIND_WORD = { video: 'video', gif: 'GIF', image: 'image' };
  const KIND_LABEL = { video: 'Video', gif: 'GIF', image: 'Image' };

  // ================================================================ DOM

  function isPostEl(el) {
    if (!(el instanceof Element)) return false;
    if (el.localName === 'shreddit-post') return true;
    return el.classList.contains('thing') && (el.getAttribute('data-fullname') || '').startsWith('t3_');
  }

  function postFromPath(path) {
    for (const el of path) if (isPostEl(el)) return el;
    return null;
  }

  function postIdOf(el) {
    const raw = el.getAttribute('id') || el.getAttribute('data-fullname') || el.getAttribute('post-id') || '';
    const m = /t3_([a-z0-9]+)/i.exec(raw);
    if (m) return m[1];
    const p = /\/comments\/([a-z0-9]+)/i.exec(el.getAttribute('permalink') || el.getAttribute('data-permalink') || '');
    return p ? p[1] : null;
  }

  const postIdFromUrl = () => /\/comments\/([a-z0-9]+)/i.exec(location.pathname)?.[1] || null;

  function closestComposed(el, pred) {
    for (let n = el; n; n = n.parentNode || n.host) {
      if (n instanceof Element && pred(n)) return n;
    }
    return null;
  }

  function deepQueryAll(root, sel, out = [], depth = 0) {
    for (const e of root.querySelectorAll(sel)) out.push(e);
    if (depth < 4) for (const e of root.querySelectorAll('*')) if (e.shadowRoot) deepQueryAll(e.shadowRoot, sel, out, depth + 1);
    return out;
  }

  const area = (r) => Math.max(0, r.width) * Math.max(0, r.height);
  const inside = (x, y, r, slop = 0) => x >= r.left - slop && x <= r.right + slop && y >= r.top - slop && y <= r.bottom + slop;

  const HOST_SEL = 'gallery-carousel, shreddit-player, shreddit-player-2, shreddit-embed, shreddit-aspect-ratio';
  function findMediaEl(post) {
    const c = mediaCache.get(post);
    if (c && c.el.isConnected && Date.now() - c.t < 1500 && area(c.el.getBoundingClientRect()) > 0) return c.el;
    let best = null, bestA = 0;
    const consider = (el, min) => {
      const a = area(el.getBoundingClientRect());
      if (a >= min && a > bestA) { best = el; bestA = a; }
    };
    for (const el of post.querySelectorAll(HOST_SEL)) consider(el, 160 * 100);
    if (!best) for (const el of deepQueryAll(post, 'video, iframe, img')) consider(el, 160 * 100);
    if (best) mediaCache.set(post, { el: best, t: Date.now() });
    return best;
  }

  function matchItem(el, items) {
    if (!el) return null;
    const s = [el.currentSrc, el.src, el.getAttribute?.('srcset'), el.poster, el.getAttribute?.('src')].filter(Boolean).join(' ');
    if (!s) return null;
    for (const it of items) if (it.mediaId && s.includes(it.mediaId)) return it;
    for (const it of items) if (it.rgId && s.toLowerCase().includes(it.rgId)) return it;
    return null;
  }

  // The gallery slide that is most visible inside the media box.
  function visibleItem(mediaEl, items) {
    if (items.length < 2) return items[0];
    const mr = mediaEl.getBoundingClientRect();
    let best = null, bestA = 0;
    const els = deepQueryAll(mediaEl, 'img, video');
    if (mediaEl.matches('img, video')) els.push(mediaEl);
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const a = Math.max(0, Math.min(r.right, mr.right) - Math.max(r.left, mr.left)) *
        Math.max(0, Math.min(r.bottom, mr.bottom) - Math.max(r.top, mr.top));
      if (a > bestA) {
        const it = matchItem(el, items);
        if (it) { best = it; bestA = a; }
      }
    }
    return best || items[0];
  }

  let headerCache = { t: 0, v: 0 };
  function topInset() {
    if (Date.now() - headerCache.t < 1000) return headerCache.v;
    let v = 0;
    const h = document.querySelector('reddit-header-large, reddit-header-small, header.v2, #header-bottom-right');
    if (h) {
      const r = h.getBoundingClientRect();
      const pos = getComputedStyle(h).position;
      if ((pos === 'fixed' || pos === 'sticky' || h.localName.startsWith('reddit-header')) && r.bottom > 0 && r.bottom < 140) v = r.bottom;
    }
    headerCache = { t: Date.now(), v };
    return v;
  }

  // ================================================================ state

  async function resolve(id) {
    const data = await RMD.resolvePost(id, settings);
    resolved.set(id, data);
    if (!data.items.length) noMedia.add(id);
    return data;
  }

  async function refreshSaved(keys) {
    if (!keys.length) return;
    const res = await send({ type: 'check', keys });
    for (const k of keys) {
      if (res?.saved?.[k]) saved.set(k, true);
      else saved.delete(k);
    }
  }

  // Keep "saved" badges in sync with history changes from any tab or the options page.
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync') { RMD.getSettings().then((s) => { settings = s; renderPill(); }); return; }
    if (areaName !== 'local') return;
    let touched = false;
    for (const [k, ch] of Object.entries(changes)) {
      // A failure retried or cleared from the popup: drop the red state here too.
      if (k.startsWith('f:') && !ch.newValue) {
        const key = k.slice(2);
        if (keyState.get(key)?.state === 'error') { keyState.delete(key); touched = true; }
        continue;
      }
      if (!k.startsWith('h:')) continue;
      const key = k.slice(2);
      if (ch.newValue) saved.set(key, true);
      else { saved.delete(key); if (keyState.get(key)?.state === 'done') keyState.delete(key); }
      touched = true;
    }
    if (touched) renderPill();
  });

  function stateOf(key) {
    const s = keyState.get(key);
    if (s?.state === 'busy') return { state: 'busy', pct: s.pct, stage: s.stage };
    if (s?.state === 'error') return { state: 'error', reason: s.reason };
    if (s?.state === 'done') return { state: 'done' };
    if (saved.get(key)) return { state: 'saved' };
    return { state: 'idle' };
  }

  // ================================================================ hover pill

  let cur = null; // {post, id, mediaEl, item}
  const pointer = { x: -1, y: -1, path: [] };
  let moveRaf = 0, followRaf = 0, hideTimer = 0, lastIdxCheck = 0;

  function onPointer(e) {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.path = e.composedPath();
    if (!moveRaf) moveRaf = requestAnimationFrame(evaluateHover);
  }
  document.addEventListener('pointermove', onPointer, { capture: true, passive: true });
  document.addEventListener('pointerover', onPointer, { capture: true, passive: true });

  function evaluateHover() {
    moveRaf = 0;
    if (!settings.hoverButton) return hidePill(true);
    if (pointer.path.some((n) => ui.pill.isHost(n))) return cancelHide();
    const post = postFromPath(pointer.path);
    const id = post && postIdOf(post);
    if (post && id && !noMedia.has(id)) {
      const mediaEl = findMediaEl(post);
      if (mediaEl && inside(pointer.x, pointer.y, mediaEl.getBoundingClientRect(), 4)) return activate(post, id, mediaEl);
    }
    if (cur) scheduleHide();
  }

  function activate(post, id, mediaEl) {
    cancelHide();
    if (cur && cur.post === post) { cur.mediaEl = mediaEl; return; }
    cur = { post, id, mediaEl, item: null, content: null, contentT: 0 };
    renderPill(); // shows a spinner until the post data is in
    placePill();  // position before revealing, so it never flashes elsewhere
    ui.pill.show();
    follow();
    const c = cur;
    resolve(id)
      .then(async (data) => {
        if (!data.items.length) { if (cur === c) hidePill(true); return; }
        c.item = visibleItem(c.mediaEl, data.items);
        await refreshSaved(data.items.map((i) => i.key));
        if (cur === c) renderPill();
      })
      .catch((err) => { c.error = err; if (cur === c) renderPill(); });
  }

  const rectOf = (l, t, r, b) => ({ left: l, top: t, right: r, bottom: b, width: r - l, height: b - t });
  function intersect(a, b) {
    const l = Math.max(a.left, b.left), t = Math.max(a.top, b.top), r = Math.min(a.right, b.right), bt = Math.min(a.bottom, b.bottom);
    return r - l > 0 && bt - t > 0 ? rectOf(l, t, r, bt) : null;
  }

  // The area where media can actually be seen: the media box, clipped to the post card
  // (gallery tracks can be much wider than the card, with off-screen slides).
  function clipRect() {
    const b = cur.mediaEl.getBoundingClientRect();
    return intersect(b, cur.post.getBoundingClientRect()) || b;
  }

  // Reddit wraps media in a box that also holds a blurred backdrop and
  // letterbox bars. Find the element actually showing the picture.
  function pickContentEl(box, clip) {
    if (box.localName === 'iframe' || box.localName === 'video') return box;
    const els = deepQueryAll(box, 'img, video, iframe');
    if (box.matches('img')) els.push(box);
    let best = null, bestA = 0;
    for (const el of els) {
      const v = intersect(el.getBoundingClientRect(), clip);
      const vis = v ? v.width * v.height : 0;
      if (vis < 40 * 40) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || +cs.opacity === 0) continue;
      if (/blur\(/.test(cs.filter) || /blur/i.test(el.className?.baseVal ?? el.className ?? '') ||
          /blur\(/.test(getComputedStyle(el.parentElement || el).filter)) continue;
      if (vis > bestA) { best = el; bestA = vis; }
    }
    return best;
  }

  // Where the picture is drawn inside its element (object-fit letterboxing), unclipped.
  function drawnRect(el) {
    const r = el.getBoundingClientRect();
    const iw = el.videoWidth || el.naturalWidth, ih = el.videoHeight || el.naturalHeight;
    if (iw && ih && r.width && r.height) {
      const fit = getComputedStyle(el).objectFit;
      if (el.localName === 'video' ? fit !== 'fill' && fit !== 'cover' : fit === 'contain' || fit === 'scale-down') {
        const s = Math.min(r.width / iw, r.height / ih, fit === 'scale-down' ? 1 : Infinity);
        const w = iw * s, h = ih * s;
        const l = r.left + (r.width - w) / 2, t = r.top + (r.height - h) / 2;
        return rectOf(l, t, l + w, t + h);
      }
    }
    return rectOf(r.left, r.top, r.right, r.bottom);
  }

  // Anchor the button to the top-left (or top-right) corner of the picture on screen.
  // While a gallery slides, the picture is only partly in view: keep the last position
  // until the new picture has settled, then glide to its corner.
  function placePill() {
    if (!cur) return null;
    const clip = clipRect();
    const now = performance.now();
    if (!cur.content || !cur.content.isConnected || now - cur.contentT > 120) {
      cur.content = pickContentEl(cur.mediaEl, clip);
      cur.contentT = now;
    }
    let animate = false;
    if (cur.content) {
      const full = drawnRect(cur.content);
      const vis = intersect(full, clip);
      const settled = vis &&
        vis.width >= Math.min(full.width, clip.width) - 2 &&
        vis.height >= Math.min(full.height, clip.height) - 2;
      if (settled && vis.width >= 40 && vis.height >= 30) {
        const a = { dl: vis.left - clip.left, dt: vis.top - clip.top, dr: clip.right - vis.right, db: clip.bottom - vis.bottom };
        const p = cur.anchor;
        if (!p || Math.abs(p.dl - a.dl) > 1 || Math.abs(p.dt - a.dt) > 1 || Math.abs(p.dr - a.dr) > 1 || Math.abs(p.db - a.db) > 1) {
          animate = !!p && cur.anchorSize === `${Math.round(clip.width)}x${Math.round(clip.height)}`;
          cur.anchor = a;
        }
        cur.anchorSize = `${Math.round(clip.width)}x${Math.round(clip.height)}`;
      }
    }
    const a = cur.anchor;
    const r = a ? rectOf(clip.left + a.dl, clip.top + a.dt, clip.right - a.dr, clip.bottom - a.db) : clip;
    ui.pill.place(r, settings.hoverCorner, topInset(), animate);
    return r;
  }

  function follow() {
    cancelAnimationFrame(followRaf);
    const step = () => {
      if (!cur) return;
      const el = cur.mediaEl;
      const r = el.getBoundingClientRect();
      if (!el.isConnected || area(r) === 0) return hidePill(true);
      placePill();
      if (!inside(pointer.x, pointer.y, clipRect(), 4) && !pointer.path.some((n) => ui.pill.isHost(n))) scheduleHide();
      const data = resolved.get(cur.id);
      if (data && data.items.length > 1 && performance.now() - lastIdxCheck > 200) {
        lastIdxCheck = performance.now();
        const it = visibleItem(el, data.items);
        if (it !== cur.item) { cur.item = it; renderPill(); }
      }
      followRaf = requestAnimationFrame(step);
    };
    followRaf = requestAnimationFrame(step);
  }

  function scheduleHide() {
    if (hideTimer) return;
    hideTimer = setTimeout(() => hidePill(true), 280);
  }
  function cancelHide() { clearTimeout(hideTimer); hideTimer = 0; }
  function hidePill(reset) {
    cancelHide();
    ui.pill.hide();
    if (reset) { cur = null; cancelAnimationFrame(followRaf); }
  }

  function pctLabel(s) {
    return s.pct != null && isFinite(s.pct) && s.pct > 0 ? `${Math.round(Math.min(1, s.pct) * 100)}%` : s.stage === 'Merging audio & video' ? 'Merging' : '…';
  }

  function renderPill() {
    if (!cur) return;
    const data = resolved.get(cur.id);
    const btns = [];
    if (cur.error) {
      btns.push({ id: 'retry', icon: 'download', label: 'Retry', state: 'error', title: `Couldn't load this post: ${cur.error.message || cur.error}` });
    } else if (!data) {
      btns.push({ id: 'one', icon: 'download', label: '', state: 'loading', title: 'Loading post…' });
    } else {
      const items = data.items;
      const it = cur.item || items[0];
      const s = stateOf(it.key);
      const kindLabel = KIND_LABEL[it.kind] || 'Media';
      const label = items.length > 1 ? `${it.index}/${items.length}` : kindLabel;
      // Fixed label width so the pill doesn't change size as you swipe or as progress ticks.
      const minCh = items.length > 1 ? String(items.length).length * 2 + 1 : 4;
      const one = { id: 'one', icon: it.kind, state: s.state, label, minCh };
      if (s.state === 'busy') { one.label = pctLabel(s); one.title = s.stage || 'Downloading…'; }
      else if (s.state === 'saved') { one.label = items.length > 1 ? label : 'Saved'; one.title = 'Already downloaded. Click to show in folder.'; }
      else if (s.state === 'done') { one.label = items.length > 1 ? label : 'Saved'; one.title = 'Downloaded. Click to show in folder.'; }
      else if (s.state === 'error') { one.title = `Failed: ${s.reason || 'unknown error'}. Click to retry.`; }
      else one.title = items.length > 1 ? `Download this ${KIND_WORD[it.kind] || 'item'} (${it.index} of ${items.length})` : `Download ${KIND_WORD[it.kind] || 'media'}`;
      btns.push(one);

      if (items.length > 1) {
        const states = items.map((i) => stateOf(i.key));
        const busy = states.filter((x) => x.state === 'busy');
        const have = states.filter((x) => x.state === 'saved' || x.state === 'done').length;
        const failed = states.filter((x) => x.state === 'error').length;
        const all = { id: 'all', icon: 'stack', state: 'idle', label: `All ${items.length}`, minCh: 6 };
        if (busy.length) {
          const pct = states.reduce((a, x) => a + (x.state === 'busy' ? (x.pct || 0) : x.state === 'idle' ? 0 : 1), 0) / items.length;
          Object.assign(all, { state: 'busy', pct, label: `${Math.round(pct * 100)}%`, title: `Downloading ${busy.length} of ${items.length}…` });
        } else if (have === items.length) {
          Object.assign(all, { state: 'saved', label: 'All', title: 'Every item in this post is already downloaded' });
        } else {
          all.title = `Download the ${items.length - have} item${items.length - have > 1 ? 's' : ''} not saved yet` +
            (have ? ` (${have} already saved)` : '') + (failed ? `, retrying ${failed} that failed` : '');
        }
        btns.push(all);
        btns.push({ id: 'more', icon: 'more', state: 'idle', label: '', title: 'Show every item in this post' });
      }
    }
    ui.pill.render(btns);
    renderGrid(data);
  }

  function renderGrid(data) {
    if (!cur || !data || data.items.length < 2) return ui.grid.render(null);
    const items = data.items;
    const cnt = { saved: 0, error: 0, busy: 0 };
    const cells = items.map((it) => {
      const s = stateOf(it.key);
      const state = s.state === 'loading' ? 'idle' : s.state;
      if (state === 'saved' || state === 'done') cnt.saved++;
      else if (state === 'error') cnt.error++;
      else if (state === 'busy') cnt.busy++;
      const word = KIND_LABEL[it.kind] || 'Item';
      const title = `${it.index}. ${word}: ` + (
        state === 'saved' || state === 'done' ? 'downloaded (click to show in folder)'
          : state === 'error' ? `failed: ${s.reason || 'unknown error'} (click to retry)`
          : state === 'busy' ? (s.stage || 'downloading…')
          : 'click to download');
      return { key: it.key, index: it.index, thumb: it.thumb, kind: it.kind, state, pct: s.pct, current: it === cur.item, title };
    });
    const parts = [];
    if (cnt.saved) parts.push(`<span class="ok">${cnt.saved} saved</span>`);
    if (cnt.error) parts.push(`<span class="bad">${cnt.error} failed</span>`);
    if (cnt.busy) parts.push(`${cnt.busy} downloading`);
    const left = items.length - cnt.saved - cnt.busy;
    if (left && !cnt.busy) parts.push(`${left} to go`);
    ui.grid.render({ title: `${items.length} items`, summaryHtml: parts.join(' · '), items: cells });
  }

  ui.grid.onClick = async (key) => {
    const c = cur;
    const data = c && resolved.get(c.id);
    const it = data?.items.find((i) => i.key === key);
    if (!it) return;
    const s = stateOf(key).state;
    if (s === 'busy') return;
    if (s === 'saved' || s === 'done') return reveal(key, data, [it]);
    startJob(data, [it], { origin: 'grid' });
  };

  ui.pill.onClick = async (id) => {
    const c = cur;
    if (!c) return;
    if (id === 'retry') { c.error = null; renderPill(); try { await resolve(c.id); } catch (e) { c.error = e; } return renderPill(); }
    let data;
    try { data = resolved.get(c.id) || (await resolve(c.id)); } catch (e) { return ui.toast({ kind: 'error', title: "Couldn't load this post", msg: String(e.message || e) }); }
    if (!data.items.length) return ui.toast({ kind: 'warn', title: 'Nothing to download', msg: 'No video, GIF or image was found in this post.' });
    if (id === 'one') {
      const it = c.item || data.items[0];
      const s = stateOf(it.key);
      if (s.state === 'busy') return;
      if (s.state === 'saved' || s.state === 'done') return reveal(it.key, data, [it]);
      startJob(data, [it], { origin: 'pill' });
    } else if (id === 'all') {
      const states = data.items.map((i) => stateOf(i.key).state);
      if (states.some((s) => s === 'busy')) return;
      if (states.every((s) => s === 'saved' || s === 'done')) return reveal(data.items[0].key, data, data.items);
      startJob(data, data.items, { origin: 'pill' });
    }
  };

  async function reveal(key, data, items) {
    const r = await send({ type: 'reveal', key });
    if (r?.ok) return;
    ui.toast({
      kind: 'warn',
      title: 'Already downloaded',
      msg: r?.file ? `Saved before as ${r.file}, but the file isn't in the browser's download list anymore.` : 'This was saved before.',
      actions: [{ label: 'Download again', onClick: () => redownload(data, items) }],
    });
  }

  async function redownload(data, items) {
    await send({ type: 'forget', keys: items.map((i) => i.key) });
    items.forEach((i) => { saved.delete(i.key); keyState.delete(i.key); });
    startJob(data, items, { origin: 'menu' });
  }

  // ================================================================ jobs

  function startJob(data, items, { origin }) {
    const jobId = crypto.randomUUID();
    const job = {
      id: jobId, data, items, origin,
      progress: new Map(), results: new Map(), warnings: [], errors: [],
      toast: null,
    };
    // Toast only when the pill alone wouldn't tell the story.
    const needsToast = origin === 'menu' || items.length > 1 || items.some((i) => i.source === 'vreddit');
    if (needsToast) {
      job.toast = ui.toast({
        kind: 'busy',
        title: data.meta.title || 'Downloading',
        msg: items.length > 1 ? `Preparing ${items.length} files…` : 'Preparing…',
        pct: null,
      });
    }
    jobs.set(jobId, job);
    for (const it of items) keyState.set(it.key, { state: 'busy', pct: null, stage: 'Queued' });
    renderPill();
    send({ type: 'download', jobId, post: data.meta, items }).then((r) => {
      if (!r?.ok) {
        for (const it of items) keyState.delete(it.key);
        jobs.delete(jobId);
        const t = job.toast || ui.toast({});
        t.update({ kind: 'error', title: 'Extension not responding', msg: 'Reload the page and try again.', pct: undefined });
        renderPill();
      }
    });
  }

  let renderQueued = false;
  const queueRender = () => {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; renderPill(); });
  };

  function onJobEvent(m) {
    const job = jobs.get(m.jobId);
    const k = m.key;
    if (k) {
      switch (m.state) {
        case 'progress':
        case 'saving':
          keyState.set(k, { state: 'busy', pct: m.pct, stage: m.stage });
          job?.progress.set(k, { pct: m.pct || 0, stage: m.stage });
          break;
        case 'done':
          keyState.set(k, { state: 'done' });
          saved.set(k, true);
          job?.results.set(k, 'done');
          setTimeout(() => { if (keyState.get(k)?.state === 'done') { keyState.delete(k); queueRender(); } }, 2500);
          break;
        case 'skipped':
          keyState.delete(k);
          if (m.reason === 'duplicate') saved.set(k, true);
          job?.results.set(k, m.reason === 'busy' ? 'busy' : 'skipped');
          break;
        case 'error':
          keyState.set(k, { state: 'error', reason: m.reason });
          saved.delete(k);
          job?.results.set(k, 'error');
          job?.errors.push(m.reason); // stays failed (red) until retried
          break;
        case 'warn':
          job?.warnings.push(m.message);
          break;
      }
      if (job?.toast && m.state !== 'end') updateJobToast(job);
    }
    if (m.state === 'end' && job) finishJob(job, m.summary);
    queueRender();
  }

  function updateJobToast(job) {
    const n = job.items.length;
    let sum = 0;
    let stage = '';
    for (const it of job.items) {
      const r = job.results.get(it.key);
      if (r) { sum += 1; continue; }
      const p = job.progress.get(it.key);
      if (p) { sum += Math.min(1, p.pct || 0); stage = p.stage || stage; }
    }
    const doneCount = job.results.size;
    const msg = n > 1
      ? `${stage || 'Downloading'} · ${Math.min(doneCount + 1, n)} of ${n}`
      : stage === 'Merging audio & video' ? 'Merging audio & video…' : `${stage || 'Downloading'}…`;
    const anyPct = [...job.progress.values()].some((p) => p.pct > 0) || doneCount > 0;
    job.toast.update({ kind: 'busy', msg, pct: anyPct ? sum / n : null });
  }

  function finishJob(job, summary) {
    jobs.delete(job.id);
    const { done, skipped, failed } = summary;
    const n = job.items.length;
    const firstDone = job.items.find((i) => job.results.get(i.key) === 'done');
    const firstSkipped = job.items.find((i) => job.results.get(i.key) === 'skipped');
    const word = n === 1 ? (KIND_WORD[job.items[0].kind] || 'file') : 'files';
    let t;

    if (failed && !done) {
      t = { kind: 'error', title: n > 1 ? `${failed} download${failed > 1 ? 's' : ''} failed` : 'Download failed', msg: job.errors[0] || 'Unknown error',
        actions: [{ label: 'Retry', primary: true, onClick: () => startJob(job.data, job.items.filter((i) => job.results.get(i.key) === 'error'), { origin: 'menu' }) }] };
    } else if (!done && skipped) {
      const busy = job.items.every((i) => job.results.get(i.key) === 'busy');
      t = busy
        ? { kind: 'info', title: 'Already downloading', msg: 'That download is still in progress.' }
        : { kind: 'warn', title: 'Already downloaded', msg: n > 1 ? `All ${n} items were saved before, so nothing was downloaded.` : `You saved this ${word} before, so it wasn't downloaded again.`,
          actions: [
            { label: 'Show in folder', onClick: () => firstSkipped && send({ type: 'reveal', key: firstSkipped.key }).then((r) => { if (!r?.ok) reveal(firstSkipped.key, job.data, job.items); }) },
            { label: 'Download again', onClick: () => redownload(job.data, job.items.filter((i) => job.results.get(i.key) === 'skipped')) },
          ] };
    } else if (done) {
      const parts = [];
      if (skipped) parts.push(`${skipped} skipped (already downloaded)`);
      if (failed) parts.push(`${failed} failed`);
      if (job.warnings.length) parts.push(job.warnings[0]);
      t = { kind: failed || job.warnings.length ? 'warn' : 'success', title: n > 1 ? `Saved ${done} of ${n} files` : `Saved ${word}`, msg: parts.join(' · ') || job.data.meta.title || '',
        actions: firstDone ? [{ label: 'Show in folder', onClick: () => send({ type: 'reveal', key: firstDone.key }) }] : [] };
      if (n > 1 && done === n) t.title = `Saved all ${n} files`;
    } else {
      t = { kind: 'info', title: 'Nothing downloaded' };
    }

    const quietSuccess = !job.toast && t.kind === 'success';
    if (quietSuccess) return;
    (job.toast || ui.toast({})).update({ ...t, pct: undefined, actions: t.actions || [] });
  }

  // ================================================================ context menu

  let lastCtx = null;
  const MEDIA_TAGS = new Set(['IMG', 'VIDEO', 'IFRAME', 'SHREDDIT-PLAYER', 'SHREDDIT-PLAYER-2', 'GALLERY-CAROUSEL', 'SHREDDIT-EMBED']);

  function prepareContext(e) {
    const path = e.composedPath();
    const post = postFromPath(path);
    const mediaTarget = path.find((n) => n instanceof Element && MEDIA_TAGS.has(n.tagName));
    let id = post && postIdOf(post);
    let onMedia = !!mediaTarget;
    if (post && !onMedia) {
      const m = findMediaEl(post);
      onMedia = !!m && inside(e.clientX, e.clientY, m.getBoundingClientRect(), 2);
    }
    if (!id && mediaTarget) id = postIdFromUrl(); // e.g. the full-screen media viewer on a post page
    if (!id || !onMedia || noMedia.has(id)) {
      lastCtx = null;
      send({ type: 'menuState', single: null, all: null });
      return;
    }
    lastCtx = { id, post, mediaTarget, x: e.clientX, y: e.clientY, t: Date.now() };
    updateMenu(lastCtx);
    if (!resolved.has(id)) {
      resolve(id).then(async (data) => {
        await refreshSaved(data.items.map((i) => i.key));
        if (lastCtx?.id === id) updateMenu(lastCtx);
      }).catch(() => {});
    }
  }

  function pickItem(ctx, items) {
    const m = matchItem(ctx.mediaTarget, items);
    if (m) return m;
    if (ctx.post) { const el = findMediaEl(ctx.post); if (el) return visibleItem(el, items); }
    return items[0];
  }

  function updateMenu(ctx) {
    const data = resolved.get(ctx.id);
    if (!data) {
      const gallery = ctx.post && ctx.post.querySelector('gallery-carousel');
      send({ type: 'menuState', single: 'Download media', all: gallery ? 'Download all media in this post' : null });
      return;
    }
    if (!data.items.length) return send({ type: 'menuState', single: null, all: null });
    const it = pickItem(ctx, data.items);
    const n = data.items.length;
    const w = KIND_WORD[it.kind] || 'media';
    const tag = (key) => (saved.get(key) ? '  (already saved)' : '');
    const single = n > 1 ? `Download this ${w} (${it.index} of ${n})${tag(it.key)}` : `Download ${w}${tag(it.key)}`;
    const allSaved = data.items.every((i) => saved.get(i.key));
    const all = n > 1 ? `Download all ${n} items from this post${allSaved ? '  (already saved)' : ''}` : null;
    send({ type: 'menuState', single, all });
  }

  window.addEventListener('mousedown', (e) => { if (e.button === 2) prepareContext(e); }, true);
  window.addEventListener('contextmenu', (e) => {
    if (!lastCtx || Date.now() - lastCtx.t > 800) prepareContext(e); // keyboard menu key / Shift+F10
    // Over media, keep page scripts from swallowing the native menu (and with it our entries).
    if (lastCtx && !e.shiftKey) e.stopImmediatePropagation();
  }, true);

  async function onMenuClick(msg) {
    let ctx = lastCtx;
    if (msg.redgifsId) {
      const rid = msg.redgifsId.toLowerCase();
      const frame = deepQueryAll(document, 'iframe').find((f) => (f.src || '').toLowerCase().includes(rid));
      const post = frame && closestComposed(frame, isPostEl);
      const id = (post && postIdOf(post)) || (frame && postIdFromUrl());
      if (!id) return false;
      ctx = { id, post, mediaTarget: frame };
    }
    if (!ctx) {
      ui.toast({ kind: 'info', title: 'Right-click on the media', msg: 'Open the menu on a post\'s video, GIF or image.' });
      return true;
    }
    const t = ui.toast({ kind: 'busy', title: 'Looking up post…', pct: null });
    let data;
    try { data = resolved.get(ctx.id) || (await resolve(ctx.id)); }
    catch (e) { t.update({ kind: 'error', title: "Couldn't load this post", msg: String(e.message || e) }); return true; }
    t.close();
    if (!data.items.length) {
      ui.toast({ kind: 'warn', title: 'Nothing to download', msg: 'No video, GIF or image was found in this post.' });
      return true;
    }
    let items;
    if (msg.which === 'all') items = data.items;
    else if (msg.redgifsId) items = [data.items.find((i) => i.rgId === msg.redgifsId.toLowerCase()) || data.items[0]];
    else items = [pickItem(ctx, data.items)];
    startJob(data, items, { origin: 'menu' });
    return true;
  }

  // ================================================================ messages

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'job') onJobEvent(msg);
    else if (msg?.type === 'menuClick') {
      onMenuClick(msg).then((handled) => sendResponse({ handled }), () => sendResponse({ handled: false }));
      return true;
    }
  });
})();
