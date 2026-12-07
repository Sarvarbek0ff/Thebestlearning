"use strict";

/* ================= player ================= */
let fbPlay = false, fbPos = 0, fbLast = 0, fbDur = 0;
const fbNow = () => (fbPlay ? Math.min(fbDur || 1e9, fbPos + (performance.now() - fbLast) / 1000) : fbPos);
function fbSetPlay(on) {
  if (on && !fbPlay) { fbLast = performance.now(); fbPlay = true; }
  else if (!on && fbPlay) { fbPos = fbNow(); fbPlay = false; }
  if ($("pp")) $("pp").textContent = fbPlay ? "❚❚" : "▶";
}
function fbSeekTo(sec) {
  fbPos = Math.max(0, Math.min(fbDur || 1e9, sec));
  fbLast = performance.now();
}
const time = () => (kind === "yt" ? (yt && yt.getCurrentTime ? yt.getCurrentTime() : 0) : (cur && cur.noVideo ? fbNow() : player.currentTime));
const pauseP = () => { if (kind === "yt") { if (yt && yt.pauseVideo) yt.pauseVideo(); } else if (cur && cur.noVideo) fbSetPlay(false); else player.pause(); };
const playing = () => (kind === "yt" ? !!(yt && yt.getPlayerState && yt.getPlayerState() === 1) : (cur && cur.noVideo ? fbPlay : (!player.paused && !player.ended)));
const ytId = (u) => { const m = u.match(/(?:youtu\.be\/|v=|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})/); return m ? m[1] : /^[A-Za-z0-9_-]{11}$/.test(u.trim()) ? u.trim() : null; };
const ytApi = () => new Promise((ok, no) => {
  if (window.YT && YT.Player) return ok();
  const s = document.createElement("script"); s.src = "https://www.youtube.com/iframe_api"; s.onerror = () => no(new Error("player")); document.head.appendChild(s);
  window.onYouTubeIframeAPIReady = ok; setTimeout(() => { if (!(window.YT && YT.Player)) no(new Error("player")); }, 10000);
});
function resetStage() {
  flush(true); // save where the previous video stopped
  if (job) job.stop = true; job = null; stopUI(); prog(null); $("paste").hidden = true; $("subb").hidden = true;
  fbSetPlay(false); fbPos = 0; fbDur = 0; segs = []; ai = aj = -1; cur = null;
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

/* YouTube captions, in this order: 1) saved before  2) YouTube's own captions  3) the AI listens to the video  4) paste */
const capUrl = (key) => "/api/captions?key=" + encodeURIComponent(key);
const saveCaps = (key, list, dur, done, upto) => api("/api/captions", "PUT", { key, data: JSON.stringify(list), upto: upto || (list.length ? list[list.length - 1].end : 0), total: dur || 0, done: !!done }).catch(() => {});
$("goyt").onclick = async () => {
  const id = ytId($("url").value);
  if (!id) return status("That does not look like a YouTube link.", "bad");
  resetStage(); const mine = (cur = { kind: "yt", key: id, yt: id }); showStage(); status("Getting captions…");
  const ready = loadYT(id).then(() => true, () => false); // the player loads while we look for captions
  const sv = await api(capUrl("yt:" + id)).catch(() => null);
  if (cur !== mine) return;
  let own = [], reason = "";
  if (sv && sv.data) { try { own = JSON.parse(sv.data) || []; } catch (e) {} }
  if (own.length && sv.done) { add(own, 0); return ytDone(mine, ready); }
  if (!own.length) {
    try {
      const j = await api("/api/yt", "POST", { id });
      if (cur !== mine) return;
      add(j.segments, 0); return ytDone(mine, ready);
    } catch (e) { reason = e.message; if (cur !== mine) return; if (!e.status) return noCaps(reason); }
  } else add(own, 0);
  await ytAi(id, mine, own, own.length ? Math.floor(sv.upto || 0) : 0, ready, reason);
};
async function ytDone(mine, ready) {
  await finishVideo(null);
  if (!(await ready) && cur === mine) status("Captions are ready, but the YouTube player could not load.", "bad");
}
async function ytLength(mine, ready) { // seconds, 0 if the player does not know
  if (!(await ready)) return 0;
  for (let i = 0; i < 30 && cur === mine; i++) { const d = yt && yt.getDuration ? yt.getDuration() : 0; if (d > 0) return d; await sleep(200); }
  return 0;
}
async function ytAi(id, mine, list, from, ready, reason) { // from: where earlier AI captions stopped
  const dur = await ytLength(mine, ready), key = "yt:" + id, t0 = Date.now();
  if (cur !== mine) return;
  let problem = "";
  const waiting = () => status((from ? "AI captions: " + fmt(from) + (dur ? " of " + fmt(dur) : "") + ", continuing… " : "YouTube did not give the captions. Now the AI listens to the video, usually 1–3 minutes… ") + fmt((Date.now() - t0) / 1000) + " · keep this screen open");
  const tick = setInterval(() => { if (cur === mine) waiting(); else clearInterval(tick); }, 1000);
  waiting(); keepAwake(true);
  let complete = false;
  try {
    for (let round = 0; round < 4 && !complete; round++) {
      const j = await api("/api/yt-ai", "POST", { id, from, dur });
      if (cur !== mine) return;
      add(j.segments, 0); list.push(...j.segments);
      const end = list.length ? list[list.length - 1].end : 0;
      // complete: near the end of the video, or nothing more is spoken after the last line
      complete = list.length > 0 && !j.cut && (!dur || end >= dur - Math.max(90, dur * 0.1) || (from > 0 && !j.segments.length));
      const upto = Math.floor(j.upto || end);
      if (list.length) await saveCaps(key, list, dur, complete, upto);
      if (!complete && upto < from + 30) break; // no progress
      from = upto;
    }
  } catch (e) { problem = e.message; }
  finally { clearInterval(tick); keepAwake(false); }
  if (cur !== mine) return;
  if (!list.length) return noCaps((problem || "The AI returned no captions.") + (reason ? " YouTube: " + reason : ""));
  await finishVideo(null);
  if (!complete) {
    status("The AI captions reach " + fmt(list[list.length - 1].end) + (dur ? " of " + fmt(dur) : "") + ". Open the video again later to continue, or paste the full transcript below.", "bad");
    $("preason").textContent = problem || reason || ""; $("paste").hidden = false;
  }
}
function noCaps(reason) {
  status("Automatic captions did not work for this video. Paste the transcript below, it takes 20 seconds.", "bad");
  $("preason").textContent = reason || ""; $("paste").hidden = false;
}

/* ---- transcript pasted from YouTube, or a .srt / .vtt / .ass file (the reading of the text is in subs.js) ---- */
async function usePasted(text) {
  if (!cur) return;
  const mine = cur;
  try {
    const list = parseTranscript(text);
    if (mine.kind === "file" && job) { job.stop = true; job.replaced = true; } // the subtitles replace the AI listening
    $("paste").hidden = true; $("subb").hidden = true; segs = []; drawT(); add(list, 0);
    if (job) job.raw = list;
    const dur = mine.kind === "file" ? player.duration || 0 : 0;
    await saveCaps((mine.kind === "yt" ? "yt:" : "") + mine.key, list, dur, true); // saved: next time this video opens with these captions
    if (cur !== mine) return;
    stopUI(); await finishVideo(mine.title || null);
  } catch (e) { status(e.message, "bad"); }
}
$("pgo").onclick = () => usePasted($("ptxt").value);
$("pfile").onchange = async (e) => { const f = e.target.files[0]; e.target.value = ""; if (!f) return; try { const tx = await readTextFile(f); $("ptxt").value = tx.slice(0, 400000); usePasted(tx); } catch (er) { status(er.message, "bad"); } };
$("sfile").onchange = async (e) => { const f = e.target.files[0]; e.target.value = ""; if (!f) return; try { usePasted(await readTextFile(f)); } catch (er) { status(er.message, "bad"); } };

/* Fallback controls when browser cannot render MKV/HEVC video frame */
setInterval(() => {
  if (!cur || !cur.noVideo || $("stage").hidden) return;
  const d = fbDur || (segs.length ? segs[segs.length - 1].end : 0);
  if (d > fbDur) fbDur = d;
  const t = fbNow();
  if (fbPlay && fbDur > 0 && t >= fbDur) { fbPos = fbDur; fbSetPlay(false); }
  if ($("seek") && fbDur > 0) $("seek").value = String(Math.round((t / fbDur) * 1000));
  if ($("tmx")) $("tmx").textContent = fmt(t) + " / " + fmt(fbDur);
}, 250);
$("pp").addEventListener("click", (e) => {
  if (!cur || !cur.noVideo) return;
  e.stopImmediatePropagation();
  if (fbDur > 0 && fbNow() >= fbDur) fbPos = 0;
  fbSetPlay(!fbPlay);
}, true);
$("seek").addEventListener("input", (e) => {
  if (!cur || !cur.noVideo) return;
  e.stopImmediatePropagation();
  const d = fbDur || (segs.length ? segs[segs.length - 1].end : 0);
  if (d > 0) fbSeekTo((+$("seek").value / 1000) * d);
  if ($("tmx")) $("tmx").textContent = fmt(fbNow()) + " / " + fmt(d);
}, true);
