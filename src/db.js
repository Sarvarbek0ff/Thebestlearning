/* TheBestLearning – database tables, migrations and the shared cache */
import { HttpError, sha } from "./util.js";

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
  // answers of the exercises, per type, for the analysis
  `CREATE TABLE IF NOT EXISTS pracl (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    ok INTEGER NOT NULL,
    tot INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_pracl_user ON pracl(user_id, ts)`,
  // request counters (limits.js)
  `CREATE TABLE IF NOT EXISTS rate (k TEXT PRIMARY KEY, win INTEGER NOT NULL, n INTEGER NOT NULL)`,
  // 6-digit codes sent by e-mail (auth.js): one open code per e-mail and purpose
  `CREATE TABLE IF NOT EXISTS authcodes (
    email TEXT NOT NULL,
    purpose TEXT NOT NULL,
    code TEXT NOT NULL,
    data TEXT,
    expires INTEGER NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    PRIMARY KEY(email, purpose))`,
  `CREATE TABLE IF NOT EXISTS vai (
    user_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    n INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(user_id, day))`,
  // words removed from the dictionary, so phones can drop them when they update their copy
  `CREATE TABLE IF NOT EXISTS vdel (id INTEGER NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_vdel_ts ON vdel(ts)`,
  // words waiting for the AI to write their card (admin panel): st 0 waiting, 1 done, 2 failed twice
  `CREATE TABLE IF NOT EXISTS wq (
    word TEXT PRIMARY KEY,
    rank INTEGER NOT NULL,
    st INTEGER NOT NULL DEFAULT 0,
    tries INTEGER NOT NULL DEFAULT 0,
    list TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_wq_st ON wq(st, rank)`,
  // what the admin (or the admin's AI assistant) changed, with the data needed to undo it
  `CREATE TABLE IF NOT EXISTS adminlog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    summary TEXT NOT NULL,
    undo TEXT NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0,
    by_ai INTEGER NOT NULL DEFAULT 0)`,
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
  // FSRS: memory stability and difficulty; bury = the study day on which the card is hidden; susp = suspended
  "ALTER TABLE cards ADD COLUMN stab REAL NOT NULL DEFAULT 0",
  "ALTER TABLE cards ADD COLUMN diff REAL NOT NULL DEFAULT 0",
  "ALTER TABLE cards ADD COLUMN bury INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE cards ADD COLUMN susp INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE decks ADD COLUMN newlim INTEGER NOT NULL DEFAULT 20", // daily limits of the deck
  "ALTER TABLE decks ADD COLUMN revlim INTEGER NOT NULL DEFAULT 200",
  "ALTER TABLE revlog ADD COLUMN rid TEXT",                          // id made by the phone: an answer is never saved twice
  "ALTER TABLE revlog ADD COLUMN ms INTEGER NOT NULL DEFAULT 0",     // time spent on the answer
  "ALTER TABLE revlog ADD COLUMN prev TEXT",                         // the card before the answer, for Undo
  "CREATE INDEX IF NOT EXISTS idx_revlog_rid ON revlog(user_id, rid)",
  "ALTER TABLE users ADD COLUMN verified INTEGER NOT NULL DEFAULT 0", // the e-mail address was confirmed with a code
  "ALTER TABLE users ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0",  // blocked by the admin
  "ALTER TABLE vocab ADD COLUMN upd INTEGER NOT NULL DEFAULT 0",      // when the word was last changed: phones download only what changed
  "UPDATE vocab SET upd = created WHERE upd = 0",
  "CREATE INDEX IF NOT EXISTS idx_vocab_upd ON vocab(upd)",
  "ALTER TABLE users ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0",
];
let ready = null;
const SAVE_STEP = "INSERT INTO meta(k,v) VALUES('mig',?1) ON CONFLICT(k) DO UPDATE SET v = excluded.v";
const SCHEMA_TAG = SCHEMA.length + SCHEMA2.length + ":" + MIGRATIONS.length + "r"; // changes when a table or a step is added
// The step counter can be wrong (an older version of the code counted differently): look at the real columns and add what is missing.
const ADD_RE = /^ALTER TABLE (\w+) ADD COLUMN (\w+)/;
async function repair(env) {
  const adds = MIGRATIONS.map((m) => m.match(ADD_RE)).filter(Boolean), tables = [...new Set(adds.map((a) => a[1]))];
  const rs = await env.DB.batch(tables.map((t) => env.DB.prepare("SELECT name FROM pragma_table_info('" + t + "')")));
  const have = {};
  tables.forEach((t, i) => { have[t] = new Set(((rs[i] && rs[i].results) || []).map((r) => r.name)); });
  const added = new Set();
  for (const m of MIGRATIONS) {
    const a = m.match(ADD_RE);
    if (!a || !have[a[1]].size || have[a[1]].has(a[2])) continue;
    try { await env.DB.prepare(m).run(); added.add(a[2]); }
    catch (e) { if (!/duplicate column/i.test(String((e && e.message) || e))) throw e; }
  }
  if (added.has("state")) await env.DB.prepare(MIGRATIONS.find((m) => m.startsWith("UPDATE cards SET state"))).run();
  if (added.has("updated")) await env.DB.prepare("UPDATE videos SET updated = created WHERE updated = 0").run();
  if (added.has("upd")) await env.DB.prepare("UPDATE vocab SET upd = created WHERE upd = 0").run();
  for (const m of MIGRATIONS) if (m.startsWith("CREATE INDEX")) await env.DB.prepare(m).run();
}
async function setup(env) {
  // An up-to-date database needs only one small query (the free plan limits the queries of one request).
  try {
    const t = await env.DB.prepare("SELECT v FROM meta WHERE k = 'tag'").first();
    if (t && t.v === SCHEMA_TAG) return;
  } catch (e) { /* a new database: the meta table does not exist yet */ }
  await env.DB.batch(SCHEMA.concat(SCHEMA2).map((s) => env.DB.prepare(s)));
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k = 'mig'").first();
  const from = row ? +row.v : 0;
  if (from < MIGRATIONS.length) {
    try { // all the new steps together, as one transaction
      await env.DB.batch(MIGRATIONS.slice(from).map((m) => env.DB.prepare(m)).concat(env.DB.prepare(SAVE_STEP).bind(String(MIGRATIONS.length))));
    } catch (e) { // something was already there: go step by step
      for (let i = from; i < MIGRATIONS.length; i++) {
        try { await env.DB.prepare(MIGRATIONS[i]).run(); }
        catch (e2) { if (!/duplicate column/i.test(String((e2 && e2.message) || e2))) throw e2; }
        await env.DB.prepare(SAVE_STEP).bind(String(i + 1)).run();
      }
    }
  }
  await repair(env);
  await env.DB.prepare("INSERT INTO meta(k,v) VALUES('tag',?1) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(SCHEMA_TAG).run();
}
export function init(env) {
  if (!env.DB) throw new HttpError("Database is not connected. Add a D1 binding named DB (see wrangler.jsonc).", 500);
  if (!ready) ready = setup(env).catch((e) => { ready = null; throw e; });
  return ready;
}

/* ---------- cache (translations and YouTube captions are shared by all users) ---------- */
export const ck = async (kind, a, b = "") => kind + ":" + (await sha(String(a) + "\n" + b)).slice(0, 40);
export async function cacheGet(env, keys) {
  const out = {};
  for (let i = 0; i < keys.length; i += 50) {
    const part = keys.slice(i, i + 50);
    const { results } = await env.DB.prepare("SELECT k,v FROM tcache WHERE k IN (" + part.map(() => "?").join(",") + ")").bind(...part).all();
    for (const r of results) out[r.k] = r.v;
  }
  return out;
}
export async function cachePut(env, pairs) {
  if (!pairs.length) return;
  const now = Date.now();
  await env.DB.batch(pairs.map(([k, v]) => env.DB.prepare("INSERT INTO tcache(k,v,created) VALUES(?1,?2,?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, created = excluded.created").bind(k, v, now)));
}
