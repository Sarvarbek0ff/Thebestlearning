"use strict";

/* ================= player ================= */
const time = () => (kind === "yt" ? (yt && yt.getCurrentTime ? yt.getCurrentTime() : 0) : player.currentTime);
const pauseP = () => { if (kind === "yt") { if (yt && yt.pauseVideo) yt.pauseVideo(); } else player.pause(); };
const playing = () => (kind === "yt" ? !!(yt && yt.getPlayerState && yt.getPlayerState() === 1) : !player.paused && !player.ended);
const ytId = (u) => { const m = u.match(/(?:youtu\.be\/|v=|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})/); return m ? m[1] : /^[A-Za-z0-9_-]{11}$/.test(u.trim()) ? u.trim() : null; };
const ytApi = () => new Promise((ok, no) => {
  if (window.YT && YT.Player) return ok();
  const s = document.createElement("script"); s.src = "https://www.youtube.com/iframe_api"; s.onerror = () => no(new Error("player")); document.head.appendChild(s);
  window.onYouTubeIframeAPIReady = ok; setTimeout(() => { if (!(window.YT && YT.Player)) no(new Error("player")); }, 10000);
});
function resetStage() {
  flush(true); // save where the previous video stopped
  if (job) job.stop = true; job = null; stopUI(); prog(null); $("paste").hidden = true;
  segs = []; ai = aj = -1; cur = null;
  try { player.pause(); } catch (e) {}
  player.removeAttribute("src"); if (yt && yt.destroy) { try { yt.destroy(); } catch (e) {} } yt = null; $("ytbox").innerHTML = "";
  $("stage").hidden = true; $("closev").hidden = true; exitFs(); status("");
}
function showStage() { $("stage").hidden = false; $("closev").hidden = false; segs = []; drawT(); paintToday(); paintCont(); }
async function loadYT(id) {
  await ytApi(); kind = "yt"; player.pause(); player.hidden = true; $("ytbox").hidden = false;
  if (yt && yt.destroy) yt.destroy();
  $("ytbox").innerHTML = '<div id="ytp"></div>';
  const at = resumeAt(id);
  yt = new YT.Player("ytp", { videoId: id, playerVars: { playsinline: 1, fs: 0, rel: 0, start: Math.floor(at) } });
  if (at) toast("Continuing from " + fmt(at));
}
function status(t, cls) {
  const el = $("status"); el.className = cls || "";
  el.innerHTML = cls === "good" ? '<span class="tick">✓</span><span>' + esc(t) + "</span>" : esc(t);
}
function prog(p) { const b = $("prog"); b.hidden = p == null; if (p != null) b.firstElementChild.style.width = Math.round(p * 100) + "%"; }

async function finishVideo(title) {
  prog(null); status("Captions ready", "good");
  if (cur) cur.done = true;
  try { const j = await api("/api/videos", "POST", { kind: cur.kind, key: cur.key, title: title || null }); stats = j.stats; recent = j.videos || recent; paintStats(); paintCont(); } catch (e) {}
}

$("goyt").onclick = async () => {
  const id = ytId($("url").value);
  if (!id) return status("That does not look like a YouTube link.", "bad");
  resetStage(); const mine = (cur = { kind: "yt", key: id, yt: id }); showStage(); status("Getting captions…");
  const caps = api("/api/yt", "POST", { id }).then((j) => ({ j }), (e) => ({ e })); // starts at once, while the player is loading
  let perr = false;
  try { await loadYT(id); } catch (e) { perr = true; }
  const r = await caps;
  if (cur !== mine) return;
  if (r.e) return noCaps(r.e.message);
  add(r.j.segments, 0); await finishVideo(null);
  if (perr) status("Captions are ready, but the YouTube player could not load.", "bad");
};
function noCaps(reason) {
  status("The captions could not be loaded automatically (YouTube sometimes blocks servers). Paste the transcript below, it takes 20 seconds.", "bad");
  $("preason").textContent = reason || ""; $("paste").hidden = false;
}

/* ---- transcript pasted from YouTube, or a .srt / .vtt file ---- */
function parseTranscript(raw) {
  const t = String(raw).replace(/^﻿/, "").replace(/\r/g, "").trim();
  const T = (s) => { const p = s.replace(",", ".").split(":").map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : NaN; };
  let cues = [];
  if (t.includes("-->")) {
    let prev = [];
    for (const b of t.split(/\n{2,}/)) {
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
    cues.forEach((x, i) => { x.end = i + 1 < cues.length ? cues[i + 1].start : x.start + 4; });
  }
  cues = cues.filter((c) => isFinite(c.start) && isFinite(c.end) && c.text).sort((a, b) => a.start - b.start);
  if (!cues.length) throw new Error("I could not find any timestamps. Paste text like “0:05” with the sentence under it, or choose a .srt / .vtt file.");
  const out = []; let cu = null;
  for (const c of cues) {
    const x = c.text.replace(/\s+/g, " ").trim();
    if (!cu) cu = { start: c.start, end: c.end, text: x }; else { cu.text += " " + x; cu.end = c.end; }
    if (cu.text.length >= 70 || /[.!?]$/.test(cu.text)) { out.push(cu); cu = null; }
  }
  if (cu) out.push(cu);
  return out;
}
async function usePasted(text) {
  if (!cur || cur.kind !== "yt") return;
  const mine = cur;
  try {
    const list = parseTranscript(text);
    $("paste").hidden = true; segs = []; drawT(); add(list, 0);
    await finishVideo(null);
  } catch (e) { status(e.message, "bad"); }
}
$("pgo").onclick = () => usePasted($("ptxt").value);
$("pfile").onchange = async (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) { const tx = await f.text(); $("ptxt").value = tx.slice(0, 400000); usePasted(tx); } };
