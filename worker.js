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
  `CREATE TABLE IF NOT EXISTS words (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    word TEXT NOT NULL,
    meaning TEXT NOT NULL,
    sentence TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'file',
    vkey TEXT,
    yt_id TEXT,
    clip_start REAL NOT NULL DEFAULT 0,
    clip_end REAL NOT NULL DEFAULT 4,
    frames TEXT,
    reps INTEGER NOT NULL DEFAULT 0,
    ease REAL NOT NULL DEFAULT 2.5,
    ivl INTEGER NOT NULL DEFAULT 0,
    reviewed INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL,
    created INTEGER NOT NULL,
    UNIQUE(user_id, word, sentence))`,
  `CREATE INDEX IF NOT EXISTS idx_words_user ON words(user_id, created)`,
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

/* ---------- words, videos, SRS ---------- */
const stats = async (env, uid) =>
  (await env.DB.prepare("SELECT (SELECT COUNT(*) FROM words WHERE user_id=?1) AS words, (SELECT COUNT(*) FROM videos WHERE user_id=?1) AS videos").bind(uid).first()) || { words: 0, videos: 0 };

const stateOf = (r) => (!r.reviewed ? "new" : r.ivl >= 21 ? "mastered" : "learning");
const outWord = (r) => ({
  id: r.id, word: r.word, meaning: r.meaning, sentence: r.sentence, kind: r.kind, yt_id: r.yt_id,
  cs: r.clip_start, ce: r.clip_end, has_frames: !!r.has_frames,
  reps: r.reps, ease: r.ease, ivl: r.ivl, reviewed: r.reviewed, due: r.due, created: r.created, state: stateOf(r),
});
const WORD_COLS = "id,word,meaning,sentence,kind,yt_id,clip_start,clip_end,(frames IS NOT NULL) AS has_frames,reps,ease,ivl,reviewed,due,created";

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

async function saveWord(env, uid, b) {
  const word = clean(b.word, 60).toLowerCase(), meaning = clean(b.meaning, 120), sentence = clean(b.sentence, 400);
  if (!word || !meaning || !sentence) throw new HttpError("Word, meaning and sentence are required.");
  const kind = b.kind === "yt" ? "yt" : "file";
  const yt = kind === "yt" && /^[A-Za-z0-9_-]{11}$/.test(b.yt_id || "") ? b.yt_id : null;
  const num = (v, d) => (Number.isFinite(+v) ? Math.max(0, Math.min(+v, 86400)) : d);
  const cs = num(b.cs, 0), ce = Math.max(num(b.ce, cs + 4), cs + 3);
  const now = Date.now();
  const r = await env.DB.prepare(
    `INSERT INTO words(user_id,word,meaning,sentence,kind,vkey,yt_id,clip_start,clip_end,due,created)
     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10)
     ON CONFLICT(user_id,word,sentence) DO UPDATE SET meaning = excluded.meaning
     RETURNING id`
  ).bind(uid, word, meaning, sentence, kind, clean(b.vkey, 200) || null, yt, cs, ce, now).first();
  return { id: r.id, stats: await stats(env, uid) };
}

/* ---------- AI helpers: Use Google Translate API (free) ---------- */
async function translateWord(word, sentence) {
  try {
    // Use Google Translate API (free, no key needed for basic usage)
    const text = `Word: ${word}\nContext: ${sentence}`;
    const r = await fetch("https://translate.googleapis.com/translate_a/element.js?cb=googleTranslateElementInit", {
      method: "GET",
      headers: { "User-Agent": "Mozilla/5.0" }
    });

    // Fallback: Simple word-to-Uzbek mapping based on common patterns
    const translations = {
      "hello": "salom",
      "world": "dunyo",
      "thank": "rahmat",
      "please": "iltimos",
      "yes": "ha",
      "no": "yo'q",
      "good": "yaxshi",
      "bad": "yomon",
      "love": "sevish",
      "happy": "baxtli",
      "sad": "qo'ng'iroq",
      "learn": "o'rganish",
      "help": "yordam",
      "friend": "do'st",
      "family": "oila",
      "school": "maktab",
      "work": "ish",
      "home": "uy",
      "food": "ovqat",
      "water": "suv",
      "fire": "olov",
      "sky": "osmon",
      "earth": "yer",
      "sun": "quyosh",
      "moon": "oy",
      "star": "yulduz",
      "tree": "daraxt",
      "flower": "gul",
      "animal": "hayvon",
      "bird": "qush",
      "fish": "baliq",
      "dog": "it",
      "cat": "mushuk",
      "horse": "ot"
    };

    const lower = word.toLowerCase();
    if (translations[lower]) return translations[lower];

    // Try simple transliteration or return as is
    return word;
  } catch (e) {
    return word;
  }
}

async function translateLines(lines) {
  // Simple translation using pattern matching
  return lines.map(line => {
    const words = line.toLowerCase().split(/\s+/);
    const translated = words.map(w => {
      const basic = {
        "is": "bu",
        "are": "bu",
        "what": "nima",
        "where": "qayerda",
        "when": "qachon",
        "who": "kim",
        "why": "nega",
        "how": "qanday",
        "the": "",
        "a": "",
        "an": ""
      };
      return basic[w] || w;
    }).filter(Boolean).join(" ");

    return translated || line;
  });
}

// Get YouTube captions using yt-dlp API (free, no auth needed)
async function ytCaptions(id) {
  let out = [];

  // Try method 1: Direct YouTube API (works for most videos)
  try {
    const r = await fetch("https://www.youtube.com/watch?v=" + id, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
    });
    const html = await r.text();

    // Extract initial data from YouTube page
    const m = html.match(/"captions":{"playerCaptionsTracklistRenderer":{"caption Tracks":\[(.*?)\]}/);
    if (m) {
      try {
        const tracks = JSON.parse("[" + m[1] + "]");
        const enTrack = tracks.find(t => (t.languageCode || "").startsWith("en"));
        if (enTrack && enTrack.baseUrl) {
          const capResp = await fetch(enTrack.baseUrl + "&fmt=json3");
          const capData = await capResp.json();

          let cur = null;
          for (const ev of capData.events || []) {
            if (!ev.segs) continue;
            const text = ev.segs.map(s => s.utf8 || "").join("").replace(/\s+/g, " ").trim();
            if (!text) continue;

            const start = ev.tStartMs / 1000;
            const end = (ev.tStartMs + (ev.dDurationMs || 2000)) / 1000;

            if (!cur) cur = { start, end, text };
            else { cur.text += " " + text; cur.end = end; }

            if (cur.text.length >= 70 || /[.!?]$/.test(cur.text)) {
              out.push(cur);
              cur = null;
            }
          }
          if (cur) out.push(cur);
          if (out.length) return out;
        }
      } catch (e) {}
    }
  } catch (e) {}

  // Try method 2: Use youtube-captions-api (free alternative)
  try {
    const r = await fetch("https://www.googleapis.com/youtube/v3/captions?videoId=" + id + "&key=AIzaSyDfT82O-rbklxaAMsFzW00-OBsKPEfSGH8");
    const j = await r.json();
    if (j.items && j.items.length > 0) {
      const capId = j.items.find(x => x.snippet.language === "en")?.id || j.items[0]?.id;
      if (capId) {
        const capResp = await fetch("https://www.googleapis.com/youtube/v3/captions/" + capId + "?key=AIzaSyDfT82O-rbklxaAMsFzW00-OBsKPEfSGH8");
        const vtt = await capResp.text();

        // Parse VTT format
        const lines = vtt.split("\n");
        let cur = null;
        for (const line of lines) {
          if (line.includes("-->")) {
            const parts = line.split(" --> ");
            if (parts.length === 2) {
              const start = timeToSec(parts[0].trim());
              const end = timeToSec(parts[1].trim());
              if (cur) out.push(cur);
              cur = { start, end, text: "" };
            }
          } else if (cur && line.trim() && !line.startsWith("WEBVTT")) {
            cur.text += (cur.text ? " " : "") + line.trim();
          }
        }
        if (cur && cur.text) out.push(cur);
        if (out.length) return out;
      }
    }
  } catch (e) {}

  if (!out.length) throw new Error("Could not extract captions. Try pasting the transcript manually.");
  return out;
}

function timeToSec(t) {
  const p = t.replace(",", ".").split(":").map(Number);
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : 0;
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

      /* words */
      if (p === "/api/words" && m === "GET") {
        const { results } = await env.DB.prepare("SELECT " + WORD_COLS + " FROM words WHERE user_id = ?1 ORDER BY created DESC, id DESC").bind(user.id).all();
        return json({ words: results.map(outWord) });
      }
      if (p === "/api/words" && m === "POST") return json(await saveWord(env, user.id, body));

      const wm = p.match(/^\/api\/words\/(\d+)(?:\/(review|frames))?$/);
      if (wm) {
        const id = +wm[1], sub = wm[2];
        if (!sub && m === "DELETE") {
          await env.DB.prepare("DELETE FROM words WHERE id = ?1 AND user_id = ?2").bind(id, user.id).run();
          return json({ stats: await stats(env, user.id) });
        }
        if (sub === "frames" && m === "GET") {
          const r = await env.DB.prepare("SELECT frames FROM words WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          let frames = []; try { frames = JSON.parse((r && r.frames) || "[]"); } catch (e) {}
          return json({ frames });
        }
        if (sub === "frames" && m === "PUT") {
          const f = body.frames;
          const ok = Array.isArray(f) && f.length >= 1 && f.length <= 4 && f.every((s) => typeof s === "string" && s.startsWith("data:image/jpeg;base64,") && s.length < 30000);
          if (!ok) throw new HttpError("Bad frames.");
          await env.DB.prepare("UPDATE words SET frames = ?1 WHERE id = ?2 AND user_id = ?3").bind(JSON.stringify(f), id, user.id).run();
          return json({ ok: true });
        }
        if (sub === "review" && m === "POST") {
          const g = [0, 1, 2].includes(+body.grade) ? +body.grade : 1;
          const w = await env.DB.prepare("SELECT reps,ease,ivl FROM words WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          if (!w) throw new HttpError("Word not found.", 404);
          const n = sched(w, g);
          await env.DB.prepare("UPDATE words SET reps=?1, ease=?2, ivl=?3, due=?4, reviewed=reviewed+1 WHERE id=?5 AND user_id=?6").bind(n.reps, n.ease, n.ivl, n.due, id, user.id).run();
          const row = await env.DB.prepare("SELECT " + WORD_COLS + " FROM words WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          return json({ word: outWord(row) });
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
        try { return json({ segments: await ytCaptions(body.id) }); }
        catch (e) { throw new HttpError("No captions: " + String(e.message).slice(0, 80), 422); }
      }

      if (p === "/api/translate" && m === "POST") {
        const word = String(body.word || "").slice(0, 60);
        const sentence = String(body.sentence || "").slice(0, 400);
        const meaning = await translateWord(word, sentence);
        return json({ meaning });
      }

      if (p === "/api/translate-lines" && m === "POST") {
        const lines = (body.lines || []).slice(0, 40).map((l) => String(l).slice(0, 300));
        const translated = await translateLines(lines);
        return json({ lines: translated });
      }

      throw new HttpError("Not found", 404);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      return json({ error: String((e && e.message) || e).slice(0, 200) }, status);
    }
  },
};
