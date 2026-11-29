/* Offscreen document: network fetches + MP4 muxing + blob URLs (service workers can't make blob URLs). */
'use strict';

const lastSent = new Map(); // reqId -> {t, stage}
function progress(reqId, pct, stage) {
  const now = performance.now();
  const prev = lastSent.get(reqId);
  if (prev && prev.stage === stage && now - prev.t < 150 && pct < 1) return; // throttle
  lastSent.set(reqId, { t: now, stage });
  chrome.runtime.sendMessage({ type: 'offscreenProgress', reqId, pct, stage }).catch(() => {});
}

async function fetchBytes(url, onProgress) {
  const r = await fetch(url, { credentials: 'omit' });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} for ${url.split('?')[0]}`), { status: r.status });
  const total = Number(r.headers.get('content-length')) || 0;
  onProgress?.(0, total);
  if (!r.body) return new Uint8Array(await r.arrayBuffer());
  const reader = r.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress?.(got, total);
  }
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

async function handleVreddit(reqId, item) {
  const base = `https://v.redd.it/${item.vid}/`;
  let videoUrls = [];
  let audioUrls = [];

  progress(reqId, 0, 'Finding best quality');
  try {
    const mpdUrl = item.dashUrl || base + 'DASHPlaylist.mpd';
    const text = new TextDecoder().decode(await fetchBytes(mpdUrl));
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
        return await fetchBytes(u, (n, t) => { got[which] = n; got[which + 't'] = t; report(); });
      } catch (e) { lastErr = e; }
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

async function handleFetchBlob(reqId, url) {
  const bytes = await fetchBytes(url, (n, t) => progress(reqId, t ? n / t : 0, 'Downloading'));
  return { ok: true, url: URL.createObjectURL(new Blob([bytes])) };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  if (msg.type === 'revoke') { URL.revokeObjectURL(msg.url); return; }
  const work = msg.type === 'vreddit' ? handleVreddit(msg.reqId, msg.item)
    : msg.type === 'fetchBlob' ? handleFetchBlob(msg.reqId, msg.url)
    : Promise.resolve({ ok: false, error: 'Unknown request' });
  work.then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
  return true;
});
