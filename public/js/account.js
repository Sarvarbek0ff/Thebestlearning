"use strict";

/* ================= landing ================= */
if (LANDING_VIDEO) {
  const v = $("bgv");
  v.src = LANDING_VIDEO;
  v.hidden = false;
  v.play().catch(() => {});
  v.onerror = () => { v.hidden = true; };
  $("demo").hidden = true;
}

const DEMO = [
  ["She", "looked", "really", "exhausted", "today."],
  ["Could", "you", "give", "me", "a", "hand?"],
  ["It's", "a", "piece", "of", "cake!"],
];
let dn = 0;
setInterval(() => {
  if ($("landing").hidden || $("demo").hidden) return;
  const s = DEMO[Math.floor(dn / 6) % 3];
  const j = dn % 6; // 3 sentences x 6 steps x ~0.55s = 10s loop
  $("dl").innerHTML = s.map((w, k) => "<span" + (k === j ? ' class="on"' : "") + ">" + esc(w) + "</span>").join(" ");
  dn++;
}, 555);

/* ================= auth ================= */
const GOOGLE_CLIENT_ID = "1004702455188-sgcnf81va92cnrkanb3sudkf3umq51t8.apps.googleusercontent.com";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CODE_RE = /^\d{6}$/;

let mode = "login";
let gInit = false;

const COPY = {
  login: {
    go: "Log in",
    title: "Welcome back",
    sub: "Log in to continue learning.",
    pw: "Password (6+ characters)",
  },
  signup: {
    go: "Create account",
    title: "Create your account",
    sub: "It takes 10 seconds. No card needed.",
    pw: "Password (6+ characters)",
  },
  forgot: {
    go: "Send code",
    title: "Forgot password",
    sub: "We will send a code if this email has an account.",
    pw: "Password (6+ characters)",
  },
  verify: {
    go: "Confirm email",
    title: "Check your email",
    sub: "We sent a 6-digit code. It expires in 15 minutes.",
    pw: "Password (6+ characters)",
  },
  reset: {
    go: "Save password",
    title: "New password",
    sub: "Enter the code and a new password.",
    pw: "New password (6+ characters)",
  },
};

function setMode(m) {
  mode = COPY[m] ? m : "login";
  const c = COPY[mode];
  const login = mode === "login";
  const signup = mode === "signup";
  const verify = mode === "verify";
  const forgot = mode === "forgot";
  const reset = mode === "reset";

  $("tl").classList.toggle("on", login);
  $("ts").classList.toggle("on", signup);
  $("nm").hidden = !signup;
  $("em").hidden = false;
  $("pwbox").hidden = verify || forgot;
  $("code").hidden = !(verify || reset);
  $("forgot").hidden = !login;
  if ($("gwrap")) $("gwrap").hidden = !(login || signup);
  $("pw").autocomplete = login ? "current-password" : "new-password";
  $("pw").placeholder = c.pw;
  $("go").textContent = c.go;
  $("at").textContent = c.title;
  $("asub").textContent = c.sub;
  $("err").textContent = "";
}

function renderGoogleBtn() {
  const box = $("gbtn");
  if (!box || !window.google || !google.accounts || !google.accounts.id) return false;
  if (!gInit) {
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: handleGoogleCredential,
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    gInit = true;
  }
  box.innerHTML = "";
  const w = Math.min(340, Math.max(240, (box.parentElement && box.parentElement.clientWidth) || 320));
  google.accounts.id.renderButton(box, {
    theme: matchMedia("(prefers-color-scheme: dark)").matches ? "filled_black" : "outline",
    size: "large",
    shape: "pill",
    text: "continue_with",
    width: w,
  });
  return true;
}

async function handleGoogleCredential(res) {
  if (!res || !res.credential) return showErr("Google sign-in was cancelled.");
  const b = $("go");
  b.disabled = true;
  b.textContent = "Please wait…";
  showErr("");
  try {
    const j = await api("/api/auth/google", "POST", { credential: res.credential });
    token = j.token;
    ls.set("tbl_token", token);
    await enter(j.user);
    closeAuth();
    $("pw").value = "";
    $("code").value = "";
  } catch (err) {
    showErr(err.message);
  } finally {
    b.disabled = false;
    if (b.textContent === "Please wait…") b.textContent = COPY[mode].go;
  }
}

window.addEventListener("load", renderGoogleBtn);

function openAuth(m) {
  setMode(m);
  $("authm").hidden = false;
  if (!renderGoogleBtn()) {
    let tries = 0;
    const t = setInterval(() => {
      if (renderGoogleBtn() || ++tries > 25) clearInterval(t);
    }, 200);
  }
  setTimeout(() => (m === "signup" ? $("nm") : $("em")).focus(), 50);
}

function closeAuth() {
  $("authm").hidden = true;
}

function showErr(text) {
  $("err").textContent = text || "";
}

$("tl").onclick = () => setMode("login");
$("ts").onclick = () => setMode("signup");
$("forgot").onclick = () => setMode("forgot");
$("cs").onclick = () => openAuth("signup");
$("cl").onclick = () => openAuth("login");
$("tlog").onclick = () => openAuth("login");
$("ac").onclick = closeAuth;
$("authm").addEventListener("mousedown", (e) => { if (e.target === $("authm")) closeAuth(); });
$("eye").onclick = () => {
  const p = $("pw");
  const show = p.type === "password";
  p.type = show ? "text" : "password";
  $("eye").textContent = show ? "Hide" : "Show";
};

$("af").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("nm").value.trim();
  const email = $("em").value.trim();
  const pw = $("pw").value;
  const code = $("code").value.trim();
  showErr("");

  if (mode === "signup" && !name) return showErr("Please enter your name.");
  if (!EMAIL_RE.test(email)) return showErr("That email does not look right.");
  if ((mode === "login" || mode === "signup" || mode === "reset") && pw.length < 6) {
    return showErr("Password must be at least 6 characters.");
  }
  if ((mode === "verify" || mode === "reset") && !CODE_RE.test(code)) {
    return showErr("Enter the 6-digit code.");
  }

  const b = $("go");
  b.disabled = true;
  b.textContent = "Please wait…";
  try {
    if (mode === "forgot") {
      await api("/api/forgot", "POST", { email });
      setMode("reset");
      return;
    }
    if (mode === "verify") {
      const j = await api("/api/verify", "POST", { email, code });
      token = j.token;
      ls.set("tbl_token", token);
      await enter(j.user);
      closeAuth();
      $("pw").value = "";
      $("code").value = "";
      return;
    }
    if (mode === "reset") {
      await api("/api/reset", "POST", { email, code, password: pw });
      $("pw").value = "";
      $("code").value = "";
      setMode("login");
      showErr("Password updated. Log in.");
      return;
    }
    const j = await api(mode === "login" ? "/api/login" : "/api/register", "POST", { name, email, password: pw });
    if (j.needVerify) {
      setMode("verify");
      return;
    }
    token = j.token;
    ls.set("tbl_token", token);
    await enter(j.user);
    closeAuth();
    $("pw").value = "";
  } catch (err) {
    if (/code we sent/i.test(err.message || "")) setMode("verify");
    showErr(err.message);
  } finally {
    b.disabled = false;
    if (b.textContent === "Please wait…") b.textContent = COPY[mode].go;
  }
};

async function enter(user) {
  me = user;
  const [m, d, c, v] = await Promise.all([
    api("/api/me"),
    api("/api/decks"),
    api("/api/cards"),
    api("/api/videos").catch(() => ({ videos: [] })),
  ]);
  adm = !!m.admin;
  stats = m.stats;
  tdy = m.today || null;
  decks = d.decks;
  cards = c.cards;
  recent = v.videos || [];
  document.body.classList.remove("land");
  $("landing").hidden = true;
  $("tlog").hidden = true;
  $("pill").hidden = false;
  $("app").hidden = false;
  paintProfile();
  paintStats();
  go("videos");
  setTimeout(() => { if (me) vocLoad(); }, 3000);
}

function signedOut() {
  token = null;
  ls.del("tbl_token");
  me = null;
  adm = false;
  V.open = null;
  V.q = "";
  V.ai = null;
  $("vq").value = "";
  decks = [];
  cards = [];
  stats = { words: 0, videos: 0 };
  tdy = null;
  recent = [];
  resetStage();
  closeTip();
  closeAdd();
  $("rvm").hidden = true;
  $("prm").hidden = true;
  pz = null;
  ana = null;
  $("app").hidden = true;
  $("pill").hidden = true;
  $("tlog").hidden = false;
  $("landing").hidden = false;
  document.body.classList.add("land");
}

$("out").onclick = async () => {
  try { await api("/api/logout", "POST", {}); } catch (e) {}
  signedOut();
};

$("logo").onclick = () => {
  if (me) go("videos");
  else closeAuth();
  window.scrollTo(0, 0);
};

/* ================= navigation ================= */
function go(v) {
  document.querySelectorAll(".view").forEach((s) => s.classList.toggle("cur", s.id === "v-" + v));
  document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  closeTip();
  window.scrollTo(0, 0);
  if (v === "words") renderWords();
  if (v === "vocab") vocOpen();
  if (v === "videos") { paintCont(); loadAna(); }
  if (v === "profile") {
    paintProfile();
    paintSaved();
    paintInst();
    if (adm) vocLoad();
    vadPaint();
  }
}

document.querySelectorAll("#nav button").forEach((b) => { b.onclick = () => go(b.dataset.v); });
$("pill").onclick = () => go("words");

function paintProfile() {
  if (!me) return;
  const n = me.name || me.email.split("@")[0];
  $("pn").textContent = n;
  $("pe").textContent = me.email;
  $("av").textContent = n[0].toUpperCase();
}

function paintStats() {
  $("s1").textContent = stats.words;
  $("s2").textContent = stats.videos;
  $("pc").textContent = stats.words;
  $("nb").hidden = !stats.words;
  $("nb").textContent = stats.words;
  paintToday();
}

function bump() {
  const p = $("pill");
  p.classList.remove("bump");
  void p.offsetWidth;
  p.classList.add("bump");
}
