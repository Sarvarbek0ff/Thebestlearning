/* TheBestLearning – decks, cards, saved words, daily goal and streak */
import { NEW_PER_DAY, PRAC_MAX, REV_PER_DAY, dayNum, dayStart } from "./srs.js";
import { HttpError, clean } from "./util.js";

/* ---------- decks, cards ---------- */
export const stats = async (env, uid) =>
  (await env.DB.prepare("SELECT (SELECT COUNT(*) FROM cards WHERE user_id=?1 AND dir=0) AS words, (SELECT COUNT(*) FROM videos WHERE user_id=?1) AS videos").bind(uid).first()) || { words: 0, videos: 0 };

const stateOf = (r) => (r.state === 0 ? "new" : r.state === 2 && r.ivl >= 21 ? "mastered" : "learning");
export const CARD_COLS = "id,deck_id,nid,dir,front,back,sentence,reps,ease,ivl,reviewed,due,created,state,step,lapses,lastat,stab,diff,bury,susp";
export const outCard = (r) => ({
  id: r.id, deck: r.deck_id, nid: r.nid, dir: r.dir, front: r.front, back: r.back, sentence: r.sentence || "",
  reps: r.reps, ease: r.ease, ivl: r.ivl, reviewed: r.reviewed, due: r.due, created: r.created,
  st: r.state, step: r.step, lapses: r.lapses, last: r.lastat, stab: r.stab, diff: r.diff, bury: r.bury, susp: r.susp, state: stateOf(r),
});

/* ---------- today: points, daily goal, streak ----------
   1 point = a card answered, a new word saved, or a minute of video watched. A day with at least 1 point keeps the streak. */
export async function todayInfo(env, uid) {
  const today = dayNum(Date.now());
  const [dq, uq, kq] = await env.DB.batch([
    env.DB.prepare("SELECT day,ans,newc,revc,saved,watch,prac FROM daily WHERE user_id = ?1 AND day > ?2 ORDER BY day DESC").bind(uid, today - 400),
    env.DB.prepare("SELECT goal FROM users WHERE id = ?1").bind(uid),
    // new and review cards studied today in each deck, for the daily limits of the deck
    env.DB.prepare("SELECT c.deck_id AS d, SUM(r.state = 0) AS n, SUM(r.state = 2) AS r FROM revlog r JOIN cards c ON c.id = r.card_id WHERE r.user_id = ?1 AND r.ts >= ?2 GROUP BY c.deck_id").bind(uid, dayStart(today)),
  ]);
  const rows = dq.results || [], pts = (r) => r.ans + r.saved + Math.floor(r.watch / 60) + r.prac;
  const t = rows.find((r) => r.day === today) || { ans: 0, newc: 0, revc: 0, saved: 0, watch: 0, prac: 0 };
  const days = new Set(rows.filter((r) => pts(r) > 0).map((r) => r.day));
  let streak = 0;
  for (let d = days.has(today) ? today : today - 1; days.has(d); d--) streak++;
  let best = 0, run = 0, prev = -1;
  for (const d of [...days].sort((a, b) => a - b)) { run = d === prev + 1 ? run + 1 : 1; best = Math.max(best, run); prev = d; }
  return {
    day: today, start: dayStart(today), now: Date.now(), goal: (uq.results[0] && uq.results[0].goal) || 10, pracMax: PRAC_MAX,
    decks: Object.fromEntries((kq.results || []).map((k) => [k.d, { n: k.n || 0, r: k.r || 0 }])),
    ans: t.ans, newc: t.newc, revc: t.revc, saved: t.saved, watch: t.watch, prac: t.prac, streak, best: Math.max(best, streak), active: days.has(today),
  };
}
export async function recentVideos(env, uid) {
  const { results } = await env.DB.prepare("SELECT vkey,kind,title,pos,dur FROM videos WHERE user_id = ?1 ORDER BY updated DESC, id DESC LIMIT 12").bind(uid).all();
  return results.map((r) => ({ key: r.vkey, kind: r.kind, title: r.title || "", pos: r.pos, dur: r.dur }));
}

export const DECK_COLS = "id,name,created,newlim,revlim";
export async function deckLimits(env, uid, id, b) {
  const num = (v, d, max) => (Number.isFinite(+v) && v !== "" && v !== null ? Math.min(max, Math.max(0, Math.round(+v))) : d);
  const deck = await env.DB.prepare("UPDATE decks SET newlim = ?1, revlim = ?2 WHERE id = ?3 AND user_id = ?4 RETURNING " + DECK_COLS)
    .bind(num(b.newlim, NEW_PER_DAY, 500), num(b.revlim, REV_PER_DAY, 5000), id, uid).first();
  if (!deck) throw new HttpError("Deck not found.", 404);
  return deck;
}
export async function newDeck(env, uid, raw) {
  const name = clean(raw, 40);
  if (!name) throw new HttpError("Give the deck a name.");
  const ex = await env.DB.prepare("SELECT " + DECK_COLS + " FROM decks WHERE user_id = ?1 AND name = ?2 COLLATE NOCASE").bind(uid, name).first();
  if (ex) return ex;
  return await env.DB.prepare("INSERT INTO decks(user_id,name,created) VALUES(?1,?2,?3) RETURNING " + DECK_COLS).bind(uid, name, Date.now()).first();
}

// One saved word = one "note": card 1 (English -> Uzbek) and, for type "rev", card 2 (Uzbek -> English).
// "Words saved" counts the dir=0 cards, so a reversed word is still counted once.
export async function saveNote(env, uid, b) {
  const deck = await env.DB.prepare("SELECT id FROM decks WHERE id = ?1 AND user_id = ?2").bind(+b.deck_id || 0, uid).first();
  if (!deck) throw new HttpError("Choose a deck first.");
  const front = clean(b.front, 80), back = clean(b.back, 120), sentence = clean(b.sentence, 400);
  if (!front || !back) throw new HttpError("Front and back cannot be empty.");
  const now = Date.now();
  const ins = (dir, f, k, nid) =>
    env.DB.prepare("INSERT INTO cards(user_id,deck_id,nid,dir,front,back,sentence,due,created) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8) RETURNING id").bind(uid, deck.id, nid, dir, f, k, sentence, now).first();
  let main = await env.DB.prepare("SELECT id FROM cards WHERE user_id = ?1 AND deck_id = ?2 AND dir = 0 AND front = ?3 COLLATE NOCASE").bind(uid, deck.id, front).first();
  if (main) {
    await env.DB.prepare("UPDATE cards SET back = ?1, sentence = ?2 WHERE id = ?3 AND user_id = ?4").bind(back, sentence, main.id, uid).run();
    await env.DB.prepare("UPDATE cards SET front = ?1, back = ?2, sentence = ?3 WHERE nid = ?4 AND dir = 1 AND user_id = ?5").bind(back, front, sentence, main.id, uid).run();
  } else {
    main = await ins(0, front, back, 0);
    await env.DB.prepare("UPDATE cards SET nid = ?1 WHERE id = ?1").bind(main.id).run();
    await env.DB.prepare("INSERT INTO daily(user_id,day,saved) VALUES(?1,?2,1) ON CONFLICT(user_id,day) DO UPDATE SET saved = saved + 1").bind(uid, dayNum(now)).run();
  }
  if (b.type === "rev") {
    const has = await env.DB.prepare("SELECT id FROM cards WHERE nid = ?1 AND dir = 1 AND user_id = ?2").bind(main.id, uid).first();
    if (!has) await ins(1, back, front, main.id);
  }
  return { id: main.id, stats: await stats(env, uid), today: await todayInfo(env, uid) };
}

/* ---------- adding many dictionary words at once (a whole category, or the ones the person ticked) ----------
   Each word becomes a note like in saveNote, but bulk adding gives NO points (a word saved by hand gives 1).
   Words that are already in My words (any deck) are skipped. The Uzbek meaning and the example come from the dictionary. */
export const BULK_MAX = 1500;
export async function bulkAdd(env, uid, b) {
  if (Array.isArray(b.items)) {
    const rawItems = b.items.slice(0, 60);
    if (!rawItems.length) throw new HttpError("Add at least one word.");
    const deck = b.deck_name ? await newDeck(env, uid, b.deck_name) : await env.DB.prepare("SELECT " + DECK_COLS + " FROM decks WHERE id = ?1 AND user_id = ?2").bind(+b.deck_id || 0, uid).first();
    if (!deck) throw new HttpError("Choose a deck first.");
    const cq = await env.DB.prepare("SELECT front FROM cards WHERE user_id = ?1 AND dir = 0").bind(uid).all();
    const have = new Set((cq.results || []).map((r) => r.front.toLowerCase()));
    const items = []; let skipped = 0;
    for (const r of rawItems) {
      const front = clean(r && r.front, 80), back = clean(r && r.back, 120);
      if (!front || !back) continue;
      if (have.has(front.toLowerCase())) { skipped++; continue; }
      have.add(front.toLowerCase());
      items.push({ f: front, b: back, s: clean(r && r.sentence, 400) });
    }
    let cards = [];
    if (items.length) {
      const now = Date.now(), rev = b.type === "rev";
      const stm = [
        env.DB.prepare("INSERT INTO cards(user_id,deck_id,nid,dir,front,back,sentence,due,created) SELECT ?1,?2,0,0,json_extract(value,'$.f'),json_extract(value,'$.b'),json_extract(value,'$.s'),?3,?3 FROM json_each(?4) ORDER BY CAST(key AS INTEGER)")
          .bind(uid, deck.id, now, JSON.stringify(items)),
        env.DB.prepare("UPDATE cards SET nid = id WHERE user_id = ?1 AND dir = 0 AND nid = 0").bind(uid),
      ];
      if (rev) stm.push(env.DB.prepare("INSERT INTO cards(user_id,deck_id,nid,dir,front,back,sentence,due,created) SELECT user_id,deck_id,nid,1,back,front,sentence,due,created FROM cards WHERE user_id = ?1 AND deck_id = ?2 AND dir = 0 AND created = ?3 AND nid = id ORDER BY id").bind(uid, deck.id, now));
      stm.push(env.DB.prepare("SELECT " + CARD_COLS + " FROM cards WHERE user_id = ?1 AND deck_id = ?2 AND created = ?3 ORDER BY id").bind(uid, deck.id, now));
      const res = await env.DB.batch(stm);
      cards = (res[res.length - 1].results || []).map(outCard);
    }
    return { added: items.length, skipped, deck, cards, stats: await stats(env, uid), today: await todayInfo(env, uid) };
  }

  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map((x) => Math.trunc(+x)).filter((x) => x > 0))].slice(0, BULK_MAX);
  if (!ids.length) throw new HttpError("Choose some words first.");
  const deck = b.deck_name ? await newDeck(env, uid, b.deck_name) : await env.DB.prepare("SELECT " + DECK_COLS + " FROM decks WHERE id = ?1 AND user_id = ?2").bind(+b.deck_id || 0, uid).first();
  if (!deck) throw new HttpError("Choose a deck first.");
  const [vq, cq] = await env.DB.batch([
    env.DB.prepare("SELECT id,w,uz,ex FROM vocab WHERE id IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(ids)),
    env.DB.prepare("SELECT front FROM cards WHERE user_id = ?1 AND dir = 0").bind(uid),
  ]);
  const byId = new Map((vq.results || []).map((r) => [r.id, r])), have = new Set((cq.results || []).map((r) => r.front.toLowerCase()));
  const items = []; let skipped = 0;
  for (const id of ids) { // in the order the person saw them
    const r = byId.get(id); if (!r) continue;
    const front = clean(r.w, 80), back = clean(r.uz, 120);
    if (!front || !back) continue;
    if (have.has(front.toLowerCase())) { skipped++; continue; }
    have.add(front.toLowerCase());
    items.push({ f: front, b: back, s: clean(r.ex, 400) });
  }
  let cards = [];
  if (items.length) {
    const now = Date.now(), rev = b.type === "rev";
    const stm = [
      env.DB.prepare("INSERT INTO cards(user_id,deck_id,nid,dir,front,back,sentence,due,created) SELECT ?1,?2,0,0,json_extract(value,'$.f'),json_extract(value,'$.b'),json_extract(value,'$.s'),?3,?3 FROM json_each(?4) ORDER BY CAST(key AS INTEGER)")
        .bind(uid, deck.id, now, JSON.stringify(items)),
      env.DB.prepare("UPDATE cards SET nid = id WHERE user_id = ?1 AND dir = 0 AND nid = 0").bind(uid),
    ];
    if (rev) stm.push(env.DB.prepare("INSERT INTO cards(user_id,deck_id,nid,dir,front,back,sentence,due,created) SELECT user_id,deck_id,nid,1,back,front,sentence,due,created FROM cards WHERE user_id = ?1 AND deck_id = ?2 AND dir = 0 AND created = ?3 AND nid = id ORDER BY id").bind(uid, deck.id, now));
    stm.push(env.DB.prepare("SELECT " + CARD_COLS + " FROM cards WHERE user_id = ?1 AND deck_id = ?2 AND created = ?3 ORDER BY id").bind(uid, deck.id, now));
    const res = await env.DB.batch(stm);
    cards = (res[res.length - 1].results || []).map(outCard);
  }
  return { added: items.length, skipped, deck, cards, stats: await stats(env, uid), today: await todayInfo(env, uid) };
}
