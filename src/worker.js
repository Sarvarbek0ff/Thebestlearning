/* TheBestLearning – router: every request starts here */
import { analysis } from "./analysis.js";
import { authUser, googleAuth, login, register, resetPassword, sendCode, verifyEmail } from "./auth.js";
import { CARD_COLS, newDeck, outCard, recentVideos, saveNote, saveNotesBulk, stats, todayInfo } from "./cards.js";
import { cacheGet, cachePut, init } from "./db.js";
import { isAdmin, vocabAi, vocabCard, vocabImport, vocabIndex } from "./dictionary.js";
import { gemini } from "./gemini.js";
import { pwaResponse } from "./pwa.js";
import { PRAC_MAX, PRAC_REQ, answer, dayNum } from "./srs.js";
import { translateLines, translateQuick, translateWordDetails, translateWords } from "./translate.js";
import { HttpError, clean, json, sha } from "./util.js";
import { ytCaptions } from "./youtube.js";

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname, m = req.method;

    // 1. Static files & PWA assets
    if (!p.startsWith("/api/")) {
      const pwa = pwaResponse(p);
      if (pwa) return pwa;
      const asset = await env.ASSETS.fetch(req);
      if (asset.status !== 404 || p.includes(".")) return asset;
      return env.ASSETS.fetch(new Request(new URL("/", url)));
    }

    // 2. API routes
    try {
      await init(env);
      let body = {};
      if (m === "POST" || m === "PUT" || m === "PATCH") {
        try {
          body = await req.json();
        } catch (e) {
          body = {};
        }
      }

      // Public auth endpoints (supports both /api/... and /api/auth/...)
      if ((p === "/api/forgot" || p === "/api/auth/send-code") && m === "POST") {
        return json(await sendCode(env, body, "reset"));
      }
      if ((p === "/api/verify" || p === "/api/auth/verify") && m === "POST") {
        return json(await verifyEmail(env, body));
      }
      if ((p === "/api/register" || p === "/api/auth/register") && m === "POST") {
        return json(await register(env, body));
      }
      if ((p === "/api/login" || p === "/api/auth/login") && m === "POST") {
        return json(await login(env, body));
      }
      if ((p === "/api/reset" || p === "/api/auth/reset") && m === "POST") {
        return json(await resetPassword(env, body));
      }
      if (p === "/api/auth/google" && m === "POST") {
        return json(await googleAuth(env, body));
      }
      if (p === "/api/config" && m === "GET") {
        return json({ googleClientId: String(env.GOOGLE_CLIENT_ID || "").trim() });
      }

      // Authenticated user check: MUST be (req, env)
      const user = await authUser(req, env);
      if (!user) throw new HttpError("Please log in again.", 401);
      const uid = user.id;

      // Me & Stats
      if (p === "/api/me" && m === "GET") {
        const admin = await isAdmin(env, user);
        return json({
          user: { id: user.id, email: user.email, name: user.name, goal: user.goal || 10 },
          admin,
          stats: await stats(env, uid),
          today: await todayInfo(env, uid),
          videos: await recentVideos(env, uid),
        });
      }

      if (p === "/api/goal" && m === "POST") {
        const goal = Math.max(1, Math.min(500, Math.round(+body.goal || 10)));
        await env.DB.prepare("UPDATE users SET goal = ?1 WHERE id = ?2").bind(goal, uid).run();
        return json({ goal, today: await todayInfo(env, uid) });
      }

      if ((p === "/api/logout" || p === "/api/auth/logout") && m === "POST") {
        const tok = String(req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
        if (tok) await env.DB.prepare("DELETE FROM sessions WHERE token = ?1").bind(await sha(tok)).run();
        return json({ ok: true });
      }

      // YouTube captions & video history
      if ((p === "/api/youtube" || p === "/api/yt") && (m === "GET" || m === "POST")) {
        const rawId = m === "GET" ? url.searchParams.get("id") : body.id;
        const id = clean(rawId, 20);
        if (!/^[a-zA-Z0-9_-]{11}$/.test(id)) throw new HttpError("Invalid YouTube video ID.");
        const ck = "yt:" + id;
        const hit = await cacheGet(env, [ck]).catch(() => ({}));
        if (hit[ck]) {
          try {
            return json({ segments: JSON.parse(hit[ck]), cached: true });
          } catch (e) {}
        }
        const segments = await ytCaptions(env, id);
        await cachePut(env, [[ck, JSON.stringify(segments)]]).catch(() => {});
        return json({ segments });
      }

      if (p === "/api/captions" && m === "GET") {
        const vkey = clean(url.searchParams.get("vkey") || url.searchParams.get("key"), 120);
        if (!vkey) throw new HttpError("Missing video key.");
        const row = await env.DB.prepare("SELECT data, upto, total, done FROM caps WHERE user_id = ?1 AND vkey = ?2")
          .bind(uid, vkey)
          .first();
        if (!row) return json({ found: false });
        return json({
          found: true,
          data: row.data,
          segments: JSON.parse(row.data || "[]"),
          upto: row.upto,
          total: row.total,
          done: !!row.done,
        });
      }

      if (p === "/api/captions" && (m === "POST" || m === "PUT")) {
        const vkey = clean(body.vkey || body.key, 120);
        if (!vkey) throw new HttpError("Missing video key.");
        const rawData = typeof body.data === "string" ? body.data : JSON.stringify(Array.isArray(body.segments) ? body.segments : []);
        const upto = +body.upto || 0;
        const total = +body.total || 0;
        const done = body.done ? 1 : 0;
        await env.DB.prepare(
          "INSERT INTO caps(user_id,vkey,data,upto,total,done,updated) VALUES(?1,?2,?3,?4,?5,?6,?7) " +
            "ON CONFLICT(user_id,vkey) DO UPDATE SET data=excluded.data, upto=excluded.upto, total=excluded.total, done=excluded.done, updated=excluded.updated"
        )
          .bind(uid, vkey, rawData, upto, total, done, Date.now())
          .run();
        return json({ ok: true });
      }

      if (p === "/api/videos" && m === "GET") {
        return json({ videos: await recentVideos(env, uid) });
      }

      if (p === "/api/videos" && m === "POST") {
        const vkey = clean(body.vkey || body.key, 120);
        const kind = clean(body.kind, 20) || "file";
        const title = clean(body.title, 200);
        const pos = Math.max(0, +body.pos || 0);
        const dur = Math.max(0, +body.dur || 0);
        const watch = Math.max(0, Math.min(600, Math.round(+body.watch || 0)));
        const now = Date.now();
        if (vkey) {
          await env.DB.prepare(
            "INSERT INTO videos(user_id,vkey,kind,title,pos,dur,created,updated) VALUES(?1,?2,?3,?4,?5,?6,?7,?7) " +
              "ON CONFLICT(user_id,vkey) DO UPDATE SET title=CASE WHEN excluded.title != '' THEN excluded.title ELSE videos.title END, pos=excluded.pos, dur=CASE WHEN excluded.dur > 0 THEN excluded.dur ELSE videos.dur END, updated=excluded.updated"
          )
            .bind(uid, vkey, kind, title, pos, dur, now)
            .run();
        }
        if (watch > 0) {
          await env.DB.prepare(
            "INSERT INTO daily(user_id,day,watch) VALUES(?1,?2,?3) ON CONFLICT(user_id,day) DO UPDATE SET watch = watch + ?3"
          )
            .bind(uid, dayNum(now), watch)
            .run();
        }
        return json({ videos: await recentVideos(env, uid), today: await todayInfo(env, uid), stats: await stats(env, uid) });
      }

      // Translations
      if (p === "/api/translate-quick" && m === "POST") {
        return json(await translateQuick(env, body.word, body.sentence));
      }
      if ((p === "/api/translate-word" || p === "/api/translate") && m === "POST") {
        return json(await translateWordDetails(env, body.word, body.sentence));
      }
      if (p === "/api/translate-words" && m === "POST") {
        return json(await translateWords(env, Array.isArray(body.words) ? body.words : body.sentence));
      }
      if (p === "/api/translate-lines" && m === "POST") {
        const lines = Array.isArray(body.lines) ? body.lines.slice(0, 60) : [];
        return json({ translations: await translateLines(env, lines), lines: await translateLines(env, lines) });
      }

      // Decks & Flashcards
      if (p === "/api/decks" && m === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT d.id, d.name, d.created, " +
            "(SELECT COUNT(*) FROM cards c WHERE c.deck_id = d.id AND c.user_id = ?1) AS total, " +
            "(SELECT COUNT(*) FROM cards c WHERE c.deck_id = d.id AND c.user_id = ?1 AND c.dir = 0) AS words, " +
            "(SELECT COUNT(*) FROM cards c WHERE c.deck_id = d.id AND c.user_id = ?1 AND c.buried = 0 AND (c.state = 0 OR c.due <= ?2)) AS due " +
            "FROM decks d WHERE d.user_id = ?1 ORDER BY d.id ASC"
        )
          .bind(uid, Date.now())
          .all();
        return json({ decks: results || [] });
      }

      if (p === "/api/decks" && m === "POST") {
        const deck = await newDeck(env, uid, body.name);
        return json({ deck });
      }

      if (p.startsWith("/api/decks/") && m === "DELETE") {
        const did = +p.split("/")[3];
        await env.DB.batch([
          env.DB.prepare("DELETE FROM cards WHERE deck_id = ?1 AND user_id = ?2").bind(did, uid),
          env.DB.prepare("DELETE FROM decks WHERE id = ?1 AND user_id = ?2").bind(did, uid),
        ]);
        return json({ ok: true, stats: await stats(env, uid) });
      }

      if (p === "/api/cards" && m === "GET") {
        const did = +(url.searchParams.get("deck") || 0);
        const sql = did
          ? `SELECT ${CARD_COLS} FROM cards WHERE user_id = ?1 AND deck_id = ?2 ORDER BY id DESC`
          : `SELECT ${CARD_COLS} FROM cards WHERE user_id = ?1 ORDER BY id DESC`;
        const q = did ? env.DB.prepare(sql).bind(uid, did) : env.DB.prepare(sql).bind(uid);
        const { results } = await q.all();
        return json({ cards: (results || []).map(outCard) });
      }

      if (p === "/api/cards" && m === "POST") {
        return json(await saveNote(env, uid, body));
      }

      if (p === "/api/cards/bulk" && m === "POST") {
        return json(await saveNotesBulk(env, uid, body));
      }

      if (p.startsWith("/api/cards/") && m === "PUT") {
        const cid = +p.split("/")[3];
        const front = clean(body.front, 200);
        const back = clean(body.back, 300);
        const sentence = clean(body.sentence, 500);
        if (!front || !back) throw new HttpError("Front and back cannot be empty.");
        await env.DB.prepare("UPDATE cards SET front = ?1, back = ?2, sentence = ?3 WHERE id = ?4 AND user_id = ?5")
          .bind(front, back, sentence, cid, uid)
          .run();
        const row = await env.DB.prepare(`SELECT ${CARD_COLS} FROM cards WHERE id = ?1 AND user_id = ?2`).bind(cid, uid).first();
        return json({ card: row ? outCard(row) : null });
      }

      if (p.startsWith("/api/cards/") && m === "DELETE") {
        const cid = +p.split("/")[3];
        const row = await env.DB.prepare("SELECT nid, dir FROM cards WHERE id = ?1 AND user_id = ?2").bind(cid, uid).first();
        if (row) {
          if (row.dir === 0 && row.nid) {
            await env.DB.prepare("DELETE FROM cards WHERE nid = ?1 AND user_id = ?2").bind(row.nid, uid).run();
          } else {
            await env.DB.prepare("DELETE FROM cards WHERE id = ?1 AND user_id = ?2").bind(cid, uid).run();
          }
        }
        return json({ ok: true, stats: await stats(env, uid) });
      }

      if (p.endsWith("/review") && p.startsWith("/api/cards/") && m === "POST") {
        const cid = +p.split("/")[3];
        const grade = +body.grade;
        return json(await answer(env, uid, cid, grade));
      }

      // Practice exercises
      if (p === "/api/practice" && m === "POST") {
        const raw = Array.isArray(body.words) ? body.words.slice(0, PRAC_MAX) : [];
        if (raw.length < PRAC_REQ) throw new HttpError("Need at least " + PRAC_REQ + " words to practice.");
        const sys =
          "Create short English practice questions for an Uzbek learner. Return ONLY valid JSON array of objects: " +
          '[{"w":"target word","type":"cloze|uz2en","prompt":"sentence with ___ or Uzbek phrase","choices":["4 options"],"answer":"exact correct choice","uz":"Uzbek translation of full sentence"}].';
        const txt = await gemini(env, sys, JSON.stringify(raw), 2400, 16000);
        let items = [];
        try {
          const a = txt.indexOf("["), b = txt.lastIndexOf("]");
          if (a >= 0 && b > a) items = JSON.parse(txt.slice(a, b + 1));
        } catch (e) {}
        if (!Array.isArray(items) || !items.length) throw new HttpError("Could not build practice questions. Try again.", 502);
        return json({ items });
      }

      if (p === "/api/practice/done" && m === "POST") {
        const count = Math.max(1, Math.min(50, Math.round(+body.count || 1)));
        await env.DB.prepare(
          "INSERT INTO daily(user_id,day,prac) VALUES(?1,?2,?3) ON CONFLICT(user_id,day) DO UPDATE SET prac = prac + ?3"
        )
          .bind(uid, dayNum(Date.now()), count)
          .run();
        return json({ today: await todayInfo(env, uid) });
      }

      // Dictionary
      if (p === "/api/vocab/index" && m === "GET") {
        return json(await vocabIndex(env, url.searchParams.get("v") || ""));
      }
      if (p.startsWith("/api/vocab/card/") && m === "GET") {
        const vid = +p.split("/")[4];
        return json({ card: await vocabCard(env, vid) });
      }
      if (p === "/api/vocab/ai" && m === "POST") {
        return json(await vocabAi(env, uid, body.q));
      }
      if (p === "/api/vocab/import" && m === "POST") {
        if (!(await isAdmin(env, user))) throw new HttpError("Admin access required.", 403);
        return json(await vocabImport(env, body));
      }

      // Analytics
      if (p === "/api/analysis" && m === "GET") {
        return json(await analysis(env, uid));
      }

      throw new HttpError("Not found", 404);
    } catch (e) {
      const code = e instanceof HttpError ? e.status : e && e.gem === 429 ? 429 : 500;
      const msg = (e && e.message) || "Server error";
      return json({ error: msg }, code);
    }
  },
};
