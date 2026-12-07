/* TheBestLearning – the e-mail with the 6-digit code (sent with Resend: resend.com, free plan 3000 e-mails a month) */
import { HttpError } from "./util.js";

export const mailOn = (env) => !!env.RESEND_API_KEY; // without RESEND_API_KEY the old sign-up (no e-mail code) keeps working
const WHY = { signup: "finish creating your account", reset: "reset your password", verify: "confirm your email address" };

export async function sendCode(env, email, code, purpose) {
  const from = env.MAIL_FROM || env.EMAIL_FROM || "TheBestLearning <noreply@thebestlearning.uz>";
  const why = WHY[purpose] || WHY.verify;
  const text = "Your TheBestLearning code is " + code + "\n\nEnter it to " + why + ". It works for 10 minutes.\nIf you did not ask for this, you can ignore this email.";
  const html = '<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:420px;margin:0 auto;padding:24px;color:#14213d">'
    + '<div style="font-weight:700;font-size:18px;margin-bottom:16px">TheBestLearning</div>'
    + '<p style="margin:0 0 12px">Enter this code to ' + why + ":</p>"
    + '<div style="font-size:34px;font-weight:700;letter-spacing:8px;background:#f1f4fb;border-radius:12px;padding:16px;text-align:center">' + code + "</div>"
    + '<p style="color:#6b7690;font-size:13px;margin:16px 0 0">The code works for 10 minutes. If you did not ask for it, ignore this email.</p></div>';
  let r;
  try {
    r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [email], subject: code + " is your TheBestLearning code", html, text }),
    });
  } catch (e) { throw new HttpError("The email service could not be reached. Try again in a minute.", 502); }
  if (!r.ok) {
    let why2 = ""; try { why2 = String((await r.json()).message || ""); } catch (e) {}
    throw new HttpError("The email could not be sent" + (why2 ? " (" + why2.slice(0, 140) + ")" : "") + ".", 502);
  }
}
