/* TheBestLearning – decks, cards, saved words, daily goal and streak */
import { NEW_PER_DAY, PRAC_MAX, REV_PER_DAY, dayNum, dayStart, previews } from "./srs.js";
import { HttpError, clean } from "./util.js";

export const stats = async (env, uid) =>
  (await env.DB.prepare("SELECT (SELECT COUNT(*) FROM cards WHERE user_id=?1 AND dir=0) AS words, (SELECT COUNT(*) FROM videos WHERE user_id=?1) AS videos").bind(uid).first()) || { words: 0, videos: 0 };

const stateOf = (r) => (r.state === 0 ? "new" : r.state === 2 && r.ivl >= 21 ? "mastered" : "learning");
export const CARD_COLS = "id,deck_id,nid,dir,front,back,sentence,reps,ease,ivl,reviewed,due,created,state,step,lapses,lastat,buried";
export const outCard = (r) => ({
  id: r.id, deck: r.deck_id, nid: r.nid, dir: r.dir, front: r.front, back: r.back, sentence: r.sentence || "",
  reps: r.reps, ease: r.ease, ivl: r.ivl, reviewed: r.reviewed, due: r.due, created: r.created,
  st: r.state, step: r.step, lapses: r.lapses, last: r.lastat, buried: r.buried || 0, state: stateOf(r), nx: previews(r),
});

export async function saveNotesBulk(env, uid, b) {
  let deck = null;
  const dname = clean(b.deck_name, 40);
  if (dname) deck = await newDeck(env, uid, dname);
  else deck = await env.DB.prepare("SELECT id,name,created FROM decks WHERE id = ?1 AND user_id = ?2").bind(+b.deck_id || 0, uid).first();
  if (!deck) throw new HttpError("Choose or create a deck first.");

  const rawItems = Array.isArray(b.items) ? b.items.slice(0, 40) : [];
  const seen = new Set();
  const items = [];
  for (const it of rawItems) {
    const front = clean(it && it.front, 80), back = clean(it && it.back, 120), sentence = clean(it && it.sentence, 400);
    if (!front || !back) continue;
    const key = front.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ front, back, sentence, key });
  }
  if (!items.length) return { added: 0, skipped: 0, total: 0, deck, stats: await stats(env, uid), today: await todayInfo(env, uid) };

  const { results: exRows } = await env.DB.prepare("SELECT front FROM cards WHERE user_id = ?1 AND dir = 0").bind(uid).all();
  const have = new Set();
  for (const r of exRows || []) have.add(String(r.front || "").toLowerCase());

  const now = Date.now();
  const ops = [];
  const fresh = [];
  for (const it of items) {
    if (have.has(it.key)) continue;
    have.add(it.key);
    fresh.push(it);
    ops.push(env.DB.prepare("INSERT INTO cards(user_id,deck_id,nid,dir,front,back,sentence,due,created) VALUES(?1,?2,0,0,?3,?4,?5,?6,?6)").bind(uid, deck.id, it.front, it.back, it.sentence, now));
  }
  for (let i = 0; i < ops.length; i += 75) await env.DB.batch(ops.slice(i, i + 75));
  if (fresh.length) {
    await env.DB.prepare("UPDATE cards SET nid = id WHERE user_id = ?1 AND deck_id = ?2 AND dir = 0 AND nid = 0").bind(uid, deck.id).run();
    await env.DB.prepare("INSERT INTO daily(user_id,day,saved) VALUES(?1,?2,?3) ON CONFLICT(user_id,day) DO UPDATE SET saved = saved + ?3").bind(uid, dayNum(now), fresh.length).run();
  }
  if (b.type === "rev" && fresh.length) {
    const { results } = await env.DB.prepare("SELECT id, front, back, sentence FROM cards WHERE user_id = ?1 AND deck_id = ?2 AND dir = 0").bind(uid, deck.id).all();
    const want = new Set(fresh.map((it) => it.key));
    const revOps = [];
    for (const r of results || []) {
      if (!want.has(String(r.front || "").toLowerCase())) continue;
      revOps.push(env.DB.prepare("INSERT INTO cards(user_id,deck_id,nid,dir,front,back,sentence,due,created) VALUES(?1,?2,?3,1,?4,?5,?6,?7,?7)").bind(uid, deck.id, r.id, r.back, r.front, r.sentence || "", now));
    }
    for (let i = 0; i < revOps.length; i += 75) await env.DB.batch(revOps.slice(i, i + 75));
  }
  return { added: fresh.length, skipped: items.length - fresh.length, total: items.length, deck, stats: await stats(env, uid), today: await todayInfo(env, uid) };
}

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

export async function saveNotesBulk(env, uid, b) {
  let deck = null;
  const dname = clean(b.deck_name, 40);
  if (dname) deck = await newDeck(env, uid, dname);
  else deck = await env.DB.prepare("SELECT id,name,created FROM decks WHERE id = ?1 AND user_id = ?2").bind(+b.deck_id || 0, uid).first();
  if (!deck) throw new HttpError("Choose or create a deck first.");

  const rawItems = Array.isArray(b.items) ? b.items.slice(0, 500) : [];
  const seen = new Set();
  const items = [];
  for (const it of rawItems) {
    const front = clean(it && it.front, 80), back = clean(it && it.back, 120), sentence = clean(it && it.sentence, 400);
    if (!front || !back) continue;
    const key = front.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ front, back, sentence, key });
  }
  if (!items.length) throw new HttpError("Select at least one word.");

  const { results: exRows } = await env.DB.prepare("SELECT id, front FROM cards WHERE user_id = ?1 AND deck_id = ?2 AND dir = 0").bind(uid, deck.id).all();
  const exMap = new Map();
  for (const r of exRows || []) exMap.set(String(r.front || "").toLowerCase(), r.id);

  const now = Date.now();
  const ops = [];
  let added = 0;

  for (const it of items) {
    const mainId = exMap.get(it.key);
    if (mainId) {
      ops.push(env.DB.prepare("UPDATE cards SET back = ?1, sentence = CASE WHEN ?2 != '' THEN ?2 ELSE sentence END WHERE id = ?3 AND user_id = ?4").bind(it.back, it.sentence, mainId, uid));
      ops.push(env.DB.prepare("UPDATE cards SET front = ?1, back = ?2, sentence = CASE WHEN ?3 != '' THEN ?3 ELSE sentence END WHERE nid = ?4 AND dir = 1 AND user_id = ?5").bind(it.back, it.front, it.sentence, mainId, uid));
    } else {
      added++;
      ops.push(env.DB.prepare("INSERT INTO cards(user_id,deck_id,nid,dir,front,back,sentence,due,created) VALUES(?1,?2,0,0,?3,?4,?5,?6,?6)").bind(uid, deck.id, it.front, it.back, it.sentence, now));
    }
  }

  for (let i = 0; i < ops.length; i += 75) await env.DB.batch(ops.slice(i, i + 75));

  if (added > 0) {
    await env.DB.prepare("UPDATE cards SET nid = id WHERE user_id = ?1 AND deck_id = ?2 AND dir = 0 AND nid = 0").bind(uid, deck.id).run();
    await env.DB.prepare("INSERT INTO daily(user_id,day,saved) VALUES(?1,?2,?3) ON CONFLICT(user_id,day) DO UPDATE SET saved = saved + ?3").bind(uid, dayNum(now), added).run();
  }

  if (b.type === "rev") {
    const [allMain, allRev] = await env.DB.batch([
      env.DB.prepare("SELECT id, front, back, sentence FROM cards WHERE user_id = ?1 AND deck_id = ?2 AND dir = 0").bind(uid, deck.id),
      env.DB.prepare("SELECT nid FROM cards WHERE user_id = ?1 AND deck_id = ?2 AND dir = 1").bind(uid, deck.id),
    ]);
    const hasRev = new Set((allRev.results || []).map((r) => r.nid));
    const revOps = [];
    for (const r of allMain.results || []) {
      if (seen.has(String(r.front || "").toLowerCase()) && !hasRev.has(r.id)) {
        revOps.push(env.DB.prepare("INSERT INTO cards(user_id,deck_id,nid,dir,front,back,sentence,due,created) VALUES(?1,?2,?3,1,?4,?5,?6,?7,?7)").bind(uid, deck.id, r.id, r.back, r.front, r.sentence || "", now));
      }
    }
    for (let i = 0; i < revOps.length; i += 75) await env.DB.batch(revOps.slice(i, i + 75));
  }

  return { added, total: items.length, deck, stats: await stats(env, uid), today: await todayInfo(env, uid) };
}

export async function todayInfo(env, uid) {
  const today = dayNum(Date.now());
  const [dq, uq] = await env.DB.batch([
    env.DB.prepare("SELECT day,ans,newc,revc,saved,watch,prac FROM daily WHERE user_id = ?1 AND day > ?2 ORDER BY day DESC").bind(uid, today - 400),
    env.DB.prepare("SELECT goal FROM users WHERE id = ?1").bind(uid),
  ]);
  const rows = dq.results || [], pts = (r) => r.ans + r.saved + Math.floor(r.watch / 60) + r.prac;
  const t = rows.find((r) => r.day === today) || { ans: 0, newc: 0, revc: 0, saved: 0, watch: 0, prac: 0 };
  const days = new Set(rows.filter((r) => pts(r) > 0).map((r) => r.day));
  let streak = 0;
  for (let d = days.has(today) ? today : today - 1; days.has(d); d--) streak++;
  let best = 0, run = 0, prev = -1;
  for (const d of [...days].sort((a, b) => a - b)) {
    run = d === prev + 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return {
    day: today, start: dayStart(today), goal: (uq.results[0] && uq.results[0].goal) || 10,
    newMax: NEW_PER_DAY, revMax: REV_PER_DAY, pracMax: PRAC_MAX,
    ans: t.ans, newc: t.newc, revc: t.revc, saved: t.saved, watch: t.watch, prac: t.prac,
    streak, best: Math.max(best, streak), active: days.has(today),
  };
}

export async function recentVideos(env, uid) {
  const { results } = await env.DB.prepare("SELECT vkey,kind,title,pos,dur FROM videos WHERE user_id = ?1 ORDER BY updated DESC, id DESC LIMIT 12").bind(uid).all();
  return results.map((r) => ({ key: r.vkey, kind: r.kind, title: r.title || "", pos: r.pos, dur: r.dur }));
}
