"use strict";

/* ================= uploaded video or podcast ================= */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let wake = null;
async function keepAwake(on) {
  try {
    if (on) { if (!wake && navigator.wakeLock) { wake = await navigator.wakeLock.request("screen"); wake.addEventListener("release", () => { wake = null; }); } }
    else if (wake) { await wake.release(); wake = null; }
  } catch (e) {}
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && job && !job.stop) keepAwake(true); });
function stopUI() { $("stopb").hidden = true; keepAwake(false); }
$("stopb").onclick = () => { if (job) { job.stop = true; $("stopb").hidden = true; status("Stopping…"); } };
$("file").onchange = $("afile").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) startFile(f); };

async function startFile(f) {
  resetStage(); kind = "file"; player.hidden = false; $("ytbox").hidden = true;
  const url = URL.createObjectURL(f), key = "file:" + f.name + ":" + f.size;
  const mine = (cur = { kind: "file", key, yt: null, url }), my = (job = { stop: false, raw: [] });
  player.src = url; showStage(); keepCopy(f, key);
  const at = resumeAt(key);
  if (at) player.addEventListener("loadedmetadata", () => { try { player.currentTime = at; } catch (e) {} toast("Continuing from " + fmt(at)); }, { once: true });
  try {
    let start = 0;
    status("Looking for saved captions…");
    const sv = await api("/api/captions?key=" + encodeURIComponent(key)).catch(() => null);
    if (cur !== mine) return;
    if (sv && sv.data) {
      try { my.raw = JSON.parse(sv.data); } catch (e) { my.raw = []; }
      if (my.raw.length) { add(my.raw, 0); start = sv.upto || 0; }
      if (sv.done && my.raw.length) { stopUI(); await finishVideo(f.name); return; }
    }
    $("stopb").hidden = false; keepAwake(true);
    status("Preparing audio…");
    await transcribe(f, mine, my, start);
  } catch (err) {
    if (cur !== mine) return;
    stopUI(); prog(null);
    status("Could not create captions: " + err.message + (my.raw.length ? " Your progress is saved. Pick the same file again to continue." : ""), "bad");
  }
}

async function sendChunk(pcm, my) {
  let peak = 0; for (let k = 0; k < pcm.length; k += 40) peak = Math.max(peak, Math.abs(pcm[k]));
  if (peak < 0.008) return []; // silence: nothing to send
  const a = b64(wav(pcm));
  for (let t = 0; ; t++) {
    if (my.stop) return [];
    try { return (await api("/api/transcribe", "POST", { audio: a })).segments || []; }
    catch (er) {
      if (er.status === 401 || /limit for today/.test(er.message) || t >= 4) throw er;
      await sleep(1500 * 2 ** t);
    }
  }
}

async function transcribe(f, mine, my, start) {
  const src = await openAudio(f), t00 = Date.now(), from = start;
  let pos = start, lastSave = 0;
  const save = (done) => api("/api/captions", "PUT", { key: mine.key, data: JSON.stringify(my.raw), upto: pos, total: src.duration || 0, done: !!done }).catch(() => {});
  const show = () => {
    const tot = src.duration || 0, el = (Date.now() - t00) / 1000, rate = (pos - from) / el;
    if (tot) prog(Math.min(1, pos / tot));
    const eta = el > 25 && rate > 0 && tot ? " · about " + Math.max(1, Math.round((tot - pos) / rate / 60)) + " min left" : "";
    status("Creating captions… " + fmt(pos) + (tot ? " / " + fmt(tot) : "") + eta + " · keep this screen open");
  };
  const gen = src.chunks(start), fly = []; let eof = false;
  const pull = async () => {
    const it = await gen.next();
    if (it.done) { eof = true; return; }
    const c = it.value, p = sendChunk(c.pcm, my); p.catch(() => {});
    fly.push({ t0: c.t0, len: c.pcm.length / 16000, p });
  };
  try {
    show();
    while (!my.stop) {
      while (!eof && fly.length < 3 && !my.stop) await pull(); // up to 3 pieces are sent at the same time
      if (!fly.length) break;
      const h = fly.shift(), r = await h.p;
      if (cur !== mine || my.stop) break;
      for (const g of r) my.raw.push({ start: g.start + h.t0, end: g.end + h.t0, text: g.text });
      add(r, h.t0); pos = h.t0 + h.len; show();
      if (Date.now() - lastSave > 15000) { lastSave = Date.now(); save(false); }
    }
  } catch (err) {
    if (my.raw.length) await save(false);
    throw err;
  } finally { try { await gen.return(); } catch (e) {} }
  if (cur !== mine) return;
  stopUI(); prog(null);
  if (my.stop) { await save(false); status("Stopped at " + fmt(pos) + ". The captions so far are saved. Pick the same file again to continue."); return; }
  if (!my.raw.length) throw new Error("No speech found in this file.");
  pos = src.duration || pos; await save(true); await finishVideo(f.name);
}
