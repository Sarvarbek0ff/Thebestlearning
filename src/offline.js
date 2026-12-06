"use strict";

/* ================= works without internet: a copy on the phone + a queue of review actions =================
   Every answer (and undo, bury, suspend) is applied on the phone at once, put in a queue and sent to the server in order.
   With internet that takes a moment; without it the queue waits and is sent later. Nothing waits on the screen. */

// a small key-value store in IndexedDB (much bigger than localStorage)
const kv = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((ok, no) => {
    const r = indexedDB.open("tbl", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  }).catch((e) => { dbp = null; throw e; }));
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((ok, no) => { const t = db.transaction("kv", mode), q = fn(t.objectStore("kv")); t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error); });
  };
  return {
    get: (k) => run("readonly", (s) => s.get(k)).catch(() => null),
    set: (k, v) => run("readwrite", (s) => s.put(v, k)).then(() => true).catch(() => false),
    del: (k) => run("readwrite", (s) => s.delete(k)).catch(() => null),
  };
})();

/* ---------- the clock: the server's time, in case the phone's clock is wrong ---------- */
let clockOff = +(ls.get("tbl_clock") || 0) || 0;
const nowMs = () => Date.now() + clockOff;
function noteClock(serverNow) {
  if (!serverNow) return;
  const d = serverNow - Date.now(); clockOff = Math.abs(d) > 90000 ? d : 0; ls.set("tbl_clock", String(clockOff));
}

/* ---------- the cards on the phone ---------- */
const LOCAL_KEYS = ["st", "step", "reps", "ivl", "lapses", "due", "last", "stab", "diff", "reviewed", "bury", "state"];
const asSrs = (c) => ({ id: c.id, state: c.st, step: c.step, reps: c.reps, ease: c.ease, ivl: c.ivl, lapses: c.lapses, due: c.due, lastat: c.last || 0, stab: c.stab || 0, diff: c.diff || 0 });
const stateName = (c) => (c.st === 0 ? "new" : c.st === 2 && c.ivl >= 21 ? "mastered" : "learning");
const wordKey = (c) => c.nid || c.id; // both cards of one word share it
const findCard = (id) => cards.find((c) => c.id === id) || null;

function applyAnswer(c, grade, ts) { // returns what Undo needs
  const prev = { card: {}, sib: [] }, day = TBLSRS.dayNum(ts);
  for (const k of LOCAL_KEYS) prev.card[k] = c[k];
  const n = TBLSRS.answer(asSrs(c), grade, ts);
  Object.assign(c, { st: n.state, step: n.step, reps: n.reps, ivl: n.ivl, lapses: n.lapses, due: n.due, last: n.lastat, stab: n.stab, diff: n.diff, reviewed: (c.reviewed || 0) + 1, bury: 0 });
  c.state = stateName(c);
  if (c.nid > 0) for (const s of cards) { // hide the other card of this word until tomorrow
    if (s.nid === c.nid && s.id !== c.id && !((s.bury || 0) >= day) && TBLSRS.buriesSibling({ state: s.st, due: s.due }, ts)) { prev.sib.push([s.id, s.bury || 0]); s.bury = day; }
  }
  return prev;
}
function restoreAnswer(c, prev) {
  Object.assign(c, prev.card);
  for (const [id, bury] of prev.sib) { const s = findCard(id); if (s) s.bury = bury; }
}

// Bury hides the whole word until tomorrow. Suspend puts one card aside; the other card of the word waits until tomorrow,
// so it does not jump in right away. Returns the old "hidden" values for Undo. (The server does the same in sync.js.)
function applyAside(op) {
  const c = findCard(op.card), back = [];
  if (!c) return back;
  const day = TBLSRS.dayNum(op.ts), word = cards.filter((s) => s === c || (c.nid > 0 && s.nid === c.nid));
  const hide = (s) => { back.push([s.id, s.bury || 0]); s.bury = day; };
  if (op.op === "bury") word.forEach(hide);
  else if (op.op === "suspend" && op.on) { c.susp = 1; word.filter((s) => s !== c && !((s.bury || 0) >= day)).forEach(hide); }
  else {
    if (op.op === "suspend") c.susp = 0;
    for (const [id, bury] of op.back || []) { const s = word.find((x) => x.id === id); if (s) s.bury = bury; }
  }
  return back;
}

/* ---------- today's numbers, also without internet ---------- */
function rollDay(t) { // a new study day started while we had no news from the server
  const day = TBLSRS.dayNum(nowMs());
  if (!t || t.day >= day) return t;
  return Object.assign({}, t, { day, start: TBLSRS.dayStart(day), ans: 0, newc: 0, revc: 0, saved: 0, watch: 0, prac: 0, decks: {}, active: false, streak: t.active && t.day === day - 1 ? t.streak : 0 });
}
function countAnswer(deck, wasState, sign, ts) {
  if (!tdy) return;
  const t = Object.assign({}, rollDay(tdy));
  if (TBLSRS.dayNum(ts) !== t.day) return;
  const decksNow = Object.assign({}, t.decks), d = Object.assign({ n: 0, r: 0 }, decksNow[deck]);
  const add = (v) => Math.max(0, (v || 0) + sign);
  t.ans = add(t.ans);
  if (wasState === 0) { t.newc = add(t.newc); d.n = add(d.n); }
  if (wasState === 2) { t.revc = add(t.revc); d.r = add(d.r); }
  decksNow[deck] = d; t.decks = decksNow;
  if (sign > 0 && !t.active) { t.active = true; t.streak += 1; t.best = Math.max(t.best, t.streak); }
  setToday(t);
}

/* ---------- the queue ---------- */
let ops = [], flushing = null, inflight = new Set(), offline = false, offlineBoot = false;
const opsKey = () => "tbl_ops_" + (me ? me.id : 0);
const loadOps = () => { try { ops = JSON.parse(ls.get(opsKey()) || "[]") || []; } catch (e) { ops = []; } inflight = new Set(); paintOffline(); };
const saveOps = () => { if (me) ls.set(opsKey(), JSON.stringify(ops)); paintOffline(); };
const newId = () => { const a = crypto.getRandomValues(new Uint8Array(12)); return Array.from(a, (x) => x.toString(16).padStart(2, "0")).join(""); };
function pushOp(op) { op.oid = newId(); ops.push(op); saveOps(); saveSnap(); flushOps(); return op.oid; }
// Undo: if the action has not left the phone yet it is simply removed, otherwise the opposite action is sent.
function takeBack(oid, opposite) {
  const i = ops.findIndex((o) => o.oid === oid);
  if (i >= 0 && !inflight.has(oid)) { ops.splice(i, 1); saveOps(); saveSnap(); } else pushOp(opposite);
}
function flushOps() { // true when the queue is empty
  if (flushing) return flushing;
  flushing = (async () => {
    while (ops.length && token && me) {
      const uid = me.id, part = ops.slice(0, 8);
      inflight = new Set(part.map((o) => o.oid));
      let j = null;
      try { j = await api("/api/sync", "POST", { ops: part }); }
      catch (e) { if (e.status !== 400) return false; } // no internet or the server is busy: try again later (400 = unusable data, drop it)
      if (!me || me.id !== uid) return false;
      ops = ops.filter((o) => !inflight.has(o.oid)); inflight = new Set(); saveOps();
      if (j) applyServer(j);
    }
    return !ops.length;
  })().finally(() => { flushing = null; inflight = new Set(); });
  return flushing;
}
function applyServer(j) { // the server's version of the cards, except for cards with actions still waiting
  const waiting = new Set();
  for (const o of ops) { const c = findCard(o.card); if (c) waiting.add(wordKey(c)); }
  for (const s of j.cards || []) { const c = findCard(s.id); if (c && !waiting.has(wordKey(c))) Object.assign(c, s); }
  if (j.gone && j.gone.length) cards = cards.filter((c) => !j.gone.includes(c.id));
  if (!ops.length && j.today) setToday(j.today);
  saveSnap();
}
function replayPending() { // fresh data from the server does not contain the actions that are still waiting: apply them again
  for (const o of ops) {
    const c = findCard(o.card); if (!c) continue;
    if (o.op === "answer") { if (!(c.last >= o.ts)) { const was = c.st; applyAnswer(c, o.grade, o.ts); countAnswer(c.deck, was, 1, o.ts); } }
    else if (o.op === "undo" && o.prev) { restoreAnswer(c, o.prev); countAnswer(c.deck, o.was, -1, o.ts); }
    else if (o.op !== "undo") applyAside(o);
  }
}
function mergeCards(list) { // keep the same objects: a review that is open keeps working
  const old = new Map(cards.map((c) => [c.id, c]));
  cards = list.map((s) => { const o = old.get(s.id); return o ? Object.assign(o, s) : s; });
}
async function reloadCards() { mergeCards((await api("/api/cards")).cards); replayPending(); saveSnap(); }

/* ---------- the copy on the phone ---------- */
let snapT = 0;
const writeSnap = () => { clearTimeout(snapT); snapT = 0; if (me) kv.set("snap", { user: me, stats, today: tdy, decks, cards, recent, at: Date.now() }); };
function saveSnap() { if (!snapT) snapT = setTimeout(writeSnap, 400); }
const dropSnap = () => { clearTimeout(snapT); snapT = 0; return kv.del("snap"); };

/* ---------- online / offline ---------- */
function paintOffline() {
  const el = $("offbar"); if (!el) return;
  el.hidden = !me || !offline;
  el.textContent = "📴 No internet. You can still review: " + (ops.length ? ops.length + " saved on this phone, they will be sent later." : "your answers are saved on this phone.");
}
function setOffline(v) { offline = !!v; paintOffline(); }
function netBack() { // the internet works again
  if (!offline) return;
  setOffline(false);
  if (offlineBoot) refreshAll(); else flushOps();
}
async function refreshAll() {
  if (!me || !token) return;
  if (!(await flushOps())) return;
  try {
    const [m, d, c, v] = await Promise.all([api("/api/me"), api("/api/decks"), api("/api/cards"), api("/api/videos").catch(() => ({ videos: recent }))]);
    if (!me) return;
    offlineBoot = false; me = m.user; adm = !!m.admin; stats = m.stats; decks = d.decks; mergeCards(c.cards); recent = v.videos || [];
    setToday(m.today); replayPending(); paintProfile(); paintStats(); markSaved(); saveSnap();
    if ($("v-words").classList.contains("cur")) renderWords();
    if ($("v-videos").classList.contains("cur")) { paintCont(); loadAna(); }
  } catch (e) {}
}
addEventListener("online", () => { if (me) { if (offline) netBack(); else flushOps(); } });
addEventListener("offline", () => setOffline(true));
setInterval(() => { if (me && token) { if (ops.length) flushOps(); else if (offlineBoot) refreshAll(); } }, 20000);
addEventListener("pagehide", () => { if (snapT) writeSnap(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") { if (snapT) writeSnap(); } else if (me && ops.length) flushOps(); });
