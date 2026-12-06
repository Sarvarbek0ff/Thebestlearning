/* TheBestLearning – YouTube captions */
import { HttpError } from "./util.js";

/* ---------- YouTube captions ---------- */
const tsec = (s) => { const p = String(s).replace(",", ".").split(":").map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : p[0]; };
// short cues -> sentence-sized caption lines
function mergeCues(cues) {
  const out = [];
  let cur = null;
  for (const c of cues) {
    const text = String(c.text || "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (!cur) cur = { start: c.start, end: c.end, text };
    else { cur.text += " " + text; cur.end = c.end; }
    if (cur.text.length >= 70 || /[.!?]$/.test(cur.text)) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out;
}
// WebVTT, SRT or TTML text -> caption lines
function parseCaptionText(raw) {
  const t = String(raw).replace(/^﻿/, "").replace(/\r/g, "");
  const cues = [];
  if (/<tt[\s>]/.test(t)) {
    for (const m of t.matchAll(/<p [^>]*begin="([^"]+)"[^>]*end="([^"]+)"[^>]*>([\s\S]*?)<\/p>/g)) cues.push({ start: tsec(m[1]), end: tsec(m[2]), text: m[3].replace(/<br\s*\/?>/g, " ").replace(/<[^>]+>/g, "") });
  } else {
    let prev = [];
    for (const b of t.split(/\n{2,}/)) {
      const lines = b.split("\n"), k = lines.findIndex((l) => l.includes("-->"));
      if (k < 0) continue;
      const m = lines[k].match(/([\d:.,]+)\s*-->\s*([\d:.,]+)/);
      if (!m) continue;
      const own = lines.slice(k + 1).map((l) => l.replace(/<[^>]+>/g, "").trim()).filter(Boolean);
      const fresh = own.filter((l) => !prev.includes(l)); // auto captions repeat the previous line
      prev = own;
      if (fresh.length) cues.push({ start: tsec(m[1]), end: tsec(m[2]), text: fresh.join(" ") });
    }
  }
  const dec = (x) => x.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const segs = mergeCues(cues.map((c) => ({ ...c, text: dec(c.text) })));
  if (!segs.length) throw new Error("empty captions");
  return segs;
}

const YT_CLIENTS = [
  { ctx: { clientName: "ANDROID_VR", clientVersion: "1.65.10", deviceMake: "Oculus", deviceModel: "Quest 3", androidSdkVersion: 32, osName: "Android", osVersion: "12L", hl: "en", gl: "US" }, ua: "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip", n: 28 },
  { ctx: { clientName: "ANDROID", clientVersion: "20.10.38", androidSdkVersion: 34, hl: "en", gl: "US" }, ua: "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip", n: 3 },
  { ctx: { clientName: "IOS", clientVersion: "20.10.4", deviceMake: "Apple", deviceModel: "iPhone16,2", osName: "iPhone", osVersion: "18.3.2.22D82", hl: "en", gl: "US" }, ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)", n: 5 },
];
const tmo = (ms) => AbortSignal.timeout(ms);
const isEn = (x) => /^en/i.test(x || "");

// The list of caption tracks of a YouTube video. Every failure reason is collected in `why` so the page can show it.
async function ytTracks(id, why) {
  for (const c of YT_CLIENTS) {
    try {
      const r = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: { "content-type": "application/json", "User-Agent": c.ua, "X-YouTube-Client-Name": String(c.n), "X-YouTube-Client-Version": c.ctx.clientVersion },
        body: JSON.stringify({ context: { client: c.ctx }, videoId: id, contentCheckOk: true, racyCheckOk: true }),
        signal: tmo(6000),
      });
      const j = await r.json();
      const t = j && j.captions && j.captions.playerCaptionsTracklistRenderer && j.captions.playerCaptionsTracklistRenderer.captionTracks;
      if (t && t.length) return t;
      const ps = j && j.playabilityStatus;
      why.push(c.ctx.clientName + ": " + ((ps && ps.status + (ps.reason ? " (" + ps.reason + ")" : "")) || "no caption list"));
    } catch (e) { why.push(c.ctx.clientName + ": " + String((e && e.message) || e).slice(0, 40)); }
  }
  try {
    const page = await (await fetch("https://www.youtube.com/watch?v=" + id, { headers: { "Accept-Language": "en-US,en;q=0.9", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36" }, signal: tmo(6000) })).text();
    const m = page.match(/"captionTracks":(\[.*?\]),"(?:audioTracks|translationLanguages|defaultAudioTrackIndex)"/);
    if (m) return JSON.parse(m[1]);
    why.push("page: no caption list");
  } catch (e) { why.push("page: " + String((e && e.message) || e).slice(0, 40)); }
  return null;
}

// Free public mirrors of YouTube (they come and go).
const PIPED = ["https://pipedapi.kavin.rocks", "https://pipedapi.adminforge.de", "https://api.piped.private.coffee"];
const INVIDIOUS = ["https://inv.nadeko.net", "https://yewtu.be"];
async function pipedCaps(h, id) {
  const j = await (await fetch(h + "/streams/" + id, { signal: tmo(5000) })).json();
  const subs = (j && j.subtitles) || [];
  const s = subs.find((x) => isEn(x.code) && !x.autoGenerated) || subs.find((x) => isEn(x.code));
  if (!s || !s.url) throw new Error("no English track");
  return parseCaptionText(await (await fetch(s.url, { signal: tmo(6000) })).text());
}
async function invidiousCaps(h, id) {
  const j = await (await fetch(h + "/api/v1/captions/" + id, { signal: tmo(5000) })).json();
  const c = (j && j.captions) || [];
  const s = c.find((x) => isEn(x.language_code) && !/auto/i.test(x.label || "")) || c.find((x) => isEn(x.language_code));
  if (!s || !s.url) throw new Error("no English track");
  return parseCaptionText(await (await fetch(h + s.url, { signal: tmo(6000) })).text());
}

export async function ytCaptions(id) {
  const why = [];
  let segs = null;
  const tracks = await ytTracks(id, why);
  if (tracks) {
    const t = tracks.find((x) => isEn(x.languageCode) && x.kind !== "asr") || tracks.find((x) => isEn(x.languageCode));
    if (!t) why.push("no English captions on this video");
    else {
      try {
        const j = await (await fetch(t.baseUrl + "&fmt=json3", { signal: tmo(8000) })).json();
        segs = mergeCues((j.events || []).filter((ev) => ev.segs).map((ev) => ({ start: ev.tStartMs / 1000, end: (ev.tStartMs + (ev.dDurationMs || 2000)) / 1000, text: ev.segs.map((x) => x.utf8).join("") })));
      } catch (e) { why.push("caption file: " + String((e && e.message) || e).slice(0, 40)); }
      if (!segs || !segs.length) why.push("YouTube sent an empty caption file");
    }
  }
  if (!segs || !segs.length) {
    const jobs = PIPED.map((h) => pipedCaps(h, id)).concat(INVIDIOUS.map((h) => invidiousCaps(h, id)));
    try { segs = await Promise.any(jobs); } catch (e) { why.push("backup sources did not answer"); }
  }
  if (!segs || !segs.length) throw new Error(why.join(" · "));
  return segs;
}

/* ---------- second way: Gemini watches the public video itself ----------
   Official Gemini API feature (preview): the YouTube link is given as file_data. Free keys may send up to
   8 hours of YouTube video a day, public videos only. Docs: ai.google.dev/gemini-api/docs/video-understanding */
const YT_AI_MODELS = ["gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash", "gemini-flash-latest"];
const stamp = (sec) => { const s = Math.max(0, Math.floor(sec)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s % 60).padStart(2, "0"); };
function askText(from) {
  return "Write down the English speech of this video, word for word, as captions.\n"
    + "Output plain text only. One caption per line, exactly like this: [MM:SS] words that are said\n"
    + "(after one hour use [H:MM:SS]). The time is the moment the line starts being spoken. A line is one sentence or a short part of it, at most about 14 words.\n"
    + "Do not translate, summarize, describe pictures or add notes. If the speech is not in English, output only NOT_ENGLISH. If nobody speaks, output only NO_SPEECH."
    + (from > 0 ? "\nStart at " + stamp(from) + " and continue to the very end of the video. Do not write anything said before " + stamp(from) + "." : "\nContinue to the very end of the video; do not stop early.");
}
// "[01:05] text" lines -> caption pieces with start and end times
export function parseAiLines(text, from) {
  const cues = [];
  for (const line of String(text).split("\n")) {
    const m = line.match(/^[\s*#>-]*[\[(]?(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)(?:[.,]\d+)?[\])]?[\s*]*[-–—:]?\s*(.+)$/);
    if (!m) continue;
    const start = (+(m[1] || 0)) * 3600 + +m[2] * 60 + +m[3], words = m[4].replace(/\*\*/g, "").trim();
    const last = cues.length ? cues[cues.length - 1].start : -1;
    if (!words || (from > 0 && start < from) || start < last - 1) continue; // older speech repeated, or times going backwards
    cues.push({ start: Math.max(start, last), text: words });
  }
  cues.forEach((c, i) => {
    const next = i + 1 < cues.length ? cues[i + 1].start : c.start + 5;
    c.end = Math.max(c.start + 0.8, Math.min(next, c.start + 1.5 + c.text.length / 12));
  });
  return cues;
}
async function askVideo(env, model, think, id, from, fps) {
  const part = { file_data: { file_uri: "https://www.youtube.com/watch?v=" + id } };
  if (fps) part.video_metadata = { fps };
  const generationConfig = { maxOutputTokens: 60000, temperature: 0, mediaResolution: "MEDIA_RESOLUTION_LOW" };
  if (think) generationConfig.thinkingConfig = think;
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": String(env.GEMINI_API_KEY || "").trim() },
    body: JSON.stringify({ contents: [{ role: "user", parts: [part, { text: askText(from) }] }], generationConfig }),
    signal: tmo(280000),
  });
  let j = null; try { j = await r.json(); } catch (e) {}
  if (!r.ok) throw Object.assign(new Error((j && j.error && j.error.message) || "AI error " + r.status), { code: r.status });
  const c = j && j.candidates && j.candidates[0];
  const text = ((c && c.content && c.content.parts) || []).map((p) => (p.thought ? "" : p.text || "")).join("").trim();
  if (!text) throw Object.assign(new Error("the AI returned nothing" + (c && c.finishReason ? " (" + c.finishReason + ")" : "")), { code: 0 });
  return { text, cut: c.finishReason === "MAX_TOKENS" };
}
export async function ytAiCaptions(env, id, from) {
  if (!String(env.GEMINI_API_KEY || "").trim()) throw new HttpError("The AI key (GEMINI_API_KEY) is not set.", 501);
  let last = null, limited = false;
  const began = Date.now();
  for (const model of YT_AI_MODELS) {
    const think = /gemini-2\.5/.test(model) ? { thinkingBudget: 0 } : { thinkingLevel: "low" };
    for (const t of [think, null]) {
      if (Date.now() - began > 285000) break;
      try {
        const out = await askVideo(env, model, t, id, from, 0);
        if (/^\W*NOT_ENGLISH/.test(out.text)) throw new HttpError("The speech in this video is not English.", 422);
        if (/^\W*NO_SPEECH/.test(out.text)) { if (from > 0) return { segments: [], cut: false, upto: from }; throw new HttpError("The AI heard no speech in this video.", 422); }
        const cues = parseAiLines(out.text, from);
        if (!cues.length) { if (from > 0) return { segments: [], cut: false, upto: from }; throw Object.assign(new Error("the AI answer had no timed lines"), { code: 0 }); }
        // "upto": where a next request must continue (just after the start of the last line heard)
        return { segments: mergeCues(cues), cut: out.cut, upto: Math.floor(cues[cues.length - 1].start) + 1 };
      } catch (e) {
        if (e instanceof HttpError) throw e;
        last = e;
        if (e.code === 429) { limited = true; break; }
        if (e.code === 400 && t) continue;               // maybe the thinking switch: once more without it
        if (e.code === 401) throw new HttpError("Gemini rejected the API key.", 502);
        break;                                            // unknown model, busy, time out: the next model
      }
    }
  }
  if (limited) throw new HttpError("The free AI limit for YouTube videos is reached. Try again later or tomorrow, or paste the transcript.", 429);
  if (last && (last.code === 400 || last.code === 403)) throw new HttpError("The AI cannot open this video. It works only with public videos (not private, unlisted or age-restricted).", 422);
  throw new HttpError("The AI could not make captions: " + String((last && last.message) || "no model answered").slice(0, 160), 502);
}
