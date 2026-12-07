"use strict";

/* fullscreen: video on top, captions under it */
function exitFs() { $("stage").classList.remove("fs"); $("fsb").textContent = "⛶"; if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }
$("fsb").onclick = async () => {
  const st = $("stage");
  if (st.classList.contains("fs")) return exitFs();
  st.classList.add("fs"); $("fsb").textContent = "✕";
  try { await st.requestFullscreen(); } catch (e) {}
  closeTip();
};
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) exitFs(); });
addEventListener("keydown", (e) => {
  if (e.key === "Escape") { closeTip(); exitFs(); }
  if (e.target.matches("input,textarea") || kind !== "file" || !player.src || $("app").hidden || !$("v-videos").classList.contains("cur")) return;
  if (e.code === "Space") { e.preventDefault(); player.paused ? player.play() : player.pause(); }
  if (e.code === "ArrowLeft") player.currentTime -= 5;
  if (e.code === "ArrowRight") player.currentTime += 5;
});

/* ================= captions ================= */
function add(list, off) {
  const fresh = [], first = segs.length;
  for (const g of list || []) {
    const text = (g.text || "").trim(); if (!text) continue;
    const s = g.start + off, e = g.end + off;
    let w = (g.words || []).map((x) => ({ t: (x.word || "").trim(), s: x.start + off, e: x.end + off })).filter((x) => x.t);
    if (!w.length) {
      const p = text.split(/\s+/), tot = p.join("").length || 1; let c = s;
      w = p.map((t) => { const d = ((e - s) * t.length) / tot, o = { t, s: c, e: c + d }; c += d; return o; });
    }
    const seg = { s, e, text, w, uz: "", i: segs.length }; segs.push(seg); fresh.push(seg);
  }
  if (fresh.length) appendT(fresh, first);
}
const wordsHTML = (g, i) => '<span class="en">' + g.w.map((x, j) => '<span class="w" data-i="' + i + '" data-j="' + j + '">' + esc(x.t) + "</span>").join(" ") + "</span>";
const segHTML = (g, i) => '<p class="seg" data-i="' + i + '">' + wordsHTML(g, i) + '<span class="uz">' + esc(g.uz) + "</span></p>";
const segEl = (i) => $("transcript").children[i] || null;
// new lines are only added at the end (the page does not redraw the whole transcript), so very long videos stay fast
function appendT(fresh, first) {
  const tr = $("transcript");
  if (!first) tr.innerHTML = "";
  tr.insertAdjacentHTML("beforeend", fresh.map((g, k) => segHTML(g, first + k)).join(""));
  markSaved(first);
  if (!io) io = new IntersectionObserver(seen, { root: tr, rootMargin: "400px 0px" });
  for (let k = first; k < segs.length; k++) io.observe(tr.children[k]);
}
function drawT() {
  if (io) { io.disconnect(); io = null; }
  trq.length = 0; nowEl = null; ai = -1; aj = -1;
  $("transcript").innerHTML = '<p class="hint">Captions will appear here…</p>';
}
/* Uzbek lines are translated only for the lines you can see (plus a little around them) */
const trq = []; let trBusy = false, trT = 0;
let showUz = ls.get("tbl_uz") !== "0";
function paintUzBtn() {
  const b = $("uztog"), tr = $("transcript");
  if (tr) tr.classList.toggle("no-uz", !showUz);
  if (b) {
    b.classList.toggle("on", showUz);
    b.textContent = showUz ? "UZ tarjima: ON" : "UZ tarjima: OFF";
  }
}
paintUzBtn();
if ($("uztog")) $("uztog").onclick = () => {
  showUz = !showUz;
  ls.set("tbl_uz", showUz ? "1" : "0");
  paintUzBtn();
  if (showUz && io) {
    const tr = $("transcript");
    for (let k = 0; k < segs.length; k++) if (!segs[k].uz && !segs[k].q && tr.children[k]) io.observe(tr.children[k]);
  }
};
function seen(es, o) {
  if (!showUz) return;
  for (const en of es) if (en.isIntersecting) {
    const g = segs[+en.target.dataset.i]; o.unobserve(en.target);
    if (g && !g.uz && !g.q) { g.q = true; trq.push(g); }
  }
  if (trq.length) { clearTimeout(trT); trT = setTimeout(flushTr, 200); }
}
async function flushTr() {
  if (trBusy || !trq.length) return;
  trBusy = true;
  const part = trq.splice(0, 15);
  try {
    const r = await api("/api/translate-lines", "POST", { lines: part.map((g) => g.text) });
    part.forEach((g, k) => { g.q = false; g.uz = (r.lines && r.lines[k]) || ""; setUz(g); });
  } catch (e) {
    part.forEach((g) => { g.q = false; });
    setTimeout(() => part.forEach((g) => { const el = segEl(g.i); if (el && io && !g.uz && segs[g.i] === g) io.observe(el); }), 8000);
  }
  trBusy = false;
  if (trq.length) trT = setTimeout(flushTr, 150);
}
function setUz(g) { const el = segEl(g.i), u = el && el.querySelector(".uz"); if (u) u.textContent = g.uz; }
/* all words of one line are translated with ONE request, so the next taps in that line are instant */
function prefetch(g) {
  if (g.pf) return g.pf;
  return (g.pf = api("/api/translate-words", "POST", { sentence: g.text })
    .then((r) => { for (const w in r.words || {}) trc[w + "|" + g.text] = r.words[w]; })
    .catch(() => { g.pf = null; }));
}
function markSaved(from) {
  const set = new Set(cards.filter((c) => c.dir === 0).map((c) => c.front.toLowerCase())), tr = $("transcript");
  for (let i = from || 0; i < segs.length; i++) {
    const el = tr.children[i]; if (!el) break;
    for (const w of el.querySelectorAll(".w")) w.classList.toggle("saved", set.has(norm(w.textContent)));
  }
  vocSavedPaint();
}
function findSeg(t) { let lo = 0, hi = segs.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (segs[m].s <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
function sync() {
  const t = time(); let i = findSeg(t), j = -1;
  if (i >= 0 && t > segs[i].e + 0.7) i = -1;
  if (i >= 0) { const w = segs[i].w; for (let k = w.length - 1; k >= 0; k--) if (w[k].s <= t) { j = k; break; } }
  if (i !== ai) {
    const tr = $("transcript"), old = ai >= 0 ? segEl(ai) : null; if (old) old.classList.remove("act");
    const el = i >= 0 ? segEl(i) : null;
    if (el) { el.classList.add("act"); tr.scrollTo({ top: el.offsetTop - tr.clientHeight / 2 + el.clientHeight / 2 }); }
    if (i >= 0) warm(i);
  }
  if (i !== ai || j !== aj) {
    if (nowEl) { nowEl.classList.remove("now"); nowEl = null; }
    if (i >= 0 && j >= 0) { const s = segEl(i); nowEl = s ? s.querySelector('.w[data-j="' + j + '"]') : null; if (nowEl) nowEl.classList.add("now"); }
  }
  ai = i; aj = j;
}
setInterval(() => {
  if ($("app").hidden || $("stage").hidden) return;
  if (segs.length) sync();
  if (tipS && Date.now() - tipS.t0 > 900 && playing()) closeTip();
}, 90);

/* ================= player bar (the only fullscreen button is the ⛶ in the corner) ================= */
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
let seeking = false;
const toggle = () => { if (player.paused) player.play().catch(() => {}); else player.pause(); };
$("pp").onclick = toggle;
player.addEventListener("click", toggle);
player.addEventListener("play", () => ($("pp").textContent = "❚❚"));
player.addEventListener("pause", () => ($("pp").textContent = "▶"));
player.addEventListener("loadedmetadata", () => { $("seek").value = 0; $("tmx").textContent = "0:00 / " + fmt(player.duration); });
player.addEventListener("timeupdate", () => {
  if (!seeking && player.duration) $("seek").value = Math.round((player.currentTime / player.duration) * 1000);
  $("tmx").textContent = fmt(player.currentTime) + " / " + fmt(player.duration);
});
$("seek").addEventListener("pointerdown", () => (seeking = true));
addEventListener("pointerup", () => (seeking = false));
addEventListener("pointercancel", () => (seeking = false));
$("seek").addEventListener("input", () => { if (player.duration) player.currentTime = ($("seek").value / 1000) * player.duration; });
