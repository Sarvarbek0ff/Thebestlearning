/* TheBestLearning – vocabulary (dictionary) */
import { gemini } from "./gemini.js";
import { DAY, HttpError, clean } from "./util.js";
import { setting } from "./settings.js";

/* ---------- vocabulary ----------
   The admin uploads vocab.json (or writes cards with the admin panel). The app downloads a small index once, keeps it on the
   phone and searches it locally (English and Uzbek), so typing is instant. A word that is not in the dictionary is made
   by Gemini on the spot, saved here, and then shared with everybody. */
export const LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"];
export const POS_TAG = { noun: "pos_noun", verb: "pos_verb", "irregular verb": "pos_irr", adjective: "pos_adj", adverb: "pos_advprep", preposition: "pos_advprep", "phrasal verb": "phr_pv", idiom: "phr_idm", collocation: "phr_col", phrase: "phr_phr", "verb phrase": "phr_phr" };
export const POS_OK = new Set(["noun", "verb", "irregular verb", "adjective", "adverb", "preposition", "conjunction", "pronoun", "determiner", "interjection", "phrasal verb", "idiom", "collocation", "phrase", "verb phrase", "contraction", "proverb"]);
// Uzbek text: o‘ g‘ always with the same sign, other apostrophes as ’
export const uzText = (s, n) => clean(s, n).replace(/([oOgG])['’‘ʻʼ`´]/g, "$1‘").replace(/(?<=\w)['’ʻʼ`´](?=\w)/g, "’");
export const enText = (s, n) => clean(String(s ?? "").replace(/[’‘]/g, "'"), n);

export async function isAdmin(env, user) {
  const a = String(env.ADMIN_EMAIL || "").trim().toLowerCase();
  if (a) return String(user.email).toLowerCase() === a;
  const f = await env.DB.prepare("SELECT id FROM users ORDER BY id LIMIT 1").first(); // no ADMIN_EMAIL set: the first account is the admin
  return !!f && f.id === user.id;
}
async function vocabVer(env) {
  const r = await env.DB.prepare("SELECT v FROM meta WHERE k = 'vver'").first();
  return r ? r.v : "0";
}
export async function bumpVocab(env) {
  const v = String(Date.now());
  await env.DB.prepare("INSERT INTO meta(k,v) VALUES('vver',?1) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(v).run();
  return v;
}
// `have` = the version the phone has, `since` = the time to send changes from (a minute earlier, so a change made while the phone was downloading is not lost).
// A phone with nothing asks without both and gets the whole list once; after that it gets only what changed.
export async function vocabIndex(env, have, since) {
  const v = await vocabVer(env);
  if (have && have === v) return { v, same: true };
  const cols = "id,w,pos,lvl,uz,cats,forms,src", row = (r) => [r.id, r.w, r.pos, r.lvl || "", r.uz, r.cats, r.forms || "", r.src === "ai" ? 1 : 0];
  const t = Math.floor(+since || 0);
  if (!t || !have) return { v, items: ((await env.DB.prepare("SELECT " + cols + " FROM vocab ORDER BY wl, pos").all()).results || []).map(row) };
  const [up, del] = await env.DB.batch([
    env.DB.prepare("SELECT " + cols + " FROM vocab WHERE upd >= ?1").bind(t),
    env.DB.prepare("SELECT id FROM vdel WHERE ts >= ?1 AND id NOT IN (SELECT id FROM vocab)").bind(t),
  ]);
  return { v, delta: true, items: (up.results || []).map(row), del: (del.results || []).map((r) => r.id) };
}
export const outVocab = (r) => ({
  id: r.id, w: r.w, pos: r.pos, lvl: r.lvl || "", reg: r.reg || "", ipa: r.ipa || "", uz: r.uz, df: r.df || "", ex: r.ex || "", exu: r.exu || "",
  syn: (() => { try { return JSON.parse(r.syn || "[]"); } catch (e) { return []; } })(), note: r.note || "", forms: r.forms || "", cats: r.cats, ai: r.src === "ai",
});
export async function vocabCard(env, id) {
  const r = await env.DB.prepare("SELECT * FROM vocab WHERE id = ?1").bind(id).first();
  if (!r) throw new HttpError("Word not found", 404);
  return outVocab(r);
}
export const UPSERT_VOCAB = "INSERT INTO vocab(w,wl,pos,lvl,reg,ipa,uz,df,ex,exu,syn,note,forms,cats,src,created,upd) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?16) "
  + "ON CONFLICT(wl,pos) DO UPDATE SET w=excluded.w, lvl=excluded.lvl, reg=excluded.reg, ipa=excluded.ipa, uz=excluded.uz, df=excluded.df, ex=excluded.ex, exu=excluded.exu, syn=excluded.syn, note=excluded.note, forms=excluded.forms, cats=excluded.cats, src=excluded.src, upd=excluded.upd";
export function vocabRow(e, src) {
  const w = enText(e.w, 80), pos = enText(e.pos, 30).toLowerCase(), uz = uzText(e.uz, 200);
  if (!w || !pos || !uz) return null;
  const lvl = LEVELS.includes(String(e.lvl)) ? e.lvl : "";
  const reg = e.reg === "formal" || e.reg === "spoken" ? e.reg : "";
  const syn = (Array.isArray(e.syn) ? e.syn : []).map((s) => enText(s, 40)).filter(Boolean).slice(0, 4);
  const cats = (Array.isArray(e.cats) ? e.cats : []).map((c) => String(c).replace(/[^a-z0-9_]/g, "")).filter(Boolean).slice(0, 12);
  return [w, w.toLowerCase(), pos, lvl, reg, clean(e.ipa, 80), uz, enText(e.df, 300), enText(e.ex, 300), uzText(e.exu, 300), JSON.stringify(syn), uzText(e.note, 300), enText(e.forms, 80), cats.join(" "), src, Date.now()];
}
export async function vocabImport(env, b) {
  const list = (Array.isArray(b.entries) ? b.entries : []).slice(0, 200);
  // An upload only adds new words and updates words that already exist (same word + part of speech). It never deletes.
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
export async function vocabAi(env, uid, q0) {
  const q = clean(q0, 60);
  if (q.length < 2 || !/^[\p{L}][\p{L}'’‘ʻʼ\-. ]*$/u.test(q)) throw new HttpError("Type a word first.");
  const old = await env.DB.prepare("SELECT * FROM vocab WHERE wl = ?1 ORDER BY id LIMIT 1").bind(q.toLowerCase()).first();
  if (old) return { card: outVocab(old), cached: true };
  const day = Math.floor(Date.now() / DAY);
  const used = await env.DB.prepare("SELECT n FROM vai WHERE user_id = ?1 AND day = ?2").bind(uid, day).first(), max = await setting(env, "vai_max");
  if (used && used.n >= max) throw new HttpError(max ? "You used today's " + max + " AI-made words. Try again tomorrow." : "New AI-made words are switched off for now.", 429);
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
  await env.DB.prepare("INSERT INTO vocab(w,wl,pos,lvl,reg,ipa,uz,df,ex,exu,syn,note,forms,cats,src,created,upd) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?16)").bind(...row).run();
  const id = (await env.DB.prepare("SELECT id FROM vocab WHERE wl = ?1 AND pos = ?2").bind(row[1], row[2]).first()).id;
  const v = await bumpVocab(env);
  return { card: await vocabCard(env, id), v, left: max - ((used ? used.n : 0) + 1) };
}
