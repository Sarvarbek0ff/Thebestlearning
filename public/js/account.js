"use strict";

if (LANDING_VIDEO) { const v = $("bgv"); v.src = LANDING_VIDEO; v.hidden = false; v.play().catch(() => {}); v.onerror = () => { v.hidden = true; }; $("demo").hidden = true; }
const DEMO = [["She", "looked", "really", "exhausted", "today."], ["Could", "you", "give", "me", "a", "hand?"], ["It's", "a", "piece", "of", "cake!"]];
let dn = 0;
setInterval(() => {
  if ($("landing").hidden || $("demo").hidden) return;
  const s = DEMO[Math.floor(dn / 6) % 3], j = dn % 6;
  $("dl").innerHTML = s.map((w, k) => "<span" + (k === j ? ' class="on"' : "") + ">" + esc(w) + "</span>").join(" ");
  dn++;
}, 555);

let mode = "login";
function setMode(m) {
  mode = m;
  const login = m === "login", signup = m === "signup", verify = m === "verify", forgot = m === "forgot", reset = m === "reset";
  $("tl").classList.toggle("on", login); $("ts").classList.toggle("on", signup);
  $("nm").hidden = !signup;
  $("em").hidden = false;
  $("pwbox").hidden = verify || forgot;
  $("code").hidden = !(verify || reset);
  $("forgot").hidden = !login;
  $("pw").autocomplete = login ? "current-password" : "new-password";
  $("pw").placeholder = reset ? "New password (6+ characters)" : "Password (6+ characters)";
  $("go").textContent = login ? "Log in" : signup ? "Create account" : forgot ? "Send code" : verify ? "Confirm email" : "Save password";
  $("at").textContent = login ? "Welcome back" : signup ? "Create your account" : forgot ? "Forgot password" : verify ? "Check your email" : "New password";
  $("asub").textContent = verify ? "We sent a 6-digit code. It expires in 15 minutes." : forgot ? "We will send a code if this email has an account." : reset ? "Enter the code and a new password." : login ? "Log in to continue learning." : "It takes 10 seconds. No card needed.";
  $("err").textContent = "";
}
function openAuth(m) { setMode(m); $("authm").hidden = false; setTimeout(() => (m === "signup" ? $("nm") : $("em")).focus(), 50); }
function closeAuth() { $("authm").hidden = true; }
$("tl").onclick = () => setMode("login");
$("ts").onclick = () => setMode("signup");
$("forgot").onclick = () => setMode("forgot");
$("cs").onclick = () => openAuth("signup");
$("cl").onclick = () => openAuth("login");
$("tlog").onclick = () => openAuth("login");
$("ac").onclick = closeAuth;
$("authm").addEventListener("mousedown", (e) => { if (e.target === $("authm")) closeAuth(); });
$("eye").onclick = () => { const p = $("pw"), s = p.type === "password"; p.type = s ? "text" : "password"; $("eye").textContent = s ? "Hide" : "Show"; };
$("af").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("nm").value.trim(), email = $("em").value.trim(), pw = $("pw").value, er = $("err");
  er.textContent = "";
  if (mode === "signup" && !name) return (er.textContent = "Please enter your name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return (er.textContent = "That email does not look right.");
  if ((mode === "login" || mode === "signup" || mode === "reset") && pw.length < 6) return (er.textContent = "Password must be at least 6 characters.");
  if ((mode === "verify" || mode === "reset") && !/^\d{6}\( /.test( \)("code").value.trim())) return (er.textContent = "Enter the 6-digit code.");
  const b = $("go"); b.disabled = true; b.textContent = "Please wait…";
  try {
    if (mode === "forgot") {
      await api("/api/forgot", "POST", { email });
      setMode("reset");
      return;
    }
    if (mode === "verify") {
      const j = await api("/api/verify", "POST", { email, code: $("code").value.trim() });
      token = j.token; ls.set("tbl_token", token);
      await enter(j.user);
      closeAuth(); $("pw").value = ""; $("code").value = "";
      return;
    }
    if (mode === "reset") {
      await api("/api/reset", "POST", { email, code: $("code").value.trim(), password: pw });
      $("pw").value = ""; $("code").value = "";
      setMode("login");
      $("err").textContent = "Password updated. Log in.";
      return;
    }
    const j = await api(mode === "login" ? "/api/login" : "/api/register", "POST", { name, email, password: pw });
    if (j.needVerify) { setMode("verify"); return; }
    token = j.token; ls.set("tbl_token", token);
    await enter(j.user);
    closeAuth(); $("pw").value = "";
  } catch (err) {
    if (/code we sent/i.test(err.message || "")) setMode("verify");
    $("err").textContent = err.message;
  }
  finally { b.disabled = false; }
};

async function enter(user) {
  me = user;
  const [m, d, c, v] = await Promise.all([api("/api/me"), api("/api/decks"), api("/api/cards"), api("/api/videos").catch(() => ({ videos: [] }))]);
  adm = !!m.admin; stats = m.stats; tdy = m.today || null; decks = d.decks; cards = c.cards; recent = v.videos || [];
  document.body.classList.remove("land");
  $("landing").hidden = true; $("tlog").hidden = true; $("pill").hidden = false; $("app").hidden = false;
  paintProfile(); paintStats(); go("videos");
  setTimeout(() => { if (me) vocLoad(); }, 3000);
}
function signedOut() {
  token = null; ls.del("tbl_token"); me = null; adm = false; V.open = null; V.q = ""; V.ai = null; $("vq").value = ""; decks = []; cards = []; stats = { words: 0, videos: 0 }; tdy = null; recent = [];
  resetStage(); closeTip(); closeAdd(); $("rvm").hidden = true; $("prm").hidden = true; pz = null; ana = null;
  $("app").hidden = true; $("pill").hidden = true; $("tlog").hidden = false; $("landing").hidden = false;
  document.body.classList.add("land");
}
$("out").onclick = async () => { try { await api("/api/logout", "POST", {}); } catch (e) {} signedOut(); };
$("logo").onclick = () => { if (me) go("videos"); else closeAuth(); window.scrollTo(0, 0); };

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