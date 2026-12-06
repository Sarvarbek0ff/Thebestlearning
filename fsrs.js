"use strict";

/* ================= the review scheduler: FSRS-6 with Anki's learning steps =================
   This ONE file runs on the phone (the next card appears at once, and review works without internet)
   and on the server (which saves the result), so both always get the same answer.
   Formulas and default settings: github.com/open-spaced-repetition (FSRS-6).
   Card states: 0 new, 1 learning, 2 review, 3 relearning (a review card that was forgotten).
   Buttons: 1 Again, 2 Hard, 3 Good, 4 Easy. */
globalThis.TBLSRS = (function () {
  const W = [0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542];
  const DECAY = -W[20], FACTOR = Math.pow(0.9, 1 / DECAY) - 1;
  const RETENTION = 0.9;                       // a card comes back when the chance of remembering it falls to 90%
  const LEARN = [1, 10], RELEARN = [10];       // learning steps, minutes
  const MAX_IVL = 36500, S_MIN = 0.001, LEECH = 8; // a card forgotten 8 times is marked as a hard word ("leech")
  const DAY = 864e5, SHIFT = 300 * 60000 - 4 * 36e5; // a new study day starts at 04:00 in Tashkent (UTC+5), like in Anki
  const dayNum = (t) => Math.floor((t + SHIFT) / DAY);
  const dayStart = (n) => n * DAY - SHIFT;

  /* ---------- memory model: stability (days until recall falls to 90%) and difficulty (1..10) ---------- */
  const clampS = (s) => Math.min(Math.max(s, S_MIN), MAX_IVL);
  const clampD = (d) => Math.min(Math.max(d, 1), 10);
  const firstD = (g) => W[4] - Math.exp(W[5] * (g - 1)) + 1;
  const recall = (days, s) => Math.pow(1 + (FACTOR * days) / s, DECAY);
  const daysFor = (s) => (s / FACTOR) * (Math.pow(RETENTION, 1 / DECAY) - 1);
  const nextD = (d, g) => clampD(W[7] * firstD(4) + (1 - W[7]) * (d + (-W[6] * (g - 3) * (10 - d)) / 9));
  const recalledS = (d, s, r, g) => clampS(s * (1 + Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) * (Math.exp(W[10] * (1 - r)) - 1) * (g === 2 ? W[15] : 1) * (g === 4 ? W[16] : 1)));
  const forgotS = (d, s, r) => clampS(Math.min(W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp(W[14] * (1 - r)), s / Math.exp(W[17] * W[18])));
  const sameDayS = (s, g) => { let k = Math.exp(W[17] * (g - 3 + W[18])) * Math.pow(s, -W[19]); if (g >= 3) k = Math.max(k, 1); return clampS(s * k); };

  // cards studied before FSRS keep their progress: stability and difficulty are worked out from the old interval and ease (as Anki does)
  function fromOld(ease, ivl) {
    const s = clampS(ivl);
    return { stab: s, diff: clampD(11 - ((ease || 2.5) - 1) / (Math.exp(W[8]) * Math.pow(s, -W[9]) * (Math.exp(0.1 * W[10]) - 1))) };
  }
  function memory(c) {
    if (c.stab > 0) return { stab: c.stab, diff: clampD(c.diff) };
    if (c.state === 0) return null;
    return c.ivl > 0 ? fromOld(c.ease, c.ivl) : { stab: W[2], diff: clampD(firstD(3)) };
  }
  function elapsedDays(c, now) {
    if (c.lastat > 0) return Math.max(0, dayNum(now) - dayNum(c.lastat));
    return c.state === 2 ? Math.max(0, dayNum(now) - dayNum(c.due) + c.ivl) : 0;
  }
  function nextMemory(c, g, now) {
    const m = memory(c);
    if (!m) return { stab: clampS(W[g - 1]), diff: clampD(firstD(g)) };
    const days = elapsedDays(c, now), diff = nextD(m.diff, g);
    if (days < 1) return { stab: sameDayS(m.stab, g), diff };
    const r = recall(days, m.stab);
    return { stab: g === 1 ? forgotS(m.diff, m.stab, r) : recalledS(m.diff, m.stab, r, g), diff };
  }

  /* ---------- intervals in days ---------- */
  function random(id, reps) { // the same card at the same step always gets the same "random" number: phone and server agree
    let x = (Math.imul((id | 0) + 0x6d2b79f5, 0x2c1b3c6d) ^ Math.imul((reps | 0) + 1, 0x297a2d39)) >>> 0;
    x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  }
  function spread(days, min, rnd) { // Anki's "fuzz": cards learned together do not all come back on the same day
    const top = MAX_IVL;
    min = Math.min(min, top);
    if (days < 2.5) return Math.min(top, Math.max(min, Math.round(days)));
    let d = 1;
    for (const [a, b, f] of [[2.5, 7, 0.15], [7, 20, 0.1], [20, Infinity, 0.05]]) d += f * Math.max(Math.min(days, b) - a, 0);
    let lo = Math.max(2, Math.round(days - d)), hi = Math.min(Math.round(days + d), top);
    lo = Math.min(Math.max(lo, min), top); hi = Math.max(hi, lo);
    return lo + Math.floor(rnd * (hi - lo + 1));
  }
  function reviewIntervals(c, now, rnd) { // Hard < Good < Easy, and a successful review never shortens a growing interval
    const prev = c.ivl, out = [0, 0];
    let floor = 0;
    for (const g of [2, 3, 4]) {
      const days = daysFor(nextMemory(c, g, now).stab);
      const ivl = spread(days, Math.max(1, days > prev ? prev + 1 : 1, floor + 1), rnd);
      out[g] = ivl; floor = ivl;
    }
    return out;
  }
  const hardMinutes = (steps, i) => (i > 0 ? steps[i] : steps.length > 1 ? (steps[0] + steps[1]) / 2 : Math.min(steps[0] * 1.5, steps[0] + 1440));

  /* ---------- the card after answer g (1..4) given at time `now` ---------- */
  function answer(c, g, now) {
    const today = dayNum(now), rnd = random(c.id, c.reps), mem = nextMemory(c, g, now);
    let { state, step, reps, ivl, lapses } = c, due;
    reps++;
    if (state === 2) {
      if (g === 1) {
        lapses++; state = 3; step = 0; due = now + RELEARN[0] * 60000;
        ivl = Math.max(1, Math.round(daysFor(mem.stab)));
      } else {
        ivl = reviewIntervals(c, now, rnd)[g];
        due = dayStart(today + ivl);
      }
    } else {
      const relearning = state === 3, steps = relearning ? RELEARN : LEARN;
      if (state === 0) { state = 1; step = 0; }
      step = Math.min(step, steps.length - 1);
      const graduate = (min) => { ivl = spread(daysFor(mem.stab), min, rnd); state = 2; step = 0; due = dayStart(today + ivl); };
      if (g === 1) { step = 0; due = now + steps[0] * 60000; }
      else if (g === 2) due = now + hardMinutes(steps, step) * 60000;
      else if (g === 3) {
        if (step + 1 < steps.length) { step++; due = now + steps[step] * 60000; } else graduate(1);
      } else graduate(spread(daysFor(nextMemory(c, 3, now).stab), 1, rnd) + 1); // Easy is always at least a day longer than Good
    }
    return { state, step, reps, ease: c.ease, ivl, lapses, due, lastat: now, stab: Math.round(mem.stab * 10000) / 10000, diff: Math.round(mem.diff * 10000) / 10000 };
  }

  const shortMin = (m) => (m < 60 ? Math.max(1, Math.round(m)) + "m" : m < 1440 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d");
  const shortDay = (d) => (d < 30 ? d + "d" : d < 365 ? +(d / 30).toFixed(1) + "mo" : +(d / 365).toFixed(1) + "y");
  // the text under the four buttons: 1m 6m 10m 8d
  const previews = (c, now) => [1, 2, 3, 4].map((g) => { const n = answer(c, g, now); return n.state === 2 ? shortDay(n.ivl) : shortMin((n.due - now) / 60000); });

  // After a card is answered its sibling (the same word, other direction) is hidden until tomorrow.
  // A sibling that is in short learning steps later today stays (it is only never shown right after).
  const buriesSibling = (s, now) => s.state === 0 || s.state === 2 || s.due >= dayStart(dayNum(now) + 1);

  return { dayNum, dayStart, answer, previews, buriesSibling, recall, memory, LEECH };
})();
