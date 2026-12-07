"use strict";

/* ================= MKV and WebM (Matroska) =================
   The file is read piece by piece, so a 2 GB episode does not fill the phone's memory.
   Used for two things: the sound (for AI captions) and the subtitles stored inside the video. */
const EB = {
  HEAD: 0x1a45dfa3, SEGMENT: 0x18538067, SEEKHEAD: 0x114d9b74, SEEK: 0x4dbb, SEEKID: 0x53ab, SEEKPOS: 0x53ac,
  INFO: 0x1549a966, SCALE: 0x2ad7b1, DURATION: 0x4489, TRACKS: 0x1654ae6b, TRACK: 0xae, NUMBER: 0xd7, TYPE: 0x83, CODEC: 0x86,
  PRIVATE: 0x63a2, LANG: 0x22b59c, LANGIETF: 0x22b59d, NAME: 0x536e, DEFAULT: 0x88, FORCED: 0x55aa, DEFDUR: 0x23e383,
  AUDIO: 0xe1, RATE: 0xb5, CHANNELS: 0x9f, BITS: 0x6264,
  ENCODINGS: 0x6d80, ENCODING: 0x6240, COMPRESSION: 0x5034, ALGO: 0x4254, SETTINGS: 0x4255, ENCRYPTION: 0x5035,
  CLUSTER: 0x1f43b675, TIME: 0xe7, SIMPLE: 0xa3, GROUP: 0xa0, BLOCK: 0xa1, BLOCKDUR: 0x9b,
  CUES: 0x1c53bb6b, CUE: 0xbb, CUETIME: 0xb3, CUEPOS: 0xb7, CUECLUSTER: 0xf1,
  CHAPTERS: 0x1043a770, TAGS: 0x1254c367, ATTACH: 0x1941a469,
};
const EB_TOP = new Set([EB.CLUSTER, EB.CUES, EB.CHAPTERS, EB.TAGS, EB.ATTACH, EB.SEEKHEAD, EB.INFO, EB.TRACKS]);

// reads the file in windows: big ones while going forward, small ones after a jump
function fileReader(f) {
  let buf = null, at = 0;
  return async (pos, len) => {
    len = Math.max(0, Math.min(len, f.size - pos));
    if (!buf || pos < at || pos + len > at + buf.length) {
      const near = buf && pos >= at && pos <= at + buf.length + 65536;
      const size = Math.max(len, near ? 1 << 22 : 1 << 16);
      buf = new Uint8Array(await f.slice(pos, pos + size).arrayBuffer()); at = pos;
    }
    return buf.subarray(pos - at, pos - at + len);
  };
}
function vint(u, i, keepMarker) { // EBML variable-length number: {v, n bytes}; v = -1 means "unknown size"
  const first = u[i];
  if (!first) return null;
  let n = 1; while (n <= 8 && !(first & (0x100 >> n))) n++;
  if (n > 8 || i + n > u.length) return null;
  let v = keepMarker ? first : first & ((0x100 >> n) - 1), ones = !keepMarker && v === (0x100 >> n) - 1;
  for (let k = 1; k < n; k++) { v = v * 256 + u[i + k]; if (u[i + k] !== 255) ones = false; }
  return { v: ones ? -1 : v, n };
}
function ebHead(u, i) {
  const id = vint(u, i, true); if (!id || id.n > 4) return null;
  const size = vint(u, i + id.n, false); if (!size) return null;
  return { id: id.v, size: size.v, hl: id.n + size.n };
}
function ebKids(u, s = 0, e = u.length) { // children of an element that is completely in memory
  const out = [];
  while (s + 1 < e) {
    const h = ebHead(u, s); if (!h || h.size < 0 || s + h.hl + h.size > e) break;
    out.push({ id: h.id, s: s + h.hl, e: s + h.hl + h.size }); s += h.hl + h.size;
  }
  return out;
}
const ebUint = (u, x) => { let v = 0; for (let k = x.s; k < x.e; k++) v = v * 256 + u[k]; return v; };
const ebFloat = (u, x) => { const d = new DataView(u.buffer, u.byteOffset + x.s, x.e - x.s); return x.e - x.s === 4 ? d.getFloat32(0) : x.e - x.s === 8 ? d.getFloat64(0) : 0; };
const ebText = (u, x) => new TextDecoder().decode(u.subarray(x.s, x.e)).replace(/\0+$/, "");

function mkvTrack(u, t) {
  const o = { number: 0, type: 0, codec: "", priv: null, lang: "eng", name: "", def: true, forced: false, frame: 0, rate: 8000, channels: 1, bits: 16, strip: null, zlib: false, locked: false };
  for (const x of ebKids(u, t.s, t.e)) {
    if (x.id === EB.NUMBER) o.number = ebUint(u, x);
    else if (x.id === EB.TYPE) o.type = ebUint(u, x);
    else if (x.id === EB.CODEC) o.codec = ebText(u, x);
    else if (x.id === EB.PRIVATE) o.priv = u.slice(x.s, x.e);
    else if (x.id === EB.LANG) o.lang = ebText(u, x);
    else if (x.id === EB.LANGIETF) o.ietf = ebText(u, x);
    else if (x.id === EB.NAME) o.name = ebText(u, x);
    else if (x.id === EB.DEFAULT) o.def = !!ebUint(u, x);
    else if (x.id === EB.FORCED) o.forced = !!ebUint(u, x);
    else if (x.id === EB.DEFDUR) o.frame = ebUint(u, x) / 1e9;
    else if (x.id === EB.AUDIO) for (const a of ebKids(u, x.s, x.e)) { if (a.id === EB.RATE) o.rate = ebFloat(u, a); if (a.id === EB.CHANNELS) o.channels = ebUint(u, a); if (a.id === EB.BITS) o.bits = ebUint(u, a); }
    else if (x.id === EB.ENCODINGS) for (const en of ebKids(u, x.s, x.e)) for (const c of ebKids(u, en.s, en.e)) {
      if (c.id === EB.ENCRYPTION) o.locked = true;
      if (c.id !== EB.COMPRESSION) continue;
      let algo = 0, set = null;
      for (const y of ebKids(u, c.s, c.e)) { if (y.id === EB.ALGO) algo = ebUint(u, y); if (y.id === EB.SETTINGS) set = u.slice(y.s, y.e); }
      if (algo === 3) o.strip = set; else if (algo === 0) o.zlib = true; else o.locked = true;
    }
  }
  if (o.ietf) o.lang = o.ietf;
  return o;
}

// the description of the file: tracks, length, and where to jump for a given time
async function mkvOpen(f) {
  const read = fileReader(f);
  const headAt = async (pos) => { const h = ebHead(await read(pos, 12), 0); return h && { id: h.id, size: h.size, data: pos + h.hl }; };
  const load = async (h) => { if (h.size < 0 || h.size > 3e7) throw new Error("This MKV file has an unusual structure."); return (await read(h.data, h.size)).slice(); };
  const first = await headAt(0);
  if (!first || first.id !== EB.HEAD) throw new Error("not a Matroska file");
  let seg = await headAt(first.data + first.size);
  while (seg && seg.id !== EB.SEGMENT && seg.size >= 0) seg = await headAt(seg.data + seg.size);
  if (!seg || seg.id !== EB.SEGMENT) throw new Error("This MKV file is damaged.");
  const m = { f, read, headAt, segStart: seg.data, segEnd: seg.size < 0 ? f.size : Math.min(f.size, seg.data + seg.size), scale: 1e6, duration: 0, tracks: [], cues: [], first: 0 };
  let cuesAt = 0, rawDur = 0;
  const readCues = (u) => {
    for (const p of ebKids(u)) {
      if (p.id !== EB.CUE) continue;
      let t = 0, c = -1;
      for (const x of ebKids(u, p.s, p.e)) {
        if (x.id === EB.CUETIME) t = ebUint(u, x);
        if (x.id === EB.CUEPOS && c < 0) for (const y of ebKids(u, x.s, x.e)) if (y.id === EB.CUECLUSTER) c = ebUint(u, y);
      }
      if (c >= 0) m.cues.push([t, m.segStart + c]);
    }
  };
  for (let pos = m.segStart; pos < m.segEnd - 1;) {
    const h = await headAt(pos); if (!h) break;
    if (h.id === EB.CLUSTER) { m.first = pos; break; }
    if (h.id === EB.INFO) { const u = await load(h); for (const x of ebKids(u)) { if (x.id === EB.SCALE) m.scale = ebUint(u, x) || 1e6; if (x.id === EB.DURATION) rawDur = ebFloat(u, x); } }
    else if (h.id === EB.TRACKS) { const u = await load(h); m.tracks = ebKids(u).filter((x) => x.id === EB.TRACK).map((x) => mkvTrack(u, x)); }
    else if (h.id === EB.CUES) readCues(await load(h));
    else if (h.id === EB.SEEKHEAD) {
      const u = await load(h);
      for (const s of ebKids(u)) {
        if (s.id !== EB.SEEK) continue;
        let id = 0, at = -1;
        for (const x of ebKids(u, s.s, s.e)) { if (x.id === EB.SEEKID) id = ebUint(u, x); if (x.id === EB.SEEKPOS) at = ebUint(u, x); }
        if (id === EB.CUES && at >= 0) cuesAt = m.segStart + at;
      }
    }
    if (h.size < 0) break;
    pos = h.data + h.size;
  }
  if (!m.first || !m.tracks.length) throw new Error("This MKV file has no readable tracks.");
  if (!m.cues.length && cuesAt && cuesAt < f.size) { try { const h = await m.headAt(cuesAt); if (h && h.id === EB.CUES) readCues(await load(h)); } catch (e) {} }
  m.duration = (rawDur * m.scale) / 1e9;
  return m;
}

function mkvFrames(u) { // one block can hold several frames ("lacing")
  const flags = u[0], lacing = (flags >> 1) & 3, data = u.subarray(1);
  if (!lacing) return [data];
  const count = data[0] + 1, sizes = [];
  let p = 1;
  if (lacing === 1) for (let i = 0; i < count - 1; i++) { let s = 0, b; do { b = data[p++]; s += b; } while (b === 255); sizes.push(s); }
  else if (lacing === 3) {
    let v = vint(data, p, false); if (!v) return []; p += v.n; let size = v.v; sizes.push(size);
    for (let i = 1; i < count - 1; i++) { v = vint(data, p, false); if (!v) return []; p += v.n; size += v.v - (Math.pow(2, 7 * v.n - 1) - 1); sizes.push(size); }
  } else for (let i = 0; i < count - 1; i++) sizes.push(Math.floor((data.length - 1) / count));
  const out = [];
  for (const s of sizes) { out.push(data.subarray(p, p + s)); p += s; }
  out.push(data.subarray(p));
  return out;
}

// every block of one track, from file position `from`: {time (s), length (s), frames}
async function* mkvBlocks(m, number, from, skipBefore, onPos) {
  const sec = (v) => (v * m.scale) / 1e9;
  const peek = async (h) => { const u = await m.read(h.data, Math.min(10, h.size)); const v = vint(u, 0, false); return v ? { track: v.v, n: v.n } : null; };
  const take = async (h, who, clusterTime, length) => {
    const u = (await m.read(h.data, h.size)).slice(), rel = new DataView(u.buffer).getInt16(who.n);
    return { time: sec(clusterTime + rel), length: sec(length), frames: mkvFrames(u.subarray(who.n + 2)) };
  };
  let pos = from, loops = 0;
  while (pos < m.segEnd - 2) {
    const h = await m.headAt(pos); if (!h) return;
    if (h.id !== EB.CLUSTER) { if (h.size < 0) return; pos = h.data + h.size; continue; }
    if (onPos) onPos(pos / m.f.size);
    if (!(++loops % 64)) await new Promise((r) => setTimeout(r)); // let the page breathe
    const end = h.size < 0 ? m.segEnd : Math.min(m.segEnd, h.data + h.size);
    let p = h.data, clusterTime = 0;
    while (p < end - 1) {
      const c = await m.headAt(p); if (!c || c.size < 0) { p = end; break; }
      if (h.size < 0 && EB_TOP.has(c.id)) break; // a cluster without a size ends where the next part starts
      if (c.data + c.size > m.f.size) { p = end; break; } // the file is cut off
      if (c.id === EB.TIME) {
        clusterTime = ebUint(await m.read(c.data, c.size), { s: 0, e: c.size });
        if (h.size >= 0 && sec(clusterTime) < skipBefore - 40) { p = end; break; }
      } else if (c.id === EB.SIMPLE) {
        const who = await peek(c);
        if (who && who.track === number) yield await take(c, who, clusterTime, 0);
      } else if (c.id === EB.GROUP) {
        let block = null, who = null, length = 0;
        for (let q = c.data; q < c.data + c.size - 1;) {
          const g = await m.headAt(q); if (!g || g.size < 0) break;
          if (g.id === EB.BLOCK) { block = g; who = await peek(g); if (!who || who.track !== number) { block = null; break; } }
          else if (g.id === EB.BLOCKDUR) length = ebUint(await m.read(g.data, g.size), { s: 0, e: g.size });
          q = g.data + g.size;
        }
        if (block) yield await take(block, who, clusterTime, length);
      }
      p = c.data + c.size;
    }
    pos = h.size < 0 ? p : end;
  }
}
function mkvSeek(m, seconds) { // the file position of the last cluster before this time
  const target = ((seconds - 2) * 1e9) / m.scale;
  let best = m.first, bt = -1;
  for (const [t, pos] of m.cues) if (t <= target && t > bt) { best = pos; bt = t; }
  return best;
}
const joinBytes = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };

/* ---------- the sound ---------- */
const isEnglish = (t) => /^en(g|-|$)/i.test(t.lang) || /english|\beng\b/i.test(t.name);
function mkvAudioTrack(m) {
  const list = m.tracks.filter((t) => t.type === 2);
  const score = (t) => (isEnglish(t) ? 4 : 0) + (/comment|descri/i.test(t.name) ? -3 : 0) + (t.def ? 1 : 0);
  return list.sort((a, b) => score(b) - score(a))[0] || null;
}
function aacConfig(t) { // old files store AAC without its settings: build them
  const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350], i = Math.max(0, rates.indexOf(Math.round(t.rate)));
  return new Uint8Array([(2 << 3) | (i >> 1), ((i & 1) << 7) | ((t.channels & 15) << 3)]);
}
function audioName(codec) {
  return /AC3/.test(codec) ? (codec.includes("EAC3") ? "Dolby Digital Plus (E-AC-3)" : "Dolby Digital (AC-3)") : /DTS/.test(codec) ? "DTS" : /TRUEHD|MLP/.test(codec) ? "Dolby TrueHD" : codec.replace(/^A_/, "");
}
const finalError = (msg) => Object.assign(new Error(msg), { final: true }); // no point in trying another way

async function mkvAudio(f) {
  const m = await mkvOpen(f), t = mkvAudioTrack(m);
  if (!t) throw finalError("This video has no sound track.");
  if (t.locked || t.zlib) throw finalError("The sound of this video is protected or packed in a way the browser cannot read. Add a subtitle file (.srt) instead.");
  const dur = (data) => (t.strip ? joinBytes(t.strip, data) : data);
  if (/^A_PCM\/(INT\/LIT|FLOAT)/.test(t.codec)) {
    const float = t.codec.includes("FLOAT"), bytes = t.bits / 8, frame = bytes * t.channels;
    if (!(float ? t.bits === 32 : t.bits === 16 || t.bits === 24)) throw finalError("This kind of sound is not supported. Add a subtitle file (.srt) instead.");
    return mkSrc(m.duration, async function* (s) {
      for await (const b of mkvBlocks(m, t.number, mkvSeek(m, s), s)) {
        let ts = b.time;
        for (const raw of b.frames) {
          const d = dur(raw), n = Math.floor(d.length / frame), v = new DataView(d.buffer, d.byteOffset, d.byteLength), ch = [];
          for (let c = 0; c < t.channels; c++) {
            const out = new Float32Array(n);
            for (let i = 0; i < n; i++) { const o = i * frame + c * bytes; out[i] = float ? v.getFloat32(o, true) : bytes === 2 ? v.getInt16(o, true) / 32768 : ((d[o] | (d[o + 1] << 8) | (d[o + 2] << 24 >> 8)) / 8388608); }
            ch.push(out);
          }
          if (ts + n / t.rate > s) yield { ts, ch, sr: t.rate };
          ts += n / t.rate;
        }
      }
    });
  }
  if (typeof AudioDecoder === "undefined") throw new Error("no audio decoder in this browser");
  const base = { sampleRate: Math.round(t.rate), numberOfChannels: t.channels };
  let cfg = null, step = 0.02;
  if (t.codec.startsWith("A_AAC")) { const d = t.priv && t.priv.length > 1 ? t.priv : aacConfig(t); let o = d[0] >> 3; if (o === 31) o = 32 + (((d[0] & 7) << 3) | (d[1] >> 5)); cfg = { ...base, codec: "mp4a.40." + o, description: d }; step = 1024 / t.rate; }
  else if (t.codec === "A_OPUS") cfg = { ...base, sampleRate: 48000, codec: "opus", description: t.priv };
  else if (t.codec === "A_VORBIS") { cfg = { ...base, codec: "vorbis", description: t.priv }; step = 0.021; }
  else if (t.codec === "A_MPEG/L3") { cfg = { ...base, codec: "mp3" }; step = 1152 / t.rate; }
  else if (t.codec === "A_FLAC") { cfg = { ...base, codec: "flac", description: t.priv }; step = 4096 / t.rate; }
  else if (t.codec === "A_AC3" || t.codec === "A_EAC3") { cfg = { ...base, codec: t.codec === "A_AC3" ? "ac-3" : "ec-3" }; step = 1536 / t.rate; }
  let supported = false;
  if (cfg) { try { supported = (await AudioDecoder.isConfigSupported(cfg)).supported; } catch (e) {} }
  if (!supported) throw finalError("The sound of this video is " + audioName(t.codec) + ", and this browser cannot decode it. Add a subtitle file (.srt) for this video, or convert its sound to AAC.");
  async function* packets(s) {
    for await (const b of mkvBlocks(m, t.number, mkvSeek(m, s), s)) {
      for (let i = 0; i < b.frames.length; i++) {
        const ts = b.time + i * (t.frame || step);
        if (ts >= s - 0.5) yield { data: dur(b.frames[i]), ts: Math.max(0, ts), dur: t.frame || step };
      }
    }
  }
  return mkSrc(m.duration, (s) => decodeStream(cfg, packets(s)));
}

/* ---------- subtitles inside the video ---------- */
const TEXT_SUBS = /^(S_TEXT\/(UTF8|ASS|SSA|WEBVTT)|S_(ASS|SSA)|D_WEBVTT\/(SUBTITLES|CAPTIONS))$/;
async function inflate(data) {
  const s = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
// returns cue lists to try, the most promising first: [{ read(onProgress) -> cues }]
async function mkvSubtitleTracks(f) {
  const m = await mkvOpen(f);
  const score = (t) => (isEnglish(t) ? 8 : 0) + (t.forced || /forced|sign|song/i.test(t.name) ? -6 : 0) + (/sdh|hearing|\bcc\b/i.test(t.name) ? -1 : 0) + (t.def ? 1 : 0);
  const list = m.tracks.filter((t) => t.type === 17 && TEXT_SUBS.test(t.codec) && !t.locked && (isEnglish(t) || /^(und|mul|)$/i.test(t.lang))).sort((a, b) => score(b) - score(a));
  return list.slice(0, 2).map((t) => ({
    read: async (onProgress) => {
      const cues = [], ass = /ASS|SSA/.test(t.codec), dec = new TextDecoder();
      for await (const b of mkvBlocks(m, t.number, m.first, 0, onProgress)) {
        let d = b.frames[0]; if (!d) continue;
        if (t.strip) d = joinBytes(t.strip, d);
        if (t.zlib) d = await inflate(d);
        let text = dec.decode(d);
        if (ass) text = text.split(",").slice(8).join(",");
        cues.push({ start: b.time, end: b.time + (b.length || 3), text });
      }
      return cues;
    },
  }));
}
