"use strict";

/* ================= SRS review (Anki-style: Again / Hard / Good / Easy) ================= */
// The server decides when a card comes back and also sends the labels under the buttons (1m 6m 10m 4d).
// New cards go through the learning steps (1 min, 10 min), then come back after 1 day and the interval grows.
// A learning card that is due within 20 minutes is shown early when nothing else is left (Anki's "learn ahead").
const LEARN_AHEAD = 20 * 60000;
const BTN = [["Again", "g1"], ["Hard", "g2"], ["Good", "g3"], ["Easy", "g4"]];
let sess = null, rc = null, shown = false, answering = false;

async function startReview(deckId) {
  pauseP();
  if (!tdy || Date.now() >= tdy.start + 864e5) await refreshToday();
  const now = Date.now(), end = dayEnd(), t = tdy, scope = cards.filter((c) => !deckId || c.deck === deckId);
  const L = scope.filter((c) => (c.st === 1 || c.st === 3) && c.due <= now + LEARN_AHEAD);
  const R = scope.filter((c) => c.st === 2 && c.due < end).sort((a, b) => a.due - b.due).slice(0, t ? Math.max(0, t.revMax - t.revc) : 200);
  const N = scope.filter((c) => c.st === 0).sort((a, b) => a.created - b.created || a.id - b.id).slice(0, t ? Math.max(0, t.newMax - t.newc) : 20);
  if (!L.length && !R.length && !N.length) return toast("Nothing to review right now.");
  sess = { deck: deckId || 0, L, R, N, done: 0, t0: Date.now() };
  $("rvm").hidden = false; nextCard();
}
function pickCard() {
  const s = sess, now = Date.now();
  const due = s.L.filter((c) => c.due <= now).sort((a, b) => a.due - b.due)[0];
  return due || s.R[0] || s.N[0] || s.L.slice().sort((a, b) => a.due - b.due)[0] || null;
}
function nextCard() { rc = pickCard(); if (!rc) return finishReview(); shown = false; answering = false; drawReview(); }
function drawReview() {
  const w = rc, s = sess, r = $("rv"), nx = w.nx || [], sp = '<button class="say2" id="rvsay" aria-label="Pronounce">🔊</button>';
  const k = w.st === 0 ? "n" : w.st === 2 ? "r" : "l";
  const cn = (c, n, t) => '<b class="c' + c + (k === c ? " cur" : "") + '" title="' + t + '">' + n + "</b>";
  r.innerHTML = '<button class="cx" id="rvx" aria-label="Close">×</button><div class="top"><span>' + esc(deckName(w.deck)) + '</span><span class="cnt">' + cn("n", s.N.length, "New") + cn("l", s.L.length, "Learning") + cn("r", s.R.length, "To review") + "</span></div>"
    + '<div class="rw">' + esc(w.front) + (w.dir === 0 ? sp : "") + "</div>"
    + (shown
      ? '<hr class="sep"><p class="rm">' + esc(w.back) + (w.dir === 1 ? sp : "") + "</p>" + (w.sentence ? '<p class="rs">“' + esc(w.sentence) + "”</p>" : "")
        + '<div class="gr">' + BTN.map((b, i) => '<button class="' + b[1] + '" data-g="' + (i + 1) + '">' + b[0] + "<small>" + esc(nx[i] || "") + "</small></button>").join("") + "</div>"
      : '<button class="btn" id="rvshow">Show answer</button>');
}
async function answerCard(grade) {
  const c = rc; if (!c || answering) return;
  answering = true;
  document.querySelectorAll("#rv .gr button").forEach((b) => (b.disabled = true));
  try {
    const j = await api("/api/cards/" + c.id + "/review", "POST", { grade });
    Object.assign(c, j.card);
    for (const a of [sess.L, sess.R, sess.N]) { const i = a.indexOf(c); if (i >= 0) a.splice(i, 1); }
    if ((c.st === 1 || c.st === 3) && c.due <= Date.now() + LEARN_AHEAD) sess.L.push(c);
    sess.done++; if (j.today) setToday(j.today);
    nextCard();
  } catch (err) { answering = false; document.querySelectorAll("#rv .gr button").forEach((b) => (b.disabled = false)); toast(err.message); }
}
function finishReview() {
  const s = sess, t = tdy, now = Date.now(), mins = Math.max(1, Math.round((now - s.t0) / 60000));
  const later = cards.filter((c) => (!s.deck || c.deck === s.deck) && (c.st === 1 || c.st === 3) && c.due > now).sort((a, b) => a.due - b.due)[0];
  const wait = later ? Math.max(1, Math.round((later.due - now) / 60000)) : 0;
  $("rv").innerHTML = '<button class="cx" id="rvx" aria-label="Close">×</button><div class="fin"><div class="big">🎉</div><h2>Session complete</h2><p class="sub">' + s.done + " card" + (s.done === 1 ? "" : "s") + " in " + mins + " min"
    + (t && t.streak ? " · 🔥 " + t.streak + "-day streak" : "") + (wait ? "<br>Next card is due in " + (wait < 60 ? wait + " min" : Math.round(wait / 60) + " h") : "") + '</p><button class="btn" id="rvx2">Done</button></div>';
}
function closeReview() { $("rvm").hidden = true; sess = null; rc = null; renderWords(); paintToday(); }
$("rv").addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("#rvx") || t.closest("#rvx2")) return closeReview();
  if (t.closest("#rvsay")) return say(enOf(rc));
  if (t.closest("#rvshow")) { shown = true; return drawReview(); }
  const g = t.closest("[data-g]"); if (g) answerCard(+g.dataset.g);
});
document.addEventListener("keydown", (e) => { // desktop: Space / Enter = show answer, then 1-4 (Space = Good)
  if ($("rvm").hidden || !rc || !sess || e.target.matches("input,textarea")) return;
  const k = e.key, ok = k === " " || k === "Enter";
  if (!shown && ok) { e.preventDefault(); e.stopPropagation(); shown = true; drawReview(); }
  else if (shown && /^[1-4]$/.test(k)) { e.preventDefault(); e.stopPropagation(); answerCard(+k); }
  else if (shown && ok) { e.preventDefault(); e.stopPropagation(); answerCard(3); }
});
$("rvm").addEventListener("mousedown", (e) => { if (e.target === $("rvm")) closeReview(); });
