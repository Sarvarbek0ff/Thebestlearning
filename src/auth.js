/* TheBestLearning – accounts, sessions, e-mail codes, password reset, Google sign-in */
import { DAY, HttpError, clean, enc, hex, rand, same, sha } from "./util.js";
import { limit } from "./limits.js";
import { mailOn, sendCode } from "./mail.js";
import { setting } from "./settings.js";

async function hashPw(pw, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 }, key, 256);
  return hex(bits);
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ipOf = (req) => (req.headers.get("CF-Connecting-IP") || "0").slice(0, 45);
const CODE_LIFE = 10 * 60000, CODE_TRIES = 5, RESEND_WAIT = 45000;

/* ---------- sessions ---------- */
async function newSession(env, uid) {
  const token = rand();
  await env.DB.prepare("INSERT INTO sessions(token,user_id,expires) VALUES(?1,?2,?3)").bind(await sha(token), uid, Date.now() + 30 * DAY).run();
  return token;
}
export async function authUser(req, env) {
  const t = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!t) return null;
  const now = Date.now();
  const u = await env.DB.prepare("SELECT u.id, u.name, u.email, u.verified, u.last_seen FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?1 AND s.expires > ?2 AND u.blocked = 0").bind(await sha(t), now).first();
  if (u && now - (u.last_seen || 0) > 60000) {
    await env.DB.prepare("UPDATE users SET last_seen = ?1 WHERE id = ?2").bind(now, u.id).run().catch(() => {});
  }
  return u;
}
const dropSessions = (env, uid) => env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(uid).run();
const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email });

// what the page needs to know before anybody signs in
export const authConfig = (env) => ({ codes: mailOn(env), google: env.GOOGLE_CLIENT_ID || "" });

/* ---------- 6-digit codes ---------- */
const codeHash = (email, purpose, code) => sha(purpose + ":" + email + ":" + code);
async function issueCode(env, email, purpose, data) {
  const old = await env.DB.prepare("SELECT created FROM authcodes WHERE email = ?1 AND purpose = ?2").bind(email, purpose).first();
  if (old && Date.now() - old.created < RESEND_WAIT) throw new HttpError("Wait a few seconds before asking for another code.", 429);
  await limit(env, "mail:" + email, 8, 3600, "Too many codes were sent to this email. Try again in an hour.");
  const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000)), now = Date.now();
  await env.DB.prepare("INSERT INTO authcodes(email,purpose,code,data,expires,tries,created) VALUES(?1,?2,?3,?4,?5,0,?6) ON CONFLICT(email,purpose) DO UPDATE SET code = excluded.code, data = excluded.data, expires = excluded.expires, tries = 0, created = excluded.created")
    .bind(email, purpose, await codeHash(email, purpose, code), data ? JSON.stringify(data) : null, now + CODE_LIFE, now).run();
  try { await sendCode(env, email, code, purpose); }
  catch (e) { await env.DB.prepare("DELETE FROM authcodes WHERE email = ?1 AND purpose = ?2").bind(email, purpose).run(); throw e; }
}
async function takeCode(env, email, purpose, code) { // checks the code once; returns what was stored with it
  const row = await env.DB.prepare("SELECT code,data,expires,tries FROM authcodes WHERE email = ?1 AND purpose = ?2").bind(email, purpose).first();
  if (!row || row.expires < Date.now()) throw new HttpError("This code has expired. Ask for a new one.");
  if (row.tries >= CODE_TRIES) { await env.DB.prepare("DELETE FROM authcodes WHERE email = ?1 AND purpose = ?2").bind(email, purpose).run(); throw new HttpError("Too many wrong codes. Ask for a new one.", 429); }
  if (!/^\d{6}$/.test(String(code || "")) || !same(await codeHash(email, purpose, String(code)), row.code)) {
    await env.DB.prepare("UPDATE authcodes SET tries = tries + 1 WHERE email = ?1 AND purpose = ?2").bind(email, purpose).run();
    throw new HttpError("That code is not right.");
  }
  await env.DB.prepare("DELETE FROM authcodes WHERE email = ?1 AND purpose = ?2").bind(email, purpose).run();
  return row.data ? JSON.parse(row.data) : {};
}
const mailEmail = (b) => { const e = clean(b.email, 120).toLowerCase(); if (!EMAIL.test(e)) throw new HttpError("That email does not look right."); return e; };

/* ---------- sign up ---------- */
export async function register(env, req, b) {
  const name = clean(b.name, 60), email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
  if (!name) throw new HttpError("Please enter your name.");
  if (!EMAIL.test(email)) throw new HttpError("That email does not look right.");
  if (pw.length < 6) throw new HttpError("Password must be at least 6 characters.");
  if (pw.length > 200) throw new HttpError("Password is too long.");
  await limit(env, "reg:" + ipOf(req), 12, 3600, "Too many sign-ups from this network. Try again later.");
  await signupOpen(env);
  const exists = await env.DB.prepare("SELECT id, verified FROM users WHERE email = ?1").bind(email).first();
  const taken = new HttpError("This email already has an account. Try logging in.", 409);
  const salt = rand().slice(0, 32), hash = await hashPw(pw, salt);
  if (mailOn(env)) {
    // the account is made only after the code from the e-mail is entered. An account of an address that was never confirmed
    // (made before codes existed) is taken over by the person who proves they own the address.
    if (exists && exists.verified) throw taken;
    await issueCode(env, email, "signup", { name, salt, hash });
    return { pending: true, email };
  }
  if (exists) throw taken; // codes are not set up: the old way, the account opens at once
  return await createUser(env, { email, name, salt, hash, verified: 0 });
}
const signupOpen = async (env) => { if (!(await setting(env, "signup_open"))) throw new HttpError("New sign-ups are closed for now. Please try again later.", 403); };
async function createUser(env, u) {
  await signupOpen(env);
  let id;
  try {
    const r = await env.DB.prepare("INSERT INTO users(email,name,salt,hash,created,verified) VALUES(?1,?2,?3,?4,?5,?6) RETURNING id").bind(u.email, u.name, u.salt, u.hash, Date.now(), u.verified ? 1 : 0).first();
    id = r.id;
  } catch (e) {
    if (/unique/i.test(String(e.message))) throw new HttpError("This email already has an account. Try logging in.", 409);
    throw e;
  }
  return { token: await newSession(env, id), user: { id, name: u.name, email: u.email } };
}
export async function verifySignup(env, req, b) {
  const email = mailEmail(b);
  await limit(env, "code:" + ipOf(req), 60, 3600, "Too many tries. Try again later.");
  const d = await takeCode(env, email, "signup", b.code);
  const ex = await env.DB.prepare("SELECT id, verified FROM users WHERE email = ?1").bind(email).first();
  if (ex && ex.verified) throw new HttpError("This email already has an account. Try logging in.", 409);
  if (ex) { // an old account of this address: it now belongs to the person who has the inbox; the old password and sessions stop working
    await env.DB.prepare("UPDATE users SET name = ?1, salt = ?2, hash = ?3, verified = 1 WHERE id = ?4").bind(d.name, d.salt, d.hash, ex.id).run();
    await dropSessions(env, ex.id);
    return { token: await newSession(env, ex.id), user: { id: ex.id, name: d.name, email } };
  }
  return await createUser(env, { email, name: d.name, salt: d.salt, hash: d.hash, verified: 1 });
}

/* ---------- log in ---------- */
export async function login(env, req, b) {
  const email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
  if (!EMAIL.test(email) || !pw) throw new HttpError("Enter your email and password.");
  await limit(env, "login:" + ipOf(req), 40, 600, "Too many log-in attempts. Wait ten minutes.");
  await limit(env, "loginE:" + email, 10, 600, "Too many log-in attempts for this account. Wait ten minutes, or use “Forgot password”.");
  const u = await env.DB.prepare("SELECT id,name,email,salt,hash,blocked FROM users WHERE email = ?1").bind(email).first();
  const bad = new HttpError("Wrong email or password.", 401);
  if (!u) { await hashPw(pw, "x".repeat(32)); throw bad; } // same timing for unknown emails
  if (!same(await hashPw(pw, u.salt), u.hash)) throw bad;
  if (u.blocked) throw new HttpError("This account is blocked.", 403);
  await env.DB.prepare("DELETE FROM sessions WHERE expires < ?1").bind(Date.now()).run();
  return { token: await newSession(env, u.id), user: publicUser(u) };
}

/* ---------- forgot password ---------- */
export async function forgot(env, req, b) {
  if (!mailOn(env)) throw new HttpError("Password reset by email is not set up yet. Please contact the site owner.", 503);
  const email = mailEmail(b);
  await limit(env, "forgot:" + ipOf(req), 12, 3600, "Too many requests. Try again later.");
  const u = await env.DB.prepare("SELECT id FROM users WHERE email = ?1 AND blocked = 0").bind(email).first();
  if (u) await issueCode(env, email, "reset", null); // the answer is the same for unknown emails, so nobody can find out who has an account
  else await limit(env, "mail:" + email, 8, 3600, "Too many codes were sent to this email. Try again in an hour.");
  return { ok: true };
}
export async function resetPassword(env, req, b) {
  const email = mailEmail(b), pw = String(b.password || "");
  if (pw.length < 6) throw new HttpError("Password must be at least 6 characters.");
  if (pw.length > 200) throw new HttpError("Password is too long.");
  await limit(env, "code:" + ipOf(req), 60, 3600, "Too many tries. Try again later.");
  await takeCode(env, email, "reset", b.code);
  const u = await env.DB.prepare("SELECT id,name,email FROM users WHERE email = ?1 AND blocked = 0").bind(email).first();
  if (!u) throw new HttpError("This code has expired. Ask for a new one.");
  const salt = rand().slice(0, 32);
  await env.DB.prepare("UPDATE users SET salt = ?1, hash = ?2, verified = 1 WHERE id = ?3").bind(salt, await hashPw(pw, salt), u.id).run();
  await dropSessions(env, u.id); // every old session is closed
  return { token: await newSession(env, u.id), user: publicUser(u) };
}

/* ---------- confirming the e-mail of an account made before codes existed ---------- */
export async function verifySend(env, user) {
  if (!mailOn(env)) throw new HttpError("Email codes are not set up.", 503);
  await issueCode(env, user.email, "verify", null);
  return { ok: true, email: user.email };
}
export async function verifyCheck(env, req, user, b) {
  await limit(env, "code:" + ipOf(req), 60, 3600, "Too many tries. Try again later.");
  await takeCode(env, user.email, "verify", b.code);
  await env.DB.prepare("UPDATE users SET verified = 1 WHERE id = ?1").bind(user.id).run();
  return { ok: true };
}

/* ---------- Google sign-in (the page gets an ID token from Google; it is checked here) ---------- */
let KEYS = null, KEYS_AT = 0;
async function googleKeys(force) {
  if (!force && KEYS && Date.now() - KEYS_AT < 3600e3) return KEYS;
  let r; try { r = await fetch("https://www.googleapis.com/oauth2/v3/certs"); } catch (e) { r = null; }
  if (!r || !r.ok) { if (KEYS) return KEYS; throw new HttpError("Google could not be reached. Try again in a minute.", 502); }
  KEYS = (await r.json()).keys || []; KEYS_AT = Date.now();
  return KEYS;
}
const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
export async function googleToken(env, credential) {
  const bad = new HttpError("Google sign-in did not work. Try again.");
  const parts = String(credential || "").split(".");
  if (parts.length !== 3 || !env.GOOGLE_CLIENT_ID) throw bad;
  let head, pay;
  try { const d = new TextDecoder(); head = JSON.parse(d.decode(b64(parts[0]))); pay = JSON.parse(d.decode(b64(parts[1]))); } catch (e) { throw bad; }
  if (head.alg !== "RS256") throw bad;
  let key = (await googleKeys()).find((k) => k.kid === head.kid);
  if (!key) key = (await googleKeys(true)).find((k) => k.kid === head.kid); // Google changes its keys now and then
  if (!key) throw bad;
  const ck = await crypto.subtle.importKey("jwk", key, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", ck, b64(parts[2]), enc.encode(parts[0] + "." + parts[1])))) throw bad;
  if (!["accounts.google.com", "https://accounts.google.com"].includes(pay.iss) || pay.aud !== env.GOOGLE_CLIENT_ID || !(pay.exp * 1000 > Date.now())) throw bad;
  if (!(pay.email_verified === true || pay.email_verified === "true") || !EMAIL.test(String(pay.email || ""))) throw new HttpError("Your Google email is not confirmed.");
  return { email: String(pay.email).toLowerCase(), name: clean(pay.name || String(pay.email).split("@")[0], 60) };
}
export async function googleLogin(env, req, b) {
  await limit(env, "google:" + ipOf(req), 40, 600, "Too many attempts. Wait ten minutes.");
  const g = await googleToken(env, b.credential);
  const u = await env.DB.prepare("SELECT id,name,email,verified,blocked FROM users WHERE email = ?1").bind(g.email).first();
  if (!u) { const salt = rand().slice(0, 32); return await createUser(env, { email: g.email, name: g.name, salt, hash: rand(), verified: 1 }); } // no password: "Forgot password" can add one
  if (u.blocked) throw new HttpError("This account is blocked.", 403);
  if (!u.verified) { // the address was never confirmed, and now its owner has proven it: the old password and sessions stop working
    await env.DB.prepare("UPDATE users SET verified = 1, hash = ?1 WHERE id = ?2").bind(rand(), u.id).run();
    await dropSessions(env, u.id);
  }
  return { token: await newSession(env, u.id), user: publicUser(u) };
}
