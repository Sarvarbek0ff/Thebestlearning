"use strict";

/* ================= subtitles: pasted text, .srt / .vtt / .ass files, and subtitles stored inside a video ================= */
const SUB_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: " ", lrm: "", rlm: "" };
function cleanCue(s) {
  s = String(s);
  if (/\{[^}]*\\p[1-9]/.test(s)) return ""; // a drawing, not words (ASS files)
  return s.replace(/\{\\[^}]*\}/g, "").replace(/\\[Nnh]/g, " ").replace(/<[^>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|apos|#39|nbsp|lrm|rlm);/g, (m, k) => SUB_ENTITIES[k])
    .replace(/[​‎‏﻿]/g, "").replace(/\s+/g, " ").trim();
}
// short subtitle lines are joined into sentences; a pause always starts a new line, so the highlight stays on time
function mergeCues(cues) {
  const list = cues.map((c) => ({ start: c.start, end: c.end, text: cleanCue(c.text) }))
    .filter((c) => isFinite(c.start) && isFinite(c.end) && c.text && !/^[♪♫#*\s.\-–—]+$/.test(c.text))
    .sort((a, b) => a.start - b.start);
  const out = []; let cu = null, prev = null;
  for (const c of list) {
    if (prev && c.text === prev.text && c.start - prev.end < 0.2) { // the same line again (effects in ASS files)
      prev.end = Math.max(prev.end, c.end);
      const last = cu || out[out.length - 1]; if (last) last.end = Math.max(last.end, c.end);
      continue;
    }
    prev = c;
    if (cu && c.start - cu.end > 1.5) { out.push(cu); cu = null; }
    if (!cu) cu = { start: c.start, end: c.end, text: c.text };
    else { cu.text += " " + c.text; cu.end = Math.max(cu.end, c.end); }
    if (cu.text.length >= 70 || /[.!?…]["'”’)\]]*$/.test(cu.text)) { out.push(cu); cu = null; }
  }
  if (cu) out.push(cu);
  return out;
}
function parseAss(t) {
  const T = (s) => { const p = String(s).trim().split(":").map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : NaN; };
  const cues = []; let cols = ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"], events = false;
  for (const line of t.split("\n")) {
    if (/^\[/.test(line)) events = /^\[events\]/i.test(line);
    if (!events) continue;
    if (/^Format:/i.test(line)) cols = line.slice(7).split(",").map((x) => x.trim().toLowerCase());
    else if (/^Dialogue:/i.test(line)) {
      const p = line.slice(9).split(",");
      cues.push({ start: T(p[cols.indexOf("start")]), end: T(p[cols.indexOf("end")]), text: p.slice(cols.length - 1).join(",") });
    }
  }
  return cues;
}
function parseTranscript(raw) {
  const t = String(raw).replace(/^﻿/, "").replace(/\r\n?/g, "\n").trim();
  const T = (s) => { const p = s.replace(",", ".").split(":").map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : NaN; };
  let cues = [];
  if (/^\[events\]/im.test(t) && /^Dialogue:/im.test(t)) cues = parseAss(t);
  else if (t.includes("-->")) {
    let prev = [];
    for (const b of t.split(/\n[ \t]*\n/)) {
      const L = b.split("\n"), k = L.findIndex((l) => l.includes("-->")); if (k < 0) continue;
      const m = L[k].match(/([\d:.,]+)\s*-->\s*([\d:.,]+)/); if (!m) continue;
      const own = L.slice(k + 1).map((l) => l.replace(/<[^>]+>/g, "").trim()).filter(Boolean);
      const fresh = own.filter((l) => !prev.includes(l)); prev = own; // auto captions repeat the previous line
      if (fresh.length) cues.push({ start: T(m[1]), end: T(m[2]), text: fresh.join(" ") });
    }
  } else {
    let c = null;
    for (const l of t.split("\n").map((x) => x.trim()).filter(Boolean)) {
      const m = l.match(/^(\d{1,2}:\d{2}(?::\d{2})?)(?:\s+(.*))?$/);
      if (m) { if (c) cues.push(c); c = { start: T(m[1]), text: m[2] || "" }; }
      else if (c) c.text += (c.text ? " " : "") + l;
    }
    if (c) cues.push(c);
    cues.forEach((x, i) => { x.end = i + 1 < cues.length ? Math.min(cues[i + 1].start, x.start + 8) : x.start + 4; });
  }
  const out = mergeCues(cues);
  if (!out.length) throw new Error("I could not find any timestamps. Paste text like “0:05” with the sentence under it, or choose a .srt / .vtt file.");
  return out;
}
// subtitle files from the internet are not always UTF-8
async function readTextFile(file) {
  if (file.size > 5e6) throw new Error("That file is too big to be a subtitle file. Choose a .srt or .vtt file.");
  const u = new Uint8Array(await file.arrayBuffer());
  if (u[0] === 0xff && u[1] === 0xfe) return new TextDecoder("utf-16le").decode(u);
  if (u[0] === 0xfe && u[1] === 0xff) return new TextDecoder("utf-16be").decode(u);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(u); }
  catch (e) { return new TextDecoder("windows-1252").decode(u); }
}
const COMMON_ENGLISH = new Set("the a i you to it is that and of what we in me this he she be have do not no yes are on for my don't i'm it's your was just know can".split(" "));
function looksEnglish(list) {
  const t = list.slice(0, 400).map((c) => c.text).join(" ").toLowerCase().replace(/’/g, "'");
  const letters = (t.match(/\p{L}/gu) || []).length, latin = (t.match(/[a-z]/g) || []).length;
  if (!letters || latin / letters < 0.9) return false;
  const words = t.match(/[a-z']+/g) || [];
  return words.length < 40 || words.filter((w) => COMMON_ENGLISH.has(w)).length / words.length > 0.14;
}

/* ---------- subtitles inside the video file ---------- */
// returns { cues, note, warn }: cues = ready captions or null, note = why there are none, warn = a playback problem
async function embeddedSubtitles(f, onProgress) {
  const h = new Uint8Array(await f.slice(0, 12).arrayBuffer());
  const isMkv = h[0] === 0x1a && h[1] === 0x45 && h[2] === 0xdf && h[3] === 0xa3, isMp4 = String.fromCharCode(...h.subarray(4, 8)) === "ftyp";
  const res = { cues: null, note: "", warn: "" };
  let tracks = [], seconds = 0;
  if (isMkv) {
    const info = await mkvOpen(f);
    const sound = mkvAudioTrack(info);
    if (sound && /AC3|DTS|TRUEHD|MLP/.test(sound.codec) && !$("player").canPlayType('audio/mp4; codecs="' + (sound.codec === "A_EAC3" ? "ec-3" : "ac-3") + '"'))
      res.warn = "⚠ The sound of this video is " + audioName(sound.codec) + ". Your browser may play it without sound. To hear it, convert the sound to AAC.";
    if (info.tracks.some((t) => t.type === 17 && /PGS|VOBSUB|DVBSUB/.test(t.codec))) res.note = "This video has picture subtitles, which cannot be read as text. ";
    tracks = await mkvSubtitleTracks(f); seconds = info.duration;
  } else if (isMp4) {
    tracks = await mp4SubtitleTracks(f);
    seconds = $("player").duration || 0;
  } else return res;
  for (const t of tracks) {
    let raw = [];
    try { raw = await t.read(onProgress); }
    catch (e) { if (e.message === "stopped") throw e; console.warn("subtitle track:", e); continue; }
    const list = mergeCues(raw);
    const minutes = Math.max(seconds || 0, list.length ? list[list.length - 1].end : 0) / 60;
    // a few lines in a long video are only the "forced" subtitles (signs, foreign speech): not enough to learn from
    if (list.length && raw.length >= Math.max(1, Math.floor(minutes * 2)) && looksEnglish(list)) { res.cues = list; return res; }
  }
  return res;
}
