/* TheBestLearning – accounts, sessions, email codes (Resend) & Google Sign-In */
import { DAY, HttpError, clean, enc, hex, rand, same, sha } from "./util.js";

async function hashPw(pw, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 }, key, 256);
  return hex(bits);
}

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
const pin = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");

async function mail(env, to, subject, text) {
  const key = String(env.RESEND_API_KEY || "").trim();
  const from = String(env.EMAIL_FROM || "").trim();
  if (!key || !from) throw new HttpError("Email is not set up yet. Add RESEND_API_KEY and EMAIL_FROM in Cloudflare.", 500);
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject, text }),
  });
  if (!r.ok) {
    let msg = "Email could not be sent.";
    try { const j = await r.json(); if (j && j.message) msg = j.message; } catch (e) {}
    throw new HttpError(msg, 502);
  }
}

async function issueCode(env, email, purpose) {
  const now = Date.now();
  const prev = await env.DB.prepare("SELECT created FROM email_codes WHERE email = ?1 AND purpose = ?2").bind(email, purpose).first();
  if (prev && now - prev.created < 60000) throw new HttpError("Wait a minute before asking for another code.");
  const code = pin(), salt = rand().slice(0, 16);
  await env.DB.prepare("INSERT INTO email_codes(email,purpose,salt,hash,expires,tries,created) VALUES(?1,?2,?3,?4,?5,0,?6) ON CONFLICT(email,purpose) DO UPDATE SET salt=excluded.salt, hash=excluded.hash, expires=excluded.expires, tries=0, created=excluded.created")
    .bind(email, purpose, salt, await sha(salt + ":" + code), now + 15 * 60000, now).run();
  const subject = purpose === "reset" ? "Reset your TheBestLearning password" : "Your TheBestLearning code";
  await mail(env, email, subject, "Your code is " + code + "\n\nIt expires in 15 minutes. If you did not ask for it, ignore this email.");
}

async function takeCode(env, email, purpose, code) {
  const row = await env.DB.prepare("SELECT salt,hash,expires,tries FROM email_codes WHERE email = ?1 AND purpose = ?2").bind(email, purpose).first();
  if (!row || row.expires < Date.now() || row.tries >= 5) throw new HttpError("That code is expired. Ask for a new one.");
  if (!same(await sha(row.salt + ":" + String(code || "").trim()), row.hash)) {
    await env.DB.prepare("UPDATE email_codes SET tries = tries + 1 WHERE email = ?1 AND purpose = ?2").bind(email, purpose).run();
    throw new HttpError("Wrong code.");
  }
  await env.DB.prepare("DELETE FROM email_codes WHERE email = ?1 AND purpose = ?2").bind(email, purpose).run();
}

export async function register(env, b) {
  const name = clean(b.name, 60), email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
  if (!name) throw new HttpError("Please enter your name.");
  if (!EMAIL.test(email)) throw new HttpError("That email does not look right.");
  if (pw.length < 6) throw new HttpError("Password must be at least 6 characters.");
  if (pw.length > 200) throw new HttpError("Password is too long.");
  const exists = await env.DB.prepare("SELECT id, verified FROM users WHERE email = ?1").bind(email).first();
  if (exists && exists.verified !== 0) throw new HttpError("This email already has an account. Try logging in.", 409);
  const salt = rand().slice(0, 32), hash = await hashPw(pw, salt);
  if (exists) {
    await env.DB.prepare("UPDATE users SET name=?1, salt=?2, hash=?3 WHERE id=?4").bind(name, salt, hash, exists.id).run();
  } else {
    try {
      await env.DB.prepare("INSERT INTO users(email,name,salt,hash,created,verified) VALUES(?1,?2,?3,?4,?5,0)").bind(email, name, salt, hash, Date.now()).run();
    } catch (e) {
      if (/unique/i.test(String(e.message))) throw new HttpError("This email already has an account. Try logging in.", 409);
      throw e;
    }
  }
  await issueCode(env, email, "verify");
  return { needVerify: true, email };
}

export async function verifyEmail(env, b) {
  const email = clean(b.email, 120).toLowerCase();
  if (!EMAIL.test(email)) throw new HttpError("That email does not look right.");
  await takeCode(env, email, "verify", b.code);
  const u = await env.DB.prepare("SELECT id,name,email FROM users WHERE email = ?1").bind(email).first();
  if (!u) throw new HttpError("Account not found.", 404);
  await env.DB.prepare("UPDATE users SET verified = 1 WHERE id = ?1").bind(u.id).run();
  return { token: await newSession(env, u.id), user: { id: u.id, name: u.name, email: u.email } };
}

export async function login(env, b) {
  const email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
  if (!EMAIL.test(email) || !pw) throw new HttpError("Enter your email and password.");
  const u = await env.DB.prepare("SELECT id,name,email,salt,hash,verified FROM users WHERE email = ?1").bind(email).first();
  const bad = new HttpError("Wrong email or password.", 401);
  if (!u || !u.salt || !u.hash) { await hashPw(pw, "x".repeat(32)); throw bad; }
  if (!same(await hashPw(pw, u.salt), u.hash)) throw bad;
  if (u.verified === 0) {
    await issueCode(env, email, "verify").catch(() => {});
    throw new HttpError("Enter the code we sent to your email.", 403);
  }
  await env.DB.prepare("DELETE FROM sessions WHERE expires < ?1").bind(Date.now()).run();
  return { token: await newSession(env, u.id), user: { id: u.id, name: u.name, email: u.email } };
}

export async function googleAuth(env, b) {
  const clientId = String(env.GOOGLE_CLIENT_ID || "").trim();
  if (!clientId) throw new HttpError("Google Sign-In is not configured.", 500);
  const credential = String(b.credential || "").trim();
  if (!credential) throw new HttpError("Missing Google token.", 400);

  const r = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(credential));
  if (!r.ok) throw new HttpError("Google verification failed. Try again.", 401);
  const data = await r.json();

  const validIss = data.iss === "https://accounts.google.com" || data.iss === "accounts.google.com";
  const verified = data.email_verified === true || data.email_verified === "true";
  const email = clean(data.email, 120).toLowerCase();
  if (data.aud !== clientId || !validIss || !verified || !EMAIL.test(email)) {
    throw new HttpError("Invalid Google account token.", 401);
  }

  const name = clean(data.name || email.split("@")[0], 60) || "Learner";
  let u = await env.DB.prepare("SELECT id,name,email,verified FROM users WHERE email = ?1").bind(email).first();
  if (u) {
    if (u.verified === 0 || !u.name) {
      const nextName = u.name || name;
      await env.DB.prepare("UPDATE users SET verified = 1, name = ?1 WHERE id = ?2").bind(nextName, u.id).run();
      u.name = nextName;
    }
  } else {
    u = await env.DB.prepare("INSERT INTO users(email,name,salt,hash,created,verified) VALUES(?1,?2,'','',?3,1) RETURNING id,name,email")
      .bind(email, name, Date.now()).first();
  }

  await env.DB.prepare("DELETE FROM sessions WHERE expires < ?1").bind(Date.now()).run();
  return { token: await newSession(env, u.id), user: { id: u.id, name: u.name, email: u.email } };
}

export async function sendCode(env, b, purpose) {
  const email = clean(b.email, 120).toLowerCase();
  if (!EMAIL.test(email)) throw new HttpError("That email does not look right.");
  const u = await env.DB.prepare("SELECT id FROM users WHERE email = ?1").bind(email).first();
  if (u) await issueCode(env, email, purpose);
  return { ok: true };
}

export async function resetPassword(env, b) {
  const email = clean(b.email, 120).toLowerCase(), pw = String(b.password || "");
  if (!EMAIL.test(email)) throw new HttpError("That email does not look right.");
  if (pw.length < 6 || pw.length > 200) throw new HttpError("Password must be at least 6 characters.");
  await takeCode(env, email, "reset", b.code);
  const u = await env.DB.prepare("SELECT id FROM users WHERE email = ?1").bind(email).first();
  if (!u) throw new HttpError("Account not found.", 404);
  const salt = rand().slice(0, 32), hash = await hashPw(pw, salt);
  await env.DB.prepare("UPDATE users SET salt=?1, hash=?2, verified=1 WHERE id=?3").bind(salt, hash, u.id).run();
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(u.id).run();
  return { ok: true };
}
