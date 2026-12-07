/* TheBestLearning – admin page (only the owner can use it: every call is checked again on the server) */
(() => {
"use strict";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ls = {
  get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} },
  del: (k) => { try { localStorage.removeItem(k); } catch (e) {} },
};
const num = (n) => Number(n || 0).toLocaleString("en");
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayTxt = (d) => { if (d == null) return "—"; const x = new Date(d * 864e5); return x.getUTCDate() + " " + MON[x.getUTCMonth()] + " " + x.getUTCFullYear(); }; // a study day number -> its calendar date
const dayShort = (d) => { const x = new Date(d * 864e5); return x.getUTCDate() + " " + MON[x.getUTCMonth()]; };
const msTxt = (ms) => { const x = new Date(ms + 5 * 36e5); return x.getUTCDate() + " " + MON[x.getUTCMonth()] + " " + x.getUTCFullYear(); };
const msTimeTxt = (ms) => { if (!ms) return "—"; const x = new Date(ms + 5 * 36e5); return x.getUTCDate() + " " + MON[x.getUTCMonth()] + " " + x.getUTCFullYear() + ", " + String(x.getUTCHours()).padStart(2, "0") + ":" + String(x.getUTCMinutes()).padStart(2, "0"); }; // a time -> its date in Tashkent
const POS = ["noun", "verb", "irregular verb", "adjective", "adverb", "preposition", "conjunction", "pronoun", "determiner", "interjection", "phrasal verb", "idiom", "collocation", "phrase", "verb phrase", "contraction", "proverb"];
const POS_TAG = { noun: "pos_noun", verb: "pos_verb", "irregular verb": "pos_irr", adjective: "pos_adj", adverb: "pos_advprep", preposition: "pos_advprep", "phrasal verb": "phr_pv", idiom: "phr_idm", collocation: "phr_col", phrase: "phr_phr", "verb phrase": "phr_phr" };
const POS_TAGS = new Set([...Object.values(POS_TAG), "pos_other"]);
const TABS = ["overview", "users", "ranking", "dict", "ai", "settings"];
const SPIN = '<p class="sub"><span class="sp"></span> Loading…</p>';

let token = ls.get("tbl_token"), tab = "overview", rid = 0, toastT = 0;
const pg = $("pg");

/* ---------- talking to the server ---------- */
async function api(path, method, body) {
  const h = {};
  if (body) h["Content-Type"] = "application/json";
  if (token) h.Authorization = "Bearer " + token;
  let r;
  try { r = await fetch(path, { method: method || "GET", headers: h, body: body ? JSON.stringify(body) : undefined }); }
  catch (e) { throw new Error("No internet connection."); }
  let j = null;
  try { j = await r.json(); } catch (e) {}
  if (!r.ok) {
    if (r.status === 401 && token && path !== "/api/login") { token = null; ls.del("tbl_token"); gate("Please sign in again."); }
    const err = new Error((j && j.error) || "Server error " + r.status);
    err.status = r.status; err.code = (j && j.code) || "";
    throw err;
  }
  return j;
}
function toast(t) {
  const el = $("toast"); el.textContent = t; el.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 3200);
}
const fail = (e) => { if (token) pg.innerHTML = '<div class="card"><p class="msg bad">' + esc(e.message) + '</p><button class="btn alt sm" id="again">Try again</button></div>'; const b = $("again"); if (b) b.onclick = route; };
const badge = (t, c) => '<span class="badge ' + (c || "") + '">' + esc(t) + "</span>";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- sign-in ---------- */
function gate(msg) {
  $("adm").hidden = true; $("gate").hidden = false; $("ed").hidden = true;
  $("gerr").textContent = msg || "";
  $("gsub").textContent = "Sign in with the admin account. If you use Google sign-in, sign in on the main site first, then open this page again.";
}
$("gf").onsubmit = async (e) => {
  e.preventDefault(); $("gerr").textContent = ""; $("gb").disabled = true;
  try {
    const j = await api("/api/login", "POST", { email: $("ge").value, password: $("gp").value });
    token = j.token; ls.set("tbl_token", token); $("gp").value = "";
    await boot();
  } catch (er) { $("gerr").textContent = er.message; }
  $("gb").disabled = false;
};
$("gout").onclick = async (e) => {
  e.preventDefault();
  try { await api("/api/logout", "POST", {}); } catch (er) {}
  token = null; ls.del("tbl_token"); gate();
};
async function boot() {
  if (!token) return gate();
  try {
    const j = await api("/api/me");
    if (j.verify) return gate("Confirm your e-mail address on the main site first, then come back.");
    if (!j.admin) return gate("This account (" + (j.user && j.user.email) + ") is not the admin.");
    $("gate").hidden = true; $("adm").hidden = false;
    route();
  } catch (e) { if (token) gate(e.message); }
}

/* ---------- tabs ---------- */
function route() {
  const t = (location.hash || "").slice(1);
  tab = TABS.includes(t) ? t : "overview"; pg.onclick = null;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === tab));
  ({ overview: vOverview, users: vUsers, ranking: vRanking, dict: vDict, ai: vAi, settings: vSettings })[tab]();
  window.scrollTo(0, 0);
}
$("tabs").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; if (location.hash === "#" + b.dataset.t) route(); else location.hash = b.dataset.t; };
window.addEventListener("hashchange", () => { if (token && !$("adm").hidden) route(); });

/* ---------- overview ---------- */
const charts = {};
function chart(id, title, days, vals) {
  charts[id] = { days, vals };
  const mx = Math.max(1, ...vals), n = vals.length;
  return '<div class="card"><h3>' + title + '</h3><p class="sub" id="' + id + 'r">Tap a bar to see the day.</p><div class="bars" data-c="' + id + '">'
    + vals.map((v, i) => '<i data-i="' + i + '" class="' + (v ? "" : "z") + '" style="height:' + Math.max(2, Math.round(v / mx * 100)) + '%"></i>').join("")
    + '</div><div class="xl"><span>' + dayShort(days[0]) + "</span><span>" + dayShort(days[n >> 1]) + "</span><span>" + dayShort(days[n - 1]) + "</span></div>"
    + '<details><summary class="sub">Show as a table</summary><table><tr><th>Day</th><th>Number</th></tr>' + days.map((d, i) => "<tr><td>" + dayTxt(d) + "</td><td>" + vals[i] + "</td></tr>").join("") + "</table></details></div>";
}
pg.addEventListener("click", (e) => {
  const i = e.target.closest(".bars i"); if (!i) return;
  const c = charts[i.parentNode.dataset.c], k = +i.dataset.i;
  $(i.parentNode.dataset.c + "r").textContent = dayTxt(c.days[k]) + ": " + c.vals[k];
});
async function vOverview() {
  const my = ++rid; pg.innerHTML = SPIN;
  let o; try { o = await api("/api/admin/overview"); } catch (e) { return my === rid && fail(e); }
  if (my !== rid) return;
  const u = o.users, d = o.dictionary, q = d.queue;
  const t = [[u.total, "People"], [u.confirmed, "E-mail confirmed"], [u.blocked, "Blocked"], [u.signups7, "Joined, last 7 days"], [u.signups30, "Joined, last 30 days"],
    [u.active1, "Studied today"], [u.active7, "Studied, last 7 days"], [u.active30, "Studied, last 30 days"], [o.answersToday, "Answers today"], [o.words, "Words saved by people"],
    [d.total, "Words in the dictionary"], [d.ai, "…of them written by AI"], [q.wait, "Waiting for AI cards"], [o.aiWordsToday, "Words people asked AI for today"]];
  pg.innerHTML = '<div class="tiles">' + t.map((x) => '<div class="tile"><b>' + num(x[0]) + "</b><span>" + x[1] + "</span></div>").join("") + "</div>"
    + chart("c1", "People who studied, each day (last 30 days)", o.series.days, o.series.active)
    + chart("c2", "New people, each day (last 30 days)", o.series.days, o.series.signups);
}

/* ---------- users ---------- */
const U = { q: "", sort: "last", page: 0, rows: [], total: 0 };
const SORTS = [["last", "Last active"], ["created", "Newest"], ["p7", "Points, 7 days"], ["p30", "Points, 30 days"], ["all", "Points, all time"], ["name", "Name A–Z"]];
function userRow(u) {
  return '<div class="u" data-id="' + u.id + '"><div class="n">' + esc(u.name) + (u.admin ? badge("Admin", "ok") : "") + (u.blocked ? badge("Blocked", "bad") : "") + (u.confirmed ? "" : badge("E-mail not confirmed")) + "</div>"
    + '<div class="e">' + esc(u.email) + "</div>"
    + '<div class="m">Joined <b>' + msTxt(u.created) + "</b> · Last seen: <b>" + msTimeTxt(u.lastSeen) + "</b><br>Studied: "
    + (u.days ? "<b>" + dayTxt(u.first) + "</b> → <b>" + dayTxt(u.last) + "</b> · " + u.days + " day" + (u.days === 1 ? "" : "s") : "not yet")
    + "<br>Points: 7 days <b>" + num(u.p7) + "</b> · 30 days <b>" + num(u.p30) + "</b> · all time <b>" + num(u.all) + "</b><br>Saved words: <b>" + num(u.words) + "</b></div>"
    + (u.admin ? "" : '<div class="row" style="margin-top:8px"><button class="btn alt sm" data-a="' + (u.blocked ? "unblock" : "block") + '">' + (u.blocked ? "Unblock" : "Block") + '</button><button class="btn alt sm" data-a="delete" style="color:var(--bad)">Delete…</button></div>') + "</div>";
}
function paintUsers() {
  $("ut").textContent = U.total + " " + (U.total === 1 ? "person" : "people");
  $("ul").innerHTML = U.rows.length ? U.rows.map(userRow).join("") : '<p class="sub">Nobody found.</p>';
  $("um").innerHTML = U.rows.length < U.total ? '<button class="btn alt" style="width:100%" id="umore">Show more</button>' : "";
  const b = $("umore"); if (b) b.onclick = () => { U.page++; loadUsers(false); };
}
async function loadUsers(reset) {
  if (!$("ul")) return; // the page was left while a search was waiting
  const my = ++rid;
  if (reset) { U.page = 0; U.rows = []; $("ul").innerHTML = SPIN; }
  let j; try { j = await api("/api/admin/users?q=" + encodeURIComponent(U.q) + "&sort=" + U.sort + "&page=" + U.page); } catch (e) { if (my === rid) { $("ul").innerHTML = '<p class="msg bad">' + esc(e.message) + "</p>"; } return; }
  if (my !== rid) return;
  U.total = j.total; U.rows = U.rows.concat(j.users);
  paintUsers();
}
function vUsers() {
  rid++;
  pg.innerHTML = '<div class="card"><div class="row"><div class="grow"><input type="search" id="uq" placeholder="Search people" value="' + esc(U.q) + '"></div><div style="width:150px"><select id="us" aria-label="Sort">'
    + SORTS.map((s) => '<option value="' + s[0] + '"' + (s[0] === U.sort ? " selected" : "") + ">" + s[1] + "</option>").join("") + '</select></div></div><p class="sub" id="ut" style="margin-bottom:0"></p></div><div class="card" id="ul"></div><div id="um"></div>';
  let t = 0;
  $("uq").oninput = (e) => { clearTimeout(t); t = setTimeout(() => { U.q = e.target.value.trim(); loadUsers(true); }, 300); };
  $("us").onchange = (e) => { U.sort = e.target.value; loadUsers(true); };
  $("ul").onclick = async (e) => {
    const b = e.target.closest("button[data-a]"); if (!b) return;
    const id = +b.closest(".u").dataset.id, u = U.rows.find((x) => x.id === id), a = b.dataset.a;
    if (!u) return;
    if (a === "delete") return askDelete(u);
    if (a === "block" && !confirm("Block " + u.name + "? They will be signed out everywhere and cannot sign in.")) return;
    b.disabled = true;
    try { await api("/api/admin/users", "POST", { id, action: a }); u.blocked = a === "block"; toast(a === "block" ? "Blocked." : "Unblocked."); paintUsers(); }
    catch (er) { toast(er.message); b.disabled = false; }
  };
  loadUsers(true);
}
function askDelete(u) {
  modal('<h3>Delete ' + esc(u.name) + '?</h3><p class="sub">This removes the account and everything the person has: videos, words, progress. It cannot be undone.<br>Type their e-mail address to confirm:</p>'
    + '<input type="email" id="dc" placeholder="' + esc(u.email) + '" autocomplete="off" autocapitalize="off"><p class="msg bad" id="dm"></p>'
    + '<div class="row" style="margin-top:12px"><button class="btn alt grow" id="dn">Cancel</button><button class="btn bad grow" id="dy" disabled>Delete</button></div>');
  const ok = () => $("dc").value.trim().toLowerCase() === u.email.toLowerCase();
  $("dc").oninput = () => { $("dy").disabled = !ok(); };
  $("dn").onclick = closeModal;
  $("dy").onclick = async () => {
    $("dy").disabled = true;
    try {
      await api("/api/admin/users", "POST", { id: u.id, action: "delete", confirm: $("dc").value });
      U.rows = U.rows.filter((x) => x.id !== u.id); U.total--; closeModal(); toast("Deleted."); if (tab === "users") paintUsers();
    } catch (er) { $("dm").textContent = er.message; $("dy").disabled = false; }
  };
}

/* ---------- ranking ---------- */
let rng = "7";
async function vRanking() {
  const my = ++rid;
  pg.innerHTML = '<div class="chips" id="rc">' + [["7", "7 days"], ["30", "30 days"], ["all", "All time"]].map((x) => '<button data-r="' + x[0] + '" class="' + (x[0] === rng ? "on" : "") + '">' + x[1] + "</button>").join("")
    + '</div><div class="card" id="rl">' + SPIN + '</div><p class="sub">Only you can see this list. Points are the study points people earn (answers, saved words, practice, video time). Blocked people are hidden.</p>';
  $("rc").onclick = (e) => { const b = e.target.closest("button"); if (b) { rng = b.dataset.r; vRanking(); } };
  let j; try { j = await api("/api/admin/ranking?range=" + rng); } catch (e) { return my === rid && ($("rl").innerHTML = '<p class="msg bad">' + esc(e.message) + "</p>"); }
  if (my !== rid) return;
  const top = j.rows.length ? j.rows[0].points : 1;
  $("rl").innerHTML = j.rows.length ? j.rows.map((r) => '<div class="rk' + (r.rank <= 3 ? " t3" : "") + '"><span class="no">' + r.rank + "</span><span><b>" + esc(r.name) + '</b><br><small style="grid-column:auto">' + esc(r.email) + "</small></span><b>" + num(Math.round(r.points)) + '</b><span class="bar"><i style="width:' + Math.max(2, Math.round(r.points / top * 100)) + '%"></i></span><small>' + r.days + " day" + (r.days === 1 ? "" : "s") + " studied · last " + dayTxt(r.last) + "</small></div>").join("")
    : '<p class="sub">Nobody has points in this time yet.</p>';
}

/* ---------- dictionary ---------- */
const W = { q: "", ai: false, page: 0, rows: [], more: false };
const G = { on: false, running: false, info: null, msg: "" };
function paintGen() {
  const i = G.info;
  if ($("gbtn")) { $("gbtn").textContent = G.on ? "Stop" : "Write the cards with AI"; $("gbtn").classList.toggle("alt", G.on); }
  if ($("gmsg")) $("gmsg").textContent = G.msg;
  if (i && $("gst")) {
    const tot = i.wait + i.done + i.failed;
    $("gst").innerHTML = "Waiting <b>" + num(i.wait) + "</b> · done <b>" + num(i.done) + "</b> · failed <b>" + num(i.failed) + "</b>" + (i.next && i.next.length ? "<br>Next: " + esc(i.next.join(", ")) : "");
    $("gbar").style.width = (tot ? Math.round(i.done / tot * 100) : 0) + "%";
    $("gretry").hidden = !i.failed; $("gretry").textContent = "Try the " + i.failed + " failed word(s) again";
  }
}
async function genLoop() {
  if (G.on) { G.on = false; G.msg = "Stopping…"; return paintGen(); }
  if (G.running) return toast("The last batch is still finishing. Wait a moment.");
  G.on = true; G.running = true; G.msg = "Working… keep this page open."; paintGen();
  let fails = 0, idle = 0;
  while (G.on) {
    let r;
    try { r = await api("/api/admin/generate", "POST", {}); fails = 0; }
    catch (e) {
      if (!token) break;
      if (e.status === 429 && /used up|switched off/i.test(e.message)) { G.msg = e.message; break; }
      if (++fails > 3) { G.msg = e.message + "\nStopped after several errors."; break; }
      G.msg = e.message + "\nTrying again in 20 seconds (" + fails + "/3)…"; paintGen();
      for (let t = 0; t < 80 && G.on; t++) await wait(250);
      continue;
    }
    G.info = r;
    if (r.busy) { G.msg = "Another batch is still running. Waiting…"; paintGen(); for (let t = 0; t < 12 && G.on; t++) await wait(250); continue; }
    if (r.finished || !r.wait) { G.msg = "All the words have a card now."; break; }
    idle = r.made || r.skipped ? 0 : idle + 1;
    if (idle >= 3) { G.msg = "Nothing was written. Stopped."; break; }
    G.msg = "Last batch: " + r.made + " card(s) written" + (r.skipped ? ", " + r.skipped + " skipped" : "") + ". Keep this page open.";
    paintGen();
    for (let t = 0; t < 6 && G.on; t++) await wait(250);
  }
  G.on = false; G.running = false; paintGen();
  if (tab === "dict" && $("wl")) loadWords(true);
}
function wordRow(w) {
  return '<div class="w" data-id="' + w.id + '"><div style="min-width:0"><b>' + esc(w.w) + '</b> <small class="sub">' + esc(w.pos) + "</small><br><span>" + esc(w.uz) + '</span></div><div class="l">' + esc(w.lvl || "") + (w.src === "ai" ? '<br><span class="badge ai">✨AI</span>' : "") + "</div></div>";
}
function paintWords() {
  $("wl").innerHTML = W.rows.length ? W.rows.map(wordRow).join("") : '<p class="sub">No words found.</p>';
  $("wm").innerHTML = W.more ? '<button class="btn alt" style="width:100%;margin-top:8px" id="wmore">Show more</button>' : "";
  const b = $("wmore"); if (b) b.onclick = () => { W.page++; loadWords(false); };
}
async function loadWords(reset) {
  if (!$("wl")) return;
  if (reset) { W.page = 0; W.rows = []; $("wl").innerHTML = SPIN; }
  const q = W.q, ai = W.ai, pg0 = W.page;
  let j; try { j = await api("/api/admin/vocab?q=" + encodeURIComponent(q) + (ai ? "&src=ai" : "") + "&page=" + pg0); } catch (e) { if ($("wl")) $("wl").innerHTML = '<p class="msg bad">' + esc(e.message) + "</p>"; return; }
  if (!$("wl") || q !== W.q || ai !== W.ai) return;
  W.rows = W.rows.concat(j.words); W.more = j.more; paintWords();
}
async function vDict() {
  const my = ++rid;
  pg.innerHTML = '<div class="card"><h3>Dictionary</h3><p class="sub" id="dsum">…</p></div>'
    + '<div class="card"><h3>1. Add a word list</h3><p class="sub">One English word on each line, the most important first (a CSV or TXT file is fine; only the first word of each line is used). For the NGSL list: download its CSV from newgeneralservicelist.org and choose the file here.</p>'
    + '<label for="ln">Name of the list</label><input type="text" id="ln" value="NGSL" maxlength="40">'
    + '<label for="lf">File (optional)</label><input type="file" id="lf" accept=".txt,.csv,.tsv,text/plain,text/csv">'
    + '<label for="lt">Or paste the words</label><textarea id="lt" placeholder="the&#10;of&#10;and&#10;…"></textarea>'
    + '<button class="btn" style="width:100%;margin-top:12px" id="la">Add the words to the queue</button><p class="msg" id="lm"></p></div>'
    + '<div class="card"><h3>2. Let AI write the cards</h3><p class="sub">Each batch writes up to 20 cards. The cards show a ✨AI badge until you check them. This page must stay open while it works (it stops when the daily limit in Settings is reached).</p>'
    + '<p class="sub" id="gst" style="color:var(--ink)">…</p><div class="prog"><i id="gbar"></i></div><p class="msg" id="gmsg"></p>'
    + '<div class="row" style="margin-top:10px"><button class="btn grow" id="gbtn">Write the cards with AI</button></div><button class="btn alt sm" id="gretry" style="margin-top:8px" hidden></button></div>'
    + '<div class="card"><h3>3. Check and fix the words</h3><div class="row"><div class="grow"><input type="search" id="wq" placeholder="Search a word" value="' + esc(W.q) + '"></div><button class="btn alt sm" id="wnew">+ New word</button></div>'
    + '<label style="display:flex;gap:8px;align-items:center;margin:10px 0 0;color:var(--ink)"><input type="checkbox" id="wai"' + (W.ai ? " checked" : "") + '> Only words written by AI (✨AI)</label><div id="wl" style="margin-top:6px"></div><div id="wm"></div></div>';
  $("gbtn").onclick = genLoop;
  $("gretry").onclick = async () => { try { G.info = await api("/api/admin/retry", "POST", {}); G.msg = ""; paintGen(); } catch (e) { toast(e.message); } };
  $("lf").onchange = async (e) => { const f = e.target.files[0]; if (!f) return; if (f.size > 3e6) { $("lm").textContent = "That file is too big."; return; } $("lt").value = await f.text(); $("lm").textContent = "Read " + f.name + ". Now press the button below."; if ($("ln").value === "NGSL" && !/ngsl/i.test(f.name) && /\w/.test(f.name)) $("ln").value = f.name.replace(/\.\w+$/, "").slice(0, 40); };
  $("la").onclick = async () => {
    $("la").disabled = true; $("lm").className = "msg"; $("lm").textContent = "Adding…";
    try {
      const r = await api("/api/admin/wordlist", "POST", { text: $("lt").value, name: $("ln").value });
      G.info = r; $("lt").value = ""; $("lf").value = ""; $("lm").className = "msg ok"; $("lm").textContent = "I read " + num(r.sent) + " words. " + num(r.wait) + " are waiting for a card (the others already have one).";
      paintGen(); loadSummary();
    } catch (e) { $("lm").className = "msg bad"; $("lm").textContent = e.message; }
    $("la").disabled = false;
  };
  let t = 0;
  $("wq").oninput = (e) => { clearTimeout(t); t = setTimeout(() => { W.q = e.target.value.trim(); loadWords(true); }, 300); };
  $("wai").onchange = (e) => { W.ai = e.target.checked; loadWords(true); };
  $("wnew").onclick = () => openEditor(0);
  $("wl").onclick = (e) => { const r = e.target.closest(".w"); if (r) openEditor(+r.dataset.id); };
  paintGen(); loadWords(true);
  try { const q = await api("/api/admin/queue"); if (my === rid) { G.info = q; paintGen(); } } catch (e) {}
  if (my === rid) loadSummary();
}
async function loadSummary() {
  try { const o = await api("/api/admin/overview"); if ($("dsum")) $("dsum").innerHTML = "In the dictionary: <b>" + num(o.dictionary.total) + "</b> words · written by AI and not checked yet: <b>" + num(o.dictionary.ai) + "</b>"; } catch (e) {}
}
async function openEditor(id) {
  let c = { w: "", pos: "noun", lvl: "", reg: "", ipa: "", uz: "", df: "", ex: "", exu: "", syn: [], note: "", forms: "", cats: "", ai: false };
  if (id) {
    modal(SPIN);
    try { c = (await api("/api/vocab/" + id)).card; } catch (e) { closeModal(); return toast(e.message); }
  }
  const sel = (k, opts, v) => '<select id="e_' + k + '">' + opts.map((o) => '<option value="' + esc(o) + '"' + (o === v ? " selected" : "") + ">" + (esc(o) || "—") + "</option>").join("") + "</select>";
  const inp = (k, label, v, max) => '<label for="e_' + k + '">' + label + '</label><input type="text" id="e_' + k + '" value="' + esc(v) + '" maxlength="' + max + '" autocomplete="off">';
  const area = (k, label, v, max) => '<label for="e_' + k + '">' + label + '</label><textarea id="e_' + k + '" maxlength="' + max + '" style="min-height:60px">' + esc(v) + "</textarea>";
  const pos = POS.includes(c.pos) ? POS : POS.concat(c.pos);
  modal("<h3>" + (id ? "Edit the word" : "New word") + (c.ai ? badge("✨AI", "ai") : "") + "</h3>"
    + '<form id="edf">' + inp("w", "English word or expression", c.w, 80)
    + '<div class="two"><div><label for="e_pos">Part of speech</label>' + sel("pos", pos, c.pos) + '</div><div><label for="e_lvl">Level</label>' + sel("lvl", ["", "A1", "A2", "B1", "B2", "C1", "C2"], c.lvl) + "</div></div>"
    + (id ? '<p class="sub" style="margin:6px 0 0">If you change the word or the part of speech, a new card is made and the old one is removed.</p>' : "")
    + inp("uz", "Uzbek meaning", c.uz, 200) + inp("ipa", "Pronunciation (IPA)", c.ipa, 80) + inp("df", "English definition", c.df, 300)
    + area("ex", "Example sentence", c.ex, 300) + area("exu", "Example in Uzbek", c.exu, 300)
    + inp("syn", "Synonyms (separate with commas)", (c.syn || []).join(", "), 160) + inp("forms", "Word forms (for example go — went — gone)", c.forms, 80) + area("note", "Tip in Uzbek", c.note, 300)
    + '<div class="two"><div><label for="e_reg">Style</label>' + sel("reg", ["", "formal", "spoken"], c.reg) + "</div><div></div></div>"
    + '<label style="display:flex;gap:8px;align-items:center;color:var(--ink);margin-top:12px"><input type="checkbox" id="e_ver" checked> I checked this card (removes the ✨AI badge)</label>'
    + '<p class="msg bad" id="em"></p><div class="row" style="margin-top:10px"><button type="button" class="btn alt grow" id="ec">Cancel</button><button class="btn grow" id="es">Save</button></div>'
    + (id ? '<button type="button" class="btn alt sm" id="ed2" style="margin-top:10px;color:var(--bad)">Delete this word</button>' : "") + "</form>");
  $("ec").onclick = closeModal;
  const send = async (actions, done) => {
    $("em").textContent = "";
    try { await api("/api/admin/apply", "POST", { actions, ai: false }); closeModal(); toast(done + " (you can undo it in Settings → History)"); if (tab === "dict") { loadWords(true); loadSummary(); } }
    catch (e) { $("em").textContent = e.message; }
  };
  if (id) $("ed2").onclick = () => { if (confirm("Delete “" + c.w + "” from the dictionary?")) send([{ type: "vocab_delete", ids: [id] }], "Deleted."); };
  $("edf").onsubmit = (e) => {
    e.preventDefault();
    const g = (k) => $("e_" + k).value.trim(), w = g("w"), ps = g("pos"), lvl = g("lvl"), ver = $("e_ver").checked;
    if (!w || !g("uz")) { $("em").textContent = "The English word and the Uzbek meaning are needed."; return; }
    const cats = String(c.cats || "").split(/\s+/).filter((x) => x && !/^lv_/.test(x) && !POS_TAGS.has(x) && !(ver && x === "ai"));
    const entry = { w, pos: ps, lvl, reg: g("reg"), ipa: g("ipa"), uz: g("uz"), df: g("df"), ex: g("ex"), exu: g("exu"), syn: g("syn").split(",").map((s) => s.trim()).filter(Boolean), note: g("note"), forms: g("forms"),
      cats: [lvl ? "lv_" + lvl.toLowerCase() : "", POS_TAG[ps] || "pos_other"].filter(Boolean).concat(cats) };
    const acts = [{ type: "vocab_upsert", entries: [entry], verified: ver }];
    if (id && (c.w.toLowerCase() !== w.toLowerCase() || c.pos !== ps)) acts.unshift({ type: "vocab_delete", ids: [id] });
    send(acts, "Saved.");
  };
}

/* ---------- the assistant ---------- */
const chat = [];
const EXAMPLES = ["Bugun nechta odam o‘qidi?", "Oxirgi 7 kunda nechta yangi odam qo‘shildi?", "Saytga e’lon qo‘y: Ertaga yangi so‘zlar qo‘shiladi", "“resilient” so‘zini lug‘atga qo‘sh", "Lug‘atda nechta so‘zni AI yozgan?"];
function paintChat() {
  const el = $("ch"); if (!el) return;
  el.innerHTML = chat.length ? chat.map((m, i) => {
    let h = '<div class="bub ' + m.role + '">' + esc(m.text);
    if (m.actions && m.actions.length) {
      h += '<div class="plan"><b>' + (m.state === "busy" ? "Working…" : m.state === "done" ? "Done" : m.state === "undone" ? "Undone" : m.state === "no" ? "Cancelled" : "I will do this if you confirm:") + "</b><ul>" + m.actions.map((a) => "<li>" + esc(a.summary) + "</li>").join("") + "</ul>";
      if (m.dropped) h += '<p class="sub">' + m.dropped + " thing(s) I asked for are not allowed and were removed.</p>";
      if (!m.state) h += '<div class="row"><button class="btn sm" data-i="' + i + '" data-do="ok">Confirm</button><button class="btn alt sm" data-i="' + i + '" data-do="no">Cancel</button></div>';
      if (m.state === "done") h += '<button class="btn alt sm" data-i="' + i + '" data-do="undo">Undo</button>';
      h += "</div>";
    }
    return h + "</div>";
  }).join("") : '<p class="sub">Ask about the numbers, or ask me to add words, change a word, show a message at the top of the site, or change a limit. I show you what I will do first, and you confirm. I can not change the code of the site, and I can not block or delete people (use the Users page).</p>';
  const last = el.lastElementChild; if (last && chat.length) last.scrollIntoView({ block: "nearest" });
}
function vAi() {
  rid++;
  pg.innerHTML = '<div class="chat" id="ch"></div><div class="card"><textarea id="am" placeholder="Write to the assistant (Uzbek is fine)…" style="min-height:70px"></textarea><div class="row" style="margin-top:8px"><button class="btn grow" id="asend">Send</button></div>'
    + '<div class="row" style="margin-top:10px">' + EXAMPLES.map((x) => '<button class="btn alt sm" data-x="' + esc(x) + '" style="font-weight:500">' + esc(x) + "</button>").join("") + "</div></div>";
  paintChat();
  const send = async () => {
    const t = $("am").value.trim(); if (!t || $("asend").disabled) return;
    const history = chat.filter((m) => !m.err).slice(-6).map((m) => ({ role: m.role, text: m.text }));
    chat.push({ role: "me", text: t }); $("am").value = ""; $("asend").disabled = true; $("asend").textContent = "Thinking…"; paintChat();
    try { const j = await api("/api/admin/ai", "POST", { message: t, history }); chat.push({ role: "ai", text: j.reply, actions: j.actions, dropped: j.dropped }); }
    catch (e) { chat.push({ role: "ai", text: e.message, err: true }); }
    if ($("asend")) { $("asend").disabled = false; $("asend").textContent = "Send"; paintChat(); }
  };
  $("asend").onclick = send;
  $("am").onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send(); };
  pg.onclick = async (e) => {
    const x = e.target.closest("[data-x]"); if (x) { $("am").value = x.dataset.x; $("am").focus(); return; }
    const b = e.target.closest("[data-do]"); if (!b) return;
    const m = chat[+b.dataset.i], d = b.dataset.do;
    if (d === "no") { m.state = "no"; return paintChat(); }
    if (m.state === "busy" || (d === "ok" && m.state) || (d === "undo" && m.state !== "done")) return; // a second tap must not do it twice
    const before = m.state; m.state = "busy"; paintChat();
    try {
      if (d === "ok") { const r = await api("/api/admin/apply", "POST", { actions: m.actions.map((a) => { const o = { ...a }; delete o.summary; return o; }), ai: true }); m.state = "done"; m.logId = r.id; toast("Done."); }
      else { await api("/api/admin/undo", "POST", { id: m.logId }); m.state = "undone"; toast("Undone."); }
    } catch (er) { m.state = before; toast(er.message); }
    paintChat();
  };
}

/* ---------- settings ---------- */
async function vSettings() {
  const my = ++rid; pg.innerHTML = SPIN;
  let s, l; try { [s, l] = await Promise.all([api("/api/admin/settings"), api("/api/admin/log")]); } catch (e) { return my === rid && fail(e); }
  if (my !== rid) return;
  const v = s.settings, info = s.info;
  const nums = ["vai_max", "asr_cap", "gen_calls"].map((k) => '<label for="s_' + k + '">' + esc(info[k].about) + "</label><input type=\"number\" id=\"s_" + k + '" min="' + info[k].min + '" max="' + info[k].max + '" value="' + esc(v[k]) + '">').join("");
  pg.innerHTML = '<div class="card"><h3>Message at the top of the site</h3><p class="sub">Everybody sees it when they open the site, and each person can close it.</p><textarea id="s_ann" maxlength="300" placeholder="For example: New words were added today!">' + esc(v.announce) + '</textarea>'
    + '<div class="row" style="margin-top:8px"><button class="btn grow" id="s_pub">Show it</button><button class="btn alt grow" id="s_clr">Remove it</button></div></div>'
    + '<div class="card"><h3>Limits</h3><p class="sub">They protect the free plans. Changes work at once.</p>' + nums
    + '<label for="s_signup_open">' + esc(info.signup_open.about) + '</label><select id="s_signup_open"><option value="1"' + (v.signup_open ? " selected" : "") + '>Sign-up is open</option><option value="0"' + (v.signup_open ? "" : " selected") + '>Sign-up is closed</option></select>'
    + '<button class="btn" style="width:100%;margin-top:12px" id="s_save">Save the limits</button></div>'
    + '<div class="card"><h3>Credit line</h3><p class="sub">' + esc(info.attr.about) + '</p><input type="text" id="s_attr" maxlength="400" value="' + esc(v.attr) + '"><button class="btn" style="width:100%;margin-top:12px" id="s_attrs">Save</button></div>'
    + '<div class="card"><h3>History</h3><p class="sub">Every change made here or by the assistant. You can undo it.</p><div id="s_log">' + (l.log.length ? l.log.map((x) => '<div class="log' + (x.undone ? " und" : "") + '"><div>' + esc(x.summary).replace(/\n/g, "<br>") + "<small>" + msTxt(x.ts) + (x.ai ? " · assistant" : "") + (x.undone ? " · undone" : "") + "</small></div>" + (x.undone ? "" : '<button class="btn alt sm" data-u="' + x.id + '">Undo</button>') + "</div>").join("") : '<p class="sub">Nothing yet.</p>') + "</div></div>";
  const apply = async (actions, ok) => {
    try { await api("/api/admin/apply", "POST", { actions, ai: false }); toast(ok); vSettings(); }
    catch (e) { toast(e.message); }
  };
  $("s_pub").onclick = () => { const t = $("s_ann").value.trim(); if (!t) return toast("Write the message first."); apply([{ type: "announce_set", text: t }], "The message is on the site."); };
  $("s_clr").onclick = () => apply([{ type: "announce_clear" }], "The message was removed.");
  $("s_save").onclick = () => {
    const acts = ["vai_max", "asr_cap", "gen_calls", "signup_open"].filter((k) => String($("s_" + k).value) !== String(v[k]) && $("s_" + k).value !== "").map((k) => ({ type: "setting_set", key: k, value: +$("s_" + k).value }));
    if (!acts.length) return toast("Nothing changed."); apply(acts, "Saved.");
  };
  $("s_attrs").onclick = () => { if ($("s_attr").value.trim() === v.attr) return toast("Nothing changed."); apply([{ type: "setting_set", key: "attr", value: $("s_attr").value }], "Saved."); };
  $("s_log").onclick = async (e) => {
    const b = e.target.closest("[data-u]"); if (!b) return; b.disabled = true;
    try { await api("/api/admin/undo", "POST", { id: +b.dataset.u }); toast("Undone."); vSettings(); } catch (er) { toast(er.message); b.disabled = false; }
  };
}

/* ---------- a window on top of the page ---------- */
function modal(html) { $("edc").innerHTML = html; $("ed").hidden = false; }
function closeModal() { $("ed").hidden = true; $("edc").innerHTML = ""; }
$("ed").addEventListener("click", (e) => { if (e.target === $("ed")) closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("ed").hidden) closeModal(); });

boot();
})();
