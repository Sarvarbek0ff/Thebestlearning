"use strict";

/* ================= review (FSRS, with the buttons and habits of Anki) =================
   Again / Hard / Good / Easy. The schedule is worked out on the phone (fsrs.js), so the next card appears at once,
   also without internet (offline.js sends the answers). A word has up to two cards; they never come on the same day.
   A learning card that is due within 20 minutes is shown early when nothing else is left (Anki's "learn ahead"). */
const LEARN_AHEAD = 20 * 60000;
const BTN = [["Again", "g1"], ["Hard", "g2"], ["Good", "g3"], ["Easy", "g4"]];
let sess = null, rc = null, shown = false, shownAt = 0;

const deckOf = (id) => decks.find((d) => d.id === id);
const isBuried = (c) => c.bury >= TBLSRS.dayNum(nowMs());

// The cards that may be studied today: the daily limits of each deck, and at most one card of each word.
function buildQueue(scope) {
  const today = TBLSRS.dayNum(nowMs()), end = TBLSRS.dayStart(today + 1);
  const live = scope.filter((c) => !c.susp && !(c.bury >= today));
  const L = live.filter((c) => (c.st === 1 || c.st === 3) && c.due < end);
  const used = new Set(L.map(wordKey)), left = new Map();
  const room = (id) => {
    let x = left.get(id);
    if (!x) {
      const d = deckOf(id) || {}, done = (tdy && tdy.day === today && tdy.decks && tdy.decks[id]) || { n: 0, r: 0 };
      x = { n: Math.max(0, (d.newlim ?? 20) - done.n), r: Math.max(0, (d.revlim ?? 200) - done.r) }; left.set(id, x);
    }
    return x;
  };
  const take = (list, key) => list.filter((c) => { const w = wordKey(c), x = room(c.deck); if (used.has(w) || x[key] <= 0) return false; x[key]--; used.add(w); return true; });
  const mixed = (c) => (Math.imul(c.id + today, 2654435761) >>> 0); // reviews of the same day in a mixed (but steady) order
  const R = take(live.filter((c) => c.st === 2 && c.due < end).sort((a, b) => TBLSRS.dayNum(a.due) - TBLSRS.dayNum(b.due) || mixed(a) - mixed(b)), "r");
  const N = take(live.filter((c) => c.st === 0).sort((a, b) => a.created - b.created || a.id - b.id), "n");
  return { L, R, N };
}
const sessScope = () => cards.filter((c) => !sess.deck || c.deck === sess.deck);

async function startReview(deckId) {
  pauseP();
  if ((!tdy || nowMs() >= tdy.start + 864e5) && !offline) await refreshToday();
  if (tdy && nowMs() >= tdy.start + 864e5) tdy = rollDay(tdy);
  const q = buildQueue(cards.filter((c) => !deckId || c.deck === deckId));
  if (!q.L.length && !q.R.length && !q.N.length) return toast("Nothing to review right now.");
  sess = { deck: deckId || 0, L: q.L, R: q.R, N: q.N, rAll: q.R.length, nAll: q.N.length, rDone: 0, nDone: 0, done: 0, last: 0, undo: [], t0: Date.now() };
  $("rvm").hidden = false; nextCard();
}
// due learning cards first; otherwise new cards are spread evenly between the reviews; never the same word twice in a row if there is another card
function pickCard() {
  const s = sess, t = nowMs(), byDue = (a, b) => a.due - b.due;
  const due = s.L.filter((c) => c.due <= t).sort(byDue);
  const newTurn = !s.R.length || (s.N.length > 0 && (s.nDone + 1) / (s.nAll + 1) < (s.rDone + 1) / (s.rAll + 1));
  const main = (newTurn ? [s.N[0], s.R[0], s.N[1], s.R[1]] : [s.R[0], s.N[0], s.R[1], s.N[1]]).filter(Boolean);
  const ahead = s.L.filter((c) => c.due > t && c.due <= t + LEARN_AHEAD).sort(byDue);
  const order = due.concat(main, ahead);
  return order.find((c) => wordKey(c) !== s.last) || order[0] || null;
}
function nextCard() {
  Object.assign(sess, buildQueue(sessScope()));
  rc = pickCard(); if (!rc) return finishReview();
  show(rc);
}
function show(c) { rc = c; shown = false; shownAt = nowMs(); drawReview(); }
function drawReview() {
  const w = rc, s = sess, r = $("rv"), sp = '<button class="say2" id="rvsay" aria-label="Pronounce">🔊</button>';
  if (!w) return;
  const k = w.st === 0 ? "n" : w.st === 2 ? "r" : "l";
  const cn = (c, n, t) => '<b class="c' + c + (k === c ? " cur" : "") + '" title="' + t + '">' + n + "</b>";
  const tool = (id, label, off) => '<button id="' + id + '"' + (off ? " disabled" : "") + ">" + label + "</button>";
  let nx = [];
  if (shown) nx = TBLSRS.previews(asSrs(w), nowMs());
  r.innerHTML = '<button class="cx" id="rvx" aria-label="Close">×</button><div class="top"><span>' + (offline ? "📴 " : "") + esc(deckName(w.deck)) + '</span><span class="cnt">' + cn("n", s.N.length, "New") + cn("l", s.L.length, "Learning") + cn("r", s.R.length, "To review") + "</span></div>"
    + '<div class="rtools">' + tool("rvundo", "↶ Undo", !s.undo.length) + tool("rvedit", "✎ Edit") + tool("rvbury", "⏭ Bury") + tool("rvsusp", "⏸ Suspend") + "</div>"
    + '<div class="rw">' + esc(w.front) + (w.dir === 0 ? sp : "") + "</div>"
    + (shown
      ? '<hr class="sep"><p class="rm">' + esc(w.back) + (w.dir === 1 ? sp : "") + "</p>" + (w.sentence ? '<p class="rs">“' + esc(w.sentence) + "”</p>" : "")
        + (w.lapses >= TBLSRS.LEECH ? '<p class="leech">🩸 Hard word: forgotten ' + w.lapses + " times. Make the card clearer (✎ Edit) or put it aside (⏸ Suspend).</p>" : "")
        + '<div class="gr">' + BTN.map((b, i) => '<button class="' + b[1] + '" data-g="' + (i + 1) + '">' + b[0] + "<small>" + esc(nx[i] || "") + "</small></button>").join("") + "</div>"
      : '<button class="btn" id="rvshow">Show answer</button>');
}
function reveal() { if (rc && !shown) { shown = true; drawReview(); } }

function answerCard(grade) {
  const c = rc; if (!c || !sess || !shown) return;
  const ts = nowMs(), was = c.st, rid = newId();
  const prev = applyAnswer(c, grade, ts);
  const oid = pushOp({ op: "answer", rid, card: c.id, grade, ts, ms: Math.min(60000, Math.max(0, ts - shownAt)) });
  sess.undo.push({ type: "answer", id: c.id, oid, rid, prev, was, ts });
  if (was === 0) sess.nDone++; if (was === 2) sess.rDone++;
  sess.done++; sess.last = wordKey(c);
  countAnswer(c.deck, was, 1, ts);
  if (grade === 1 && was === 2 && c.lapses >= TBLSRS.LEECH && c.lapses % TBLSRS.LEECH === 0) toast("🩸 “" + enOf(c) + "” is a hard word for you. Edit or suspend it.");
  nextCard();
}
function setAside(kind) { // bury = hide until tomorrow; suspend = hide until you bring it back
  const c = rc; if (!c || !sess) return;
  const op = kind === "bury" ? { op: "bury", card: c.id, ts: nowMs() } : { op: "suspend", card: c.id, on: 1, ts: nowMs() };
  const back = applyAside(op);
  sess.undo.push({ type: kind, id: c.id, back, oid: pushOp(op) });
  toast(kind === "bury" ? "This word is hidden until tomorrow" : "Suspended. You can bring it back in All words.");
  sess.last = wordKey(c); nextCard();
}
function undoReview() {
  const s = sess; if (!s || !s.undo.length) return;
  const e = s.undo.pop(), c = findCard(e.id);
  if (!c) return toast("That card no longer exists.");
  if (e.type === "answer") {
    restoreAnswer(c, e.prev);
    takeBack(e.oid, { op: "undo", rid: e.rid, card: c.id, ts: e.ts, was: e.was, prev: e.prev });
    countAnswer(c.deck, e.was, -1, e.ts);
    s.done = Math.max(0, s.done - 1); if (e.was === 0) s.nDone--; if (e.was === 2) s.rDone--;
  } else {
    const op = e.type === "bury" ? { op: "unbury", card: c.id, ts: nowMs(), back: e.back } : { op: "suspend", card: c.id, on: 0, ts: nowMs(), back: e.back };
    applyAside(op); takeBack(e.oid, op);
  }
  s.last = 0; Object.assign(s, buildQueue(sessScope())); saveSnap(); show(c); // the same card comes back
}
function finishReview() {
  const s = sess, t = tdy, now = nowMs(), mins = Math.max(1, Math.round((Date.now() - s.t0) / 60000));
  const later = sessScope().filter((c) => !c.susp && !isBuried(c) && (c.st === 1 || c.st === 3) && c.due > now).sort((a, b) => a.due - b.due)[0];
  const wait = later ? Math.max(1, Math.round((later.due - now) / 60000)) : 0;
  rc = null;
  $("rv").innerHTML = '<button class="cx" id="rvx" aria-label="Close">×</button><div class="fin"><div class="big">🎉</div><h2>Session complete</h2><p class="sub">' + s.done + " card" + (s.done === 1 ? "" : "s") + " in " + mins + " min"
    + (t && t.streak ? " · 🔥 " + t.streak + "-day streak" : "") + (wait ? "<br>Next card is due in " + (wait < 60 ? wait + " min" : Math.round(wait / 60) + " h") : "") + '</p><button class="btn" id="rvx2">Done</button>'
    + (s.undo.length ? '<button class="btn alt" id="rvundo" style="margin-top:10px">↶ Undo the last action</button>' : "") + "</div>";
}
function closeReview() { $("rvm").hidden = true; sess = null; rc = null; renderWords(); paintToday(); saveSnap(); flushOps(); }
function reviewAfterEdit() { if (sess && rc && !$("rvm").hidden) drawReview(); }
$("rv").addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("#rvx") || t.closest("#rvx2")) return closeReview();
  if (t.closest("#rvundo")) return undoReview();
  if (t.closest("#rvedit")) return rc && openEdit(rc.id);
  if (t.closest("#rvbury")) return setAside("bury");
  if (t.closest("#rvsusp")) return setAside("suspend");
  if (t.closest("#rvsay")) return say(enOf(rc));
  if (t.closest("#rvshow")) return reveal();
  const g = t.closest("[data-g]"); if (g) answerCard(+g.dataset.g);
});
document.addEventListener("keydown", (e) => { // desktop: Space / Enter = show answer, then 1-4 (Space = Good); U = undo, E = edit, - = bury, @ = suspend
  if ($("rvm").hidden || !sess || !$("addm").hidden || e.target.matches("input,textarea,select")) return;
  const k = e.key, ok = k === " " || k === "Enter";
  const stop = () => { e.preventDefault(); e.stopPropagation(); };
  if (k === "u" || k === "U" || ((e.ctrlKey || e.metaKey) && k === "z")) { stop(); return undoReview(); }
  if (!rc || e.ctrlKey || e.metaKey || e.altKey) return;
  if (k === "e" || k === "E") { stop(); return openEdit(rc.id); }
  if (k === "-") { stop(); return setAside("bury"); }
  if (k === "@") { stop(); return setAside("suspend"); }
  if (!shown && ok) { stop(); reveal(); }
  else if (shown && /^[1-4]$/.test(k)) { stop(); answerCard(+k); }
  else if (shown && ok) { stop(); answerCard(3); }
});
$("rvm").addEventListener("mousedown", (e) => { if (e.target === $("rvm")) closeReview(); });
