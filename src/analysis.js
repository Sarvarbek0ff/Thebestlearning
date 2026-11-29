/* TheBestLearning – progress analysis */
import { dayNum } from "./srs.js";
import { DAY } from "./util.js";

/* ---------- analysis (progress charts on the Home tab) ---------- */
export async function analysis(env, uid) {
  const now = Date.now(), today = dayNum(now);
  const [dq, cq, rq] = await env.DB.batch([
    env.DB.prepare("SELECT day,ans,saved,watch,prac FROM daily WHERE user_id = ?1 AND day > ?2").bind(uid, today - 14),
    env.DB.prepare("SELECT front,back,dir,state,ivl,due,lapses FROM cards WHERE user_id = ?1").bind(uid),
    env.DB.prepare("SELECT grade,state FROM revlog WHERE user_id = ?1 AND ts > ?2").bind(uid, now - 30 * DAY),
  ]);
  const byDay = {}; for (const r of dq.results || []) byDay[r.day] = r;
  const days = [];
  for (let d = today - 13; d <= today; d++) {
    const r = byDay[d] || { ans: 0, saved: 0, watch: 0, prac: 0 };
    days.push({ day: d, pts: r.ans + r.saved + Math.floor(r.watch / 60) + r.prac, min: Math.round(r.watch / 60) });
  }
  const sum = (a) => a.reduce((x, y) => x + y.pts, 0);
  const cards = cq.results || [];
  const counts = { new: 0, learning: 0, young: 0, mastered: 0 }, forecast = [0, 0, 0, 0, 0, 0, 0];
  let words = 0;
  for (const c of cards) {
    if (c.dir === 0) {
      words++;
      if (c.state === 0) counts.new++; else if (c.state === 2) { if (c.ivl >= 21) counts.mastered++; else counts.young++; } else counts.learning++;
    }
    if (c.state === 2) { const i = Math.max(0, dayNum(c.due) - today); if (i < 7) forecast[i]++; }
    else if (c.state === 1 || c.state === 3) forecast[0]++;
  }
  const rev = (rq.results || []).filter((r) => r.state === 2), passed = rev.filter((r) => r.grade > 1).length;
  const seen = new Set(), weak = [];
  for (const c of cards.filter((x) => x.lapses > 0).sort((a, b) => b.lapses - a.lapses)) {
    const en = c.dir === 0 ? c.front : c.back, uz = c.dir === 0 ? c.back : c.front;
    if (seen.has(en.toLowerCase())) continue; seen.add(en.toLowerCase());
    weak.push({ en, uz, lapses: c.lapses }); if (weak.length >= 5) break;
  }
  return {
    today, days, counts, words, forecast, weak,
    retention: rev.length >= 5 ? Math.round((100 * passed) / rev.length) : null, reviews30: (rq.results || []).length,
    minutes7: days.slice(7).reduce((x, y) => x + y.min, 0), week: { now: sum(days.slice(7)), prev: sum(days.slice(0, 7)) },
  };
}
