"use strict";

/* ================= My words: decks -> flashcards ================= */
let openDeck = null, deckView = "menu", filter = "all"; // deckView: "menu" (Repeat words / Practice) or "list" (all words)
const isDue = (c) => !c.susp && !isBuried(c) && (c.st === 0 || (c.st === 2 ? c.due < dayEnd() : c.due <= nowMs()));
function dueText(c) {
  const now = nowMs();
  if (c.susp) return "Not in review";
  if (isBuried(c)) return "Hidden until tomorrow";
  if (c.st === 0) return "New";
  if (c.st === 2) return c.due < dayEnd() ? "Due today" : "in " + (Math.round((c.due - dayEnd()) / 864e5) + 1) + " d";
  const m = (c.due - now) / 6e4;
  return m <= 0 ? "Due now" : m < 60 ? "in " + Math.max(1, Math.round(m)) + " min" : "in " + Math.round(m / 60) + " h";
}
const STATE = { new: "New", learning: "Learning", mastered: "Mastered" };
const enOf = (c) => (c.dir === 0 ? c.front : c.back);
function cardHTML(c) {
  return '<article class="fc"><button class="ed" data-id="' + c.id + '" aria-label="Edit">✎</button><button class="del" data-id="' + c.id + '" aria-label="Delete">×</button><div class="fb"><div class="fw">' + esc(c.front)
    + '<button class="say2" data-w="' + esc(enOf(c)) + '" aria-label="Pronounce">🔊</button></div><div class="fm">' + esc(c.back)
    + '</div><div class="fs2"><span><span class="bd ' + c.state + '">' + STATE[c.state] + "</span>" + (c.susp ? ' <span class="bd susp">Suspended</span>' : "") + (c.lapses >= TBLSRS.LEECH ? ' <span class="bd lch">🩸 Hard</span>' : "") + "</span><span>" + (c.dir ? "UZ → EN · " : "EN → UZ · ") + dueText(c) + "</span></div>"
    + (c.susp ? '<button class="btn alt sm unsus" data-id="' + c.id + '">▶ Bring back to review</button>' : "") + "</div></article>";
}
function renderWords() {
  const root = $("wbody");
  if (!decks.length && !cards.length) {
    root.innerHTML = '<div class="empty"><div class="big">0</div><h2>Words saved</h2><p>Tap any word in a video caption and press “+ Save”, or add a word yourself.</p><button class="btn" id="egov">Go to Home and save your first word</button><button class="btn alt" id="eadd" style="margin-top:10px">+ Add a word yourself</button></div>';
    return;
  }
  if (openDeck && !decks.some((d) => d.id === openDeck)) openDeck = null;
  if (!openDeck) {
    const due = dueCounts(cards).total;
    root.innerHTML = '<div class="whead"><h2>' + stats.words + ' Words saved</h2>' + (due ? '<button class="btn sm" id="rvs">Review ' + due + " due</button>" : "") + '<button class="btn alt sm" id="wadd">+ Add</button></div>'
      + '<div class="dks">' + decks.map((d) => {
        const cs = cards.filter((c) => c.deck === d.id), n = cs.filter((c) => c.dir === 0).length, dd = dueCounts(cs).total;
        return '<div class="dkw" data-d="' + d.id + '"><button class="dk" data-d="' + d.id + '"><span class="dn">' + esc(d.name) + '</span><span class="dm">' + n + " word" + (n === 1 ? "" : "s") + "</span>" + (dd ? '<span class="bd due">' + dd + " due</span>" : "") + '</button><button class="dtr" data-d="' + d.id + '" aria-label="Delete deck">🗑</button></div>';
      }).join("") + '</div><p class="hint" style="margin-top:12px">Tip: press and hold a deck to delete it.</p>';
    return;
  }
  const d = decks.find((x) => x.id === openDeck), all = cards.filter((c) => c.deck === d.id), words = all.filter((c) => c.dir === 0).length;
  if (deckView === "menu") {
    const q = dueCounts(all);
    root.innerHTML = '<div class="whead"><button class="back" id="dback" aria-label="Back">←</button><h2>' + esc(d.name) + '</h2><button class="btn alt sm" id="wadd">+ Add</button></div>'
      + '<div class="dmenu"><div class="dstat"><div class="n"><b>' + q.n + '</b><span>New</span></div><div class="l"><b>' + q.l + '</b><span>Learning</span></div><div class="r"><b>' + q.r + "</b><span>To review</span></div></div>"
      + '<button class="dact pri" id="drep">Repeat words<small>' + (q.total ? q.total + " card" + (q.total === 1 ? "" : "s") + " to review now" : "Nothing due · opens all " + words + " words") + "</small></button>"
      + '<button class="dact sec" id="dprac">Practice<small>Fill the blank, match pairs, listen &amp; type, say it</small></button>'
      + '<div class="dlinks"><button class="btn alt sm" id="dlist">All words · ' + words + '</button><button class="btn alt sm" id="dopt">⚙ Daily limits · ' + (d.newlim ?? 20) + " new</button></div></div>";
    return;
  }
  const cnt = { all: all.length, due: 0, new: 0, learning: 0, mastered: 0 };
  all.forEach((c) => { cnt[c.state]++; if (isDue(c)) cnt.due++; });
  const list = all.filter((c) => filter === "all" || (filter === "due" ? isDue(c) : c.state === filter));
  const chip = (k, l) => '<button class="chip' + (filter === k ? " on" : "") + '" data-f="' + k + '">' + l + " " + cnt[k] + "</button>";
  root.innerHTML = '<div class="whead"><button class="back" id="dback" aria-label="Back">←</button><h2>' + esc(d.name) + '</h2><button class="btn sm" id="wadd">+ Add</button></div>'
    + '<div class="chips">' + chip("all", "All") + chip("due", "Due") + chip("new", "New") + chip("learning", "Learning") + chip("mastered", "Mastered") + "</div>"
    + '<div class="grid">' + (list.length ? list.map(cardHTML).join("") : '<p class="sub">No cards here yet.</p>') + "</div>"
    + '<button class="btn alt sm" id="ddel" style="margin-top:18px">Delete this deck</button>';
}

/* press and hold a deck: a trash button appears next to it */
let lp = null;
const disarm = () => document.querySelectorAll(".dkw.arm").forEach((x) => x.classList.remove("arm"));
function arm(w) { disarm(); w.classList.add("arm"); try { navigator.vibrate && navigator.vibrate(15); } catch (e) {} }
$("wbody").addEventListener("pointerdown", (e) => {
  const dk = e.target.closest(".dk");
  if (lp) clearTimeout(lp.t);
  if (!dk || e.button > 0) { lp = null; return; }
  const w = dk.parentNode; lp = { x: e.clientX, y: e.clientY, fired: false, up: 0 };
  const me3 = lp; lp.t = setTimeout(() => { if (lp === me3) { me3.fired = true; arm(w); } }, 520);
});
$("wbody").addEventListener("pointermove", (e) => { if (lp && !lp.fired && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) { clearTimeout(lp.t); lp = null; } });
["pointerup", "pointercancel"].forEach((ev) => $("wbody").addEventListener(ev, () => { if (lp) { clearTimeout(lp.t); if (lp.fired) lp.up = Date.now(); } }));
$("wbody").addEventListener("contextmenu", (e) => { const dk = e.target.closest(".dk"); if (dk) { e.preventDefault(); arm(dk.parentNode); } });
async function deleteDeck(id) {
  const d = decks.find((x) => x.id === id); if (!d) return;
  if (!confirm("Delete “" + d.name + "” and all its words?")) return disarm();
  try {
    const j = await api("/api/decks/" + id, "DELETE");
    cards = cards.filter((c) => c.deck !== id); decks = decks.filter((x) => x.id !== id);
    if (openDeck === id) openDeck = null;
    stats = j.stats; paintStats(); renderWords(); markSaved(); saveSnap(); toast("Deck deleted");
  } catch (err) { toast(err.message); }
}
$("wbody").addEventListener("click", async (e) => {
  const t = e.target;
  if (lp && lp.fired && (!lp.up || Date.now() - lp.up < 500)) { lp = null; return; } // this click is only the end of the long press
  const tr = t.closest(".dtr"); if (tr) return deleteDeck(+tr.dataset.d);
  if (!t.closest(".dkw")) disarm();
  if (t.closest("#egov")) return go("videos");
  if (t.closest("#eadd") || t.closest("#wadd")) return openAddManual(openDeck || 0);
  const dk = t.closest(".dk"); if (dk) { if (dk.parentNode.classList.contains("arm")) return disarm(); openDeck = +dk.dataset.d; deckView = "menu"; filter = "all"; window.scrollTo(0, 0); return renderWords(); }
  if (t.closest("#dback")) { if (deckView === "list") deckView = "menu"; else openDeck = null; window.scrollTo(0, 0); return renderWords(); }
  const ch = t.closest(".chip"); if (ch) { filter = ch.dataset.f; return renderWords(); }
  if (t.closest("#rvs")) return startReview(openDeck || 0);
  if (t.closest("#drep")) { if (dueCounts(cards.filter((c) => c.deck === openDeck)).total) return startReview(openDeck); deckView = "list"; filter = "all"; window.scrollTo(0, 0); return renderWords(); }
  if (t.closest("#dlist")) { deckView = "list"; filter = "all"; window.scrollTo(0, 0); return renderWords(); }
  if (t.closest("#dprac")) return openPractice(openDeck);
  const sy = t.closest(".say2"); if (sy) return say(sy.dataset.w);
  if (t.closest("#dopt")) return openDeckOptions(openDeck);
  const un = t.closest(".unsus");
  if (un) { const c = findCard(+un.dataset.id); if (c) { const op = { op: "suspend", card: c.id, on: 0, ts: nowMs() }; applyAside(op); pushOp(op); renderWords(); paintToday(); toast("Back in review ✓"); } return; }
  const ed = t.closest(".ed"); if (ed) return openEdit(+ed.dataset.id);
  const d = t.closest(".del");
  if (d) {
    const id = +d.dataset.id, c = cards.find((x) => x.id === id);
    try {
      const j = await api("/api/cards/" + id, "DELETE");
      cards = c && c.dir === 0 ? cards.filter((x) => x.nid !== c.nid && x.id !== c.id) : cards.filter((x) => x.id !== id);
      stats = j.stats; paintStats(); renderWords(); markSaved(); saveSnap();
    } catch (err) { toast(err.message); }
    return;
  }
  if (t.closest("#ddel")) deleteDeck(openDeck);
});

/* ---------- daily limits of one deck ---------- */
let optDeck = 0;
function openDeckOptions(id) {
  const d = deckOf(id); if (!d) return;
  optDeck = id; $("optt").textContent = d.name; $("optn").value = d.newlim ?? 20; $("optr").value = d.revlim ?? 200; $("opte").textContent = ""; $("optm").hidden = false;
}
$("optx").onclick = () => ($("optm").hidden = true);
$("optm").addEventListener("mousedown", (e) => { if (e.target === $("optm")) $("optm").hidden = true; });
$("optf").onsubmit = async (e) => {
  e.preventDefault();
  const b = $("optok"); b.disabled = true; $("opte").textContent = "";
  try {
    const j = await api("/api/decks/" + optDeck, "PUT", { newlim: $("optn").value, revlim: $("optr").value });
    decks = decks.map((d) => (d.id === j.deck.id ? j.deck : d)); saveSnap(); $("optm").hidden = true; renderWords(); paintToday(); toast("Saved ✓");
  } catch (err) { $("opte").textContent = err.message; }
  finally { b.disabled = false; }
};
