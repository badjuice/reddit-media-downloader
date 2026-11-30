/* Turns a Reddit post id into {meta, items[]} using Reddit's JSON (same-origin fetch, so it uses the user's session). */
(function () {
  'use strict';
  const cache = new Map(); // postId -> Promise<{meta, items}>

  const EXT_BY_MIME = { 'image/jpg': 'jpg', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };
  const RG_RE = /redgifs\.com\/(?:watch|ifr|i)\/([a-z0-9]+)/i;
  const RG_MEDIA_RE = /media\.redgifs\.com\/([A-Za-z0-9]+?)(?:-[a-z]+)?\.(?:mp4|jpg|webm)/;

  async function fetchPostData(id) {
    const urls = [
      `/comments/${id}.json?raw_json=1&limit=1&depth=1`,
      `/api/info.json?id=t3_${id}&raw_json=1`,
      `https://www.reddit.com/comments/${id}.json?raw_json=1&limit=1&depth=1`,
    ];
    let lastErr;
    for (const u of urls) {
      try {
        const r = await fetch(u, { credentials: 'include', headers: { accept: 'application/json' } });
        if (!r.ok) { lastErr = new Error(`Reddit returned HTTP ${r.status} for ${u.split('?')[0]}`); console.warn('[RMD]', lastErr.message); continue; }
        const j = await r.json();
        const d = Array.isArray(j) ? j[0]?.data?.children?.[0]?.data : j?.data?.children?.[0]?.data;
        if (d) return d;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('Could not load post data');
  }

  const normExt = (e) => (e ? e.toLowerCase().replace('jpeg', 'jpg') : null);

  function vredditId(s) {
    return /v\.redd\.it\/([^/?#]+)/.exec(s || '')?.[1] || null;
  }

  function redgifsId(src) {
    const cands = [
      src.url_overridden_by_dest, src.url,
      src.secure_media?.oembed?.html, src.media?.oembed?.html,
      src.secure_media_embed?.media_domain_url, src.secure_media_embed?.content,
      src.preview?.reddit_video_preview?.fallback_url,
    ];
    for (const c of cands) {
      const m = RG_RE.exec(c || '');
      if (m) return m[1].toLowerCase();
      const n = RG_MEDIA_RE.exec(c || '');
      if (n) return n[1].toLowerCase();
    }
    return null;
  }

  // Smallest preview that still looks sharp in a ~56px grid cell on a 2x screen.
  function thumbOf(m) {
    const p = (m.p || []).filter((r) => r.u).sort((a, b) => a.x - b.x);
    return (p.find((r) => r.x >= 112) || p[p.length - 1])?.u || m.s?.u || null;
  }

  function galleryItems(src) {
    const mm = src.media_metadata;
    if (!mm) return [];
    const order = src.gallery_data?.items?.map((i) => i.media_id) || Object.keys(mm);
    const items = [];
    for (const mid of order) {
      const m = mm[mid];
      if (!m || m.status !== 'valid') continue;
      const extra = { thumb: thumbOf(m), w: m.s?.x || m.x || 0, h: m.s?.y || m.y || 0 };
      if (m.e === 'Image') {
        // The listed MIME type isn't always the file's real extension on i.redd.it, so
        // offer several candidates; the background probes them and uses the first that exists.
        const mimeExt = EXT_BY_MIME[m.m] || (m.m || 'image/jpg').split('/')[1] || 'jpg';
        const srcExt = normExt(/\.(jpe?g|png|gif|webp)(?:[?#]|$)/i.exec(m.s?.u || '')?.[1]);
        const exts = [...new Set([srcExt, mimeExt, 'jpg', 'png', 'webp', 'gif'].filter(Boolean))];
        const urls = exts.map((ext) => ({ url: `https://i.redd.it/${mid}.${ext}`, ext }));
        if (m.s?.u) urls.push({ url: m.s.u, ext: srcExt || mimeExt });
        const first = urls[0];
        items.push({ key: 'img:' + mid, mediaId: mid, kind: first.ext === 'gif' ? 'gif' : 'image', source: 'direct', url: first.url, ext: first.ext, urls, ...extra });
      } else if (m.e === 'AnimatedImage') {
        // Keep the original format: an uploaded GIF stays a GIF, an uploaded MP4 stays an MP4.
        // Reddit records the original type in `m` (image/gif vs video/mp4).
        const gif = m.s?.gif, mp4 = m.s?.mp4;
        if (!gif && !mp4) continue;
        const isGif = /gif/i.test(m.m || '') ? true : /mp4|video/i.test(m.m || '') ? false : !!gif;
        const g = gif && { url: gif, ext: 'gif' }, v = mp4 && { url: mp4, ext: 'mp4' };
        const urls = (isGif ? [g, v] : [v, g]).filter(Boolean); // other format only as a fallback
        items.push({ key: 'img:' + mid, mediaId: mid, kind: isGif ? 'gif' : 'video', source: 'direct', url: urls[0].url, ext: urls[0].ext, urls, ...extra });
      } else if (m.e === 'RedditVideo') {
        items.push({ key: 'vreddit:' + mid, mediaId: mid, kind: 'video', source: 'vreddit', vid: mid, dashUrl: m.dashUrl, hlsUrl: m.hlsUrl, hasAudio: !m.isGif, ext: 'mp4', ...extra });
      }
    }
    return items;
  }

  function extractItems(d) {
    const hasOwnMedia = d.is_video || d.is_gallery || d.media || d.secure_media || d.media_metadata || d.post_hint === 'image';
    const src = (!hasOwnMedia && d.crosspost_parent_list?.[0]) || d;
    let items = [];

    if (src.is_gallery || (src.is_self && src.media_metadata)) items = galleryItems(src);

    const rv = src.secure_media?.reddit_video || src.media?.reddit_video;
    const vid = rv && (vredditId(rv.fallback_url) || vredditId(rv.dash_url) || vredditId(src.url));
    if (vid) {
      items.push({
        key: 'vreddit:' + vid, mediaId: vid, kind: rv.is_gif ? 'gif' : 'video', source: 'vreddit', vid,
        dashUrl: rv.dash_url, hlsUrl: rv.hls_url, fallbackUrl: rv.fallback_url, hasAudio: rv.has_audio !== false && !rv.is_gif, ext: 'mp4',
      });
    }

    const rg = !items.length && redgifsId(src);
    if (rg) items.push({ key: 'redgifs:' + rg, mediaId: rg, kind: 'video', source: 'redgifs', rgId: rg, ext: 'mp4' });

    const url = src.url_overridden_by_dest || src.url || '';
    if (!items.length) {
      let m = /^https?:\/\/i\.redd\.it\/([^/?#]+)\.(jpe?g|png|gif|webp)(?:[?#]|$)/i.exec(url);
      if (m) {
        const ext = m[2].toLowerCase().replace('jpeg', 'jpg');
        items.push({ key: 'img:' + m[1], mediaId: m[1], kind: ext === 'gif' ? 'gif' : 'image', source: 'direct', url, ext });
      } else if ((m = /^https?:\/\/i\.imgur\.com\/([A-Za-z0-9]+)\.(jpe?g|png|gifv|gif|mp4|webp)(?:[?#]|$)/i.exec(url))) {
        let ext = m[2].toLowerCase().replace('jpeg', 'jpg');
        if (ext === 'gifv') ext = 'mp4';
        items.push({ key: 'imgur:' + m[1], mediaId: m[1], kind: ext === 'mp4' || ext === 'gif' ? 'gif' : 'image', source: 'direct', url: `https://i.imgur.com/${m[1]}.${ext}`, ext });
      } else if ((m = /^https?:\/\/[^?#]+\/([^/?#]+)\.(jpe?g|png|gif|webp)(?:[?#]|$)/i.exec(url))) {
        const ext = m[2].toLowerCase().replace('jpeg', 'jpg');
        items.push({ key: 'url:' + url.split(/[?#]/)[0], mediaId: m[1], kind: ext === 'gif' ? 'gif' : 'image', source: 'direct', url, ext });
      }
    }

    // Last resort: Reddit's own MP4 rendition of an external GIF/video link (no audio).
    const pv = src.preview?.reddit_video_preview;
    if (!items.length && pv?.fallback_url) {
      const pid = vredditId(pv.fallback_url);
      if (pid) items.push({ key: 'vreddit:' + pid, mediaId: pid, kind: 'gif', source: 'vreddit', vid: pid, dashUrl: pv.dash_url, fallbackUrl: pv.fallback_url, hasAudio: false, ext: 'mp4' });
    }

    const seen = new Set();
    items = items.filter((i) => !seen.has(i.key) && seen.add(i.key));
    items.forEach((it, i) => (it.index = i + 1));
    return items;
  }

  // Small preview of the post for lists (popup, history).
  function postThumb(d) {
    const src = d.crosspost_parent_list?.[0]?.preview ? d.crosspost_parent_list[0] : d;
    const res = src.preview?.images?.[0]?.resolutions || [];
    const r = res.find((x) => x.width >= 108) || res[res.length - 1];
    if (r?.url) return r.url;
    return /^https?:/.test(d.thumbnail || '') ? d.thumbnail : null;
  }

  function build(d) {
    const items = extractItems(d);
    const meta = {
      id: d.id, title: d.title, subreddit: d.subreddit, author: d.author,
      created: d.created_utc, permalink: d.permalink, count: items.length,
      thumb: postThumb(d),
    };
    return { meta, items };
  }

  async function resolvePost(id, settings) {
    const ck = id;
    if (!cache.has(ck)) {
      const p = fetchPostData(id).then(build);
      p.catch(() => cache.delete(ck));
      cache.set(ck, p);
    }
    return cache.get(ck);
  }

  // Many posts at once (a feed page): Reddit answers up to 100 posts per request. Posts already
  // looked up come from the cache; any the batch misses are looked up one by one.
  async function resolveMany(ids, settings) {
    const want = [...new Set(ids)].filter((id) => !cache.has(id));
    for (let i = 0; i < want.length; i += 100) {
      const chunk = want.slice(i, i + 100);
      const waiting = new Map(chunk.map((id) => { let res, rej; const p = new Promise((a, b) => { res = a; rej = b; }); p.catch(() => cache.delete(id)); cache.set(id, p); return [id, { res, rej }]; }));
      try {
        const r = await fetch(`/api/info.json?id=${chunk.map((id) => 't3_' + id).join(',')}&raw_json=1`, { credentials: 'include', headers: { accept: 'application/json' } });
        if (!r.ok) throw new Error(`Reddit returned HTTP ${r.status}`);
        const j = await r.json();
        for (const c of j?.data?.children || []) {
          const w = waiting.get(c.data?.id);
          if (!w) continue;
          try { w.res(build(c.data)); } catch (e) { w.rej(e); }
          waiting.delete(c.data.id);
        }
      } catch { /* fall through: the rest are looked up one by one */ }
      for (const [id, w] of waiting) { cache.delete(id); resolvePost(id, settings).then(w.res, w.rej); }
    }
    return Promise.allSettled(ids.map((id) => cache.get(id) || resolvePost(id, settings)));
  }

  function peekPost(id, settings) {
    return cache.get(id) || null;
  }

  globalThis.RMD = Object.assign(globalThis.RMD || {}, { resolvePost, resolveMany, peekPost, extractItems });
})();
