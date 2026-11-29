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

/* MP4 / M4A / MOV: read only the audio track (the video data is never loaded) */
async function mp4Source(f) {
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
  const dv = new DataView(moov), u8 = new Uint8Array(moov), T = (o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
  const kids = (s, e) => {
    const out = [];
    while (s + 8 <= e) { let sz = dv.getUint32(s), hl = 8; if (sz === 1) { sz = dv.getUint32(s + 8) * 4294967296 + dv.getUint32(s + 12); hl = 16; } else if (sz === 0) sz = e - s; if (sz < hl || s + sz > e) break; out.push({ t: T(s + 4), s: s + hl, e: s + sz }); s += sz; }
    return out;
  };
  const path = (b, ...names) => { for (const n of names) { if (!b) return null; b = kids(b.s, b.e).find((x) => x.t === n) || null; } return b; };
  const trak = kids(0, moov.byteLength).filter((b) => b.t === "trak").find((b) => { const h = path(b, "mdia", "hdlr"); return h && T(h.s + 8) === "soun"; });
  if (!trak) throw new Error("no audio track");
  const mdhd = path(trak, "mdia", "mdhd"), stbl = path(trak, "mdia", "minf", "stbl");
  const v1 = u8[mdhd.s] === 1, scale = dv.getUint32(mdhd.s + (v1 ? 20 : 12));
  const mdur = v1 ? dv.getUint32(mdhd.s + 24) * 4294967296 + dv.getUint32(mdhd.s + 28) : dv.getUint32(mdhd.s + 16);
  const stsd = path(stbl, "stsd"), es = stsd.s + 8, entryEnd = es + dv.getUint32(es), ety = T(es + 4);
  const sver = dv.getUint16(es + 16), ch = dv.getUint16(es + 24), sr = dv.getUint16(es + 32);
  const ek = kids(es + 36 + (sver === 1 ? 16 : sver === 2 ? 36 : 0), entryEnd);
  let cfg = null;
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
    if (ot === 0x6b || ot === 0x69) cfg = { codec: "mp3", sampleRate: sr, numberOfChannels: ch };
    else if (ot === 0x40 && asc && asc.length > 1) { let aot = asc[0] >> 3; if (aot === 31) aot = 32 + (((asc[0] & 7) << 3) | (asc[1] >> 5)); cfg = { codec: "mp4a.40." + aot, sampleRate: sr, numberOfChannels: ch, description: asc }; }
  } else if (ety === "Opus") {
    const d = ek.find((x) => x.t === "dOps"); if (!d) throw new Error("no dOps");
    const map = u8.subarray(d.s + 11, d.e), oh = new Uint8Array(19 + map.length), ov = new DataView(oh.buffer);
    oh.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, u8[d.s + 1]]);
    ov.setUint16(10, dv.getUint16(d.s + 2), true); ov.setUint32(12, dv.getUint32(d.s + 4), true); ov.setInt16(16, dv.getInt16(d.s + 8), true); oh[18] = u8[d.s + 10]; oh.set(map, 19);
    cfg = { codec: "opus", sampleRate: 48000, numberOfChannels: u8[d.s + 1], description: oh };
  }
  if (!cfg || !(await AudioDecoder.isConfigSupported(cfg)).supported) throw new Error("audio codec not supported");
  // sample table: where every audio packet is, how big, and at what time
  const stsz = path(stbl, "stsz"), n = dv.getUint32(stsz.s + 8), fixed = dv.getUint32(stsz.s + 4), sizes = new Uint32Array(n);
  for (let i = 0; i < n; i++) sizes[i] = fixed || dv.getUint32(stsz.s + 12 + 4 * i);
  const stco = path(stbl, "stco"), co64 = path(stbl, "co64"), cb = stco || co64;
  if (!n || !cb) throw new Error("empty or fragmented mp4");
  const cn = dv.getUint32(cb.s + 4), coff = new Float64Array(cn);
  for (let i = 0; i < cn; i++) coff[i] = stco ? dv.getUint32(cb.s + 8 + 4 * i) : dv.getUint32(cb.s + 8 + 8 * i) * 4294967296 + dv.getUint32(cb.s + 12 + 8 * i);
  const stsc = path(stbl, "stsc"), sn = dv.getUint32(stsc.s + 4), offs = new Float64Array(n);
  let si = 0;
  for (let r = 0; r < sn; r++) {
    const first = dv.getUint32(stsc.s + 8 + 12 * r), spc = dv.getUint32(stsc.s + 12 + 12 * r), last = r + 1 < sn ? dv.getUint32(stsc.s + 8 + 12 * (r + 1)) - 1 : cn;
    for (let c = first; c <= last && si < n; c++) { let o = coff[c - 1]; for (let k = 0; k < spc && si < n; k++) { offs[si] = o; o += sizes[si]; si++; } }
  }
  const stts = path(stbl, "stts"), tn = dv.getUint32(stts.s + 4), times = new Float64Array(n);
  let tt = 0, ix = 0;
  for (let r = 0; r < tn; r++) { const cnt = dv.getUint32(stts.s + 8 + 8 * r), d = dv.getUint32(stts.s + 12 + 8 * r); for (let k = 0; k < cnt && ix < n; k++) { times[ix++] = tt / scale; tt += d; } }
  const duration = mdur ? mdur / scale : times[n - 1];
  const batch = (i0) => { let j = i0 + 1, end = offs[i0] + sizes[i0]; while (j < n && offs[j] === end && end - offs[i0] < 4e6) { end += sizes[j]; j++; } return { i0, j, a: offs[i0], b: end }; };
  async function* packets(startAt) {
    let lo = 0, hi = n - 1, r = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (times[m] <= startAt) { r = m; lo = m + 1; } else hi = m - 1; }
    let c = batch(Math.max(0, r - 6)), cp = f.slice(c.a, c.b).arrayBuffer();
    for (;;) {
      const nx = c.j < n ? batch(c.j) : null, np = nx ? f.slice(nx.a, nx.b).arrayBuffer() : null; // the next piece is read while this one is decoded
      const buf = new Uint8Array(await cp);
      for (let k = c.i0; k < c.j; k++) { const o = offs[k] - c.a; yield { data: buf.subarray(o, o + sizes[k]), ts: times[k], dur: k + 1 < n ? times[k + 1] - times[k] : 0 }; }
      if (!nx) break; c = nx; cp = np;
    }
  }
  return mkSrc(duration, (s) => decodeStream(cfg, packets(s)));
}

/* anything else: decode the whole file (only small files) */
function wholeSource(f) {
  if (f.size > 90e6) throw new Error("This file is too big to open in one piece on this device. Please use an MP3, M4A or MP4 file (those are read piece by piece), or a smaller file.");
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
async function openAudio(f) {
  const h = new Uint8Array(await f.slice(0, 12).arrayBuffer()), a = (i, j) => String.fromCharCode(...h.subarray(i, j));
  const wc = typeof AudioDecoder !== "undefined" && typeof EncodedAudioChunk !== "undefined";
  try {
    if (a(0, 4) === "RIFF" && a(8, 12) === "WAVE") return await wavSource(f);
    if (wc && a(4, 8) === "ftyp") return await mp4Source(f);
    if (wc && (a(0, 3) === "ID3" || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0))) return await mp3Source(f);
  } catch (e) { console.warn("piece-by-piece reading failed, trying the whole file:", e); }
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
