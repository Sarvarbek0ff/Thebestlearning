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
