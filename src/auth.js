/* TheBestLearning – accounts and sessions */
import { DAY, HttpError, clean, enc, hex, rand, same, sha } from "./util.js";

async function hashPw(pw, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 }, key, 256);
  return hex(bits);
}

/* ---------- accounts & sessions ---------- */
async function newSession(env, uid) {
  const token = rand();
  await env.DB.prepare("INSERT INTO sessions(token,user_id,expires) VALUES(?1,?2,?3)").bind(await sha(token), uid, Date.now() + 30 * DAY).run();
  return token;
}
export async function authUser(req, env) {
  const t = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!t) return null;
  return await env.DB.prepare("SELECT u.id, u.name, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?1 AND s.expires > ?2").bind(await sha(t), Date.now()).first();
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function register(env, b) {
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
export async function login(env, b) {
  const email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
  if (!EMAIL.test(email) || !pw) throw new HttpError("Enter your email and password.");
  const u = await env.DB.prepare("SELECT id,name,email,salt,hash FROM users WHERE email = ?1").bind(email).first();
  const bad = new HttpError("Wrong email or password.", 401);
  if (!u) { await hashPw(pw, "x".repeat(32)); throw bad; } // same timing for unknown emails
  if (!same(await hashPw(pw, u.salt), u.hash)) throw bad;
  await env.DB.prepare("DELETE FROM sessions WHERE expires < ?1").bind(Date.now()).run();
  return { token: await newSession(env, u.id), user: { id: u.id, name: u.name, email: u.email } };
}
