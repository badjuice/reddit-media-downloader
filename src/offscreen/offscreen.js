/* Offscreen document: network fetches + MP4 muxing + blob URLs (service workers can't make blob URLs). */
'use strict';

const lastSent = new Map(); // reqId -> {t, stage}
const aborts = new Map(); // reqId -> AbortController (canceled from the popup)
function progress(reqId, pct, stage) {
  const now = performance.now();
  const prev = lastSent.get(reqId);
  if (prev && prev.stage === stage && now - prev.t < 150 && pct < 1) return; // throttle
  lastSent.set(reqId, { t: now, stage });
  chrome.runtime.sendMessage({ type: 'offscreenProgress', reqId, pct, stage }).catch(() => {});
}

// Reads a whole response body. If the connection drops or stalls part-way (common with big files
// on a shaky connection), the download continues from the byte where it stopped (an HTTP Range
// request) instead of failing, up to MAX_RESUMES times. A server that ignores Range starts over.
const STALL_MS = 30000;
const MAX_RESUMES = 8;
const mbOf = (n) => (n / 1048576).toFixed(1);
async function readBody(url, first, { signal, onProgress, onResume } = {}) {
  const total = Number(first.headers.get('content-length')) || 0;
  const chunks = [];
  let got = 0;
  let r = first;
  for (let resumes = 0; ;) {
    try {
      if (!r) {
        r = await fetch(url, { credentials: 'omit', signal, headers: got ? { Range: `bytes=${got}-` } : {} });
        const start = Number(/bytes (\d+)-/.exec(r.headers.get('content-range') || '')?.[1]);
        if (r.status === 206 && start === got) { /* carries on where it stopped */ }
        else if (r.ok && r.status !== 206) { chunks.length = 0; got = 0; } // Range ignored: from the start
        else throw Object.assign(new Error(`HTTP ${r.status} while resuming the download`), { fatal: true });
      }
      if (!r.body) {
        const b = new Uint8Array(await r.arrayBuffer());
        chunks.push(b);
        got += b.length;
      } else {
        const reader = r.body.getReader();
        for (;;) {
          let timer;
          const stalled = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('stalled')), STALL_MS); });
          let res;
          try { res = await Promise.race([reader.read(), stalled]); } catch (e) { reader.cancel().catch(() => {}); throw e; } finally { clearTimeout(timer); }
          if (res.done) break;
          chunks.push(res.value);
          got += res.value.length;
          onProgress?.(got, total);
        }
      }
      if (total && got < total) throw new Error('the connection closed early');
      return { chunks, got, total };
    } catch (e) {
      if (signal?.aborted || e?.name === 'AbortError' || e?.fatal) throw e;
      if (++resumes > MAX_RESUMES) {
        throw new Error(`The connection kept dropping (got ${mbOf(got)}${total ? ` of ${mbOf(total)}` : ''} MB after ${MAX_RESUMES} tries to resume). Retry later.`);
      }
      onResume?.(resumes, got, total);
      await new Promise((res, rej) => {
        const t = setTimeout(res, Math.min(1000 * resumes, 5000));
        signal?.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('Canceled'), { name: 'AbortError' })); }, { once: true });
      });
      r = null;
    }
  }
}

async function fetchBytes(url, onProgress, onResume, signal) {
  const r = await fetch(url, { credentials: 'omit', signal });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} for ${url.split('?')[0]}`), { status: r.status });
  onProgress?.(0, Number(r.headers.get('content-length')) || 0);
  const { chunks, got } = await readBody(url, r, { signal, onProgress, onResume: (k, n, total) => onResume?.(k, n, total) });
  const out = new Uint8Array(got);
  let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

function parseMpd(text, baseUrl) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const reps = { video: [], audio: [] };
  for (const set of doc.querySelectorAll('AdaptationSet')) {
    const setType = (set.getAttribute('contentType') || set.getAttribute('mimeType') || '').split('/')[0];
    for (const rep of set.querySelectorAll('Representation')) {
      const type = setType || (rep.getAttribute('mimeType') || '').split('/')[0];
      const base = rep.querySelector('BaseURL')?.textContent?.trim();
      if (!base || !(type in reps)) continue;
      reps[type].push({
        url: new URL(base, baseUrl).href,
        bw: Number(rep.getAttribute('bandwidth')) || 0,
        h: Number(rep.getAttribute('height')) || 0,
      });
    }
  }
  reps.video.sort((a, b) => b.h - a.h || b.bw - a.bw);
  reps.audio.sort((a, b) => b.bw - a.bw);
  return reps;
}

async function handleVreddit(reqId, item, signal) {
  const base = `https://v.redd.it/${item.vid}/`;
  let videoUrls = [];
  let audioUrls = [];

  progress(reqId, 0, 'Finding best quality');
  try {
    const mpdUrl = item.dashUrl || base + 'DASHPlaylist.mpd';
    const text = new TextDecoder().decode(await fetchBytes(mpdUrl, null, null, signal));
    const reps = parseMpd(text, mpdUrl);
    videoUrls = reps.video.map((r) => r.url);
    audioUrls = reps.audio.map((r) => r.url);
  } catch { /* fall back to guesses below */ }

  if (item.fallbackUrl) videoUrls.push(item.fallbackUrl);
  if (!audioUrls.length && item.hasAudio !== false) {
    audioUrls = ['CMAF_AUDIO_128.mp4', 'DASH_AUDIO_128.mp4', 'CMAF_AUDIO_64.mp4', 'DASH_AUDIO_64.mp4', 'DASH_audio.mp4', 'audio']
      .map((f) => base + f);
  }
  if (!videoUrls.length) throw new Error('No video stream found');

  const got = { v: 0, vt: 0, a: 0, at: 0 };
  const report = () => {
    const total = got.vt + got.at;
    progress(reqId, total ? (got.v + got.a) / total : 0, 'Downloading video');
  };

  const firstOk = async (urls, which) => {
    let lastErr;
    for (const u of [...new Set(urls)]) {
      try {
        return await fetchBytes(u, (n, t) => { got[which] = n; got[which + 't'] = t; report(); }, null, signal);
      } catch (e) { if (signal?.aborted) throw e; lastErr = e; }
    }
    throw lastErr || new Error('Not found');
  };

  const [video, audio] = await Promise.all([
    firstOk(videoUrls, 'v'),
    audioUrls.length ? firstOk(audioUrls, 'a').catch(() => null) : Promise.resolve(null),
  ]);

  let bytes = video;
  let warning = null;
  if (audio) {
    progress(reqId, 1, 'Merging audio & video');
    await new Promise((r) => setTimeout(r, 0));
    try {
      bytes = MP4Mux.mux(video, audio);
    } catch (e) {
      warning = `Couldn't merge the audio (${e.message}); saved the video without sound.`;
    }
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
  return { ok: true, url, ext: 'mp4', size: bytes.length, warning };
}

async function handleFetchBlob(reqId, url, signal) {
  const bytes = await fetchBytes(url, (n, t) => progress(reqId, t ? n / t : 0, 'Downloading'), null, signal);
  return { ok: true, url: URL.createObjectURL(new Blob([bytes])) };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  if (msg.type === 'revoke') { URL.revokeObjectURL(msg.url); return; }
  if (msg.type === 'abort') { aborts.get(msg.reqId)?.abort(); return; }
  const ctrl = new AbortController();
  aborts.set(msg.reqId, ctrl);
  const work = msg.type === 'vreddit' ? handleVreddit(msg.reqId, msg.item, ctrl.signal)
    : msg.type === 'fetchBlob' ? handleFetchBlob(msg.reqId, msg.url, ctrl.signal)
    : Promise.resolve({ ok: false, error: 'Unknown request' });
  work.then(sendResponse, (e) => sendResponse({ ok: false, error: ctrl.signal.aborted ? 'Canceled' : String(e?.message || e) }))
    .finally(() => { aborts.delete(msg.reqId); lastSent.delete(msg.reqId); });
  return true;
});
