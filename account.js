"use strict";

/* ================= landing ================= */
if (LANDING_VIDEO) { const v = $("bgv"); v.src = LANDING_VIDEO; v.hidden = false; v.play().catch(() => {}); v.onerror = () => { v.hidden = true; }; $("demo").hidden = true; }
const DEMO = [["She", "looked", "really", "exhausted", "today."], ["Could", "you", "give", "me", "a", "hand?"], ["It's", "a", "piece", "of", "cake!"]];
let dn = 0;
setInterval(() => {
  if ($("landing").hidden || $("demo").hidden) return;
  const s = DEMO[Math.floor(dn / 6) % 3], j = dn % 6; // 3 sentences x 6 steps x ~0.55s = 10s loop
  $("dl").innerHTML = s.map((w, k) => "<span" + (k === j ? ' class="on"' : "") + ">" + esc(w) + "</span>").join(" ");
  dn++;
}, 555);

/* ================= auth ================= */
let mode = "login", CFG = { codes: false, google: "", announce: null, attr: "" }, step = null, verifying = false, resendT = 0;
function setMode(m) {
  mode = m;
  $("tl").classList.toggle("on", m === "login"); $("ts").classList.toggle("on", m === "signup");
  $("nm").hidden = m !== "signup"; $("pwbox").hidden = m === "forgot";
  $("pw").autocomplete = m === "login" ? "current-password" : "new-password";
  $("go").textContent = m === "login" ? "Log in" : m === "signup" ? "Create account" : "Send code";
  $("at").textContent = m === "login" ? "Welcome back" : m === "signup" ? "Create your account" : "Reset your password";
  $("asub").textContent = m === "login" ? "Log in to continue learning." : m === "signup" ? (CFG.codes ? "We will email you a 6-digit code." : "It takes 10 seconds. No card needed.") : "Enter your email. We will send you a 6-digit code.";
  $("err").textContent = "";
  paintAuth();
}
function paintAuth() {
  $("fg").hidden = !(CFG.codes && mode === "login");
  if (mode === "signup") $("asub").textContent = CFG.codes ? "We will email you a 6-digit code." : "It takes 10 seconds. No card needed.";
  paintGoogle();
}
function openAuth(m) { step = null; $("cf").hidden = true; $("af").hidden = false; setMode(m); $("authm").hidden = false; setTimeout(() => (m === "signup" ? $("nm") : $("em")).focus(), 50); }
function closeAuth() { if (verifying) return; $("authm").hidden = true; }
$("tl").onclick = () => setMode("login");
$("ts").onclick = () => setMode("signup");
$("fg").onclick = () => setMode("forgot");
$("cs").onclick = () => openAuth("signup");
$("cl").onclick = () => openAuth("login");
$("tlog").onclick = () => openAuth("login");
$("ac").onclick = closeAuth; $("cc").onclick = closeAuth;
$("authm").addEventListener("mousedown", (e) => { if (e.target === $("authm")) closeAuth(); });
const eyeFor = (btn, input) => { btn.onclick = () => { const s = input.type === "password"; input.type = s ? "text" : "password"; btn.textContent = s ? "Hide" : "Show"; }; };
eyeFor($("eye"), $("pw")); eyeFor($("ceye"), $("cpw"));
async function finishLogin(j) {
  token = j.token; ls.set("tbl_token", token); verifying = false;
  await enter(j.user);
  if (!verifying) { closeAuth(); $("pw").value = ""; $("cpw").value = ""; $("ccode").value = ""; $("cf").hidden = true; $("af").hidden = false; }
}
$("af").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("nm").value.trim(), email = $("em").value.trim(), pw = $("pw").value, er = $("err");
  er.textContent = "";
  if (mode === "signup" && !name) return (er.textContent = "Please enter your name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return (er.textContent = "That email does not look right.");
  if (mode !== "forgot" && pw.length < 6) return (er.textContent = "Password must be at least 6 characters.");
  const b = $("go"), label = b.textContent; b.disabled = true; b.textContent = "Please wait…";
  try {
    if (mode === "forgot") { await api("/api/forgot", "POST", { email }); showCode("reset", email); }
    else {
      const j = await api(mode === "login" ? "/api/login" : "/api/register", "POST", { name, email, password: pw });
      if (j.pending) showCode("signup", email, { name, email, password: pw }); else await finishLogin(j);
    }
  } catch (err) { er.textContent = err.message; }
  finally { b.disabled = false; b.textContent = label; }
};

/* ---------- the 6-digit code ---------- */
function showCode(kind, email, form) {
  step = { kind, email, form };
  $("af").hidden = true; $("cf").hidden = false; $("cerr").textContent = ""; $("ccode").value = ""; $("cpw").value = "";
  const t = { signup: ["Check your email", "Enter it to finish creating your account.", "Create account"], reset: ["Reset your password", "Enter it and choose a new password.", "Set new password"], verify: ["Confirm your email", "To keep your account safe, please confirm your email address.", "Confirm"] }[kind];
  $("ct").textContent = t[0]; $("csub").innerHTML = (kind === "verify" ? t[1] + " " : "") + "We sent a 6-digit code to <b>" + esc(email) + "</b>." + (kind === "verify" ? "" : " " + t[1]) + " Look in Spam too.";
  $("cgo").textContent = t[2]; $("cpwbox").hidden = kind !== "reset"; $("cc").hidden = kind === "verify";
  $("cback").textContent = kind === "verify" ? "Log out" : "Back";
  countResend(45); setTimeout(() => $("ccode").focus(), 50);
}
function countResend(sec) {
  clearInterval(resendT); const b = $("cresend");
  const tick = () => { if (sec > 0) { b.disabled = true; b.textContent = "Send the code again (" + sec + ")"; sec--; } else { clearInterval(resendT); b.disabled = false; b.textContent = "Send the code again"; } };
  tick(); resendT = setInterval(tick, 1000);
}
$("ccode").addEventListener("input", () => {
  const c = $("ccode"); c.value = c.value.replace(/\D/g, "").slice(0, 6);
  if (c.value.length === 6 && step && step.kind !== "reset") $("cf").requestSubmit();
});
$("cf").onsubmit = async (e) => {
  e.preventDefault();
  if (!step) return;
  const code = $("ccode").value.trim(), er = $("cerr"), b = $("cgo"), label = b.textContent;
  er.textContent = "";
  if (!/^\d{6}$/.test(code)) return (er.textContent = "Enter the 6 digits from the email.");
  if (step.kind === "reset" && $("cpw").value.length < 6) return (er.textContent = "Password must be at least 6 characters.");
  b.disabled = true; b.textContent = "Please wait…";
  try {
    if (step.kind === "signup") await finishLogin(await api("/api/verify-signup", "POST", { email: step.email, code }));
    else if (step.kind === "reset") await finishLogin(await api("/api/reset", "POST", { email: step.email, code, password: $("cpw").value }));
    else { await api("/api/verify", "POST", { code }); verifying = false; const u = step.user; step = null; await finishLogin({ token, user: u }); }
  } catch (err) { er.textContent = err.message; $("ccode").select(); }
  finally { b.disabled = false; b.textContent = label; }
};
$("cresend").onclick = async () => {
  if (!step) return;
  const er = $("cerr"); er.textContent = "";
  try {
    if (step.kind === "signup") await api("/api/register", "POST", step.form);
    else if (step.kind === "reset") await api("/api/forgot", "POST", { email: step.email });
    else await api("/api/verify/send", "POST", {});
    countResend(45); toast("A new code was sent.");
  } catch (err) { er.textContent = err.message; }
};
$("cback").onclick = async () => {
  if (step && step.kind === "verify") { try { await api("/api/logout", "POST", {}); } catch (e) {} verifying = false; signedOut(); $("authm").hidden = true; return; }
  openAuth(step && step.kind === "reset" ? "login" : "signup");
};
// an account made before email codes existed: it confirms its address the next time the site is opened
async function needVerify(user) {
  verifying = true; $("authm").hidden = false; showCode("verify", user.email); step.user = user;
  try { await api("/api/verify/send", "POST", {}); }
  catch (err) { $("cerr").textContent = /few seconds/.test(err.message) ? "" : err.message; if (/few seconds/.test(err.message)) toast("A code was sent a moment ago. Look in your email."); }
}

/* ---------- Google ---------- */
let gReady = null;
const gsi = () => gReady || (gReady = new Promise((ok, no) => { const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client"; s.async = true; s.onload = ok; s.onerror = () => { gReady = null; no(new Error("Google could not be loaded.")); }; document.head.appendChild(s); }));
async function paintGoogle() {
  const box = $("gbox"); box.hidden = !(CFG.google && mode !== "forgot");
  if (box.hidden || box.dataset.ok) return;
  try {
    await gsi();
    google.accounts.id.initialize({ client_id: CFG.google, callback: onGoogle });
    google.accounts.id.renderButton($("gbtn"), { theme: "outline", size: "large", width: 320, text: "continue_with", logo_alignment: "left" });
    box.dataset.ok = "1";
  } catch (e) { box.hidden = true; }
}
async function onGoogle(r) {
  $("err").textContent = "";
  try { await finishLogin(await api("/api/google", "POST", { credential: r.credential })); }
  catch (err) { $("err").textContent = err.message; }
}

async function enter(user) {
  me = user; loadOps();
  await flushOps(); // reviews made without internet go first, so the numbers below include them
  let m, d, c, v;
  try { [m, d, c, v] = await Promise.all([api("/api/me"), api("/api/decks"), api("/api/cards"), api("/api/videos").catch(() => ({ videos: [] }))]); }
  catch (e) { if (e.code === "verify") return; throw e; } // needVerify() already opened the code screen
  if (m.verify) return needVerify(m.user);
  adm = !!m.admin; stats = m.stats; tdy = m.today || null; decks = d.decks; cards = c.cards; recent = v.videos || [];
  offlineBoot = false; setOffline(false); replayPending(); saveSnap();
  showApp();
  setTimeout(() => { if (me) vocLoad(); }, 3000); // fetch the dictionary index quietly (a few KB after the first time)
}
async function enterOffline() { // no internet at start: open with the copy saved on the phone, so review still works
  const s = await kv.get("snap");
  if (!token || !s || !s.user || !Array.isArray(s.cards)) return false;
  me = s.user; adm = false; stats = s.stats; decks = s.decks || []; cards = s.cards; recent = s.recent || []; loadOps(); tdy = rollDay(s.today);
  offlineBoot = true; setOffline(true); showApp();
  return true;
}
function showApp() {
  document.body.classList.remove("land");
  $("landing").hidden = true; $("tlog").hidden = true; $("pill").hidden = false; $("app").hidden = false;
  paintProfile(); paintStats(); go("videos"); paintOffline();
}
function signedOut(keepToken) {
  if (!keepToken) { token = null; ls.del("tbl_token"); }
  me = null; adm = false; V.open = null; V.q = ""; V.ai = null; $("vq").value = ""; decks = []; cards = []; stats = { words: 0, videos: 0 }; tdy = null; recent = [];
  ops = []; offline = false; offlineBoot = false; sess = null; rc = null; dropSnap(); paintOffline(); // unsent reviews stay stored for this account
  resetStage(); closeTip(); closeAdd(); $("rvm").hidden = true; $("prm").hidden = true; $("optm").hidden = true; $("anam").hidden = true; pz = null; ana = null; anaC = {};
  $("app").hidden = true; $("pill").hidden = true; $("tlog").hidden = false; $("landing").hidden = false;
  document.body.classList.add("land");
}
$("out").onclick = async () => {
  if (ops.length) await flushOps();
  if (ops.length && !confirm(ops.length + " review action(s) are not sent yet (no internet). They stay on this phone and are sent the next time you sign in here. Sign out now?")) return;
  try { await api("/api/logout", "POST", {}); } catch (e) {}
  signedOut();
};
$("logo").onclick = () => { if (me) go("videos"); else closeAuth(); window.scrollTo(0, 0); };

/* ================= navigation ================= */
function go(v) {
  document.querySelectorAll(".view").forEach((s) => s.classList.toggle("cur", s.id === "v-" + v));
  document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  closeTip(); window.scrollTo(0, 0);
  if (v === "words") renderWords();
  if (v === "vocab") vocOpen();
  if (v === "videos") { paintCont(); loadAna(); }
  if (v === "profile") { paintProfile(); paintSaved(); paintInst(); if (adm) vocLoad(); vadPaint(); }
}
document.querySelectorAll("#nav button").forEach((b) => (b.onclick = () => go(b.dataset.v)));
$("pill").onclick = () => go("words");

function paintProfile() {
  if (!me) return;
  const n = me.name || me.email.split("@")[0];
  $("pn").textContent = n; $("pe").textContent = me.email; $("av").textContent = n[0].toUpperCase();
}
function paintStats() {
  $("s1").textContent = stats.words; $("s2").textContent = stats.videos; $("pc").textContent = stats.words;
  $("nb").hidden = !stats.words; $("nb").textContent = stats.words;
  paintToday();
}
function bump() { const p = $("pill"); p.classList.remove("bump"); void p.offsetWidth; p.classList.add("bump"); }

// the message from the admin (top of the app) and the credit line under the dictionary
function paintNotice() {
  const a = CFG.announce, box = $("annc");
  box.hidden = !a || !a.text || ls.get("tbl_annc") === a.id;
  if (!box.hidden) $("anct").textContent = a.text;
  $("vattr").hidden = !CFG.attr; $("vattr").textContent = CFG.attr || "";
}
$("ancx").onclick = () => { if (CFG.announce) ls.set("tbl_annc", CFG.announce.id); $("annc").hidden = true; };
