import html from "./index.html";

/* =====================================================================
   TheBestLearning – Cloudflare Worker
   - Accounts: email + password (PBKDF2) and sessions stored in D1
   - Data: users, sessions, videos, words (with SRS fields) in D1
   - AI: Whisper (Workers AI) for transcription, Gemini for Uzbek meaning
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
];
let ready = null;
function init(env) {
  if (!env.DB) throw new HttpError("Database is not connected. Add a D1 binding named DB (see wrangler.jsonc).", 500);
  if (!ready) ready = env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s))).catch((e) => { ready = null; throw e; });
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

const stateOf = (r) => (!r.reviewed ? "new" : r.ivl >= 21 ? "mastered" : "learning");
const CARD_COLS = "id,deck_id,nid,dir,front,back,sentence,reps,ease,ivl,reviewed,due,created";
const outCard = (r) => ({
  id: r.id, deck: r.deck_id, nid: r.nid, dir: r.dir, front: r.front, back: r.back, sentence: r.sentence || "",
  reps: r.reps, ease: r.ease, ivl: r.ivl, reviewed: r.reviewed, due: r.due, created: r.created, state: stateOf(r),
});

// grade: 0 = Again, 1 = Good, 2 = Easy  (same formula is used in the browser for the button labels)
function sched(w, g) {
  let { reps, ease, ivl } = w;
  const now = Date.now();
  if (g === 0) return { reps: 0, ease: Math.max(1.3, ease - 0.2), ivl: 0, due: now + 10 * 60000 };
  if (reps === 0) ivl = g === 2 ? 4 : 1;
  else if (reps === 1) ivl = g === 2 ? 7 : 3;
  else ivl = Math.max(ivl + 1, Math.round(ivl * ease * (g === 2 ? 1.3 : 1)));
  if (g === 2) ease += 0.1;
  return { reps: reps + 1, ease: Math.min(3, ease), ivl, due: now + ivl * DAY };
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
  }
  if (b.type === "rev") {
    const has = await env.DB.prepare("SELECT id FROM cards WHERE nid = ?1 AND dir = 1 AND user_id = ?2").bind(main.id, uid).first();
    if (!has) await ins(1, back, front, main.id);
  }
  return { id: main.id, stats: await stats(env, uid) };
}

/* ---------- AI helpers ---------- */
async function gemini(env, system, user, max = 1000) {
  let err = "AI error", st = 0;
  for (const model of ["gemini-flash-latest", "gemini-2.5-flash"]) {
    for (const noThink of [true, false]) {
      const cfg = { maxOutputTokens: Math.max(max, 2000) };
      if (noThink) cfg.thinkingConfig = { thinkingBudget: 0 };
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY || "" },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ parts: [{ text: user }] }], generationConfig: cfg }),
      });
      const j = await r.json(); st = r.status;
      if (r.ok) return j.candidates[0].content.parts[0].text.trim();
      err = (j.error && j.error.message) || "AI error " + r.status;
      if (st !== 400) break;
    }
    if (st !== 404) break;
  }
  throw new Error(err);
}

// Uzbek meaning of one word, as used in its sentence. Gemini first; if Gemini fails, Workers AI is the backup.
async function translateWord(env, word, sentence) {
  const sys = "You translate English words into Uzbek (Latin script, use o‘ and g‘). Given a word and the sentence it appears in, reply with ONLY the Uzbek meaning of that word as used in that sentence: 1 to 4 words, no explanation, no quotes.";
  const usr = "Word: " + word + "\nSentence: " + sentence;
  try {
    return await gemini(env, sys, usr, 100);
  } catch (e) {
    if (env.AI) {
      for (const model of ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/meta/llama-3.1-8b-instruct"]) {
        try {
          const r = await env.AI.run(model, { messages: [{ role: "system", content: sys }, { role: "user", content: usr }], max_tokens: 40 });
          const t = String((r && r.response) || "").split("\n")[0].replace(/^["'“”‘’\s]+|["'“”‘’.\s]+$/g, "").slice(0, 60);
          if (t) return t;
        } catch (e2) {}
      }
    }
    throw e;
  }
}

// Existing English captions of a YouTube video (works only when the video has captions)
const YT_CLIENTS = [
  { name: "ANDROID", ver: "20.10.38", id: 3, ua: "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip", extra: { androidSdkVersion: 34 } },
  { name: "IOS", ver: "20.10.4", id: 5, ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)", extra: { deviceModel: "iPhone16,2" } },
  { name: "WEB", ver: "2.20250312.04.00", id: 1, ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36", extra: {} },
];
async function ytTracks(id) {
  let reason = "blocked or no captions";
  for (const c of YT_CLIENTS) {
    try {
      const r = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: { "content-type": "application/json", "User-Agent": c.ua, "X-YouTube-Client-Name": String(c.id), "X-YouTube-Client-Version": c.ver },
        body: JSON.stringify({ context: { client: Object.assign({ clientName: c.name, clientVersion: c.ver, hl: "en", gl: "US" }, c.extra) }, videoId: id, contentCheckOk: true, racyCheckOk: true }),
      });
      const j = await r.json();
      const t = j && j.captions && j.captions.playerCaptionsTracklistRenderer && j.captions.playerCaptionsTracklistRenderer.captionTracks;
      if (t && t.length) return t;
      reason = (j && j.playabilityStatus && (j.playabilityStatus.reason || j.playabilityStatus.status)) || "video has no captions";
    } catch (e) {}
  }
  try {
    const page = await (await fetch("https://www.youtube.com/watch?v=" + id, { headers: { "Accept-Language": "en-US,en;q=0.9", "User-Agent": YT_CLIENTS[2].ua } })).text();
    const m = page.match(/"captionTracks":(\[.*?\]),"(?:audioTracks|translationLanguages|defaultAudioTrackIndex)"/);
    if (m) return JSON.parse(m[1]);
  } catch (e) {}
  throw new Error(reason);
}
// Optional fallback (needs secret SUPADATA_API_KEY): works even when YouTube blocks Cloudflare IPs
async function supaCaptions(env, id) {
  const r = await fetch("https://api.supadata.ai/v1/youtube/transcript?lang=en&url=" + encodeURIComponent("https://www.youtube.com/watch?v=" + id), { headers: { "x-api-key": env.SUPADATA_API_KEY } });
  const j = await r.json();
  if (!r.ok || !Array.isArray(j.content)) throw new Error((j && j.message) || "transcript service " + r.status);
  const out = []; let cur = null;
  for (const it of j.content) {
    const text = String(it.text || "").replace(/\s+/g, " ").trim(); if (!text) continue;
    const start = (it.offset || 0) / 1000, end = start + (it.duration || 2000) / 1000;
    if (!cur) cur = { start, end, text }; else { cur.text += " " + text; cur.end = end; }
    if (cur.text.length >= 70 || /[.!?]$/.test(cur.text)) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  if (!out.length) throw new Error("empty transcript");
  return out;
}
async function ytCaptions(id) {
  const tracks = await ytTracks(id);
  const t = tracks.find((x) => (x.languageCode || "").startsWith("en") && x.kind !== "asr") || tracks.find((x) => (x.languageCode || "").startsWith("en"));
  if (!t) throw new Error("no English captions");
  const txt = await (await fetch(t.baseUrl + "&fmt=json3")).text();
  if (!txt) throw new Error("caption file blocked");
  const j = JSON.parse(txt);
  const out = [];
  let cur = null;
  for (const ev of j.events || []) {
    if (!ev.segs) continue;
    const text = ev.segs.map((s) => s.utf8).join("").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const start = ev.tStartMs / 1000, end = (ev.tStartMs + (ev.dDurationMs || 2000)) / 1000;
    if (!cur) cur = { start, end, text };
    else { cur.text += " " + text; cur.end = end; }
    if (cur.text.length >= 70 || /[.!?]$/.test(cur.text)) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  if (!out.length) throw new Error("empty captions");
  return out;
}

/* ---------- router ---------- */
export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname, m = req.method;
    if (!p.startsWith("/api/")) {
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
      if (p === "/api/me" && m === "GET") return json({ user, stats: await stats(env, user.id) });

      /* videos */
      if (p === "/api/videos" && m === "POST") {
        const key = clean(body.key, 200);
        if (!key) throw new HttpError("Missing video key.");
        await env.DB.prepare("INSERT INTO videos(user_id,vkey,kind,title,created) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(user_id,vkey) DO UPDATE SET created = excluded.created")
          .bind(user.id, key, body.kind === "yt" ? "yt" : "file", clean(body.title, 120) || null, Date.now()).run();
        return json({ stats: await stats(env, user.id) });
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
        if (!sub && m === "DELETE") {
          const c = await env.DB.prepare("SELECT id,dir FROM cards WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          if (c && c.dir === 0) await env.DB.prepare("DELETE FROM cards WHERE user_id = ?1 AND (id = ?2 OR nid = ?2)").bind(user.id, c.id).run();
          else if (c) await env.DB.prepare("DELETE FROM cards WHERE id = ?1 AND user_id = ?2").bind(c.id, user.id).run();
          return json({ stats: await stats(env, user.id) });
        }
        if (sub === "review" && m === "POST") {
          const g = [0, 1, 2].includes(+body.grade) ? +body.grade : 1;
          const w = await env.DB.prepare("SELECT reps,ease,ivl FROM cards WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          if (!w) throw new HttpError("Card not found.", 404);
          const n = sched(w, g);
          await env.DB.prepare("UPDATE cards SET reps=?1, ease=?2, ivl=?3, due=?4, reviewed=reviewed+1 WHERE id=?5 AND user_id=?6").bind(n.reps, n.ease, n.ivl, n.due, id, user.id).run();
          const row = await env.DB.prepare("SELECT " + CARD_COLS + " FROM cards WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          return json({ card: outCard(row) });
        }
      }

      /* AI */
      if (p === "/api/transcribe" && m === "POST") {
        if (!env.AI) throw new HttpError("Workers AI is not connected (binding AI).", 500);
        const audio = String(body.audio || "");
        if (!audio || audio.length > 4e6) throw new HttpError("Bad audio.");
        const r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio, language: "en" });
        let segments = Array.isArray(r.segments) ? r.segments : [];
        if (!segments.length && r.text && r.text.trim()) segments = [{ start: 0, end: 30, text: r.text.trim() }];
        return json({ segments });
      }

      if (p === "/api/yt" && m === "POST") {
        if (!/^[A-Za-z0-9_-]{11}$/.test(body.id || "")) throw new HttpError("Bad video id");
        try { return json({ segments: await ytCaptions(body.id).catch(async (e) => { if (!env.SUPADATA_API_KEY) throw e; return await supaCaptions(env, body.id); }) }); }
        catch (e) { throw new HttpError("No captions: " + String(e.message).slice(0, 80), 422); }
      }

      if (p === "/api/translate" && m === "POST") {
        const word = String(body.word || "").slice(0, 60), sentence = String(body.sentence || "").slice(0, 400);
        return json({ meaning: await translateWord(env, word, sentence) });
      }

      if (p === "/api/translate-words" && m === "POST") {
        const sentence = String(body.sentence || "").slice(0, 400);
        const words = (Array.isArray(body.words) ? body.words : []).slice(0, 40).map((x) => String(x).slice(0, 40));
        if (!words.length) return json({ meanings: {} });
        const out = await gemini(env, "You translate English words into Uzbek (Latin script, use o‘ and g‘). Given a sentence and words from it, reply with ONLY a JSON object mapping each word to its Uzbek meaning as used in that sentence (1 to 4 words each). No markdown.", "Sentence: " + sentence + "\nWords: " + JSON.stringify(words), 1500);
        let o = {}; try { o = JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1)); } catch (e) {}
        const meanings = {};
        for (const x of words) if (typeof o[x] === "string" && o[x].trim()) meanings[x] = o[x].trim().slice(0, 60);
        return json({ meanings });
      }

      if (p === "/api/translate-lines" && m === "POST") {
        const lines = (body.lines || []).slice(0, 40).map((l) => String(l).slice(0, 300));
        const out = await gemini(
          env,
          "Translate each English subtitle line into natural Uzbek (Latin script, use o‘ and g‘). Reply with ONLY a JSON array of strings, same length and order as the input. No markdown.",
          JSON.stringify(lines),
          3000
        );
        const a = out.indexOf("["), z = out.lastIndexOf("]");
        let arr = []; try { arr = JSON.parse(out.slice(a, z + 1)); } catch (e) {}
        return json({ lines: Array.isArray(arr) ? arr : [] });
      }

      throw new HttpError("Not found", 404);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      return json({ error: String((e && e.message) || e).slice(0, 200) }, status);
    }
  },
};
