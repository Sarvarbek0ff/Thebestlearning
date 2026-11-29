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
let mode = "login";
function setMode(m) {
  mode = m;
  $("tl").classList.toggle("on", m === "login"); $("ts").classList.toggle("on", m === "signup");
  $("nm").hidden = m === "login";
  $("pw").autocomplete = m === "login" ? "current-password" : "new-password";
  $("go").textContent = m === "login" ? "Log in" : "Create account";
  $("at").textContent = m === "login" ? "Welcome back" : "Create your account";
  $("asub").textContent = m === "login" ? "Log in to continue learning." : "It takes 10 seconds. No card needed.";
  $("err").textContent = "";
}
function openAuth(m) { setMode(m); $("authm").hidden = false; setTimeout(() => (m === "signup" ? $("nm") : $("em")).focus(), 50); }
function closeAuth() { $("authm").hidden = true; }
$("tl").onclick = () => setMode("login");
$("ts").onclick = () => setMode("signup");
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
  if (pw.length < 6) return (er.textContent = "Password must be at least 6 characters.");
  const b = $("go"), label = b.textContent; b.disabled = true; b.textContent = "Please wait…";
  try {
    const j = await api(mode === "login" ? "/api/login" : "/api/register", "POST", { name, email, password: pw });
    token = j.token; ls.set("tbl_token", token);
    await enter(j.user);
    closeAuth(); $("pw").value = "";
  } catch (err) { er.textContent = err.message; }
  finally { b.disabled = false; b.textContent = label; }
};

async function enter(user) {
  me = user;
  const [m, d, c, v] = await Promise.all([api("/api/me"), api("/api/decks"), api("/api/cards"), api("/api/videos").catch(() => ({ videos: [] }))]);
  adm = !!m.admin; stats = m.stats; tdy = m.today || null; decks = d.decks; cards = c.cards; recent = v.videos || [];
  document.body.classList.remove("land");
  $("landing").hidden = true; $("tlog").hidden = true; $("pill").hidden = false; $("app").hidden = false;
  paintProfile(); paintStats(); go("videos");
  setTimeout(() => { if (me) vocLoad(); }, 3000); // fetch the dictionary index quietly (a few KB after the first time)
}
function signedOut() {
  token = null; ls.del("tbl_token"); me = null; adm = false; V.open = null; V.q = ""; V.ai = null; $("vq").value = ""; decks = []; cards = []; stats = { words: 0, videos: 0 }; tdy = null; recent = [];
  resetStage(); closeTip(); closeAdd(); $("rvm").hidden = true; $("prm").hidden = true; pz = null; ana = null;
  $("app").hidden = true; $("pill").hidden = true; $("tlog").hidden = false; $("landing").hidden = false;
  document.body.classList.add("land");
}
$("out").onclick = async () => { try { await api("/api/logout", "POST", {}); } catch (e) {} signedOut(); };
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
