/* Turns a Reddit post id into {meta, items[]} using Reddit's JSON (same-origin fetch, so it uses the user's session). */
(function () {
  'use strict';
  const cache = new Map(); // postId -> Promise<{meta, items}>

  const EXT_BY_MIME = { 'image/jpg': 'jpg', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };
  const RG_RE = /redgifs\.com\/(?:watch|ifr|i)\/([a-z0-9]+)/i;
  const RG_MEDIA_RE = /media\.redgifs\.com\/([A-Za-z0-9]+?)(?:-[a-z]+)?\.(?:mp4|jpg|webm)/;

  async function fetchPostData(id) {
    const urls = [
      `/api/info.json?id=t3_${id}&raw_json=1`,
      `/comments/${id}.json?raw_json=1&limit=1&depth=1`,
      `https://www.reddit.com/comments/${id}.json?raw_json=1&limit=1&depth=1`,
    ];
    let lastErr;
    for (const u of urls) {
      try {
        const r = await fetch(u, { credentials: 'include', headers: { accept: 'application/json' } });
        if (!r.ok) { lastErr = new Error(`Reddit returned HTTP ${r.status}`); continue; }
        const j = await r.json();
        const d = Array.isArray(j) ? j[0]?.data?.children?.[0]?.data : j?.data?.children?.[0]?.data;
        if (d) return d;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('Could not load post data');
  }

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

  function galleryItems(src, gifFormat) {
    const mm = src.media_metadata;
    if (!mm) return [];
    const order = src.gallery_data?.items?.map((i) => i.media_id) || Object.keys(mm);
    const items = [];
    for (const mid of order) {
      const m = mm[mid];
      if (!m || m.status !== 'valid') continue;
      if (m.e === 'Image') {
        const ext = EXT_BY_MIME[m.m] || (m.m || 'image/jpg').split('/')[1] || 'jpg';
        items.push({ key: 'img:' + mid, mediaId: mid, kind: ext === 'gif' ? 'gif' : 'image', source: 'direct', url: `https://i.redd.it/${mid}.${ext}`, ext });
      } else if (m.e === 'AnimatedImage') {
        const gif = m.s?.gif, mp4 = m.s?.mp4;
        const useMp4 = (gifFormat === 'mp4' && mp4) || !gif;
        if (!gif && !mp4) continue;
        items.push({ key: 'img:' + mid, mediaId: mid, kind: 'gif', source: 'direct', url: useMp4 ? mp4 : gif, ext: useMp4 ? 'mp4' : 'gif' });
      } else if (m.e === 'RedditVideo') {
        items.push({ key: 'vreddit:' + mid, mediaId: mid, kind: 'video', source: 'vreddit', vid: mid, dashUrl: m.dashUrl, hlsUrl: m.hlsUrl, hasAudio: !m.isGif, ext: 'mp4' });
      }
    }
    return items;
  }

  function extractItems(d, gifFormat) {
    const hasOwnMedia = d.is_video || d.is_gallery || d.media || d.secure_media || d.media_metadata || d.post_hint === 'image';
    const src = (!hasOwnMedia && d.crosspost_parent_list?.[0]) || d;
    let items = [];

    if (src.is_gallery || (src.is_self && src.media_metadata)) items = galleryItems(src, gifFormat);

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

  async function resolvePost(id, settings) {
    const ck = id + '|' + settings.gifFormat;
    if (!cache.has(ck)) {
      const p = fetchPostData(id).then((d) => {
        const items = extractItems(d, settings.gifFormat);
        const meta = {
          id: d.id, title: d.title, subreddit: d.subreddit, author: d.author,
          created: d.created_utc, permalink: d.permalink, count: items.length,
        };
        return { meta, items };
      });
      p.catch(() => cache.delete(ck));
      cache.set(ck, p);
    }
    return cache.get(ck);
  }

  function peekPost(id, settings) {
    return cache.get(id + '|' + settings.gifFormat) || null;
  }

  globalThis.RMD = Object.assign(globalThis.RMD || {}, { resolvePost, peekPost, extractItems });
})();
