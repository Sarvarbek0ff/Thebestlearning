/* TheBestLearning – settings the admin can change without touching the code (stored in the meta table) */

// key -> { def: default, min/max for numbers, text: max length for text }
export const SETTINGS = {
  vai_max:     { def: 20,    min: 0, max: 100, about: "AI-made words per person per day" },
  asr_cap:     { def: 280,   min: 20, max: 1000, about: "pieces of video audio the AI may caption per person per day (280 is about 2 hours)" },
  gen_calls:   { def: 80,    min: 0, max: 400, about: "AI batches per day for the dictionary queue (each batch makes up to 20 words)" },
  signup_open: { def: 1,     min: 0, max: 1, about: "1 = new people can sign up, 0 = sign-up closed" },
  announce:    { def: "",    text: 300, about: "the message shown at the top of the site (empty = none)" },
  attr:        { def: "",    text: 400, about: "the credit line shown under the dictionary (for example the word list you used)" },
};
let cache = null, at = 0;

async function load(env) {
  if (cache && Date.now() - at < 15e3) return cache;
  const { results } = await env.DB.prepare("SELECT k,v FROM meta WHERE k LIKE 'set:%'").all();
  const o = {};
  for (const [k, d] of Object.entries(SETTINGS)) o[k] = d.def;
  for (const r of results || []) {
    const k = r.k.slice(4), d = SETTINGS[k];
    if (k === "announce_id") o._aid = r.v;
    else if (d) o[k] = d.text ? String(r.v) : Number(r.v);
  }
  cache = o; at = Date.now();
  return o;
}
export const settings = (env) => load(env);
export const setting = async (env, k) => (await load(env))[k];

// returns the clean value, or null when it is not allowed
export function cleanSetting(k, v) {
  const d = Object.hasOwn(SETTINGS, k) ? SETTINGS[k] : null;
  if (!d) return null;
  if (d.text) return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, d.text);
  if (v === null || v === undefined || v === "" || (typeof v === "object")) return null;
  const n = typeof v === "boolean" ? +v : Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(d.min, Math.min(d.max, Math.round(n)));
}
export async function saveSetting(env, k, v) {
  const val = cleanSetting(k, v);
  if (val === null) throw new Error("Bad value for " + k);
  const stmts = [env.DB.prepare("INSERT INTO meta(k,v) VALUES(?1,?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind("set:" + k, String(val))];
  if (k === "announce") stmts.push(env.DB.prepare("INSERT INTO meta(k,v) VALUES('set:announce_id',?1) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(String(Date.now())));
  await env.DB.batch(stmts);
  cache = null;
  return val;
}
export const forgetSettings = () => { cache = null; };

// what everybody may see (the page asks for it when it opens)
export async function publicInfo(env) {
  const s = await load(env);
  return { announce: s.announce ? { id: s._aid || "1", text: s.announce } : null, attr: s.attr || "", signup: !!s.signup_open };
}
