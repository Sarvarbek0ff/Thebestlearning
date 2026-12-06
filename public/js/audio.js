"use strict";

/* ---------- reading the audio piece by piece (so a 2-hour podcast does not fill the phone's memory) ---------- */
const R16 = 16000;
function resampler(sr) {
  const r = sr / R16; let sum = 0, filled = 0;
  return (x) => {
    const out = new Float32Array(Math.ceil(x.length / r) + 2); let o = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i]; let left = 1;
      while (filled + left >= r - 1e-9) { const take = r - filled; sum += v * take; out[o++] = sum / r; sum = 0; filled = 0; left -= take; if (left < 1e-9) { left = 0; break; } }
      if (left > 0) { sum += v * left; filled += left; }
    }
    return out.subarray(0, o);
  };
}
function quietCut(buf) { // cut inside the last 4 s of a 30 s window, at the quietest 50 ms, so words are not split
  const MAX = 30 * R16, F = 800; let best = MAX, be = Infinity;
  for (let a = MAX - 4 * R16; a + F <= MAX; a += F) { let e = 0; for (let k = a; k < a + F; k++) e += buf[k] * buf[k]; if (e < be) { be = e; best = a + (F >> 1); } }
  return best;
}
async function* chunkStream(blocks, startAt) {
  const MAX = 30 * R16;
  let rs = null, buf = new Float32Array(MAX + R16 * 10), len = 0, t0 = 0, skip = 0;
  for await (const b of blocks) {
    if (!rs) { rs = resampler(b.sr); skip = Math.max(0, Math.round((startAt - b.ts) * R16)); t0 = Math.max(b.ts, startAt); }
    const n = b.ch[0].length; let mono = b.ch[0];
    if (b.ch.length > 1) { mono = new Float32Array(n); for (const c of b.ch) for (let i = 0; i < n; i++) mono[i] += c[i]; const k = 1 / b.ch.length; for (let i = 0; i < n; i++) mono[i] *= k; }
    let x = rs(mono);
    if (skip > 0) { const d = Math.min(skip, x.length); x = x.subarray(d); skip -= d; }
    if (len + x.length > buf.length) { const nb = new Float32Array((len + x.length) * 2); nb.set(buf.subarray(0, len)); buf = nb; }
    buf.set(x, len); len += x.length;
    while (len >= MAX) { const c = quietCut(buf); yield { t0, pcm: buf.slice(0, c) }; buf.copyWithin(0, c, len); len -= c; t0 += c / R16; }
  }
  if (len > R16 / 2) yield { t0, pcm: buf.slice(0, len) };
}
function audioBlock(a) {
  const ch = [];
  for (let c = 0; c < a.numberOfChannels; c++) { const d = new Float32Array(a.numberOfFrames); a.copyTo(d, { planeIndex: c, format: "f32-planar" }); ch.push(d); }
  const b = { ts: a.timestamp / 1e6, ch, sr: a.sampleRate }; a.close(); return b;
}
async function* decodeStream(cfg, packets) {
  const q = []; let err = null, wk = null;
  const dec = new AudioDecoder({ output: (a) => q.push(a), error: (e) => { err = e; if (wk) wk(); } });
  try {
    dec.configure(cfg);
    for await (const p of packets) {
      if (err) throw err;
      if (!p.data.length) continue;
      dec.decode(new EncodedAudioChunk({ type: "key", timestamp: Math.round(p.ts * 1e6), duration: Math.round((p.dur || 0) * 1e6), data: p.data }));
      while (dec.decodeQueueSize > 24 && !err) await new Promise((r) => { wk = r; dec.addEventListener("dequeue", r, { once: true }); });
      if (err) throw err;
      while (q.length) yield audioBlock(q.shift());
    }
    await dec.flush();
    if (err) throw err;
    while (q.length) yield audioBlock(q.shift());
  } finally { try { dec.close(); } catch (e) {} for (const a of q) a.close(); }
}
const mkSrc = (duration, blocks) => ({ duration, blocks, chunks: (s) => chunkStream(blocks(s), s) });

/* MP3 */
const MP3_BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], MP3_BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MP3_SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
function mp3Head(u, i) {
  if (i + 4 > u.length || u[i] !== 0xff || (u[i + 1] & 0xe0) !== 0xe0) return null;
  const v = (u[i + 1] >> 3) & 3, l = (u[i + 1] >> 1) & 3, bi = u[i + 2] >> 4, si = (u[i + 2] >> 2) & 3;
  if (v === 1 || l !== 1 || bi === 0 || bi === 15 || si === 3) return null;
  const br = (v === 3 ? MP3_BR1 : MP3_BR2)[bi] * 1000, sr = MP3_SR[v][si];
  return { len: Math.floor(((v === 3 ? 144 : 72) * br) / sr) + ((u[i + 2] >> 1) & 1), sr, spf: v === 3 ? 1152 : 576, ch: u[i + 3] >> 6 === 3 ? 1 : 2, br };
}
async function* mp3Packets(f, pos, startAt, skipFirst) {
  let off = pos, buf = new Uint8Array(0), bi = 0, eof = false, no = 0, first = true;
  const more = async () => {
    const nb = new Uint8Array(await f.slice(off, off + (1 << 21)).arrayBuffer()); off += nb.length;
    const rest = buf.subarray(bi), m = new Uint8Array(rest.length + nb.length); m.set(rest); m.set(nb, rest.length); buf = m; bi = 0; return nb.length;
  };
  for (;;) {
    if (buf.length - bi < 4096 && !eof && !(await more())) eof = true;
    if (buf.length - bi < 4) break;
    const h = mp3Head(buf, bi);
    if (!h) { bi++; continue; }
    if (bi + h.len > buf.length) break;
    if (skipFirst && first) { first = false; bi += h.len; continue; } // the Xing/Info frame holds no sound
    first = false;
    const ts = (no * h.spf) / h.sr; no++;
    if (ts >= startAt - (12 * h.spf) / h.sr) yield { data: buf.slice(bi, bi + h.len), ts, dur: h.spf / h.sr };
    bi += h.len;
  }
}
async function mp3Source(f) {
  const first = new Uint8Array(await f.slice(0, 16384).arrayBuffer());
  let p0 = 0;
  if (first[0] === 0x49 && first[1] === 0x44 && first[2] === 0x33) p0 = 10 + (((first[6] & 127) << 21) | ((first[7] & 127) << 14) | ((first[8] & 127) << 7) | (first[9] & 127)) + (first[5] & 16 ? 10 : 0);
  const pr = new Uint8Array(await f.slice(p0, p0 + 65536).arrayBuffer());
  let q = 0, h = null; while (q + 4 < pr.length && !(h = mp3Head(pr, q))) q++;
  if (!h) throw new Error("not an mp3");
  let xi = -1;
  for (let k = q + 4; k < q + 44; k++) if ((pr[k] === 0x58 && pr[k + 1] === 0x69 && pr[k + 2] === 0x6e && pr[k + 3] === 0x67) || (pr[k] === 0x49 && pr[k + 1] === 0x6e && pr[k + 2] === 0x66 && pr[k + 3] === 0x6f)) { xi = k; break; }
  let frames = 0;
  if (xi > 0 && pr[xi + 7] & 1) frames = ((pr[xi + 8] << 24) | (pr[xi + 9] << 16) | (pr[xi + 10] << 8) | pr[xi + 11]) >>> 0;
  const duration = frames ? (frames * h.spf) / h.sr : (f.size - p0 - q) / (h.br / 8);
  const cfg = { codec: "mp3", sampleRate: h.sr, numberOfChannels: h.ch };
  if (!(await AudioDecoder.isConfigSupported(cfg)).supported) throw new Error("mp3 not supported");
  const blocks = (s) => decodeStream(cfg, mp3Packets(f, p0 + q, s, xi > 0)), src = mkSrc(duration, blocks);
  src.chunks = (s) => chunkStream(blocks(s), Math.max(s, 0.04)); // the first 40 ms of an MP3 is encoder noise
  return src;
}

/* WAV */
async function wavSource(f) {
  const hd = new DataView(await f.slice(0, 65536).arrayBuffer());
  const id = (o) => String.fromCharCode(hd.getUint8(o), hd.getUint8(o + 1), hd.getUint8(o + 2), hd.getUint8(o + 3));
  let p = 12, fm = null, dOff = 0, dLen = 0;
  while (p + 8 <= hd.byteLength) {
    const name = id(p), sz = hd.getUint32(p + 4, true);
    if (name === "fmt ") fm = { tag: hd.getUint16(p + 8, true), ch: hd.getUint16(p + 10, true), sr: hd.getUint32(p + 12, true), bits: hd.getUint16(p + 22, true) };
    if (name === "data") { dOff = p + 8; dLen = Math.min(sz, f.size - dOff); break; }
    p += 8 + sz + (sz & 1);
  }
  if (!fm || !dOff || !((fm.tag === 1 && fm.bits === 16) || (fm.tag === 3 && fm.bits === 32))) throw new Error("wav format");
  const fr = (fm.ch * fm.bits) / 8, total = Math.floor(dLen / fr);
  return mkSrc(total / fm.sr, async function* (s) {
    let k = Math.min(total, Math.floor(s * fm.sr)); const step = fm.sr * 20;
    while (k < total) {
      const n = Math.min(step, total - k), v = new DataView(await f.slice(dOff + k * fr, dOff + (k + n) * fr).arrayBuffer());
      const ch = []; for (let c = 0; c < fm.ch; c++) ch.push(new Float32Array(n));
      for (let i = 0; i < n; i++) for (let c = 0; c < fm.ch; c++) ch[c][i] = fm.tag === 3 ? v.getFloat32((i * fm.ch + c) * 4, true) : v.getInt16((i * fm.ch + c) * 2, true) / 32768;
      yield { ts: k / fm.sr, ch, sr: fm.sr }; k += n;
    }
  });
}

/* MP4 / M4A / MOV: only the needed track is read (the video data is never loaded) */
async function mp4Open(f) {
  let pos = 0, moov = null;
  while (pos + 8 <= f.size) {
    const h = new DataView(await f.slice(pos, pos + 16).arrayBuffer());
    let sz = h.getUint32(0), hl = 8; const ty = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
    if (sz === 1 && h.byteLength >= 16) { sz = h.getUint32(8) * 4294967296 + h.getUint32(12); hl = 16; } else if (sz === 0) sz = f.size - pos;
    if (sz < hl) break;
    if (ty === "moov") { moov = await f.slice(pos + hl, pos + sz).arrayBuffer(); break; }
    pos += sz;
  }
  if (!moov) throw new Error("no moov box");
  const m = { f, ...mp4Boxes(moov) }, { dv, u8, T, kids, path } = m;
  const top = kids(0, moov.byteLength), chapters = new Set();
  m.traks = top.filter((b) => b.t === "trak").map((box) => {
    const hd = path(box, "mdia", "hdlr"), mdhd = path(box, "mdia", "mdhd"), tkhd = path(box, "tkhd"), stbl = path(box, "mdia", "minf", "stbl");
    if (!hd || !mdhd || !tkhd || !stbl) return null;
    const chap = path(box, "tref", "chap");
    if (chap) for (let o = chap.s; o + 4 <= chap.e; o += 4) chapters.add(dv.getUint32(o));
    const v1 = u8[mdhd.s] === 1, lang = dv.getUint16(mdhd.s + (v1 ? 32 : 20));
    const stsd = path(stbl, "stsd"), es = stsd ? stsd.s + 8 : 0;
    return {
      stbl, stsd, handler: T(hd.s + 8), id: dv.getUint32(tkhd.s + (u8[tkhd.s] === 1 ? 20 : 12)),
      scale: dv.getUint32(mdhd.s + (v1 ? 20 : 12)) || 1,
      mdur: v1 ? dv.getUint32(mdhd.s + 24) * 4294967296 + dv.getUint32(mdhd.s + 28) : dv.getUint32(mdhd.s + 16),
      lang: String.fromCharCode(((lang >> 10) & 31) + 96, ((lang >> 5) & 31) + 96, (lang & 31) + 96),
      entry: es ? T(es + 4) : "", es,
    };
  }).filter(Boolean);
  m.chapters = chapters;
  m.trex = {};
  const mvex = top.find((b) => b.t === "mvex");
  if (mvex) for (const x of kids(mvex.s, mvex.e)) if (x.t === "trex") m.trex[dv.getUint32(x.s + 4)] = { dur: dv.getUint32(x.s + 12), size: dv.getUint32(x.s + 16) };
  return m;
}
function mp4Boxes(buffer) {
  const dv = new DataView(buffer), u8 = new Uint8Array(buffer), T = (o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
  const kids = (s, e) => {
    const out = [];
    while (s + 8 <= e) { let sz = dv.getUint32(s), hl = 8; if (sz === 1) { sz = dv.getUint32(s + 8) * 4294967296 + dv.getUint32(s + 12); hl = 16; } else if (sz === 0) sz = e - s; if (sz < hl || s + sz > e) break; out.push({ t: T(s + 4), a: s, s: s + hl, e: s + sz }); s += sz; }
    return out;
  };
  const path = (b, ...names) => { for (const n of names) { if (!b) return null; b = kids(b.s, b.e).find((x) => x.t === n) || null; } return b; };
  return { dv, u8, T, kids, path };
}
// the sample table of a track: where every packet is, how big, at what time (seconds) and how long
async function mp4Samples(m, t) {
  const { dv, path } = m, stbl = t.stbl, scale = t.scale;
  const stsz = path(stbl, "stsz"), n = stsz ? dv.getUint32(stsz.s + 8) : 0;
  if (!n) return mp4Fragments(m, t);
  const fixed = dv.getUint32(stsz.s + 4), sizes = new Uint32Array(n);
  for (let i = 0; i < n; i++) sizes[i] = fixed || dv.getUint32(stsz.s + 12 + 4 * i);
  const stco = path(stbl, "stco"), co64 = path(stbl, "co64"), cb = stco || co64;
  if (!cb) throw new Error("no chunk offsets");
  const cn = dv.getUint32(cb.s + 4), coff = new Float64Array(cn);
  for (let i = 0; i < cn; i++) coff[i] = stco ? dv.getUint32(cb.s + 8 + 4 * i) : dv.getUint32(cb.s + 8 + 8 * i) * 4294967296 + dv.getUint32(cb.s + 12 + 8 * i);
  const stsc = path(stbl, "stsc"), sn = dv.getUint32(stsc.s + 4), offs = new Float64Array(n);
  let si = 0;
  for (let r = 0; r < sn; r++) {
    const first = dv.getUint32(stsc.s + 8 + 12 * r), spc = dv.getUint32(stsc.s + 12 + 12 * r), last = r + 1 < sn ? dv.getUint32(stsc.s + 8 + 12 * (r + 1)) - 1 : cn;
    for (let c = first; c <= last && si < n; c++) { let o = coff[c - 1]; for (let k = 0; k < spc && si < n; k++) { offs[si] = o; o += sizes[si]; si++; } }
  }
  const stts = path(stbl, "stts"), tn = dv.getUint32(stts.s + 4), times = new Float64Array(n), durs = new Float64Array(n);
  let tt = 0, ix = 0;
  for (let r = 0; r < tn; r++) { const cnt = dv.getUint32(stts.s + 8 + 8 * r), d = dv.getUint32(stts.s + 12 + 8 * r); for (let k = 0; k < cnt && ix < n; k++) { durs[ix] = d / scale; times[ix++] = tt / scale; tt += d; } }
  return { n, sizes, offs, times, durs, duration: t.mdur ? t.mdur / scale : times[n - 1] };
}
// "fragmented" MP4 (screen recorders, some downloaders): the table is spread over many small "moof" parts
async function mp4Fragments(m, t) {
  const read = fileReader(m.f), sizes = [], offs = [], times = [], durs = [];
  let pos = 0, clock = 0, parts = 0;
  while (pos + 8 <= m.f.size) {
    const h = await read(pos, 16), hv = new DataView(h.buffer, h.byteOffset, h.length);
    let sz = hv.getUint32(0); if (sz === 1 && h.length >= 16) sz = hv.getUint32(8) * 4294967296 + hv.getUint32(12); else if (sz === 0) sz = m.f.size - pos;
    if (sz < 8) break;
    if (String.fromCharCode(h[4], h[5], h[6], h[7]) === "moof" && sz < 2e7) {
      if (!(++parts % 64)) await new Promise((r) => setTimeout(r));
      const box = mp4Boxes((await read(pos, sz)).slice().buffer), { dv, kids } = box;
      const moof = kids(0, sz)[0]; let before = pos; // where the data of the previous track part ended
      for (const traf of moof ? kids(moof.s, moof.e).filter((x) => x.t === "traf") : []) {
        const parts2 = kids(traf.s, traf.e), tfhd = parts2.find((x) => x.t === "tfhd"); if (!tfhd) continue;
        const flags = dv.getUint32(tfhd.s) & 0xffffff, id = dv.getUint32(tfhd.s + 4), def = Object.assign({ dur: 0, size: 0 }, m.trex[id]), mine = id === t.id;
        let p = tfhd.s + 8, base = before;
        if (flags & 1) { base = dv.getUint32(p) * 4294967296 + dv.getUint32(p + 4); p += 8; } else if (flags & 0x20000) base = pos;
        if (flags & 2) p += 4;
        if (flags & 8) { def.dur = dv.getUint32(p); p += 4; }
        if (flags & 16) def.size = dv.getUint32(p);
        const tfdt = parts2.find((x) => x.t === "tfdt");
        if (mine && tfdt) clock = dv.getUint8(tfdt.s) === 1 ? dv.getUint32(tfdt.s + 4) * 4294967296 + dv.getUint32(tfdt.s + 8) : dv.getUint32(tfdt.s + 4);
        let data = base;
        for (const trun of parts2.filter((x) => x.t === "trun")) {
          const rf = dv.getUint32(trun.s) & 0xffffff, count = dv.getUint32(trun.s + 4);
          let q = trun.s + 8;
          if (rf & 1) { data = base + dv.getInt32(q); q += 4; }
          if (rf & 4) q += 4;
          for (let i = 0; i < count; i++) {
            let d = def.dur, size = def.size;
            if (rf & 0x100) { d = dv.getUint32(q); q += 4; }
            if (rf & 0x200) { size = dv.getUint32(q); q += 4; }
            if (rf & 0x400) q += 4;
            if (rf & 0x800) q += 4;
            if (mine && data + size <= m.f.size) { offs.push(data); sizes.push(size); times.push(clock / t.scale); durs.push(d / t.scale); clock += d; }
            data += size;
          }
        }
        before = data;
      }
    }
    pos += sz;
  }
  const n = sizes.length;
  if (!n) throw new Error("empty mp4 track");
  return { n, sizes, offs, times, durs, duration: times[n - 1] + durs[n - 1] };
}
function mp4AudioConfig(m, t) {
  const { dv, u8, T, kids } = m, es = t.es, entryEnd = es + dv.getUint32(es), ety = t.entry;
  const sver = dv.getUint16(es + 16), ch = dv.getUint16(es + 24), sr = dv.getUint16(es + 32);
  const start = es + 36 + (sver === 1 ? 16 : sver === 2 ? 36 : 0);
  let ek = kids(start, entryEnd);
  const wave = ek.find((x) => x.t === "wave"); if (wave) ek = ek.concat(kids(wave.s, wave.e)); // old QuickTime files
  if (ety === "mp4a") {
    const d = ek.find((x) => x.t === "esds"); if (!d) throw new Error("no esds");
    let p = d.s + 4, ot = 0, asc = null;
    const len = () => { let n = 0; for (let k = 0; k < 4; k++) { const b = u8[p++]; n = (n << 7) | (b & 127); if (!(b & 128)) break; } return n; };
    while (p < d.e) {
      const tag = u8[p++], l = len(), end = p + l;
      if (tag === 3) { p += 2; const fl = u8[p++]; if (fl & 0x80) p += 2; if (fl & 0x40) p += 1 + u8[p]; if (fl & 0x20) p += 2; continue; }
      if (tag === 4) { ot = u8[p]; p += 13; continue; }
      if (tag === 5) { asc = u8.slice(p, end); break; }
      p = end;
    }
    if (ot === 0x6b || ot === 0x69) return { codec: "mp3", sampleRate: sr, numberOfChannels: ch };
    if (ot === 0x40 && asc && asc.length > 1) { let aot = asc[0] >> 3; if (aot === 31) aot = 32 + (((asc[0] & 7) << 3) | (asc[1] >> 5)); return { codec: "mp4a.40." + aot, sampleRate: sr, numberOfChannels: ch, description: asc }; }
  } else if (ety === "Opus") {
    const d = ek.find((x) => x.t === "dOps"); if (!d) throw new Error("no dOps");
    const map = u8.subarray(d.s + 11, d.e), oh = new Uint8Array(19 + map.length), ov = new DataView(oh.buffer);
    oh.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, u8[d.s + 1]]);
    ov.setUint16(10, dv.getUint16(d.s + 2), true); ov.setUint32(12, dv.getUint32(d.s + 4), true); ov.setInt16(16, dv.getInt16(d.s + 8), true); oh[18] = u8[d.s + 10]; oh.set(map, 19);
    return { codec: "opus", sampleRate: 48000, numberOfChannels: u8[d.s + 1], description: oh };
  } else if (ety === "ac-3" || ety === "ec-3") return { codec: ety, sampleRate: sr || 48000, numberOfChannels: ch || 6 };
  return null;
}
// the samples of a track one by one; neighbouring samples are read together
async function* mp4Packets(f, x, startAt) {
  const { n, sizes, offs, times, durs } = x;
  const batch = (i0) => { let j = i0 + 1, end = offs[i0] + sizes[i0]; while (j < n && offs[j] === end && end - offs[i0] < 4e6) { end += sizes[j]; j++; } return { i0, j, a: offs[i0], b: end }; };
  let lo = 0, hi = n - 1, r = 0; while (lo <= hi) { const mid = (lo + hi) >> 1; if (times[mid] <= startAt) { r = mid; lo = mid + 1; } else hi = mid - 1; }
  let c = batch(Math.max(0, r - 6)), cp = f.slice(c.a, c.b).arrayBuffer();
  for (;;) {
    const nx = c.j < n ? batch(c.j) : null, np = nx ? f.slice(nx.a, nx.b).arrayBuffer() : null; // the next piece is read while this one is decoded
    const buf = new Uint8Array(await cp);
    for (let k = c.i0; k < c.j; k++) { const o = offs[k] - c.a; yield { data: buf.subarray(o, o + sizes[k]), ts: times[k], dur: durs[k] }; }
    if (!nx) break; c = nx; cp = np;
  }
}
async function mp4Source(f) {
  const m = await mp4Open(f);
  const sound = m.traks.filter((t) => t.handler === "soun");
  if (!sound.length) throw finalError("This video has no sound track.");
  const t = sound.find((x) => x.lang === "eng") || sound[0];
  const cfg = mp4AudioConfig(m, t);
  let supported = false;
  if (cfg) { try { supported = (await AudioDecoder.isConfigSupported(cfg)).supported; } catch (e) {} }
  if (!supported) {
    if (/^(ac-3|ec-3|dtsc|dtse|dtsh|dtsl|mlpa)$/.test(t.entry)) throw finalError("The sound of this video is " + (t.entry === "ac-3" ? "Dolby Digital (AC-3)" : t.entry === "ec-3" ? "Dolby Digital Plus (E-AC-3)" : t.entry === "mlpa" ? "Dolby TrueHD" : "DTS") + ", and this browser cannot decode it. Add a subtitle file (.srt) for this video, or convert its sound to AAC.");
    throw new Error("audio codec not supported");
  }
  const x = await mp4Samples(m, t);
  return mkSrc(x.duration, (s) => decodeStream(cfg, mp4Packets(f, x, s)));
}

/* text subtitles stored inside an MP4 / MOV file */
function mp4CueText(kind, d) {
  const dec = (u) => new TextDecoder(u[0] === 0xfe && u[1] === 0xff ? "utf-16be" : "utf-8").decode(u);
  if (kind === "wvtt") {
    const { kids } = mp4Boxes(d.slice().buffer), own = d.slice(), out = [];
    for (const box of kids(0, own.length)) if (box.t === "vttc") for (const c of kids(box.s, box.e)) if (c.t === "payl") out.push(dec(own.subarray(c.s, c.e)));
    return out.join(" ");
  }
  return d.length > 2 ? dec(d.subarray(2, 2 + ((d[0] << 8) | d[1]))) : "";
}
async function mp4SubtitleTracks(f) {
  const m = await mp4Open(f);
  const list = m.traks.filter((t) => ["text", "sbtl", "subt"].includes(t.handler) && ["tx3g", "text", "wvtt"].includes(t.entry) && !m.chapters.has(t.id) && /^(eng|und|mul|```|)$/.test(t.lang));
  list.sort((a, b) => (b.lang === "eng") - (a.lang === "eng"));
  return list.slice(0, 2).map((t) => ({
    read: async (onProgress) => {
      const x = await mp4Samples(m, t), cues = [];
      let i = 0;
      for await (const p of mp4Packets(f, x, 0)) {
        const text = mp4CueText(t.entry, p.data);
        if (text.trim()) cues.push({ start: p.ts, end: p.ts + (p.dur || 3), text });
        if (onProgress && !(++i % 50)) onProgress(i / x.n);
      }
      return cues;
    },
  }));
}

/* anything else: decode the whole file (only small files) */
function wholeSource(f) {
  if (f.size > 90e6) throw new Error("The sound of this big file could not be read piece by piece on this device. Add a subtitle file (.srt), or convert the video to MP4.");
  const src = mkSrc(0, async function* (s) {
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: R16 });
    let buf;
    try { buf = await ctx.decodeAudioData(await f.arrayBuffer()); }
    catch (e) { throw new Error("The sound of this file could not be read. Please try an MP3, M4A or MP4 file."); }
    finally { ctx.close(); }
    src.duration = buf.duration;
    const chs = []; for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
    const step = R16 * 30;
    for (let k = Math.floor(s * R16); k < buf.length; k += step) yield { ts: k / R16, ch: chs.map((c) => c.subarray(k, k + step)), sr: R16 };
  });
  return src;
}
// formats that phone browsers cannot play at all: say so at once instead of failing later
function unplayableKind(h, name) {
  const a = (i, j) => String.fromCharCode(...h.subarray(i, j)), ext = (String(name).match(/\.([a-z0-9]+)$/i) || [])[1] || "";
  if (a(0, 4) === "RIFF" && a(8, 12) === "AVI ") return "AVI";
  if (h[0] === 0x30 && h[1] === 0x26 && h[2] === 0xb2 && h[3] === 0x75) return /wma/i.test(ext) ? "WMA" : "WMV";
  if (a(0, 3) === "FLV") return "FLV";
  if (a(0, 4) === ".RMF") return "RMVB";
  if (h[0] === 0 && h[1] === 0 && h[2] === 1 && (h[3] === 0xba || h[3] === 0xb3)) return "MPEG";
  if (h[0] === 0x47 && h.length > 188 && h[188] === 0x47) return "TS";
  return "";
}
async function openAudio(f) {
  const h = new Uint8Array(await f.slice(0, 12).arrayBuffer()), a = (i, j) => String.fromCharCode(...h.subarray(i, j));
  const wc = typeof AudioDecoder !== "undefined" && typeof EncodedAudioChunk !== "undefined";
  try {
    if (a(0, 4) === "RIFF" && a(8, 12) === "WAVE") return await wavSource(f);
    if (h[0] === 0x1a && h[1] === 0x45 && h[2] === 0xdf && h[3] === 0xa3) return await mkvAudio(f); // MKV and WebM
    if (wc && a(4, 8) === "ftyp") return await mp4Source(f);
    if (wc && (a(0, 3) === "ID3" || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0))) return await mp3Source(f);
  } catch (e) { if (e.final) throw e; console.warn("piece-by-piece reading failed, trying the whole file:", e); }
  return wholeSource(f);
}
function wav(f) {
  const b = new ArrayBuffer(44 + f.length * 2), v = new DataView(b), s = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  s(0, "RIFF"); v.setUint32(4, 36 + f.length * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, f.length * 2, true);
  for (let i = 0; i < f.length; i++) { const x = Math.max(-1, Math.min(1, f[i])); v.setInt16(44 + i * 2, x < 0 ? x * 32768 : x * 32767, true); }
  return new Uint8Array(b);
}
function b64(u) { let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(s); }
