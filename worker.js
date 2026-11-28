import html from "./index.html";

/* =====================================================================
   TheBestLearning – Cloudflare Worker
   - Accounts: email + password (PBKDF2) and sessions stored in D1
   - Data: users, sessions, videos, words (with SRS fields) in D1
   - AI: Whisper (Workers AI) for transcription, Gemini for Uzbek meaning (cached in D1)
   ===================================================================== */

const enc = new TextEncoder();
const DAY = 864e5;

class HttpError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/* ---------- small helpers ---------- */
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const rand = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const json = (o, status = 200) => Response.json(o, { status, headers: { "cache-control": "no-store" } });
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

async function hashPw(pw, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 }, key, 256);
  return hex(bits);
}

/* ---------- database: tables are created automatically on first request ---------- */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    salt TEXT NOT NULL,
    hash TEXT NOT NULL,
    created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    vkey TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT,
    created INTEGER NOT NULL,
    UNIQUE(user_id, vkey))`,
  `CREATE TABLE IF NOT EXISTS decks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    created INTEGER NOT NULL,
    UNIQUE(user_id, name))`,
  `CREATE TABLE IF NOT EXISTS cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    deck_id INTEGER NOT NULL,
    nid INTEGER NOT NULL DEFAULT 0,
    dir INTEGER NOT NULL DEFAULT 0,
    front TEXT NOT NULL,
    back TEXT NOT NULL,
    sentence TEXT,
    reps INTEGER NOT NULL DEFAULT 0,
    ease REAL NOT NULL DEFAULT 2.5,
    ivl INTEGER NOT NULL DEFAULT 0,
    reviewed INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL,
    created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_cards_user ON cards(user_id, deck_id)`,
  `CREATE TABLE IF NOT EXISTS tcache (
    k TEXT PRIMARY KEY,
    v TEXT NOT NULL,
    created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS caps (
    user_id INTEGER NOT NULL,
    vkey TEXT NOT NULL,
    data TEXT NOT NULL,
    upto REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0,
    updated INTEGER NOT NULL,
    PRIMARY KEY(user_id, vkey))`,
];
// Tables added after the first version, and the columns added to the old tables (see MIGRATIONS).
const SCHEMA2 = [
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS revlog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    card_id INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    grade INTEGER NOT NULL,
    state INTEGER NOT NULL,
    ivl INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS idx_revlog_user ON revlog(user_id, ts)`,
  `CREATE TABLE IF NOT EXISTS daily (
    user_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    ans INTEGER NOT NULL DEFAULT 0,
    newc INTEGER NOT NULL DEFAULT 0,
    revc INTEGER NOT NULL DEFAULT 0,
    saved INTEGER NOT NULL DEFAULT 0,
    watch INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(user_id, day))`,
  // Vocabulary: words prepared by the admin (src = seed) and cards made by AI on demand (src = ai).
  `CREATE TABLE IF NOT EXISTS vocab (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    w TEXT NOT NULL,
    wl TEXT NOT NULL,
    pos TEXT NOT NULL,
    lvl TEXT,
    reg TEXT,
    ipa TEXT,
    uz TEXT NOT NULL,
    df TEXT,
    ex TEXT,
    exu TEXT,
    syn TEXT,
    note TEXT,
    forms TEXT,
    cats TEXT NOT NULL DEFAULT '',
    src TEXT NOT NULL DEFAULT 'seed',
    created INTEGER NOT NULL,
    UNIQUE(wl, pos))`,
  `CREATE INDEX IF NOT EXISTS idx_vocab_wl ON vocab(wl)`,
  `CREATE TABLE IF NOT EXISTS vai (
    user_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    n INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(user_id, day))`,
];
// Every step runs once; the number of finished steps is kept in the meta table.
const MIGRATIONS = [
  "ALTER TABLE cards ADD COLUMN state INTEGER NOT NULL DEFAULT 0", // 0 new, 1 learning, 2 review, 3 relearning
  "ALTER TABLE cards ADD COLUMN step INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE cards ADD COLUMN lapses INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE cards ADD COLUMN lastat INTEGER NOT NULL DEFAULT 0",
  "UPDATE cards SET state = CASE WHEN ivl > 0 THEN 2 ELSE 1 END WHERE state = 0 AND reviewed > 0", // cards you already studied keep their progress
  "ALTER TABLE users ADD COLUMN goal INTEGER NOT NULL DEFAULT 10",
  "ALTER TABLE videos ADD COLUMN pos REAL NOT NULL DEFAULT 0",
  "ALTER TABLE videos ADD COLUMN dur REAL NOT NULL DEFAULT 0",
  "ALTER TABLE videos ADD COLUMN updated INTEGER NOT NULL DEFAULT 0",
  "UPDATE videos SET updated = created WHERE updated = 0",
  "ALTER TABLE daily ADD COLUMN prac INTEGER NOT NULL DEFAULT 0", // practice points (exercises)
];
let ready = null;
async function setup(env) {
  await env.DB.batch(SCHEMA.concat(SCHEMA2).map((s) => env.DB.prepare(s)));
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k = 'mig'").first();
  for (let i = row ? +row.v : 0; i < MIGRATIONS.length; i++) {
    try { await env.DB.prepare(MIGRATIONS[i]).run(); }
    catch (e) { if (!/duplicate column/i.test(String((e && e.message) || e))) throw e; }
    await env.DB.prepare("INSERT INTO meta(k,v) VALUES('mig',?1) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(String(i + 1)).run();
  }
}
function init(env) {
  if (!env.DB) throw new HttpError("Database is not connected. Add a D1 binding named DB (see wrangler.jsonc).", 500);
  if (!ready) ready = setup(env).catch((e) => { ready = null; throw e; });
  return ready;
}

/* ---------- accounts & sessions ---------- */
async function newSession(env, uid) {
  const token = rand();
  await env.DB.prepare("INSERT INTO sessions(token,user_id,expires) VALUES(?1,?2,?3)").bind(await sha(token), uid, Date.now() + 30 * DAY).run();
  return token;
}
async function authUser(req, env) {
  const t = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!t) return null;
  return await env.DB.prepare("SELECT u.id, u.name, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?1 AND s.expires > ?2").bind(await sha(t), Date.now()).first();
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

async function register(env, b) {
  const name = clean(b.name, 60), email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
  if (!name) throw new HttpError("Please enter your name.");
  if (!EMAIL.test(email)) throw new HttpError("That email does not look right.");
  if (pw.length < 6) throw new HttpError("Password must be at least 6 characters.");
  if (pw.length > 200) throw new HttpError("Password is too long.");
  const exists = await env.DB.prepare("SELECT id FROM users WHERE email = ?1").bind(email).first();
  if (exists) throw new HttpError("This email already has an account. Try logging in.", 409);
  const salt = rand().slice(0, 32), hash = await hashPw(pw, salt);
  let id;
  try {
    const r = await env.DB.prepare("INSERT INTO users(email,name,salt,hash,created) VALUES(?1,?2,?3,?4,?5) RETURNING id").bind(email, name, salt, hash, Date.now()).first();
    id = r.id;
  } catch (e) {
    if (/unique/i.test(String(e.message))) throw new HttpError("This email already has an account. Try logging in.", 409);
    throw e;
  }
  return { token: await newSession(env, id), user: { id, name, email } };
}
async function login(env, b) {
  const email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
  if (!EMAIL.test(email) || !pw) throw new HttpError("Enter your email and password.");
  const u = await env.DB.prepare("SELECT id,name,email,salt,hash FROM users WHERE email = ?1").bind(email).first();
  const bad = new HttpError("Wrong email or password.", 401);
  if (!u) { await hashPw(pw, "x".repeat(32)); throw bad; } // same timing for unknown emails
  if (!same(await hashPw(pw, u.salt), u.hash)) throw bad;
  await env.DB.prepare("DELETE FROM sessions WHERE expires < ?1").bind(Date.now()).run();
  return { token: await newSession(env, u.id), user: { id: u.id, name: u.name, email: u.email } };
}

/* ---------- decks, cards, SRS ---------- */
const stats = async (env, uid) =>
  (await env.DB.prepare("SELECT (SELECT COUNT(*) FROM cards WHERE user_id=?1 AND dir=0) AS words, (SELECT COUNT(*) FROM videos WHERE user_id=?1) AS videos").bind(uid).first()) || { words: 0, videos: 0 };

const stateOf = (r) => (r.state === 0 ? "new" : r.state === 2 && r.ivl >= 21 ? "mastered" : "learning");
const CARD_COLS = "id,deck_id,nid,dir,front,back,sentence,reps,ease,ivl,reviewed,due,created,state,step,lapses,lastat";
const outCard = (r) => ({
  id: r.id, deck: r.deck_id, nid: r.nid, dir: r.dir, front: r.front, back: r.back, sentence: r.sentence || "",
  reps: r.reps, ease: r.ease, ivl: r.ivl, reviewed: r.reviewed, due: r.due, created: r.created,
  st: r.state, step: r.step, lapses: r.lapses, last: r.lastat, state: stateOf(r), nx: previews(r),
});

/* ---------- Anki-style scheduler (SM-2, the same default settings as Anki) ----------
   Card states: 0 new, 1 learning, 2 review, 3 relearning (a review card that was forgotten).
   Buttons: 1 Again, 2 Hard, 3 Good, 4 Easy.
   New cards go through the learning steps (1 min, 10 min), then become review cards (1 day, then growing).
   A forgotten review card goes through the relearning step (10 min) and comes back with a 1 day interval. */
const TZ_MIN = 300;                                // Tashkent is UTC+5 all year
const DAY_SHIFT = TZ_MIN * 60000 - 4 * 36e5;       // a new study day starts at 04:00 local time, like in Anki
const dayNum = (t) => Math.floor((t + DAY_SHIFT) / DAY);
const dayStart = (n) => n * DAY - DAY_SHIFT;
const LEARN = [1, 10], RELEARN = [10];             // learning steps, minutes
const GRAD_IVL = 1, EASY_IVL = 4;                  // days: "Good" on the last step / "Easy" on a new card
const MIN_EASE = 1.3, EASY_BONUS = 1.3, HARD_MULT = 1.2, LAPSE_MULT = 0, MAX_IVL = 36500;
const PRAC_MAX = 10, PRAC_REQ = 20;                // practice: at most 10 points a day, and at most 20 answers counted per request
const NEW_PER_DAY = 20, REV_PER_DAY = 200;         // the browser gets these two numbers from /api/me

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

function answer(c, g, now, fz) { // the card after answer g (1..4)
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
function previews(c) { // the text under the four buttons: 1m 6m 10m 4d
  const now = Date.now();
  return [1, 2, 3, 4].map((g) => { const n = answer(c, g, now, false); return n.state === 2 ? fmtDay(n.ivl) : fmtMin((n.due - now) / 60000); });
}

/* ---------- today: points, daily goal, streak ----------
   1 point = a card answered, a new word saved, or a minute of video watched. A day with at least 1 point keeps the streak. */
async function todayInfo(env, uid) {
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
  for (const d of [...days].sort((a, b) => a - b)) { run = d === prev + 1 ? run + 1 : 1; best = Math.max(best, run); prev = d; }
  return {
    day: today, start: dayStart(today), goal: (uq.results[0] && uq.results[0].goal) || 10, newMax: NEW_PER_DAY, revMax: REV_PER_DAY, pracMax: PRAC_MAX,
    ans: t.ans, newc: t.newc, revc: t.revc, saved: t.saved, watch: t.watch, prac: t.prac, streak, best: Math.max(best, streak), active: days.has(today),
  };
}
async function recentVideos(env, uid) {
  const { results } = await env.DB.prepare("SELECT vkey,kind,title,pos,dur FROM videos WHERE user_id = ?1 ORDER BY updated DESC, id DESC LIMIT 12").bind(uid).all();
  return results.map((r) => ({ key: r.vkey, kind: r.kind, title: r.title || "", pos: r.pos, dur: r.dur }));
}

async function newDeck(env, uid, raw) {
  const name = clean(raw, 40);
  if (!name) throw new HttpError("Give the deck a name.");
  const ex = await env.DB.prepare("SELECT id,name,created FROM decks WHERE user_id = ?1 AND name = ?2 COLLATE NOCASE").bind(uid, name).first();
  if (ex) return ex;
  return await env.DB.prepare("INSERT INTO decks(user_id,name,created) VALUES(?1,?2,?3) RETURNING id,name,created").bind(uid, name, Date.now()).first();
}

// One saved word = one "note": card 1 (English -> Uzbek) and, for type "rev", card 2 (Uzbek -> English).
// "Words saved" counts the dir=0 cards, so a reversed word is still counted once.
async function saveNote(env, uid, b) {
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

/* ---------- cache (translations and YouTube captions are shared by all users) ---------- */
const ck = async (kind, a, b = "") => kind + ":" + (await sha(String(a) + "\n" + b)).slice(0, 40);
async function cacheGet(env, keys) {
  const out = {};
  for (let i = 0; i < keys.length; i += 50) {
    const part = keys.slice(i, i + 50);
    const { results } = await env.DB.prepare("SELECT k,v FROM tcache WHERE k IN (" + part.map(() => "?").join(",") + ")").bind(...part).all();
    for (const r of results) out[r.k] = r.v;
  }
  return out;
}
async function cachePut(env, pairs) {
  if (!pairs.length) return;
  const now = Date.now();
  await env.DB.batch(pairs.map(([k, v]) => env.DB.prepare("INSERT INTO tcache(k,v,created) VALUES(?1,?2,?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, created = excluded.created").bind(k, v, now)));
}

/* ---------- AI helpers ---------- */
// Every model has its own free quota. If one is used up (429) the next one is tried, so a tap rarely fails.
const GEM_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite", "gemini-flash-lite-latest", "gemini-flash-latest"];
const cool = {}; // model -> time until which it is skipped after a 429
// Newer Gemini models reject thinkingBudget:0 and thinkingLevel:"minimal" with a generic
// "Request contains an invalid argument." Word translation does not need thinking.
const GEM_THINK = [null, { thinkingLevel: "low" }, { thinkingBudget: 0 }];
let gemOk = null; // the model + switch that worked last time in this isolate

async function gemCall(env, model, think, system, user, max, ms) {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw Object.assign(
      new Error("Gemini API key is not configured. Add GEMINI_API_KEY as a Cloudflare Worker Secret."),
      { gem: "config" }
    );
  }

  const gc = { maxOutputTokens: Math.max(max, 2000) };
  if (think) gc.thinkingConfig = think;
  let r;
  try {
    r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ parts: [{ text: user }] }], generationConfig: gc }),
      signal: AbortSignal.timeout(ms),
    });
  } catch (e) {
    throw Object.assign(new Error("The translator did not answer in time. Tap the word again."), { gem: "timeout" });
  }
  let j = null;
  try { j = await r.json(); } catch (e) {}
  if (r.ok) {
    const parts = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
    const text = parts ? parts.map((p) => p.text || "").join("").trim() : "";
    if (text) return text;
    throw Object.assign(new Error("The translator returned nothing."), { gem: "empty" });
  }
  const msg = (j && j.error && j.error.message) || "AI error " + r.status;
  if (r.status === 401 || r.status === 403) {
    throw Object.assign(
      new Error("Gemini rejected the API key. Check GEMINI_API_KEY in Cloudflare Worker Secrets and make sure the key can use the Gemini API."),
      { gem: r.status }
    );
  }
  if (r.status === 429) {
    throw Object.assign(
      new Error("Gemini rate limit reached. Wait a few seconds and try again."),
      { gem: 429 }
    );
  }
  throw Object.assign(new Error(msg), { gem: r.status });
}
async function gemini(env, system, user, max = 1000, ms = 9000) {
  const run = async (m, t) => { const text = await gemCall(env, m, t, system, user, max, ms); gemOk = { m, t }; return text; };
  if (gemOk && !(cool[gemOk.m] > Date.now())) {
    try { return await run(gemOk.m, gemOk.t); }
    catch (e) {
      if (e.gem === 429) cool[gemOk.m] = Date.now() + 60000;
      else if (e.gem !== 400 && e.gem !== 404) throw e;
      gemOk = null;
    }
  }
  let err = null;
  for (const m of GEM_MODELS) {
    if (cool[m] > Date.now()) continue;
    for (const t of GEM_THINK) {
      try { return await run(m, t); }
      catch (e) {
        err = e;
        if (e.gem === 404) break;                                   // unknown model name: try the next model
        if (e.gem === 429) { cool[m] = Date.now() + 60000; break; } // this model's quota is used up: next model
        if (e.gem === 400) continue;                                // this thinking switch was rejected: try the next
        throw e;                                                    // timeout, bad key ...: report it
      }
    }
  }
  throw err || Object.assign(new Error("The translator is busy. Wait a few seconds and tap again."), { gem: 429 });
}
// Smart contextual English -> Uzbek translator (v3).
// The versioned cache keys intentionally avoid reusing older, low-quality translations.
const SYS_WORD = `You are an expert English-to-Uzbek (Latin script) translator and English language teacher.
Translate the SELECTED WORD or expression according to its exact meaning in the FULL SENTENCE.

Rules:
- Context is more important than the first dictionary meaning.
- Detect phrasal verbs (give up, look after), idioms, collocations and multi-word expressions.
- If the selected word belongs to a phrasal verb or fixed expression, translate the WHOLE expression and identify it.
- Identify the selected word's part of speech and base/dictionary form (lemma). Preserve tense/person in the Uzbek translation where natural.
- Do not translate names, filler words or grammatical words unnaturally; explain their role briefly when needed.
- Use natural, fluent Uzbek in Latin script. Write Uzbek apostrophes as o‘ and g‘.
- Do not invent context. If the sentence is insufficient, say so in the explanation and lower confidence.
- Give alternatives only when they are genuinely plausible in this context, not a list of unrelated dictionary meanings.
- Examples must be short, natural and correctly translated.

Return ONLY valid JSON with exactly these keys:
{
  "translation": "the best contextual Uzbek meaning",
  "lemma": "English base form",
  "part_of_speech": "Uzbek grammatical label",
  "pronunciation": "simple readable pronunciation, or empty string",
  "expression": "the full phrasal verb/idiom/collocation if relevant, otherwise empty string",
  "explanation": "one short Uzbek explanation of why this meaning fits the sentence",
  "alternatives": ["up to 2 context-relevant Uzbek alternatives"],
  "examples": [{"english": "short English example", "uzbek": "natural Uzbek translation"}],
  "confidence": "high, medium, or low"
}
Keep translation concise. Provide at most 2 examples. Do not include Markdown or text outside JSON.`;

function parseJsonObject(text) {
  const raw = String(text || "").trim();
  const a = raw.indexOf("{");
  const b = raw.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(raw.slice(a, b + 1)); } catch (e) { return null; }
}

function normalizeWordDetails(obj, word, rawText = "") {
  const raw = String(rawText || "").trim();
  const fallback = (/^[{[]/.test(raw) ? "" : clean(raw, 100)).replace(/^['"“”\s]+|['"“”\s]+$/g, "");
  const translation = clean(obj && (obj.translation || obj.meaning), 100) || fallback;
  if (!translation) return null;
  const examples = Array.isArray(obj && obj.examples) ? obj.examples.slice(0, 2).map((x) => ({
    english: clean(x && (x.english || x.en), 180),
    uzbek: clean(x && (x.uzbek || x.uz), 180)
  })).filter((x) => x.english && x.uzbek) : [];
  const alternatives = Array.isArray(obj && obj.alternatives)
    ? obj.alternatives.map((x) => clean(x, 80)).filter(Boolean).slice(0, 2) : [];
  const confidence = ["high", "medium", "low"].includes(String(obj && obj.confidence).toLowerCase())
    ? String(obj.confidence).toLowerCase() : "medium";
  return {
    translation,
    lemma: clean(obj && obj.lemma, 60) || clean(word, 60),
    part_of_speech: clean(obj && obj.part_of_speech, 50),
    pronunciation: clean(obj && obj.pronunciation, 80),
    expression: clean(obj && obj.expression, 100),
    explanation: clean(obj && obj.explanation, 300),
    alternatives,
    examples,
    confidence
  };
}

// Returns the full smart-translation object. Cache format is JSON and is isolated from old cache entries.
async function translateWordDetails(env, word, sentence) {
  word = clean(word, 60);
  sentence = clean(sentence, 600);
  if (!word) throw new HttpError("Choose an English word first.");
  if (!sentence) sentence = word;
  const key = await ck("wd3", word.toLowerCase(), sentence.toLowerCase());
  const hit = (await cacheGet(env, [key]).catch(() => ({})))[key];
  if (hit) {
    try {
      const cached = normalizeWordDetails(JSON.parse(hit), word);
      if (cached) return cached;
    } catch (e) {}
  }

  const userPrompt = `Selected text: ${word}\nFull sentence: ${sentence}\n\nTranslate the selected text as it is used here. If it is part of a phrasal verb, idiom or fixed expression, identify and translate that expression. Return the required JSON.`;
  let lastError = null;
  try {
    const raw = await gemini(env, SYS_WORD, userPrompt, 500, 14000);
    const details = normalizeWordDetails(parseJsonObject(raw), word, raw);
    if (details) {
      await cachePut(env, [[key, JSON.stringify(details)]]).catch(() => {});
      return details;
    }
    lastError = new Error("The translator returned an unreadable answer. Please tap the word again.");
  } catch (e) { lastError = e; }

  // Workers AI is a fallback if Gemini is unavailable. Keep the response useful even if it returns plain text.
  if (env.AI) {
    for (const model of ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/meta/llama-3.1-8b-instruct"]) {
      try {
        const r = await env.AI.run(model, {
          messages: [{ role: "system", content: SYS_WORD }, { role: "user", content: userPrompt }],
          max_tokens: 500
        });
        const raw = String((r && r.response) || "");
        const details = normalizeWordDetails(parseJsonObject(raw), word, raw);
        if (details) {
          await cachePut(env, [[key, JSON.stringify(details)]]).catch(() => {});
          return details;
        }
      } catch (e) {}
    }
  }
  throw lastError || new Error("Translation failed.");
}

// Backward-compatible helper for existing code that only needs a short Uzbek meaning.
async function translateWord(env, word, sentence) {
  return (await translateWordDetails(env, word, sentence)).translation;
}

// Words are cut exactly like the browser cuts them (split on spaces, punctuation removed at both ends), so every tapped word finds its translation.
const normWord = (w) => w.replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
const SKIP = new Set(["a", "an", "the"]); // the browser answers these itself

// One word, short answer: the fast path for a tap that the line batch has not covered yet. It shares its cache keys with translateWords.
const SYS_QUICK = `Translate the SELECTED English word or expression into Uzbek (Latin script, write o‘ and g‘), exactly as it is used in the FULL SENTENCE. If it is part of a phrasal verb, idiom or fixed expression, translate the whole expression. Answer with the Uzbek meaning only (1-6 words), nothing else.`;
async function translateQuick(env, word, sentence) {
  word = normWord(clean(word, 60).toLowerCase());
  sentence = clean(sentence, 600) || word;
  if (!word) throw new HttpError("Choose an English word first.");
  const key = await ck("w3", word, sentence.toLowerCase());
  const hit = (await cacheGet(env, [key]).catch(() => ({})))[key];
  if (hit) return hit;
  const raw = await gemini(env, SYS_QUICK, "Selected text: " + word + "\nFull sentence: " + sentence, 60, 9000);
  const v = clean(raw.split("\n")[0], 100).replace(/[*_`]/g, "").replace(/^["“”\s]+|["“”\s]+$/g, "");
  if (!v) throw new Error("The translator returned nothing.");
  await cachePut(env, [[key, v]]).catch(() => {});
  return v;
}

// All words of one subtitle line in ONE request, so the next taps in that line are instant.
async function translateWords(env, sentence) {
  sentence = clean(sentence, 600);
  const words = [...new Set(sentence.toLowerCase().split(" ").map(normWord).filter((w) => w && !SKIP.has(w)))].slice(0, 40);
  if (!words.length) return {};
  const keys = await Promise.all(words.map((w) => ck("w3", w, sentence.toLowerCase())));
  const hits = await cacheGet(env, keys).catch(() => ({}));
  const out = {}, todo = [];
  words.forEach((w, i) => {
    const value = hits[keys[i]];
    if (value) out[w] = value;
    else todo.push(w);
  });
  if (todo.length) {
    const system = `You are an expert English-Uzbek contextual translator. For every listed target word, infer its exact meaning from the complete sentence. Detect phrasal verbs, idioms and fixed expressions; do not use an unrelated dictionary meaning. Use natural Uzbek Latin script with o‘ and g‘. Return ONLY a valid JSON object mapping every exact lowercase target word to a concise Uzbek meaning (1-6 words). Include every target key; no extra keys or markdown.`;
    let obj = null;
    try {
      const txt = await gemini(env, system,
        "Full sentence: " + sentence + "\nTarget words: " + JSON.stringify(todo), 1200, 14000);
      obj = parseJsonObject(txt);
    } catch (e) {}
    const put = [];
    for (const w of todo) {
      const v = clean(obj && obj[w], 100);
      if (v) {
        out[w] = v;
        put.push([keys[words.indexOf(w)], v]);
      }
    }
    await cachePut(env, put).catch(() => {});
    // A word the model skipped is not retried here (that made the whole line wait). The browser asks for that single word instead.
  }
  return out;
}

// Whole subtitle lines. Lines that were translated before come from the cache.
async function translateLines(env, lines) {
  const keys = await Promise.all(lines.map((l) => ck("l3", l)));
  const hits = await cacheGet(env, keys).catch(() => ({}));
  const out = lines.map((l, i) => hits[keys[i]] || "");
  const idx = out.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0);
  // Smaller batches improve JSON reliability and reduce truncation on long subtitle selections.
  for (let offset = 0; offset < idx.length; offset += 10) {
    const batch = idx.slice(offset, offset + 10);
    try {
      const txt = await gemini(
        env,
        `Translate English subtitle lines into fluent, natural Uzbek (Latin script; use o‘ and g‘). Preserve the original meaning, tone, negation, names and speaker intent. Translate idioms and phrasal verbs by meaning, not word-for-word. Do not add explanations. Return ONLY a valid JSON array of Uzbek strings in exactly the same order and length as the input.`,
        JSON.stringify(batch.map((i) => lines[i])),
        1800,
        14000
      );
      let arr = null;
      const a = txt.indexOf("[");
      const b = txt.lastIndexOf("]");
      if (a >= 0 && b > a) { try { arr = JSON.parse(txt.slice(a, b + 1)); } catch (e) {} }
      if (Array.isArray(arr) && arr.length === batch.length) {
        const put = [];
        batch.forEach((li, k) => {
          const v = clean(arr[k], 500);
          if (v) { out[li] = v; put.push([keys[li], v]); }
        });
        await cachePut(env, put).catch(() => {});
      }
    } catch (e) {
      // Keep failed lines empty; the client can retry without receiving a misleading translation.
    }
  }
  return out;
}

/* ---------- YouTube captions ---------- */
const tsec = (s) => { const p = String(s).replace(",", ".").split(":").map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : p[0]; };
// short cues -> sentence-sized caption lines
function mergeCues(cues) {
  const out = [];
  let cur = null;
  for (const c of cues) {
    const text = String(c.text || "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (!cur) cur = { start: c.start, end: c.end, text };
    else { cur.text += " " + text; cur.end = c.end; }
    if (cur.text.length >= 70 || /[.!?]$/.test(cur.text)) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out;
}
// WebVTT, SRT or TTML text -> caption lines
function parseCaptionText(raw) {
  const t = String(raw).replace(/^﻿/, "").replace(/\r/g, "");
  const cues = [];
  if (/<tt[\s>]/.test(t)) {
    for (const m of t.matchAll(/<p [^>]*begin="([^"]+)"[^>]*end="([^"]+)"[^>]*>([\s\S]*?)<\/p>/g)) cues.push({ start: tsec(m[1]), end: tsec(m[2]), text: m[3].replace(/<br\s*\/?>/g, " ").replace(/<[^>]+>/g, "") });
  } else {
    let prev = [];
    for (const b of t.split(/\n{2,}/)) {
      const lines = b.split("\n"), k = lines.findIndex((l) => l.includes("-->"));
      if (k < 0) continue;
      const m = lines[k].match(/([\d:.,]+)\s*-->\s*([\d:.,]+)/);
      if (!m) continue;
      const own = lines.slice(k + 1).map((l) => l.replace(/<[^>]+>/g, "").trim()).filter(Boolean);
      const fresh = own.filter((l) => !prev.includes(l)); // auto captions repeat the previous line
      prev = own;
      if (fresh.length) cues.push({ start: tsec(m[1]), end: tsec(m[2]), text: fresh.join(" ") });
    }
  }
  const dec = (x) => x.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const segs = mergeCues(cues.map((c) => ({ ...c, text: dec(c.text) })));
  if (!segs.length) throw new Error("empty captions");
  return segs;
}

const YT_CLIENTS = [
  { ctx: { clientName: "ANDROID_VR", clientVersion: "1.65.10", deviceMake: "Oculus", deviceModel: "Quest 3", androidSdkVersion: 32, osName: "Android", osVersion: "12L", hl: "en", gl: "US" }, ua: "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip", n: 28 },
  { ctx: { clientName: "ANDROID", clientVersion: "20.10.38", androidSdkVersion: 34, hl: "en", gl: "US" }, ua: "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip", n: 3 },
  { ctx: { clientName: "IOS", clientVersion: "20.10.4", deviceMake: "Apple", deviceModel: "iPhone16,2", osName: "iPhone", osVersion: "18.3.2.22D82", hl: "en", gl: "US" }, ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)", n: 5 },
];
const tmo = (ms) => AbortSignal.timeout(ms);
const isEn = (x) => /^en/i.test(x || "");

// The list of caption tracks of a YouTube video. Every failure reason is collected in `why` so the page can show it.
async function ytTracks(id, why) {
  for (const c of YT_CLIENTS) {
    try {
      const r = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: { "content-type": "application/json", "User-Agent": c.ua, "X-YouTube-Client-Name": String(c.n), "X-YouTube-Client-Version": c.ctx.clientVersion },
        body: JSON.stringify({ context: { client: c.ctx }, videoId: id, contentCheckOk: true, racyCheckOk: true }),
        signal: tmo(6000),
      });
      const j = await r.json();
      const t = j && j.captions && j.captions.playerCaptionsTracklistRenderer && j.captions.playerCaptionsTracklistRenderer.captionTracks;
      if (t && t.length) return t;
      const ps = j && j.playabilityStatus;
      why.push(c.ctx.clientName + ": " + ((ps && ps.status + (ps.reason ? " (" + ps.reason + ")" : "")) || "no caption list"));
    } catch (e) { why.push(c.ctx.clientName + ": " + String((e && e.message) || e).slice(0, 40)); }
  }
  try {
    const page = await (await fetch("https://www.youtube.com/watch?v=" + id, { headers: { "Accept-Language": "en-US,en;q=0.9", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36" }, signal: tmo(6000) })).text();
    const m = page.match(/"captionTracks":(\[.*?\]),"(?:audioTracks|translationLanguages|defaultAudioTrackIndex)"/);
    if (m) return JSON.parse(m[1]);
    why.push("page: no caption list");
  } catch (e) { why.push("page: " + String((e && e.message) || e).slice(0, 40)); }
  return null;
}

// Free public mirrors of YouTube (they come and go) and, if you add a SUPADATA_API_KEY secret, the Supadata service.
const PIPED = ["https://pipedapi.kavin.rocks", "https://pipedapi.adminforge.de", "https://api.piped.private.coffee"];
const INVIDIOUS = ["https://inv.nadeko.net", "https://yewtu.be"];
async function pipedCaps(h, id) {
  const j = await (await fetch(h + "/streams/" + id, { signal: tmo(5000) })).json();
  const subs = (j && j.subtitles) || [];
  const s = subs.find((x) => isEn(x.code) && !x.autoGenerated) || subs.find((x) => isEn(x.code));
  if (!s || !s.url) throw new Error("no English track");
  return parseCaptionText(await (await fetch(s.url, { signal: tmo(6000) })).text());
}
async function invidiousCaps(h, id) {
  const j = await (await fetch(h + "/api/v1/captions/" + id, { signal: tmo(5000) })).json();
  const c = (j && j.captions) || [];
  const s = c.find((x) => isEn(x.language_code) && !/auto/i.test(x.label || "")) || c.find((x) => isEn(x.language_code));
  if (!s || !s.url) throw new Error("no English track");
  return parseCaptionText(await (await fetch(h + s.url, { signal: tmo(6000) })).text());
}
async function supadataCaps(env, id) {
  const r = await fetch("https://api.supadata.ai/v1/transcript?url=" + encodeURIComponent("https://youtu.be/" + id) + "&lang=en", { headers: { "x-api-key": env.SUPADATA_API_KEY }, signal: tmo(20000) });
  const j = await r.json();
  if (!r.ok || !Array.isArray(j.content)) throw new Error("supadata " + r.status);
  const segs = mergeCues(j.content.map((c) => ({ start: c.offset / 1000, end: (c.offset + (c.duration || 2000)) / 1000, text: c.text })));
  if (!segs.length) throw new Error("empty");
  return segs;
}

async function ytCaptions(env, id) {
  const why = [];
  let segs = null;
  const tracks = await ytTracks(id, why);
  if (tracks) {
    const t = tracks.find((x) => isEn(x.languageCode) && x.kind !== "asr") || tracks.find((x) => isEn(x.languageCode));
    if (!t) why.push("no English captions on this video");
    else {
      try {
        const j = await (await fetch(t.baseUrl + "&fmt=json3", { signal: tmo(8000) })).json();
        segs = mergeCues((j.events || []).filter((ev) => ev.segs).map((ev) => ({ start: ev.tStartMs / 1000, end: (ev.tStartMs + (ev.dDurationMs || 2000)) / 1000, text: ev.segs.map((x) => x.utf8).join("") })));
      } catch (e) { why.push("caption file: " + String((e && e.message) || e).slice(0, 40)); }
      if (!segs || !segs.length) why.push("YouTube sent an empty caption file");
    }
  }
  if (!segs || !segs.length) {
    const jobs = PIPED.map((h) => pipedCaps(h, id)).concat(INVIDIOUS.map((h) => invidiousCaps(h, id)));
    if (env.SUPADATA_API_KEY) jobs.unshift(supadataCaps(env, id));
    try { segs = await Promise.any(jobs); } catch (e) { why.push("backup sources did not answer"); }
  }
  if (!segs || !segs.length) throw new Error(why.join(" · "));
  return segs;
}

/* ---------- analysis (progress charts on the Home tab) ---------- */
async function analysis(env, uid) {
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

/* ---------- installable app (PWA): manifest, service worker, icons ---------- */
const ICONS = { "512": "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", "192": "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", "180": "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" };
const ICON_PATHS = { "/icon-192.png": "192", "/icon-512.png": "512", "/icon-maskable-512.png": "512", "/apple-touch-icon.png": "180" };
const iconBytes = {};
const MANIFEST = {
  id: "/", name: "TheBestLearning", short_name: "BestLearning", description: "Learn English from real videos, word by word.",
  start_url: "/", scope: "/", display: "standalone", orientation: "portrait", background_color: "#f4f6fb", theme_color: "#3b6ef5",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};
// Tiny service worker: lets the app open like an installed app. It never touches /api/ requests.
const SW_JS = `const V = "tbl-v1";
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open(V).then((c) => c.add("/")).catch(() => {})); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== V).map((x) => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  if (r.mode === "navigate") {
    e.respondWith(fetch(r).then((x) => { const c = x.clone(); caches.open(V).then((h) => h.put("/", c)); return x; }).catch(() => caches.match("/")));
    return;
  }
  if (/\\.png$/.test(u.pathname)) e.respondWith(caches.match(r).then((h) => h || fetch(r).then((x) => { const c = x.clone(); caches.open(V).then((k) => k.put(r, c)); return x; })));
});
`;
function pwaResponse(p) {
  if (p === "/manifest.webmanifest") return new Response(JSON.stringify(MANIFEST), { headers: { "content-type": "application/manifest+json", "cache-control": "no-cache" } });
  if (p === "/sw.js") return new Response(SW_JS, { headers: { "content-type": "text/javascript;charset=utf-8", "cache-control": "no-cache", "service-worker-allowed": "/" } });
  const size = ICON_PATHS[p];
  if (size) {
    if (!iconBytes[size]) iconBytes[size] = Uint8Array.from(atob(ICONS[size]), (c) => c.charCodeAt(0));
    return new Response(iconBytes[size], { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
  }
  return null;
}

/* ---------- vocabulary ----------
   The admin uploads vocab.json (Profile -> Vocabulary admin). The app downloads a small index once, keeps it on the
   phone and searches it locally (English and Uzbek), so typing is instant. A word that is not in the dictionary is made
   by Gemini on the spot, saved here, and then shared with everybody. */
const VAI_MAX = 20; // AI-made words per person per day
const LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"];
const POS_TAG = { noun: "pos_noun", verb: "pos_verb", "irregular verb": "pos_irr", adjective: "pos_adj", adverb: "pos_advprep", preposition: "pos_advprep", "phrasal verb": "phr_pv", idiom: "phr_idm", collocation: "phr_col", phrase: "phr_phr", "verb phrase": "phr_phr" };
const POS_OK = new Set(["noun", "verb", "irregular verb", "adjective", "adverb", "preposition", "conjunction", "pronoun", "determiner", "interjection", "phrasal verb", "idiom", "collocation", "phrase", "verb phrase", "contraction", "proverb"]);
// Uzbek text: o‘ g‘ always with the same sign, other apostrophes as ’
const uzText = (s, n) => clean(s, n).replace(/([oOgG])['’‘ʻʼ`´]/g, "$1‘").replace(/(?<=\w)['’ʻʼ`´](?=\w)/g, "’");
const enText = (s, n) => clean(String(s ?? "").replace(/[’‘]/g, "'"), n);

async function isAdmin(env, user) {
  const a = String(env.ADMIN_EMAIL || "").trim().toLowerCase();
  if (a) return String(user.email).toLowerCase() === a;
  const f = await env.DB.prepare("SELECT id FROM users ORDER BY id LIMIT 1").first(); // no ADMIN_EMAIL set: the first account is the admin
  return !!f && f.id === user.id;
}
async function vocabVer(env) {
  const r = await env.DB.prepare("SELECT v FROM meta WHERE k = 'vver'").first();
  return r ? r.v : "0";
}
async function bumpVocab(env) {
  const v = String(Date.now());
  await env.DB.prepare("INSERT INTO meta(k,v) VALUES('vver',?1) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(v).run();
  return v;
}
async function vocabIndex(env, have) {
  const v = await vocabVer(env);
  if (have && have === v) return { v, same: true };
  const rs = (await env.DB.prepare("SELECT id,w,pos,lvl,uz,cats,forms,src FROM vocab ORDER BY wl, pos").all()).results || [];
  return { v, items: rs.map((r) => [r.id, r.w, r.pos, r.lvl || "", r.uz, r.cats, r.forms || "", r.src === "ai" ? 1 : 0]) };
}
const outVocab = (r) => ({
  id: r.id, w: r.w, pos: r.pos, lvl: r.lvl || "", reg: r.reg || "", ipa: r.ipa || "", uz: r.uz, df: r.df || "", ex: r.ex || "", exu: r.exu || "",
  syn: (() => { try { return JSON.parse(r.syn || "[]"); } catch (e) { return []; } })(), note: r.note || "", forms: r.forms || "", cats: r.cats, ai: r.src === "ai",
});
async function vocabCard(env, id) {
  const r = await env.DB.prepare("SELECT * FROM vocab WHERE id = ?1").bind(id).first();
  if (!r) throw new HttpError("Word not found", 404);
  return outVocab(r);
}
const UPSERT_VOCAB = "INSERT INTO vocab(w,wl,pos,lvl,reg,ipa,uz,df,ex,exu,syn,note,forms,cats,src,created) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16) "
  + "ON CONFLICT(wl,pos) DO UPDATE SET w=excluded.w, lvl=excluded.lvl, reg=excluded.reg, ipa=excluded.ipa, uz=excluded.uz, df=excluded.df, ex=excluded.ex, exu=excluded.exu, syn=excluded.syn, note=excluded.note, forms=excluded.forms, cats=excluded.cats, src=excluded.src";
function vocabRow(e, src) {
  const w = enText(e.w, 80), pos = enText(e.pos, 30).toLowerCase(), uz = uzText(e.uz, 200);
  if (!w || !pos || !uz) return null;
  const lvl = LEVELS.includes(String(e.lvl)) ? e.lvl : "";
  const reg = e.reg === "formal" || e.reg === "spoken" ? e.reg : "";
  const syn = (Array.isArray(e.syn) ? e.syn : []).map((s) => enText(s, 40)).filter(Boolean).slice(0, 4);
  const cats = (Array.isArray(e.cats) ? e.cats : []).map((c) => String(c).replace(/[^a-z0-9_]/g, "")).filter(Boolean).slice(0, 12);
  return [w, w.toLowerCase(), pos, lvl, reg, clean(e.ipa, 80), uz, enText(e.df, 300), enText(e.ex, 300), uzText(e.exu, 300), JSON.stringify(syn), uzText(e.note, 300), enText(e.forms, 80), cats.join(" "), src, Date.now()];
}
async function vocabImport(env, b) {
  const list = (Array.isArray(b.entries) ? b.entries : []).slice(0, 200);
  if (b.reset) await env.DB.prepare("DELETE FROM vocab WHERE src = 'seed'").run();
  const rows = list.map((e) => vocabRow(e || {}, "seed")).filter(Boolean);
  if (rows.length) await env.DB.batch(rows.map((r) => env.DB.prepare(UPSERT_VOCAB).bind(...r)));
  const v = await bumpVocab(env);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM vocab").first();
  return { saved: rows.length, skipped: list.length - rows.length, total: n.n, v };
}
const SYS_VOCAB = `You are the editor of an English-Uzbek learner dictionary for Uzbek speakers.
The input is one English word or expression, or an Uzbek word (Latin script). Make ONE dictionary card.
If the input is Uzbek, choose the best English headword for it. If the input is not a real word or expression, or is rude nonsense, answer {"found":false}.
Answer with JSON only, no markdown:
{"found":true,"w":"headword in lowercase (or normal case for names)","pos":"noun|verb|adjective|adverb|preposition|conjunction|pronoun|phrasal verb|idiom|collocation|phrase","lvl":"A1|A2|B1|B2|C1|C2","ipa":"/IPA/","uz":"1-3 short Uzbek meanings separated by comma","df":"simple English definition (max 15 words)","ex":"natural example sentence that contains the headword (or its inflected form)","exu":"Uzbek translation of the example","syn":["3 close English synonyms"],"note":"one short Uzbek tip about use or a common mistake (or empty)"}
Uzbek: Latin script, write o‘ and g‘ with the sign ‘ and use ’ for the tutuq belgisi. Be accurate; choose the most common meaning first.`;
async function vocabAi(env, uid, q0) {
  const q = clean(q0, 60);
  if (q.length < 2 || !/^[\p{L}][\p{L}'’‘ʻʼ\-. ]*$/u.test(q)) throw new HttpError("Type a word first.");
  const old = await env.DB.prepare("SELECT * FROM vocab WHERE wl = ?1 ORDER BY id LIMIT 1").bind(q.toLowerCase()).first();
  if (old) return { card: outVocab(old), cached: true };
  const day = Math.floor(Date.now() / DAY);
  const used = await env.DB.prepare("SELECT n FROM vai WHERE user_id = ?1 AND day = ?2").bind(uid, day).first();
  if (used && used.n >= VAI_MAX) throw new HttpError("You used today's " + VAI_MAX + " AI-made words. Try again tomorrow.", 429);
  const text = await gemini(env, SYS_VOCAB, q, 900, 12000);
  let o = null;
  try { o = JSON.parse((text.match(/\{[\s\S]*\}/) || [""])[0]); } catch (e) {}
  if (!o || !o.found) throw new HttpError("“" + q + "” was not found. Check the spelling.", 404);
  const e = { w: o.w, pos: String(o.pos || "").toLowerCase(), lvl: o.lvl, ipa: o.ipa, uz: o.uz, df: o.df, ex: o.ex, exu: o.exu, syn: o.syn, note: o.note };
  if (!POS_OK.has(e.pos)) e.pos = "phrase";
  if (!LEVELS.includes(String(e.lvl))) e.lvl = "B1";
  e.cats = ["lv_" + String(e.lvl).toLowerCase(), POS_TAG[e.pos] || "pos_other", "ai"];
  const row = vocabRow(e, "ai");
  if (!row) throw new HttpError("The AI answer was not usable. Try again.", 502);
  const had = await env.DB.prepare("SELECT * FROM vocab WHERE wl = ?1 AND pos = ?2").bind(row[1], row[2]).first(); // the AI chose a word we already have
  await env.DB.prepare("INSERT INTO vai(user_id,day,n) VALUES(?1,?2,1) ON CONFLICT(user_id,day) DO UPDATE SET n = n + 1").bind(uid, day).run();
  if (had) return { card: outVocab(had), cached: true };
  await env.DB.prepare("INSERT INTO vocab(w,wl,pos,lvl,reg,ipa,uz,df,ex,exu,syn,note,forms,cats,src,created) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)").bind(...row).run();
  const id = (await env.DB.prepare("SELECT id FROM vocab WHERE wl = ?1 AND pos = ?2").bind(row[1], row[2]).first()).id;
  const v = await bumpVocab(env);
  return { card: await vocabCard(env, id), v, left: VAI_MAX - ((used ? used.n : 0) + 1) };
}

/* ---------- router ---------- */
export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname, m = req.method;
    if (!p.startsWith("/api/")) {
      const pwa = pwaResponse(p);
      if (pwa) return pwa;
      return new Response(html, { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-cache" } });
    }
    try {
      await init(env);
      let body = {};
      if (m === "POST" || m === "PUT") { try { body = await req.json(); } catch (e) { body = {}; } }

      if (p === "/api/register" && m === "POST") return json(await register(env, body));
      if (p === "/api/login" && m === "POST") return json(await login(env, body));

      const user = await authUser(req, env);
      if (!user) throw new HttpError("Please sign in again", 401);

      if (p === "/api/logout" && m === "POST") {
        const t = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
        await env.DB.prepare("DELETE FROM sessions WHERE token = ?1").bind(await sha(t)).run();
        return json({ ok: true });
      }
      if (p === "/api/me" && m === "GET") return json({ user, stats: await stats(env, user.id), today: await todayInfo(env, user.id), admin: await isAdmin(env, user) });

      /* videos */
      if (p === "/api/videos" && m === "GET") return json({ videos: await recentVideos(env, user.id) });
      if (p === "/api/videos" && m === "POST") {
        const key = clean(body.key, 200);
        if (!key) throw new HttpError("Missing video key.");
        const now = Date.now();
        await env.DB.prepare("INSERT INTO videos(user_id,vkey,kind,title,created,updated) VALUES(?1,?2,?3,?4,?5,?5) ON CONFLICT(user_id,vkey) DO UPDATE SET updated = excluded.updated, title = COALESCE(excluded.title, videos.title)")
          .bind(user.id, key, body.kind === "yt" ? "yt" : "file", clean(body.title, 120) || null, now).run();
        return json({ stats: await stats(env, user.id), videos: await recentVideos(env, user.id) });
      }
      // where the video stopped (so it can continue there) and the seconds watched (for the daily goal and the streak)
      if (p === "/api/progress" && m === "PUT") {
        const key = clean(body.key, 200), pos = Math.max(0, +body.pos || 0), dur = Math.max(0, +body.dur || 0), watch = Math.min(120, Math.max(0, Math.round(+body.watch || 0)));
        const ops = [];
        if (key) ops.push(env.DB.prepare("UPDATE videos SET pos = ?1, dur = CASE WHEN ?2 > 0 THEN ?2 ELSE dur END, updated = ?3 WHERE user_id = ?4 AND vkey = ?5").bind(pos, dur, Date.now(), user.id, key));
        if (watch) ops.push(env.DB.prepare("INSERT INTO daily(user_id,day,watch) VALUES(?1,?2,?3) ON CONFLICT(user_id,day) DO UPDATE SET watch = watch + excluded.watch").bind(user.id, dayNum(Date.now()), watch));
        if (ops.length) await env.DB.batch(ops);
        return json({ ok: true, today: watch ? await todayInfo(env, user.id) : undefined });
      }
      if (p === "/api/goal" && m === "PUT") {
        const goal = Math.min(500, Math.max(1, Math.round(+body.goal || 10)));
        await env.DB.prepare("UPDATE users SET goal = ?1 WHERE id = ?2").bind(goal, user.id).run();
        return json({ today: await todayInfo(env, user.id) });
      }

      /* progress analysis, exercises (practice points), pronunciation tip */
      if (p === "/api/analysis" && m === "GET") return json(await analysis(env, user.id));
      if (p === "/api/practice" && m === "POST") {
        const n = Math.min(PRAC_REQ, Math.max(0, Math.round(+body.correct || 0))), day = dayNum(Date.now());
        const cur = await env.DB.prepare("SELECT prac FROM daily WHERE user_id = ?1 AND day = ?2").bind(user.id, day).first();
        const add = Math.max(0, Math.min(n, PRAC_MAX - (cur ? cur.prac : 0)));
        if (add) await env.DB.prepare("INSERT INTO daily(user_id,day,prac) VALUES(?1,?2,?3) ON CONFLICT(user_id,day) DO UPDATE SET prac = prac + excluded.prac").bind(user.id, day, add).run();
        return json({ added: add, today: await todayInfo(env, user.id) });
      }
      if (p === "/api/pronounce-tip" && m === "POST") {
        const word = clean(body.word, 60), heard = clean(body.heard, 120);
        if (!word) throw new HttpError("Missing word.");
        const sys = "You are an English pronunciation coach for Uzbek speakers. Reply in Uzbek (Latin script, use o‘ and g‘). Maximum 2 short sentences. No markdown, no lists.";
        const text = await gemini(env, sys, "Target English word: " + word + "\nWhat speech recognition heard: " + (heard || "(nothing clear)") + "\nGive one concrete tip about the sound that Uzbek speakers most often get wrong in this word.", 300, 9000);
        return json({ tip: text.trim().slice(0, 400) });
      }

      /* decks */
      if (p === "/api/decks" && m === "GET") {
        const { results } = await env.DB.prepare("SELECT id,name,created FROM decks WHERE user_id = ?1 ORDER BY name COLLATE NOCASE").bind(user.id).all();
        return json({ decks: results });
      }
      if (p === "/api/decks" && m === "POST") return json({ deck: await newDeck(env, user.id, body.name) });
      const dm = p.match(/^\/api\/decks\/(\d+)$/);
      if (dm && m === "DELETE") {
        await env.DB.batch([
          env.DB.prepare("DELETE FROM cards WHERE deck_id = ?1 AND user_id = ?2").bind(+dm[1], user.id),
          env.DB.prepare("DELETE FROM decks WHERE id = ?1 AND user_id = ?2").bind(+dm[1], user.id),
        ]);
        return json({ stats: await stats(env, user.id) });
      }

      /* cards */
      if (p === "/api/cards" && m === "GET") {
        const { results } = await env.DB.prepare("SELECT " + CARD_COLS + " FROM cards WHERE user_id = ?1 ORDER BY created DESC, id DESC").bind(user.id).all();
        return json({ cards: results.map(outCard) });
      }
      if (p === "/api/cards" && m === "POST") return json(await saveNote(env, user.id, body));

      const cm = p.match(/^\/api\/cards\/(\d+)(?:\/(review))?$/);
      if (cm) {
        const id = +cm[1], sub = cm[2];
        if (!sub && m === "PUT") {
          const c = await env.DB.prepare("SELECT id,deck_id,dir,nid FROM cards WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          if (!c) throw new HttpError("Card not found.", 404);
          const front = clean(body.front, 80), back = clean(body.back, 120);
          if (!front || !back) throw new HttpError("Front and back cannot be empty.");
          const sentence = typeof body.sentence === "string" ? clean(body.sentence, 400) : null;
          const mainId = c.dir === 0 ? c.id : c.nid, en = c.dir === 0 ? front : back, uz = c.dir === 0 ? back : front;
          const dup = await env.DB.prepare("SELECT id FROM cards WHERE user_id = ?1 AND deck_id = ?2 AND dir = 0 AND front = ?3 COLLATE NOCASE AND id != ?4").bind(user.id, c.deck_id, en, mainId).first();
          if (dup) throw new HttpError("This word is already in the deck.", 409);
          await env.DB.batch([
            env.DB.prepare("UPDATE cards SET front = ?1, back = ?2, sentence = COALESCE(?3, sentence) WHERE id = ?4 AND user_id = ?5").bind(en, uz, sentence, mainId, user.id),
            env.DB.prepare("UPDATE cards SET front = ?1, back = ?2, sentence = COALESCE(?3, sentence) WHERE nid = ?4 AND dir = 1 AND user_id = ?5").bind(uz, en, sentence, mainId, user.id),
          ]);
          return json({ ok: true });
        }
        if (!sub && m === "DELETE") {
          const c = await env.DB.prepare("SELECT id,dir FROM cards WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          if (c && c.dir === 0) await env.DB.prepare("DELETE FROM cards WHERE user_id = ?1 AND (id = ?2 OR nid = ?2)").bind(user.id, c.id).run();
          else if (c) await env.DB.prepare("DELETE FROM cards WHERE id = ?1 AND user_id = ?2").bind(c.id, user.id).run();
          return json({ stats: await stats(env, user.id) });
        }
        if (sub === "review" && m === "POST") {
          const g = [1, 2, 3, 4].includes(+body.grade) ? +body.grade : 3;
          const w = await env.DB.prepare("SELECT " + CARD_COLS + " FROM cards WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          if (!w) throw new HttpError("Card not found.", 404);
          const now = Date.now(), n = answer(w, g, now, true);
          await env.DB.batch([
            env.DB.prepare("UPDATE cards SET state=?1, step=?2, reps=?3, ease=?4, ivl=?5, lapses=?6, due=?7, lastat=?8, reviewed=reviewed+1 WHERE id=?9 AND user_id=?10")
              .bind(n.state, n.step, n.reps, n.ease, n.ivl, n.lapses, n.due, now, id, user.id),
            env.DB.prepare("INSERT INTO revlog(user_id,card_id,ts,grade,state,ivl) VALUES(?1,?2,?3,?4,?5,?6)").bind(user.id, id, now, g, w.state, n.ivl),
            env.DB.prepare("INSERT INTO daily(user_id,day,ans,newc,revc) VALUES(?1,?2,1,?3,?4) ON CONFLICT(user_id,day) DO UPDATE SET ans = ans + 1, newc = newc + ?3, revc = revc + ?4")
              .bind(user.id, dayNum(now), w.state === 0 ? 1 : 0, w.state === 2 ? 1 : 0),
          ]);
          const row = await env.DB.prepare("SELECT " + CARD_COLS + " FROM cards WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          return json({ card: outCard(row), today: await todayInfo(env, user.id) });
        }
      }

      /* saved captions: a long podcast is transcribed once, and an interrupted job can continue */
      if (p === "/api/captions" && m === "GET") {
        const key = clean(url.searchParams.get("key"), 200);
        const r = key ? await env.DB.prepare("SELECT data,upto,total,done FROM caps WHERE user_id = ?1 AND vkey = ?2").bind(user.id, key).first() : null;
        return json(r ? { data: r.data, upto: r.upto, total: r.total, done: !!r.done } : {});
      }
      if (p === "/api/captions" && m === "PUT") {
        const key = clean(body.key, 200), data = typeof body.data === "string" ? body.data : "";
        let ok = false; try { ok = Array.isArray(JSON.parse(data)); } catch (e) {}
        if (!key || !ok || data.length > 1.8e6) throw new HttpError("Bad captions.");
        await env.DB.prepare("INSERT INTO caps(user_id,vkey,data,upto,total,done,updated) VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(user_id,vkey) DO UPDATE SET data = excluded.data, upto = excluded.upto, total = excluded.total, done = excluded.done, updated = excluded.updated")
          .bind(user.id, key, data, +body.upto || 0, +body.total || 0, body.done ? 1 : 0, Date.now()).run();
        return json({ ok: true });
      }

      /* AI */
      if (p === "/api/transcribe" && m === "POST") {
        if (!env.AI) throw new HttpError("Workers AI is not connected (binding AI).", 500);
        const audio = String(body.audio || "");
        if (!audio || audio.length > 4e6) throw new HttpError("Bad audio.");
        let r;
        try { r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio, language: "en" }); }
        catch (e) {
          const msg = String((e && e.message) || e);
          if (/neurons|allocation|quota/i.test(msg)) throw new HttpError("The free AI limit for today is used up. It resets at 05:00 Tashkent time.", 429);
          if (/capacity|busy|try again|timeout/i.test(msg)) throw new HttpError("The speech service is busy.", 503);
          throw new HttpError("Speech recognition failed: " + msg.slice(0, 120), 502);
        }
        let segments = Array.isArray(r.segments) ? r.segments : [];
        if (!segments.length && r.text && r.text.trim()) segments = [{ start: 0, end: 30, text: r.text.trim() }];
        return json({ segments });
      }

      if (p === "/api/yt" && m === "POST") {
        if (!/^[A-Za-z0-9_-]{11}$/.test(body.id || "")) throw new HttpError("Bad video id");
        const key = "yt:" + body.id;
        const hit = (await cacheGet(env, [key]).catch(() => ({})))[key];
        if (hit) { try { return json({ segments: JSON.parse(hit), cached: true }); } catch (e) {} }
        let segments;
        try { segments = await ytCaptions(env, body.id); }
        catch (e) { throw new HttpError(String((e && e.message) || e).slice(0, 380), 422); }
        const str = JSON.stringify(segments);
        if (str.length < 1.5e6) await cachePut(env, [[key, str]]).catch(() => {});
        return json({ segments });
      }

      if (p === "/api/translate" && m === "POST") {
        const word = String(body.word || "").slice(0, 60);
        const sentence = String(body.sentence || "").slice(0, 600);
        if (body.details) {
          const details = await translateWordDetails(env, word, sentence);
          return json({ meaning: details.translation, details });
        }
        return json({ meaning: await translateQuick(env, word, sentence) });
      }

      if (p === "/api/translate-words" && m === "POST") {
        return json({ words: await translateWords(env, clean(body.sentence, 400)) });
      }

      if (p === "/api/translate-lines" && m === "POST") {
        const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 30).map((l) => clean(l, 500)).filter(Boolean);
        return json({ lines: lines.length ? await translateLines(env, lines) : [] });
      }

      /* vocabulary */
      if (p === "/api/vocab/index" && m === "GET") return json(await vocabIndex(env, url.searchParams.get("v")));
      if (p === "/api/vocab/ai" && m === "POST") return json(await vocabAi(env, user.id, body.q));
      if (p === "/api/vocab/import" && m === "POST") {
        if (!(await isAdmin(env, user))) throw new HttpError("Only the admin can upload words.", 403);
        return json(await vocabImport(env, body));
      }
      const vm = p.match(/^\/api\/vocab\/(\d+)$/);
      if (vm && m === "GET") return json({ card: await vocabCard(env, +vm[1]) });

      throw new HttpError("Not found", 404);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e && e.gem === 429 ? 429 : 500;
      return json({ error: String((e && e.message) || e).slice(0, 400) }, status);
    }
  },
};