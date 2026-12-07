/* TheBestLearning – progress analysis (week / month / year) */
import { dayNum, dayStart } from "./srs.js";

const RANGES = { week: 7, month: 30, year: 365 };
const SHIFT = -dayStart(0); // study days start at 04:00 Tashkent time (see fsrs.js)
const LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"];
let totals = null, totalsAt = 0; // how many dictionary words each level has (changes rarely; kept for 10 minutes)

async function levelTotals(env) {
  if (totals && Date.now() - totalsAt < 600e3) return totals;
  const { results } = await env.DB.prepare("SELECT lvl, COUNT(DISTINCT wl) n FROM vocab GROUP BY lvl").all();
  const t = {}; for (const r of results || []) t[r.lvl || ""] = r.n;
  if (Object.keys(t).length) { totals = t; totalsAt = Date.now(); } // an empty dictionary is not remembered
  return t;
}

export async function analysis(env, uid, range) {
  if (!RANGES[range]) range = "week";
  const n = RANGES[range], now = Date.now(), today = dayNum(now), from = today - n + 1;
  const prevFrom = range === "year" ? from : from - n; // the period before, for "compared with"
  const fromTs = dayStart(from), longAgo = dayStart(prevFrom);
  const [dq, rq, cq, pq, pdq, lq, wq, bq] = await env.DB.batch([
    env.DB.prepare("SELECT day,ans,saved,watch,prac FROM daily WHERE user_id = ?1 AND day >= ?2").bind(uid, prevFrom),
    env.DB.prepare(`SELECT (ts + ${SHIFT}) / 86400000 AS d, state, grade, COUNT(*) AS c, SUM(ms) AS ms FROM revlog WHERE user_id = ?1 AND ts >= ?2 GROUP BY d, state, grade`).bind(uid, longAgo),
    env.DB.prepare("SELECT front,back,dir,state,ivl,due,lapses,susp FROM cards WHERE user_id = ?1").bind(uid),
    env.DB.prepare("SELECT type, SUM(ok) AS ok, SUM(tot) AS tot, COUNT(*) AS n FROM pracl WHERE user_id = ?1 AND ts >= ?2 GROUP BY type").bind(uid, fromTs),
    env.DB.prepare(`SELECT (ts + ${SHIFT}) / 86400000 AS d, SUM(ok) AS ok, SUM(tot) AS tot FROM pracl WHERE user_id = ?1 AND ts >= ?2 GROUP BY d`).bind(uid, fromTs),
    env.DB.prepare("SELECT lv, COUNT(*) AS n, SUM(m) AS m FROM (SELECT (SELECT v.lvl FROM vocab v WHERE v.wl = lower(c.front) ORDER BY v.lvl LIMIT 1) AS lv, CASE WHEN c.state = 2 AND c.ivl >= 21 THEN 1 ELSE 0 END AS m FROM cards c WHERE c.user_id = ?1 AND c.dir = 0) GROUP BY lv").bind(uid),
    env.DB.prepare(`SELECT (created + ${SHIFT}) / 86400000 AS d, COUNT(*) AS c FROM cards WHERE user_id = ?1 AND dir = 0 AND created >= ?2 GROUP BY d`).bind(uid, fromTs),
    env.DB.prepare("SELECT COUNT(*) AS c FROM cards WHERE user_id = ?1 AND dir = 0 AND created < ?2").bind(uid, fromTs),
  ]);

  // one entry per day: reviews (rv), learning answers (ln), passed reviews, answer time (ms), video seconds (w), words saved (sv), exercise points (pr), exercise answers right/total (pa/pt), words added (wd)
  const days = [];
  for (let d = from; d <= today; d++) days.push({ d, rv: 0, ln: 0, an: 0, pass: 0, ms: 0, w: 0, sv: 0, pr: 0, pa: 0, pt: 0, wd: 0 });
  const at = (d) => (d >= from && d <= today ? days[d - from] : null);
  const prev = { ans: 0, ms: 0, w: 0, pts: 0, act: 0 }, prevPts = {};
  const btn = { learn: [0, 0, 0, 0], review: [0, 0, 0, 0] };
  for (const r of rq.results || []) {
    const x = at(r.d), ms = r.ms || 0;
    if (!x) { if (r.d >= prevFrom && r.d < from) prev.ms += ms; continue; }
    if (r.state === 2) { x.rv += r.c; if (r.grade > 1) x.pass += r.c; if (r.grade >= 1 && r.grade <= 4) btn.review[r.grade - 1] += r.c; }
    else { x.ln += r.c; if (r.grade >= 1 && r.grade <= 4) btn.learn[r.grade - 1] += r.c; }
    x.ms += ms;
  }
  for (const r of dq.results || []) {
    const x = at(r.day);
    if (x) { x.an = r.ans; x.w = r.watch; x.sv = r.saved; x.pr = r.prac; }
    else if (r.day >= prevFrom && r.day < from) { prev.w += r.watch; prev.ans += r.ans; prevPts[r.day] = r.ans + r.saved + Math.floor(r.watch / 60) + r.prac; }
  }
  for (const k in prevPts) { prev.pts += prevPts[k]; if (prevPts[k] > 0) prev.act++; }
  for (const r of pdq.results || []) { const x = at(r.d); if (x) { x.pa = r.ok; x.pt = r.tot; } }
  for (const r of wq.results || []) { const x = at(r.d); if (x) x.wd = r.c; }
  for (const x of days) x.pts = Math.max(x.an, x.rv + x.ln) + x.sv + Math.floor(x.w / 60) + x.pr; // the same points as the streak and the daily goal

  // the cards today
  const cards = cq.results || [];
  const counts = { new: 0, learning: 0, young: 0, mature: 0, susp: 0 }, forecast = new Array(30).fill(0), ivl = [0, 0, 0, 0, 0, 0, 0];
  const IV = [1, 3, 7, 14, 30, 90]; // 1 day | 2-3 | 4-7 | 8-14 | 15-30 | 31-90 | more
  let words = 0;
  for (const c of cards) {
    if (c.dir === 0) {
      words++;
      if (c.susp) counts.susp++;
      else if (c.state === 0) counts.new++; else if (c.state === 2) { if (c.ivl >= 21) counts.mature++; else counts.young++; } else counts.learning++;
    }
    if (c.susp) continue;
    if (c.state === 2) {
      const i = Math.max(0, dayNum(c.due) - today); if (i < 30) forecast[i]++;
      let b = IV.findIndex((m) => c.ivl <= m); if (b < 0) b = IV.length; ivl[b]++;
    } else if (c.state === 1 || c.state === 3) forecast[0]++;
  }
  const seen = new Set(), weak = [];
  for (const c of cards.filter((x) => x.lapses > 0).sort((a, b) => b.lapses - a.lapses)) {
    const en = c.dir === 0 ? c.front : c.back, uz = c.dir === 0 ? c.back : c.front;
    if (seen.has(en.toLowerCase())) continue; seen.add(en.toLowerCase());
    weak.push({ en, uz, lapses: c.lapses }); if (weak.length >= 8) break;
  }

  // A1 – C2: the words you saved, per level of the dictionary
  const tot = await levelTotals(env).catch(() => ({})), have = {};
  for (const r of lq.results || []) have[r.lv || ""] = r;
  const levels = LEVELS.map((l) => ({ lvl: l, have: (have[l] && have[l].n) || 0, mature: (have[l] && have[l].m) || 0, total: tot[l] || 0 }));
  const other = Object.keys(have).filter((k) => !LEVELS.includes(k)).reduce((a, k) => ({ n: a.n + have[k].n, m: a.m + have[k].m }), { n: 0, m: 0 });

  return {
    range, n, today, days, prev, btn, counts, words, forecast, ivl, weak, levels, other,
    wordsBefore: (bq.results && bq.results[0] && bq.results[0].c) || 0,
    prac: (pq.results || []).map((r) => ({ type: r.type, ok: r.ok, tot: r.tot, n: r.n })),
  };
}
