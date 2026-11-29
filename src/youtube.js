/* TheBestLearning – YouTube captions */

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

// Free public mirrors of YouTube (they come and go) and, if you add a SUPADATA_API_KEY secret, the Supadata service.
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
async function supadataCaps(env, id) {
  const r = await fetch("https://api.supadata.ai/v1/transcript?url=" + encodeURIComponent("https://youtu.be/" + id) + "&lang=en", { headers: { "x-api-key": env.SUPADATA_API_KEY }, signal: tmo(20000) });
  const j = await r.json();
  if (!r.ok || !Array.isArray(j.content)) throw new Error("supadata " + r.status);
  const segs = mergeCues(j.content.map((c) => ({ start: c.offset / 1000, end: (c.offset + (c.duration || 2000)) / 1000, text: c.text })));
  if (!segs.length) throw new Error("empty");
  return segs;
}

export async function ytCaptions(env, id) {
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
    if (env.SUPADATA_API_KEY) jobs.unshift(supadataCaps(env, id));
    try { segs = await Promise.any(jobs); } catch (e) { why.push("backup sources did not answer"); }
  }
  if (!segs || !segs.length) throw new Error(why.join(" · "));
  return segs;
}
