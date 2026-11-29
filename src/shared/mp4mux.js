/*
 * Minimal MP4 muxer: takes one MP4 holding a video track and one holding an
 * audio track (Reddit serves them separately) and writes a single progressive
 * MP4 with both, without re-encoding. Inputs may be progressive (moov sample
 * tables) or fragmented (moof/trun, as DASH/CMAF files are). Output is
 * "faststart" (moov before mdat) with interleaved ~0.5 s chunks.
 */
(function (root) {
  'use strict';

  const str4 = (u8, p) => String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);

  // ---------------------------------------------------------------- reading

  function listBoxes(src, start, end) {
    const { u8, dv } = src;
    const out = [];
    let p = start;
    while (p + 8 <= end) {
      let size = dv.getUint32(p);
      const type = str4(u8, p + 4);
      let hdr = 8;
      if (size === 1) { size = Number(dv.getBigUint64(p + 8)); hdr = 16; }
      else if (size === 0) size = end - p;
      if (size < hdr) break;
      if (p + size > end) size = end - p; // truncated last box: take what exists
      out.push({ type, start: p, hdr, end: p + size, body: p + hdr });
      p += size;
    }
    return out;
  }
  const kids = (src, box) => listBoxes(src, box.body, box.end);
  const kid = (src, box, type) => box && kids(src, box).find((b) => b.type === type);
  const path = (src, box, ...types) => types.reduce((b, t) => kid(src, b, t), box);
  const slice = (src, box) => src.u8.slice(box.start, box.end);

  function parseTrack(src, trak, movieTs) {
    const { dv } = src;
    const tkhd = kid(src, trak, 'tkhd');
    const mdia = kid(src, trak, 'mdia');
    const mdhd = kid(src, mdia, 'mdhd');
    const hdlr = kid(src, mdia, 'hdlr');
    const minf = kid(src, mdia, 'minf');
    const stbl = kid(src, minf, 'stbl');
    if (!tkhd || !mdhd || !hdlr || !stbl) return null;

    const tv = src.u8[tkhd.body];
    const mv = src.u8[mdhd.body];
    const t = {
      src,
      id: dv.getUint32(tkhd.body + (tv ? 20 : 12)),
      handler: str4(src.u8, hdlr.body + 8),
      timescale: dv.getUint32(mdhd.body + (mv ? 20 : 12)),
      language: dv.getUint16(mdhd.body + (mv ? 32 : 20)),
      width: dv.getUint32(tkhd.end - 8),
      height: dv.getUint32(tkhd.end - 4),
      movieTs,
      hdlrBox: slice(src, hdlr),
      mhdBox: null,
      stsdBox: null,
      edits: null,
      samples: [], // {off, size, dur, cto, sync}
      firstDts: null,
      trex: null,
    };
    const mhd = kid(src, minf, 'vmhd') || kid(src, minf, 'smhd') || kid(src, minf, 'nmhd');
    if (mhd) t.mhdBox = slice(src, mhd);
    const stsd = kid(src, stbl, 'stsd');
    if (!stsd) return null;
    t.stsdBox = slice(src, stsd);

    const elst = path(src, trak, 'edts', 'elst');
    if (elst) {
      const v = src.u8[elst.body];
      const n = dv.getUint32(elst.body + 4);
      let p = elst.body + 8;
      t.edits = [];
      for (let i = 0; i < n; i++) {
        if (v === 1) {
          t.edits.push({ seg: Number(dv.getBigUint64(p)), mt: Number(dv.getBigInt64(p + 8)), rate: dv.getInt32(p + 16) });
          p += 20;
        } else {
          t.edits.push({ seg: dv.getUint32(p), mt: dv.getInt32(p + 4), rate: dv.getInt32(p + 8) });
          p += 12;
        }
      }
    }

    readSampleTables(src, stbl, t);
    return t;
  }

  function readSampleTables(src, stbl, t) {
    const { dv } = src;
    const stsz = kid(src, stbl, 'stsz');
    if (!stsz) return;
    const fixed = dv.getUint32(stsz.body + 4);
    const count = dv.getUint32(stsz.body + 8);
    if (!count) return; // fragmented file: samples live in moofs

    const sizes = new Array(count);
    for (let i = 0; i < count; i++) sizes[i] = fixed || dv.getUint32(stsz.body + 12 + i * 4);

    const durs = [];
    const stts = kid(src, stbl, 'stts');
    if (stts) {
      const n = dv.getUint32(stts.body + 4);
      for (let i = 0; i < n; i++) {
        const c = dv.getUint32(stts.body + 8 + i * 8);
        const d = dv.getUint32(stts.body + 12 + i * 8);
        for (let k = 0; k < c; k++) durs.push(d);
      }
    }

    const ctos = [];
    const ctts = kid(src, stbl, 'ctts');
    if (ctts) {
      const signed = src.u8[ctts.body] === 1;
      const n = dv.getUint32(ctts.body + 4);
      for (let i = 0; i < n; i++) {
        const c = dv.getUint32(ctts.body + 8 + i * 8);
        const o = signed ? dv.getInt32(ctts.body + 12 + i * 8) : dv.getUint32(ctts.body + 12 + i * 8);
        for (let k = 0; k < c; k++) ctos.push(o);
      }
    }

    let syncSet = null;
    const stss = kid(src, stbl, 'stss');
    if (stss) {
      syncSet = new Set();
      const n = dv.getUint32(stss.body + 4);
      for (let i = 0; i < n; i++) syncSet.add(dv.getUint32(stss.body + 8 + i * 4) - 1);
    }

    const chunkOffs = [];
    const stco = kid(src, stbl, 'stco');
    const co64 = kid(src, stbl, 'co64');
    if (stco) {
      const n = dv.getUint32(stco.body + 4);
      for (let i = 0; i < n; i++) chunkOffs.push(dv.getUint32(stco.body + 8 + i * 4));
    } else if (co64) {
      const n = dv.getUint32(co64.body + 4);
      for (let i = 0; i < n; i++) chunkOffs.push(Number(dv.getBigUint64(co64.body + 8 + i * 8)));
    }

    const stsc = kid(src, stbl, 'stsc');
    const runs = [];
    if (stsc) {
      const n = dv.getUint32(stsc.body + 4);
      for (let i = 0; i < n; i++) {
        runs.push({ first: dv.getUint32(stsc.body + 8 + i * 12), per: dv.getUint32(stsc.body + 12 + i * 12) });
      }
    }

    let s = 0;
    for (let c = 0; c < chunkOffs.length && s < count; c++) {
      let per = 0;
      for (const r of runs) if (r.first <= c + 1) per = r.per; else break;
      let off = chunkOffs[c];
      for (let k = 0; k < per && s < count; k++, s++) {
        t.samples.push({
          off,
          size: sizes[s],
          dur: durs[s] ?? durs[durs.length - 1] ?? 0,
          cto: ctos[s] || 0,
          sync: syncSet ? syncSet.has(s) : true,
        });
        off += sizes[s];
      }
    }
    t.firstDts = 0;
  }

  function readFragments(src, top, tracks) {
    const { dv, u8 } = src;
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const next = new Map(); // track id -> running decode time

    for (const moof of top) {
      if (moof.type !== 'moof') continue;
      let prevTrafEnd = moof.start;
      for (const traf of kids(src, moof)) {
        if (traf.type !== 'traf') continue;
        const tfhd = kid(src, traf, 'tfhd');
        if (!tfhd) continue;
        const ff = dv.getUint32(tfhd.body) & 0xffffff;
        const tid = dv.getUint32(tfhd.body + 4);
        const t = byId.get(tid);
        let p = tfhd.body + 8;
        let base = null;
        let defDur = t?.trex?.dur ?? 0;
        let defSize = t?.trex?.size ?? 0;
        let defFlags = t?.trex?.flags ?? 0;
        if (ff & 0x1) { base = Number(dv.getBigUint64(p)); p += 8; }
        if (ff & 0x2) p += 4;
        if (ff & 0x8) { defDur = dv.getUint32(p); p += 4; }
        if (ff & 0x10) { defSize = dv.getUint32(p); p += 4; }
        if (ff & 0x20) { defFlags = dv.getUint32(p); p += 4; }
        if (base === null) base = (ff & 0x20000) ? moof.start : prevTrafEnd;

        const tfdt = kid(src, traf, 'tfdt');
        let dts = next.get(tid) ?? 0;
        if (tfdt) dts = u8[tfdt.body] === 1 ? Number(dv.getBigUint64(tfdt.body + 4)) : dv.getUint32(tfdt.body + 4);

        let cursor = base;
        for (const trun of kids(src, traf)) {
          if (trun.type !== 'trun') continue;
          const ver = u8[trun.body];
          const rf = dv.getUint32(trun.body) & 0xffffff;
          const n = dv.getUint32(trun.body + 4);
          let q = trun.body + 8;
          if (rf & 0x1) { cursor = base + dv.getInt32(q); q += 4; }
          let firstFlags = null;
          if (rf & 0x4) { firstFlags = dv.getUint32(q); q += 4; }
          for (let i = 0; i < n; i++) {
            let dur = defDur, size = defSize, flags = defFlags, cto = 0;
            if (rf & 0x100) { dur = dv.getUint32(q); q += 4; }
            if (rf & 0x200) { size = dv.getUint32(q); q += 4; }
            if (rf & 0x400) { flags = dv.getUint32(q); q += 4; }
            else if (i === 0 && firstFlags !== null) flags = firstFlags;
            if (rf & 0x800) { cto = ver ? dv.getInt32(q) : dv.getUint32(q); q += 4; }
            if (t) {
              if (t.firstDts === null) t.firstDts = dts;
              t.samples.push({ off: cursor, size, dur, cto, sync: !(flags & 0x10000) });
            }
            cursor += size;
            dts += dur;
          }
        }
        prevTrafEnd = cursor;
        next.set(tid, dts);
      }
    }
  }

  function parseFile(input) {
    const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
    const src = { u8, dv: new DataView(u8.buffer, u8.byteOffset, u8.byteLength) };
    const top = listBoxes(src, 0, u8.length);
    const moov = top.find((b) => b.type === 'moov');
    if (!moov) throw new Error('Not an MP4 file (no moov box)');
    const mvhd = kid(src, moov, 'mvhd');
    const movieTs = mvhd ? src.dv.getUint32(mvhd.body + (u8[mvhd.body] ? 20 : 12)) : 1000;

    const tracks = [];
    for (const b of kids(src, moov)) {
      if (b.type !== 'trak') continue;
      const t = parseTrack(src, b, movieTs);
      if (t) tracks.push(t);
    }
    const mvex = kid(src, moov, 'mvex');
    if (mvex) {
      for (const trex of kids(src, mvex)) {
        if (trex.type !== 'trex') continue;
        const id = src.dv.getUint32(trex.body + 4);
        const t = tracks.find((x) => x.id === id);
        if (t) t.trex = {
          dur: src.dv.getUint32(trex.body + 12),
          size: src.dv.getUint32(trex.body + 16),
          flags: src.dv.getUint32(trex.body + 20),
        };
      }
    }
    readFragments(src, top, tracks);
    for (const t of tracks) if (t.firstDts === null) t.firstDts = 0;
    return tracks;
  }

  // ---------------------------------------------------------------- writing

  class W {
    constructor(n = 256) { this.b = new Uint8Array(n); this.dv = new DataView(this.b.buffer); this.n = 0; }
    grow(k) {
      if (this.n + k <= this.b.length) return;
      const nb = new Uint8Array(Math.max(this.b.length * 2, this.n + k));
      nb.set(this.b); this.b = nb; this.dv = new DataView(nb.buffer);
    }
    u8(v) { this.grow(1); this.dv.setUint8(this.n, v); this.n += 1; return this; }
    u16(v) { this.grow(2); this.dv.setUint16(this.n, v); this.n += 2; return this; }
    i16(v) { this.grow(2); this.dv.setInt16(this.n, v); this.n += 2; return this; }
    u32(v) { this.grow(4); this.dv.setUint32(this.n, v >>> 0); this.n += 4; return this; }
    i32(v) { this.grow(4); this.dv.setInt32(this.n, v); this.n += 4; return this; }
    u64(v) { this.grow(8); this.dv.setBigUint64(this.n, BigInt(Math.round(v))); this.n += 8; return this; }
    i64(v) { this.grow(8); this.dv.setBigInt64(this.n, BigInt(Math.round(v))); this.n += 8; return this; }
    raw(a) { this.grow(a.length); this.b.set(a, this.n); this.n += a.length; return this; }
    full(v, f) { return this.u8(v).u8((f >> 16) & 255).u8((f >> 8) & 255).u8(f & 255); }
    out() { return this.b.slice(0, this.n); }
  }

  function box(type, ...parts) {
    let len = 8;
    for (const p of parts) len += p.length;
    const o = new Uint8Array(len);
    new DataView(o.buffer).setUint32(0, len);
    for (let i = 0; i < 4; i++) o[4 + i] = type.charCodeAt(i);
    let at = 8;
    for (const p of parts) { o.set(p, at); at += p.length; }
    return o;
  }

  const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];
  const U32MAX = 0xffffffff;
  const MOVIE_TS = 1000;

  function rle(values) {
    const out = [];
    for (const v of values) {
      const last = out[out.length - 1];
      if (last && last[1] === v) last[0]++;
      else out.push([1, v]);
    }
    return out;
  }

  function buildTrak(t, newId, chunks, base, use64) {
    const isVideo = t.handler === 'vide';
    const s = t.samples;

    // stts / ctts
    const stts = rle(s.map((x) => x.dur));
    const sttsW = new W().full(0, 0).u32(stts.length);
    for (const [c, d] of stts) sttsW.u32(c).u32(d);

    let cttsBox = null;
    if (s.some((x) => x.cto !== 0)) {
      const neg = s.some((x) => x.cto < 0);
      const ct = rle(s.map((x) => x.cto));
      const w = new W().full(neg ? 1 : 0, 0).u32(ct.length);
      for (const [c, o] of ct) { w.u32(c); neg ? w.i32(o) : w.u32(o); }
      cttsBox = box('ctts', w.out());
    }

    // stsc / stco
    const per = rle(chunks.map((c) => c.samples.length));
    const stscW = new W().full(0, 0);
    const stscEntries = [];
    let chunkNo = 1;
    for (const [c, n] of per) { stscEntries.push([chunkNo, n]); chunkNo += c; }
    stscW.u32(stscEntries.length);
    for (const [first, n] of stscEntries) stscW.u32(first).u32(n).u32(1);

    const coW = new W().full(0, 0).u32(chunks.length);
    for (const c of chunks) use64 ? coW.u64(base + c.pos) : coW.u32(base + c.pos);

    const stszW = new W().full(0, 0).u32(0).u32(s.length);
    for (const x of s) stszW.u32(x.size);

    let stssBox = null;
    if (isVideo && s.some((x) => !x.sync)) {
      const idx = [];
      s.forEach((x, i) => { if (x.sync) idx.push(i + 1); });
      const w = new W().full(0, 0).u32(idx.length);
      for (const i of idx) w.u32(i);
      stssBox = box('stss', w.out());
    }

    const stblParts = [t.stsdBox, box('stts', sttsW.out())];
    if (cttsBox) stblParts.push(cttsBox);
    stblParts.push(box('stsc', stscW.out()), box('stsz', stszW.out()), box(use64 ? 'co64' : 'stco', coW.out()));
    if (stssBox) stblParts.push(stssBox);

    const mhd = t.mhdBox || (isVideo
      ? box('vmhd', new W().full(0, 1).u16(0).u16(0).u16(0).u16(0).out())
      : box('smhd', new W().full(0, 0).u16(0).u16(0).out()));
    const dinf = box('dinf', box('dref', new W().full(0, 0).u32(1).out(), box('url ', new W().full(0, 1).out())));
    const minf = box('minf', mhd, dinf, box('stbl', ...stblParts));

    const mediaDur = s.reduce((a, x) => a + x.dur, 0);
    const mdhdW = mediaDur > U32MAX
      ? new W().full(1, 0).u64(0).u64(0).u32(t.timescale).u64(mediaDur)
      : new W().full(0, 0).u32(0).u32(0).u32(t.timescale).u32(mediaDur);
    mdhdW.u16(t.language).u16(0);
    const mdia = box('mdia', box('mdhd', mdhdW.out()), t.hdlrBox, minf);

    // edit list, in movie timescale; media times rebased so the first sample is 0
    const mediaMs = (mediaDur / t.timescale) * MOVIE_TS;
    const edits = [];
    if (t.leadMs > 0.5) edits.push({ seg: t.leadMs, mt: -1 });
    if (t.edits && t.edits.length) {
      for (const e of t.edits) {
        if (e.mt === -1) { edits.push({ seg: (e.seg / t.movieTs) * MOVIE_TS, mt: -1 }); continue; }
        const mt = Math.max(0, e.mt - t.firstDts);
        const seg = e.seg ? (e.seg / t.movieTs) * MOVIE_TS : mediaMs - (mt / t.timescale) * MOVIE_TS;
        edits.push({ seg, mt, rate: e.rate });
      }
    } else {
      // No edit list (typical for fragmented input): hide the B-frame
      // composition delay so presentation starts at 0, like ffmpeg does.
      const shift = isVideo ? Math.max(0, Math.min(...s.slice(0, 16).map((x) => x.cto))) : 0;
      if (shift || edits.length) edits.push({ seg: mediaMs, mt: shift });
    }
    let edts = null;
    let trackMs = mediaMs;
    if (edits.length) {
      trackMs = edits.reduce((a, e) => a + e.seg, 0);
      const w = new W().full(1, 0).u32(edits.length);
      for (const e of edits) w.u64(Math.max(0, e.seg)).i64(e.mt).i32(e.rate ?? 0x00010000);
      edts = box('edts', box('elst', w.out()));
    }

    const tk = trackMs > U32MAX
      ? new W().full(1, 3).u64(0).u64(0).u32(newId).u32(0).u64(trackMs)
      : new W().full(0, 3).u32(0).u32(0).u32(newId).u32(0).u32(Math.round(trackMs));
    tk.u32(0).u32(0).i16(0).i16(0).u16(isVideo ? 0 : 0x0100).u16(0);
    for (const m of MATRIX) tk.u32(m);
    tk.u32(isVideo ? t.width : 0).u32(isVideo ? t.height : 0);

    const trakParts = [box('tkhd', tk.out())];
    if (edts) trakParts.push(edts);
    trakParts.push(mdia);
    return { trak: box('trak', ...trakParts), ms: trackMs };
  }

  function makeChunks(t) {
    const out = [];
    let cur = null;
    let dts = t.firstDts;
    const maxSpan = t.timescale / 2;
    for (const smp of t.samples) {
      if (!cur || dts - cur.dts >= maxSpan || cur.bytes > (1 << 20)) {
        cur = { track: t, dts, time: dts / t.timescale - t.startSec + t.leadMs / 1000, samples: [], bytes: 0, pos: 0 };
        out.push(cur);
      }
      cur.samples.push(smp);
      cur.bytes += smp.size;
      dts += smp.dur;
    }
    return out;
  }

  /**
   * @param {ArrayBuffer|Uint8Array} videoFile MP4 containing a video track
   * @param {ArrayBuffer|Uint8Array} audioFile MP4 containing an audio track
   * @returns {Uint8Array} merged MP4
   */
  function mux(videoFile, audioFile) {
    const v = parseFile(videoFile).find((t) => t.handler === 'vide');
    const a = parseFile(audioFile).find((t) => t.handler === 'soun');
    if (!v) throw new Error('No video track found');
    if (!a) throw new Error('No audio track found');
    const tracks = [v, a].filter((t) => t.samples.length);
    if (!tracks.length) throw new Error('No samples found');

    for (const t of tracks) t.startSec = t.firstDts / t.timescale;
    const minStart = Math.min(...tracks.map((t) => t.startSec));
    for (const t of tracks) t.leadMs = (t.startSec - minStart) * MOVIE_TS;

    const perTrack = tracks.map(makeChunks);
    const all = perTrack.flat().sort((x, y) => x.time - y.time || (x.track === v ? -1 : 1));
    let pos = 0;
    for (const c of all) { c.pos = pos; pos += c.bytes; }
    const payload = pos;

    const bigMdat = payload + 16 > U32MAX;
    const mdatHdr = bigMdat ? 16 : 8;
    const ftyp = box('ftyp', new W().raw([105, 115, 111, 109]).u32(512)
      .raw([105, 115, 111, 109, 105, 115, 111, 50, 97, 118, 99, 49, 109, 112, 52, 49]).out()); // isom, isom iso2 avc1 mp41

    const buildMoov = (base, use64) => {
      const traks = tracks.map((t, i) => buildTrak(t, i + 1, perTrack[i], base, use64));
      const dur = Math.max(...traks.map((x) => x.ms));
      const mv = dur > U32MAX
        ? new W().full(1, 0).u64(0).u64(0).u32(MOVIE_TS).u64(dur)
        : new W().full(0, 0).u32(0).u32(0).u32(MOVIE_TS).u32(Math.round(dur));
      mv.u32(0x00010000).u16(0x0100).u16(0).u32(0).u32(0);
      for (const m of MATRIX) mv.u32(m);
      for (let i = 0; i < 6; i++) mv.u32(0);
      mv.u32(tracks.length + 1);
      return box('moov', box('mvhd', mv.out()), ...traks.map((x) => x.trak));
    };

    // two passes: moov size doesn't depend on offset values, only on stco vs co64
    let use64 = false;
    let moov = buildMoov(0, use64);
    if (ftyp.length + moov.length + mdatHdr + payload > U32MAX) { use64 = true; moov = buildMoov(0, use64); }
    const base = ftyp.length + moov.length + mdatHdr;
    moov = buildMoov(base, use64);

    const out = new Uint8Array(base + payload);
    out.set(ftyp, 0);
    out.set(moov, ftyp.length);
    const dv = new DataView(out.buffer);
    let p = ftyp.length + moov.length;
    if (bigMdat) { dv.setUint32(p, 1); out.set([109, 100, 97, 116], p + 4); dv.setBigUint64(p + 8, BigInt(mdatHdr + payload)); }
    else { dv.setUint32(p, mdatHdr + payload); out.set([109, 100, 97, 116], p + 4); }
    p += mdatHdr;
    for (const c of all) {
      const srcU8 = c.track.src.u8;
      for (const smp of c.samples) {
        if (smp.off + smp.size > srcU8.length) throw new Error('Sample data out of range (truncated download?)');
        out.set(srcU8.subarray(smp.off, smp.off + smp.size), p);
        p += smp.size;
      }
    }
    return out;
  }

  const api = { mux, parseFile };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MP4Mux = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
