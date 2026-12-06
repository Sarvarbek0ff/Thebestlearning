"use strict";

/* ================= swipe left / right between Videos, My words and Profile (like Telegram) ================= */
const TABS = ["videos", "words", "vocab", "profile"];
// for the swipes the Vocabulary page is two pages: Search and Categories
const PAGES = ["videos", "words", "search", "cats", "profile"];
const curPage = () => { const t = curTab(); return t === "vocab" ? (V.mode === "cats" ? "cats" : "search") : t; };
const curTab = () => { const v = document.querySelector(".view.cur"); return v ? v.id.slice(2) : "videos"; };
function nav(v) {
  const from = TABS.indexOf(curTab()), to = TABS.indexOf(v);
  go(v);
  if (from === to || v === "vocab") return; // the Vocabulary page has a fixed search bar: a sliding page would carry it along
  const el = $("v-" + v); el.classList.remove("sl", "sr"); void el.offsetWidth; el.classList.add(to > from ? "sl" : "sr");
}
document.querySelectorAll("#nav button").forEach((b) => (b.onclick = () => nav(b.dataset.v)));
$("pill").onclick = () => nav("words");
let sw = null;
document.addEventListener("touchstart", (e) => {
  const p = e.touches[0];
  if ($("app").hidden || e.touches.length !== 1 || e.target.closest("input,select,textarea,#bar,#tip,#stage.fs") || document.querySelector(".modal:not([hidden])") || p.clientX < 24 || p.clientX > innerWidth - 24) { sw = null; return; }
  sw = { x: p.clientX, y: p.clientY, t: Date.now() };
}, { passive: true });
document.addEventListener("touchend", (e) => {
  if (!sw) return;
  const p = e.changedTouches[0], dx = p.clientX - sw.x, dy = p.clientY - sw.y, s0 = sw; sw = null;
  if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8 || Date.now() - s0.t > 700) return;
  if (curTab() === "vocab") { // inside a list or a word card the swipe to the right goes back first
    if (dx > 0 && vocBack()) return;
    if (dx < 0 && (V.cat || V.open)) return;
  }
  const n = PAGES.indexOf(curPage()) + (dx < 0 ? 1 : -1);
  if (n < 0 || n >= PAGES.length) return;
  if (PAGES[n] === "search" || PAGES[n] === "cats") vocShow(PAGES[n]); else nav(PAGES[n]);
}, { passive: true });
document.addEventListener("touchcancel", () => { sw = null; }, { passive: true });

/* ================= today: daily goal, streak, cards due ================= */
const DAYMS = 864e5;
const pts = (t) => t.ans + t.saved + Math.floor(t.watch / 60) + (t.prac || 0); // 1 point = a card answered, a word saved, a minute of video, or a correct practice answer
const dayEnd = () => { let e = tdy ? tdy.start + DAYMS : nowMs() + DAYMS; while (e <= nowMs()) e += DAYMS; return e; }; // when the study day ends (04:00)
function dueCounts(list) { // how many cards a study session would show (daily limits and one card per word, see review.js)
  const q = buildQueue(list), n = q.N.length, l = q.L.length, r = q.R.length;
  return { n, l, r, total: n + l + r };
}
function paintToday() {
  if (tdy && nowMs() >= tdy.start + DAYMS) tdy = rollDay(tdy);
  const t = tdy, chip = $("stk");
  chip.hidden = !t; $("tday").hidden = !t || !$("stage").hidden;
  if (!t) return;
  const p = pts(t), done = p >= t.goal, q = dueCounts(cards);
  chip.classList.toggle("off", !t.active); $("sk").textContent = t.streak;
  $("rf").style.strokeDashoffset = String(113.1 * (1 - Math.min(1, p / t.goal)));
  $("ring").classList.toggle("full", done); $("rn").textContent = p;
  $("rt").textContent = done ? "Daily goal reached 🎯" : "Daily goal";
  $("rs").textContent = (done ? p + " points today" : p + " of " + t.goal + " points")
    + (t.streak ? " · 🔥 " + t.streak + "-day streak" + (t.active ? "" : ". Do one thing today to keep it.") : t.active ? "" : ". Learn something today to start a streak.");
  $("trv").hidden = !q.total; $("trv").textContent = "Review " + q.total;
  $("s3").textContent = t.streak; $("s4").textContent = t.best;
  document.querySelectorAll("#gl .chip").forEach((b) => b.classList.toggle("on", +b.dataset.goal === t.goal));
}
function setToday(t) {
  if (!t) return;
  const was = tdy, same = was && was.day === t.day;
  tdy = t; paintToday();
  if (!same) return;
  const before = pts(was), now = pts(t);
  if (now > before && before < was.goal && now >= t.goal) toast("🎯 Daily goal reached!");
  else if (!was.active && t.active) { const c = $("stk"); c.classList.remove("pop"); void c.offsetWidth; c.classList.add("pop"); toast("🔥 " + t.streak + "-day streak!"); }
}
async function refreshToday() { try { const m = await api("/api/me"); stats = m.stats; setToday(m.today); paintStats(); } catch (e) {} }
$("trv").onclick = () => startReview(0);
$("stk").onclick = () => nav("profile");
$("gl").innerHTML = [5, 10, 20, 30, 50].map((n) => '<button class="chip" data-goal="' + n + '">' + n + "</button>").join("");
$("gl").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-goal]"); if (!b) return;
  try { const j = await api("/api/goal", "PUT", { goal: +b.dataset.goal }); setToday(j.today); toast("Daily goal: " + j.today.goal + " points"); } catch (err) { toast(err.message); }
});

/* ================= continue watching + video progress ================= */
const resumeAt = (key) => { const r = recent.find((v) => v.key === key); return r && r.pos > 5 && !(r.dur && r.pos > r.dur - 8) ? r.pos : 0; };
function paintCont() {
  paintAna(); paintInst();
  const box = $("cont"); box.hidden = !recent.length || !$("stage").hidden;
  if (box.hidden) return;
  $("contl").innerHTML = recent.slice(0, 8).map((v, i) => {
    const fin = v.dur && v.pos > v.dur - 8, pct = fin ? 100 : v.dur ? Math.min(100, Math.round((v.pos / v.dur) * 100)) : 0;
    const th = v.kind === "yt" ? '<img alt="" loading="lazy" src="https://i.ytimg.com/vi/' + esc(v.key) + '/mqdefault.jpg">' : "▶";
    const sub = fin ? "Watched ✓" : v.pos > 5 ? "Continue at " + fmt(v.pos) + (v.dur ? " / " + fmt(v.dur) : "") : "Not started";
    const sv = v.kind !== "yt" && OPFS && savedMeta(v.key);
    return '<button class="cv" data-i="' + i + '"><span class="th">' + th + '</span><span class="ct"><b>' + esc(v.title || (v.kind === "yt" ? "YouTube video" : "Video")) + "</b><span>" + sub + (v.kind === "yt" ? "" : sv ? " · saved on this phone" : " · pick the file again") + '</span><span class="bar"><i style="width:' + pct + '%"></i></span></span></button>';
  }).join("");
}
$("contl").addEventListener("click", (e) => {
  const b = e.target.closest(".cv"), v = b && recent[+b.dataset.i]; if (!v) return;
  if (v.kind === "yt") { $("url").value = "https://youtu.be/" + v.key; $("goyt").click(); return; }
  openRecentFile(v);
});
$("closev").onclick = () => { resetStage(); paintToday(); paintCont(); loadAna(); };

/* ================= saved copies of videos (the private storage of this site on the phone: OPFS) =================
   A video you open is copied there once, so "Continue watching" can reopen it in ONE tap, at the second where it stopped,
   without the gallery. If there is no copy (or the browser cleared it) the file is asked again and checked: it must be the same file. */
const OPFS = !!(navigator.storage && navigator.storage.getDirectory);
const svGet = () => { try { return JSON.parse(ls.get("tbl_saved") || "{}") || {}; } catch (e) { return {}; } };
const svSet = (o) => ls.set("tbl_saved", JSON.stringify(o));
const savedMeta = (key) => svGet()[key] || null;
const hashKey = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); };
const mb = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + " GB" : Math.max(1, Math.round(n / 1e6)) + " MB");
let copying = null, pendingKey = null;
async function keepCopy(f, key) {
  if (!OPFS || savedMeta(key) || copying === key) return;
  const mark = (t) => { const el = $("savest"); el.hidden = !t; el.textContent = t || ""; };
  let root = null, name = "";
  copying = key;
  try {
    if (navigator.storage.estimate) { const e = await navigator.storage.estimate(); if (e.quota && e.quota - (e.usage || 0) < f.size + 80e6) { toast("Not enough space to keep a copy of this video."); return; } }
    if (navigator.storage.persist) navigator.storage.persist().catch(() => {});
    name = "v" + hashKey(key) + "_" + f.size;
    mark("Saving a copy on this phone, so you can reopen it in one tap…");
    root = await navigator.storage.getDirectory();
    const fh = await root.getFileHandle(name, { create: true }), w = await fh.createWritable();
    await f.stream().pipeTo(w);
    const all = svGet(); all[key] = { n: f.name, s: f.size, t: f.type || "video/mp4", m: f.lastModified || 0, f: name, at: Date.now() }; svSet(all);
    toast("Saved on this phone ✓"); paintCont();
  } catch (e) { if (root && name) { try { await root.removeEntry(name); } catch (x) {} } }
  finally { copying = null; mark(""); }
}
async function openRecentFile(v) {
  const m = savedMeta(v.key);
  if (m && OPFS) {
    try {
      const root = await navigator.storage.getDirectory(), blob = await (await root.getFileHandle(m.f)).getFile();
      if (blob.size === m.s) return startFile(new File([blob], m.n, { type: m.t, lastModified: m.m }));
    } catch (e) {}
    const all = svGet(); delete all[v.key]; svSet(all); paintCont(); // the copy is gone (storage was cleared)
  }
  pendingKey = v;
  status("Pick “" + (v.title || "the same file") + "” again to continue.");
  $("rfile").click();
}
$("rfile").onchange = (e) => {
  const f = e.target.files[0], v = pendingKey; e.target.value = ""; pendingKey = null;
  if (!f) return;
  if (v && "file:" + f.name + ":" + f.size !== v.key) { const msg = "That is a different file. Please pick “" + (v.title || "the video you closed") + "”."; status(msg, "bad"); return toast(msg); }
  startFile(f);
};
async function paintSaved() {
  const card = $("svc"); card.hidden = !OPFS;
  if (!OPFS) return;
  const all = svGet(), keys = Object.keys(all), tot = keys.reduce((n, k) => n + (all[k].s || 0), 0);
  $("svt").textContent = keys.length ? keys.length + " video" + (keys.length === 1 ? "" : "s") + " · " + mb(tot) + ". Open them in one tap from Home → Continue watching." : "Videos you open are kept here, so you can reopen them in one tap.";
  $("svl").innerHTML = keys.map((k) => '<div class="r"><span>' + esc(all[k].n) + "</span><small>" + mb(all[k].s || 0) + '</small><button data-k="' + esc(k) + '">Remove</button></div>').join("");
}
$("svl").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-k]"); if (!b) return;
  const all = svGet(), m = all[b.dataset.k]; if (!m) return;
  try { const root = await navigator.storage.getDirectory(); await root.removeEntry(m.f); } catch (x) {}
  delete all[b.dataset.k]; svSet(all); paintSaved(); paintCont(); toast("Removed from this phone");
});

let pAcc = 0, pLast = 0, pSent = 0; // seconds watched since the last save, last tick, last save
function flush(ka) { // save the place where the video stopped and the seconds watched (they count for the daily goal and the streak)
  const c = cur; if (!c || !token || !c.key) return;
  const watch = Math.round(pAcc); pAcc = 0;
  let pos = 0, dur = 0;
  try { pos = time() || 0; dur = (kind === "yt" ? (yt && yt.getDuration ? yt.getDuration() : 0) : player.duration) || 0; } catch (e) {}
  if (!(pos >= 1) && !watch) return;
  const body = { watch };
  if (pos >= 1) { body.key = c.key; body.pos = pos; body.dur = dur; const r = recent.find((v) => v.key === c.key); if (r) { r.pos = pos; if (dur) r.dur = dur; } }
  fetch("/api/progress", { method: "PUT", keepalive: !!ka, headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify(body) })
    .then((x) => (x.ok ? x.json() : null)).then((j) => { if (j && j.today) setToday(j.today); }).catch(() => {});
}
setInterval(() => {
  if (!cur || $("app").hidden || $("stage").hidden) { pLast = 0; return; }
  const now = Date.now();
  if (playing()) {
    if (pLast) pAcc += Math.min(3, (now - pLast) / 1000); else pSent = now;
    pLast = now;
    if (now - pSent >= 15000) { pSent = now; flush(); }
  } else if (pLast) { pLast = 0; flush(); } // just paused: save the place
  if (cur.yt && cur.done && !cur.titled && yt && yt.getVideoData) { // give a YouTube video its real title once the player knows it
    const d = yt.getVideoData();
    if (d && d.title) { cur.titled = true; api("/api/videos", "POST", { kind: "yt", key: cur.key, title: d.title }).then((j) => { recent = j.videos || recent; }).catch(() => {}); }
  }
}, 1000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flush(true);
  else if (tdy && nowMs() >= tdy.start + DAYMS) refreshToday(); // a new study day started while the page was open
});
addEventListener("pagehide", () => flush(true));

/* ================= fast translation ================= */
// The words of the active line (and the next one) are fetched in the background while the video plays,
// so a tap finds the meaning ready. A line is only fetched after it has been active for 0.7 s (no spam while scrubbing).
let warmT = 0;
function warm(i) {
  clearTimeout(warmT);
  warmT = setTimeout(() => { if (ai === i && playing()) { if (segs[i]) prefetch(segs[i]); if (segs[i + 1]) prefetch(segs[i + 1]); } }, 700);
}
// A tap on a word that is not ready yet: ask for this one word (short, fast) AND for the whole line; the first answer wins.
function quickWord(k, g, ck) {
  const one = api("/api/translate", "POST", { word: k, sentence: g.text }).then((r) => { if (!r.meaning) throw new Error("The translator returned nothing."); trc[ck] = trc[ck] || r.meaning; return trc[ck]; });
  const line = prefetch(g).then(() => { if (!trc[ck]) throw new Error("not in the line"); return trc[ck]; });
  return Promise.any([one, line]).catch((agg) => { throw (agg && agg.errors && agg.errors[0]) || agg; });
}
