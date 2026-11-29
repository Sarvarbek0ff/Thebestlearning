/* TheBestLearning – review scheduler */
import { DAY } from "./util.js";

/* ---------- Anki-style scheduler (SM-2, the same default settings as Anki) ----------
   Card states: 0 new, 1 learning, 2 review, 3 relearning (a review card that was forgotten).
   Buttons: 1 Again, 2 Hard, 3 Good, 4 Easy.
   New cards go through the learning steps (1 min, 10 min), then become review cards (1 day, then growing).
   A forgotten review card goes through the relearning step (10 min) and comes back with a 1 day interval. */
const TZ_MIN = 300;                                // Tashkent is UTC+5 all year
const DAY_SHIFT = TZ_MIN * 60000 - 4 * 36e5;       // a new study day starts at 04:00 local time, like in Anki
export const dayNum = (t) => Math.floor((t + DAY_SHIFT) / DAY);
export const dayStart = (n) => n * DAY - DAY_SHIFT;
const LEARN = [1, 10], RELEARN = [10];             // learning steps, minutes
const GRAD_IVL = 1, EASY_IVL = 4;                  // days: "Good" on the last step / "Easy" on a new card
const MIN_EASE = 1.3, EASY_BONUS = 1.3, HARD_MULT = 1.2, LAPSE_MULT = 0, MAX_IVL = 36500;
export const PRAC_MAX = 10, PRAC_REQ = 20;                // practice: at most 10 points a day, and at most 20 answers counted per request
export const NEW_PER_DAY = 20, REV_PER_DAY = 200;         // the browser gets these two numbers from /api/me

function fuzz(ivl) { // a little randomness, so cards learned together do not all come back on the same day (as Anki does)
  if (ivl < 2) return 1;
  if (ivl === 2) return 2 + Math.floor(Math.random() * 2);
  const f = Math.max(ivl < 7 ? Math.floor(ivl * 0.25) : ivl < 30 ? Math.max(2, Math.floor(ivl * 0.15)) : Math.max(4, Math.floor(ivl * 0.05)), 1);
  return ivl - f + Math.floor(Math.random() * (2 * f + 1));
}
const constrain = (x, prev, fz) => { let n = Math.floor(x); if (fz) n = fuzz(n); return Math.min(Math.max(n, prev + 1, 1), MAX_IVL); };
function revIvls(c, today, fz) { // new interval (days) for Hard / Good / Easy of a review card; late cards get part of the delay as a bonus
  const late = Math.max(0, today - dayNum(c.due)), f = c.ease;
  const i2 = constrain((c.ivl + Math.floor(late / 4)) * HARD_MULT, c.ivl, fz);
  const i3 = constrain((c.ivl + Math.floor(late / 2)) * f, i2, fz);
  const i4 = constrain((c.ivl + late) * f * EASY_BONUS, i3, fz);
  return [0, 0, i2, i3, i4];
}
const hardDelay = (s, i) => (i > 0 ? s[i] : s.length > 1 ? (s[0] + s[1]) / 2 : Math.min(s[0] * 1.5, s[0] + 1440)); // minutes

export function answer(c, g, now, fz) { // the card after answer g (1..4)
  const today = dayNum(now);
  let { state, step, reps, ease, ivl, lapses } = c, due;
  reps++;
  if (state === 2) {
    if (g === 1) {
      lapses++; ease = Math.max(MIN_EASE, ease - 0.2);
      ivl = Math.max(1, Math.floor(ivl * LAPSE_MULT)); state = 3; step = 0; due = now + RELEARN[0] * 60000;
    } else {
      ivl = revIvls(c, today, fz)[g];
      ease = Math.max(MIN_EASE, ease + (g === 2 ? -0.15 : g === 4 ? 0.15 : 0));
      due = dayStart(today + ivl);
    }
  } else {
    const relearn = state === 3, steps = relearn ? RELEARN : LEARN;
    if (state === 0) { state = 1; step = 0; }
    step = Math.min(step, steps.length - 1);
    const grad = (i) => { ivl = i; state = 2; step = 0; due = dayStart(today + i); };
    if (g === 1) { step = 0; due = now + steps[0] * 60000; }
    else if (g === 2) due = now + hardDelay(steps, step) * 60000;
    else if (g === 3) { if (step + 1 < steps.length) { step++; due = now + steps[step] * 60000; } else grad(relearn ? ivl : GRAD_IVL); }
    else grad(relearn ? ivl + 1 : EASY_IVL);
  }
  return { state, step, reps, ease: Math.round(ease * 1000) / 1000, ivl, lapses, due };
}
const fmtMin = (m) => (m < 60 ? Math.max(1, Math.round(m)) + "m" : m < 1440 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d");
const fmtDay = (d) => (d < 30 ? d + "d" : d < 365 ? +(d / 30).toFixed(1) + "mo" : +(d / 365).toFixed(1) + "y");
export function previews(c) { // the text under the four buttons: 1m 6m 10m 4d
  const now = Date.now();
  return [1, 2, 3, 4].map((g) => { const n = answer(c, g, now, false); return n.state === 2 ? fmtDay(n.ivl) : fmtMin((n.due - now) / 60000); });
}
