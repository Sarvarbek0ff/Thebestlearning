/* TheBestLearning – router: every request starts here */
import { analysis } from "./analysis.js";
import { authUser, googleAuth, login, register, resetPassword, sendCode, verifyEmail } from "./auth.js";
import { CARD_COLS, newDeck, outCard, recentVideos, saveNote, saveNotesBulk, stats, todayInfo } from "./cards.js";if (p === "/api/cards" && m === "POST") return json(await saveNote(env, user.id, body));
if (p === "/api/cards/bulk" && m === "POST") return json(await saveNotesBulk(env, user.id, body));
import { cacheGet, cachePut, init } from "./db.js";
import { isAdmin, vocabAi, vocabCard, vocabImport, vocabIndex } from "./dictionary.js";
import { gemini } from "./gemini.js";
import { pwaResponse } from "./pwa.js";
import { PRAC_MAX, PRAC_REQ, answer, dayNum, dayStart } from "./srs.js";
import { translateLines, translateQuick, translateWordDetails, translateWords } from "./translate.js";
import { HttpError, clean, json, sha } from "./util.js";
import { ytCaptions } from "./youtube.js";

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname, m = req.method;
    if (!p.startsWith("/api/")) {
      const pwa = pwaResponse(p);
      if (pwa) return pwa;
      return env.ASSETS.fetch(new Request(new URL("/", url)));
    }
    try {
      await init(env);
      let body = {};
      if (m === "POST" || m === "PUT") { try { body = await req.json(); } catch (e) { body = {}; } }

      if (p === "/api/register" && m === "POST") return json(await register(env, body));
      if (p === "/api/login" && m === "POST") return json(await login(env, body));
      if (p === "/api/auth/google" && m === "POST") return json(await googleAuth(env, body));
      if (p === "/api/verify" && m === "POST") return json(await verifyEmail(env, body));
      if (p === "/api/forgot" && m === "POST") return json(await sendCode(env, body, "reset"));
      if (p === "/api/reset" && m === "POST") return json(await resetPassword(env, body));

      const user = await authUser(req, env);
      if (!user) throw new HttpError("Please sign in again", 401);

      if (p === "/api/logout" && m === "POST") {
        const t = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
        await env.DB.prepare("DELETE FROM sessions WHERE token = ?1").bind(await sha(t)).run();
        return json({ ok: true });
      }
      if (p === "/api/me" && m === "GET") return json({ user, stats: await stats(env, user.id), today: await todayInfo(env, user.id), admin: await isAdmin(env, user) });

      if (p === "/api/videos" && m === "GET") return json({ videos: await recentVideos(env, user.id) });
      if (p === "/api/videos" && m === "POST") {
        const key = clean(body.key, 200);
        if (!key) throw new HttpError("Missing video key.");
        const now = Date.now();
        await env.DB.prepare("INSERT INTO videos(user_id,vkey,kind,title,created,updated) VALUES(?1,?2,?3,?4,?5,?5) ON CONFLICT(user_id,vkey) DO UPDATE SET updated = excluded.updated, title = COALESCE(excluded.title, videos.title)")
          .bind(user.id, key, body.kind === "yt" ? "yt" : "file", clean(body.title, 120) || null, now).run();
        return json({ stats: await stats(env, user.id), videos: await recentVideos(env, user.id) });
      }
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
          const mainId = w.dir === 0 ? w.id : w.nid;
          const until = dayStart(dayNum(now) + 1);
          await env.DB.batch([
            env.DB.prepare("UPDATE cards SET state=?1, step=?2, reps=?3, ease=?4, ivl=?5, lapses=?6, due=?7, lastat=?8, reviewed=reviewed+1 WHERE id=?9 AND user_id=?10")
              .bind(n.state, n.step, n.reps, n.ease, n.ivl, n.lapses, n.due, now, id, user.id),
            env.DB.prepare("UPDATE cards SET buried = ?1 WHERE user_id = ?2 AND id != ?3 AND (id = ?4 OR nid = ?4)").bind(until, user.id, id, mainId),
            env.DB.prepare("INSERT INTO revlog(user_id,card_id,ts,grade,state,ivl) VALUES(?1,?2,?3,?4,?5,?6)").bind(user.id, id, now, g, w.state, n.ivl),
            env.DB.prepare("INSERT INTO daily(user_id,day,ans,newc,revc) VALUES(?1,?2,1,?3,?4) ON CONFLICT(user_id,day) DO UPDATE SET ans = ans + 1, newc = newc + ?3, revc = revc + ?4")
              .bind(user.id, dayNum(now), w.state === 0 ? 1 : 0, w.state === 2 ? 1 : 0),
          ]);
          const row = await env.DB.prepare("SELECT " + CARD_COLS + " FROM cards WHERE id = ?1 AND user_id = ?2").bind(id, user.id).first();
          return json({ card: outCard(row), today: await todayInfo(env, user.id) });
        }
      }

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
