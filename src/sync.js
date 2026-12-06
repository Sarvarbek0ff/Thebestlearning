/* TheBestLearning – review actions sent by the phone: at once when online, or later after working offline.
   The phone has already shown the result; the server repeats the same calculation and saves it. */
import { CARD_COLS, outCard, todayInfo } from "./cards.js";
import { answer, buriesSibling, dayNum } from "./srs.js";
import { DAY, HttpError } from "./util.js";

export const SYNC_MAX = 8; // actions in one request: this keeps the number of database queries small
const KEEP = ["state", "step", "reps", "ease", "ivl", "lapses", "due", "lastat", "stab", "diff", "reviewed", "bury"]; // what Undo puts back
const RID = /^[A-Za-z0-9_-]{8,40}$/;
const marks = (n, from) => Array.from({ length: n }, (_, i) => "?" + (i + from)).join(",");

export async function syncReviews(env, uid, ops) {
  if (!Array.isArray(ops) || !ops.length || ops.length > SYNC_MAX) throw new HttpError("Nothing to save.");
  ops = ops.filter((o) => o && typeof o === "object");
  const now = Date.now();
  const rids = [...new Set(ops.map((o) => String(o.rid || "")).filter((r) => RID.test(r)))];
  const logs = new Map();
  if (rids.length) {
    const { results } = await env.DB.prepare("SELECT card_id,ts,state,rid,prev FROM revlog WHERE user_id = ?1 AND rid IN (" + marks(rids.length, 2) + ")").bind(uid, ...rids).all();
    for (const r of results) { let prev = null; try { prev = JSON.parse(r.prev || "null"); } catch (e) {} logs.set(r.rid, { card: r.card_id, ts: r.ts, state: r.state, prev }); }
  }
  const asked = [...new Set(ops.map((o) => Math.floor(+o.card) || 0).concat([...logs.values()].map((l) => l.card)).filter((x) => x > 0))];
  const cards = new Map(); // the cards that are named, and their siblings (the same word)
  if (asked.length) {
    const list = marks(asked.length, 2);
    const { results } = await env.DB.prepare("SELECT " + CARD_COLS + " FROM cards WHERE user_id = ?1 AND (id IN (" + list + ") OR nid IN (SELECT nid FROM cards WHERE user_id = ?1 AND nid > 0 AND id IN (" + list + ")))").bind(uid, ...asked).all();
    for (const r of results) cards.set(r.id, { ...r });
  }
  const dirty = new Set(), days = new Map();
  const count = (ts, sign, state) => {
    const d = dayNum(ts), x = days.get(d) || [0, 0, 0];
    x[0] += sign; if (state === 0) x[1] += sign; if (state === 2) x[2] += sign; days.set(d, x);
  };
  for (const op of ops) {
    const c = cards.get(Math.floor(+op.card) || 0), rid = String(op.rid || "");
    const ts = Math.round(Math.min(now, Math.max(now - 90 * DAY, +op.ts || now)));
    if (op.op === "answer") {
      const g = +op.grade;
      if (!c || !RID.test(rid) || ![1, 2, 3, 4].includes(g) || logs.has(rid)) continue; // unknown card, or already saved
      const before = c.state, ms = Math.round(Math.min(60000, Math.max(0, +op.ms || 0)));
      let prev = null;
      if (!(c.lastat > ts)) { // (a newer answer from another phone wins: then this one is only counted)
        prev = { card: Object.fromEntries(KEEP.map((k) => [k, c[k]])), sib: [] };
        Object.assign(c, answer(c, g, ts), { reviewed: c.reviewed + 1, bury: 0 });
        dirty.add(c.id);
        if (c.nid > 0) for (const s of cards.values()) {
          if (s.nid === c.nid && s.id !== c.id && s.bury < dayNum(ts) && buriesSibling(s, ts)) { prev.sib.push([s.id, s.bury]); s.bury = dayNum(ts); dirty.add(s.id); }
        }
      }
      logs.set(rid, { card: c.id, ts, state: before, grade: g, ivl: c.ivl, ms, prev, add: true });
      count(ts, 1, before);
    } else if (op.op === "undo") {
      const l = logs.get(rid);
      if (!l || l.gone) continue;
      const t = cards.get(l.card);
      if (t && l.prev && t.lastat === l.ts) {
        for (const k of KEEP) if (typeof l.prev.card[k] === "number") t[k] = l.prev.card[k];
        dirty.add(t.id);
        for (const [id, bury] of l.prev.sib || []) { const s = cards.get(id); if (s) { s.bury = bury; dirty.add(id); } }
      }
      l.gone = true; count(l.ts, -1, l.state);
    } else if (c && (op.op === "bury" || op.op === "unbury" || op.op === "suspend")) {
      // the same rules as applyAside in public/js/offline.js
      const day = dayNum(ts), word = [...cards.values()].filter((s) => s === c || (c.nid > 0 && s.nid === c.nid));
      const hide = (s) => { s.bury = day; dirty.add(s.id); };
      if (op.op === "bury") word.forEach(hide);
      else if (op.op === "suspend" && op.on) { c.susp = 1; dirty.add(c.id); word.filter((s) => s !== c && s.bury < day).forEach(hide); }
      else {
        if (op.op === "suspend") { c.susp = 0; dirty.add(c.id); }
        for (const pair of (Array.isArray(op.back) ? op.back : []).slice(0, 4)) {
          const s = word.find((x) => x.id === +(pair && pair[0]));
          if (s) { s.bury = Math.max(0, Math.min(day, Math.floor(+pair[1]) || 0)); dirty.add(s.id); }
        }
      }
    }
  }
  const writes = [];
  for (const id of dirty) {
    const c = cards.get(id);
    writes.push(env.DB.prepare("UPDATE cards SET state=?1, step=?2, reps=?3, ease=?4, ivl=?5, lapses=?6, due=?7, lastat=?8, stab=?9, diff=?10, reviewed=?11, bury=?12, susp=?13 WHERE id=?14 AND user_id=?15")
      .bind(c.state, c.step, c.reps, c.ease, c.ivl, c.lapses, c.due, c.lastat, c.stab, c.diff, c.reviewed, c.bury, c.susp, id, uid));
  }
  for (const [rid, l] of logs) {
    if (l.add && !l.gone) writes.push(env.DB.prepare("INSERT INTO revlog(user_id,card_id,ts,grade,state,ivl,rid,ms,prev) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)").bind(uid, l.card, l.ts, l.grade, l.state, l.ivl, rid, l.ms, l.prev ? JSON.stringify(l.prev) : null));
    else if (!l.add && l.gone) writes.push(env.DB.prepare("DELETE FROM revlog WHERE user_id = ?1 AND rid = ?2").bind(uid, rid));
  }
  for (const [day, [a, n, r]] of days) {
    if (a || n || r) writes.push(env.DB.prepare("INSERT INTO daily(user_id,day,ans,newc,revc) VALUES(?1,?2,MAX(0,?3),MAX(0,?4),MAX(0,?5)) ON CONFLICT(user_id,day) DO UPDATE SET ans = MAX(0, ans + ?3), newc = MAX(0, newc + ?4), revc = MAX(0, revc + ?5)").bind(uid, day, a, n, r));
  }
  if (writes.length) await env.DB.batch(writes);
  const touched = [...new Set(asked.concat([...dirty]))];
  return {
    cards: touched.map((id) => cards.get(id)).filter(Boolean).map(outCard),
    gone: touched.filter((id) => !cards.has(id)),
    today: await todayInfo(env, uid),
  };
}
