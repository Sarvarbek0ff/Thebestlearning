/* TheBestLearning – router: every request starts here */
import { analysis } from "./analytics.js";
import { adminApi } from "./admin.js";
import { publicInfo, setting } from "./settings.js";
import { authConfig, authUser, forgot, googleLogin, login, register, resetPassword, verifyCheck, verifySend, verifySignup } from "./auth.js";
import { CARD_COLS, DECK_COLS, bulkAdd, deckLimits, newDeck, outCard, recentVideos, saveNote, stats, todayInfo } from "./cards.js";
import { cacheGet, cachePut, init } from "./db.js";
import { isAdmin, vocabAi, vocabCard, vocabImport, vocabIndex } from "./dictionary.js";
import { gemini } from "./gemini.js";
import { pwaResponse } from "./pwa.js";
import { PRAC_MAX, PRAC_REQ, dayNum } from "./srs.js";
import { syncReviews } from "./sync.js";
import { translateLines, translateQuick, translateWordDetails, translateWords } from "./translate.js";
import { HttpError, clean, json, sha } from "./util.js";
import { ytAiCaptions, ytCaptions } from "./youtube.js";
import { burst, limit } from "./limits.js";
import { mailOn } from "./mail.js";

// the answers of the exercises, per type (for the analysis)
const PRAC_TYPES = ["fill", "match", "dict", "say"];
async function logPractice(env, uid, log) {
  const rows = (Array.isArray(log) ? log : []).slice(0, 4).filter((x) => x && PRAC_TYPES.includes(x.type) && +x.tot > 0);
  if (!rows.length) return;
  const now = Date.now(), cap = (v) => Math.min(100, Math.max(0, Math.round(+v || 0)));
  await env.DB.batch(rows.map((x) => env.DB.prepare("INSERT INTO pracl(user_id,ts,type,ok,tot) VALUES(?1,?2,?3,?4,?5)").bind(uid, now, x.type, Math.min(cap(x.ok), cap(x.tot)), cap(x.tot))));
}

/* ---------- router ---------- */
export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname, m = req.method;
    if (!p.startsWith("/api/")) {
      const pwa = pwaResponse(p);
      if (pwa) return pwa;
      if (p === "/admin" || p === "/admin/") return env.ASSETS.fetch(new Request(new URL("/admin.html", url))); // (Cloudflare serves /admin by itself; this is for other servers)
      // Cloudflare serves the files in public/ by itself. Any other address that reaches the Worker shows the main page.
      return env.ASSETS.fetch(new Request(new URL("/", url)));
    }
    try {
      await init(env);
      let body = {};
      if (m === "POST" || m === "PUT") { try { body = await req.json(); } catch (e) { body = {}; } }

      if (p === "/api/config" && m === "GET") return json({ ...authConfig(env), ...(await publicInfo(env)) });
      if (p === "/api/register" && m === "POST") return json(await register(env, req, body));
      if (p === "/api/verify-signup" && m === "POST") return json(await verifySignup(env, req, body));
      if (p === "/api/login" && m === "POST") return json(await login(env, req, body));
      if (p === "/api/forgot" && m === "POST") return json(await forgot(env, req, body));
      if (p === "/api/reset" && m === "POST") return json(await resetPassword(env, req, body));
      if (p === "/api/google" && m === "POST") return json(await googleLogin(env, req, body));

      const user = await authUser(req, env);
      if (!user) throw new HttpError("Please sign in again", 401);

      // an account whose email was never confirmed (made before codes existed) confirms it first, once codes are set up
      const unconfirmed = mailOn(env) && !user.verified;
      if (p === "/api/verify/send" && m === "POST") return json(await verifySend(env, user));
      if (p === "/api/verify" && m === "POST") return json(await verifyCheck(env, req, user, body));
      if (unconfirmed && p !== "/api/me" && p !== "/api/logout") throw new HttpError("Please confirm your email address first.", 403, "verify");

      if (p === "/api/logout" && m === "POST") {
        const t = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
        await env.DB.prepare("DELETE FROM sessions WHERE token = ?1").bind(await sha(t)).run();
        return json({ ok: true });
      }
      if (p === "/api/me" && m === "GET" && unconfirmed) return json({ verify: true, user: { id: user.id, name: user.name, email: user.email } });
      if (p === "/api/me" && m === "GET") return json({ user: { id: user.id, name: user.name, email: user.email }, stats: await stats(env, user.id), today: await todayInfo(env, user.id), admin: await isAdmin(env, user) });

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
      if (p === "/api/analysis" && m === "GET") {
        burst("ana:" + user.id, 30, 60);
        return json(await analysis(env, user.id, url.searchParams.get("range")));
      }
      if (p === "/api/practice" && m === "POST") {
        const n = Math.min(PRAC_REQ, Math.max(0, Math.round(+body.correct || 0))), day = dayNum(Date.now());
        await logPractice(env, user.id, body.log);
        const cur = await env.DB.prepare("SELECT prac FROM daily WHERE user_id = ?1 AND day = ?2").bind(user.id, day).first();
        const add = Math.max(0, Math.min(n, PRAC_MAX - (cur ? cur.prac : 0)));
        if (add) await env.DB.prepare("INSERT INTO daily(user_id,day,prac) VALUES(?1,?2,?3) ON CONFLICT(user_id,day) DO UPDATE SET prac = prac + excluded.prac").bind(user.id, day, add).run();
        return json({ added: add, today: await todayInfo(env, user.id) });
      }
      if (p === "/api/pronounce-tip" && m === "POST") {
        burst("tip:" + user.id, 20, 60);
        const word = clean(body.word, 60), heard = clean(body.heard, 120);
        if (!word) throw new HttpError("Missing word.");
        const sys = "You are an English pronunciation coach for Uzbek speakers. Reply in Uzbek (Latin script, use o‘ and g‘). Maximum 2 short sentences. No markdown, no lists.";
        const text = await gemini(env, sys, "Target English word: " + word + "\nWhat speech recognition heard: " + (heard || "(nothing clear)") + "\nGive one concrete tip about the sound that Uzbek speakers most often get wrong in this word.", 300, 9000);
        return json({ tip: text.trim().slice(0, 400) });
      }

      /* decks */
      if (p === "/api/decks" && m === "GET") {
        const { results } = await env.DB.prepare("SELECT " + DECK_COLS + " FROM decks WHERE user_id = ?1 ORDER BY name COLLATE NOCASE").bind(user.id).all();
        return json({ decks: results });
      }
      if (p === "/api/decks" && m === "POST") return json({ deck: await newDeck(env, user.id, body.name) });
      const dm = p.match(/^\/api\/decks\/(\d+)$/);
      if (dm && m === "PUT") return json({ deck: await deckLimits(env, user.id, +dm[1], body) });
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

      const cm = p.match(/^\/api\/cards\/(\d+)$/);
      if (cm) {
        const id = +cm[1];
        if (m === "PUT") {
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
        if (m === "DELETE") {
          const c = await env.DB.prepare("SELECT id,dir FROM cards WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          if (c && c.dir === 0) await env.DB.prepare("DELETE FROM cards WHERE user_id = ?1 AND (id = ?2 OR nid = ?2)").bind(user.id, c.id).run();
          else if (c) await env.DB.prepare("DELETE FROM cards WHERE id = ?1 AND user_id = ?2").bind(c.id, user.id).run();
          return json({ stats: await stats(env, user.id) });
        }
      }
      // review answers (and undo, bury, suspend), one by one or many at once after working offline
      if (p === "/api/sync" && m === "POST") return json(await syncReviews(env, user.id, body.ops));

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
        burst("asr:" + user.id, 120, 60, "The pieces of audio come too fast. Wait a moment.");
        await limit(env, "asr:" + user.id, await setting(env, "asr_cap"), 86400, "You reached your own limit for today (about 2 hours of audio per person, so the free AI is enough for everybody). It resets at 05:00 Tashkent time.");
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
        burst("yt:" + user.id, 20, 60);
        if (!/^[A-Za-z0-9_-]{11}$/.test(body.id || "")) throw new HttpError("Bad video id");
        const key = "yt:" + body.id;
        const hit = (await cacheGet(env, [key]).catch(() => ({})))[key];
        if (hit) { try { return json({ segments: JSON.parse(hit), cached: true }); } catch (e) {} }
        let segments;
        try { segments = await ytCaptions(body.id); }
        catch (e) { throw new HttpError(String((e && e.message) || e).slice(0, 380), 422); }
        const str = JSON.stringify(segments);
        if (str.length < 1.5e6) await cachePut(env, [[key, str]]).catch(() => {});
        return json({ segments });
      }

      /* second way for YouTube: the AI listens to the video; long videos may need several requests ("from") */
      if (p === "/api/yt-ai" && m === "POST") {
        if (!/^[A-Za-z0-9_-]{11}$/.test(body.id || "")) throw new HttpError("Bad video id");
        const from = Math.max(0, Math.min(36000, Math.floor(+body.from || 0))), dur = Math.max(0, +body.dur || 0);
        await limit(env, "ytai:" + user.id, 16, 86400, "You have used today's AI captions for YouTube. Try again tomorrow, or paste the transcript.");
        const out = await ytAiCaptions(env, body.id, from);
        const end = out.segments.length ? out.segments[out.segments.length - 1].end : from;
        // a complete result is saved for everyone, so the same video never uses the AI twice
        if (!from && !out.cut && dur > 30 && end >= dur - Math.max(90, dur * 0.1)) {
          const str = JSON.stringify(out.segments);
          if (str.length < 1.5e6) await cachePut(env, [["yt:" + body.id, str]]).catch(() => {});
        }
        return json(out);
      }

      if (p === "/api/translate" && m === "POST") {
        burst("tr:" + user.id, 90, 60);
        const word = String(body.word || "").slice(0, 60);
        const sentence = String(body.sentence || "").slice(0, 600);
        if (body.details) {
          const details = await translateWordDetails(env, word, sentence);
          return json({ meaning: details.translation, details });
        }
        return json({ meaning: await translateQuick(env, word, sentence) });
      }

      if (p === "/api/translate-words" && m === "POST") {
        burst("trw:" + user.id, 60, 60);
        return json({ words: await translateWords(env, clean(body.sentence, 400)) });
      }

      if (p === "/api/translate-lines" && m === "POST") {
        burst("trl:" + user.id, 30, 60);
        const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 30).map((l) => clean(l, 500)).filter(Boolean);
        return json({ lines: lines.length ? await translateLines(env, lines) : [] });
      }

      /* vocabulary */
      if (p === "/api/vocab/index" && m === "GET") return json(await vocabIndex(env, url.searchParams.get("v"), url.searchParams.get("since")));
      if (p.startsWith("/api/admin/")) return json(await adminApi(env, user, p, m, body, url));
      if (p === "/api/vocab/ai" && m === "POST") return json(await vocabAi(env, user.id, body.q));
      if (p === "/api/vocab/add" && m === "POST") {
        await limit(env, "vadd:" + user.id, 40, 86400, "You added many words today already. Try again tomorrow.");
        return json(await bulkAdd(env, user.id, body));
      }
      if (p === "/api/vocab/import" && m === "POST") {
        if (!(await isAdmin(env, user))) throw new HttpError("Only the admin can upload words.", 403);
        return json(await vocabImport(env, body));
      }
      const vm = p.match(/^\/api\/vocab\/(\d+)$/);
      if (vm && m === "GET") return json({ card: await vocabCard(env, +vm[1]) });

      throw new HttpError("Not found", 404);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e && e.gem === 429 ? 429 : 500;
      return json({ error: String((e && e.message) || e).slice(0, 400), code: (e && e.code) || undefined }, status);
    }
  },
};
