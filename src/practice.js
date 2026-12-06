"use strict";

/* ================= Practice: fill the blank, match pairs, listen & type, say it =================
   Practice does NOT touch the review schedule (that stays with "Repeat words"). Every correct answer is 1 point for the daily goal
   and the streak, up to 10 a day (the server counts and limits them). */
let pz = null, rec = null;
const PX = '<button class="cx" id="prx" aria-label="Close">×</button>';
const n2 = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const wordsOf = (d) => cards.filter((c) => c.dir === 0 && c.deck === d);
const lev = (a, b) => { let p = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { const q = [i]; for (let j = 1; j <= b.length; j++) q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = q; } return p[b.length]; };
const canSpeak = () => "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
const canMic = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
const PH = new Set(["someone's", "someone", "somebody", "somebody's", "sth", "sb", "something", "one's", "your"]);
function blankOf(c) { // the saved word inside its sentence (walk -> "walked", go -> "went", give up -> "gave up"), or null when the sentence does not contain it
  const s = c.sentence; if (!s) return null;
  const w = c.front.trim(), E = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), alpha = (t) => /^[A-Za-z]+$/.test(t);
  const re = (p) => new RegExp("(^|[^A-Za-z'])(" + p + ")(?=$|[^A-Za-z'])", "i");
  let m = s.match(re(E(w)));
  if (!m) {
    const t = w.split(/\s+/), irr = (V.irr[t[0].toLowerCase()] || []).map(E);
    const first = alpha(t[0]) ? "(?:" + [E(t[0]) + "[a-z]{0,4}"].concat(irr).join("|") + ")" : E(t[0]);
    if (t.length === 1) m = alpha(w) ? s.match(re(first)) : null;
    else {
      const gap = "(?:[A-Za-z']+\\s+){0,2}", rest = t.slice(1).map((x) => (PH.has(x.toLowerCase()) ? "[A-Za-z']+" : alpha(x) ? E(x) + "(?:s|es|ed|ing)?" : E(x)));
      try { m = s.match(re(first + "\\s+" + gap + rest.join("\\s+(?:[A-Za-z']+\\s+)?"))); } catch (e) { m = null; }
    }
  }
  if (!m) return null;
  const at = m.index + m[1].length;
  return { pre: s.slice(0, at), ans: m[2], post: s.slice(at + m[2].length) };
}
const MODES = [["mix", "🎯", "Mix", "A bit of everything"], ["fill", "✏️", "Fill the blank", "Finish the sentence with the missing word"], ["match", "🔗", "Match pairs", "Connect English words with their meanings"], ["dict", "🎧", "Listen & type", "Hear the word and write it"], ["say", "🎤", "Say it", "AI checks that you can be understood"]];
function modeWhy(m, ws, fills) {
  if (!ws) return "Add words to this deck first";
  if (m === "fill" && !fills) return "Needs a saved word with an example sentence";
  if (m === "match" && ws < 2) return "Needs at least 2 words";
  if (m === "dict" && !canSpeak()) return "This browser cannot speak English";
  if (m === "say" && !canMic()) return "This browser cannot use the microphone";
  if (m === "mix" && ws < 2 && !fills && !canSpeak()) return "Add more words first";
  return "";
}
function openPractice(deck) { pz = { deck, items: [], i: 0, ok: 0, tot: 0, pend: 0, log: {}, mode: "mix", cur: null, done: false }; $("prm").hidden = false; pzMenu(); }
const pzLog = (type, ok, tot) => { const x = pz.log[type] || (pz.log[type] = [0, 0]); x[0] += ok; x[1] += tot; }; // per exercise type, for the analysis
function closePractice() {
  if (pz) pzSend();
  if (rec) { try { rec.stop(); } catch (e) {} }
  try { speechSynthesis.cancel(); } catch (e) {}
  $("prm").hidden = true; pz = null; renderWords(); paintToday();
}
function pzMenu() {
  const ws = wordsOf(pz.deck), fills = ws.filter(blankOf).length, t = tdy, left = t ? Math.max(0, t.pracMax - (t.prac || 0)) : 0;
  $("pr").innerHTML = PX + "<h3>" + esc(deckName(pz.deck)) + ' · Practice</h3><p class="sub" style="margin:0">Practice does not change your review schedule. '
    + (left ? "You can still earn " + left + " point" + (left === 1 ? "" : "s") + " today (1 per correct answer)." : "Today’s 10 practice points are done 🎯 You can still practise for fun.") + '</p><div class="pm">'
    + MODES.map((m) => { const why = modeWhy(m[0], ws.length, fills); return '<button data-m="' + m[0] + '"' + (why ? " disabled" : "") + '><span class="ic">' + m[1] + "</span><span><b>" + m[2] + "</b><small>" + (why || m[3]) + "</small></span></button>"; }).join("") + "</div>";
}
function buildItems(mode) {
  const ws = shuffle(wordsOf(pz.deck)), fills = ws.map((c) => ({ c, b: blankOf(c) })).filter((x) => x.b), items = [];
  const pairs = (a) => (a.length >= 2 ? [{ t: "match", cs: a }] : []);
  if (mode === "fill") fills.slice(0, 8).forEach((x) => items.push({ t: "fill", c: x.c, b: x.b }));
  else if (mode === "dict") ws.slice(0, 8).forEach((c) => items.push({ t: "dict", c }));
  else if (mode === "say") ws.slice(0, 6).forEach((c) => items.push({ t: "say", c }));
  else if (mode === "match") { items.push(...pairs(ws.slice(0, 6))); items.push(...pairs(ws.slice(6, 12))); }
  else {
    items.push(...pairs(ws.slice(0, 5)));
    const rest = fills.slice(0, 4).map((x) => ({ t: "fill", c: x.c, b: x.b })), used = new Set(rest.map((x) => x.c.id));
    const dict = canSpeak() ? ws.filter((c) => !used.has(c.id)).slice(0, 4).map((c) => ({ t: "dict", c })) : [];
    items.push(...shuffle(rest.concat(dict)));
  }
  return items;
}
function pzStart(mode) {
  pz.mode = mode; pz.items = buildItems(mode); pz.i = 0; pz.ok = 0; pz.tot = 0;
  if (!pz.items.length) return toast("Nothing to practise here yet.");
  pzDraw();
}
const pzHead = () => PX + '<div class="pt"><span>' + (pz.i + 1) + " / " + pz.items.length + "</span><span>✓ " + pz.ok + '</span></div><div class="pb"><i style="width:' + Math.round((pz.i / pz.items.length) * 100) + '%"></i></div>';
const pzIn = '<input id="pin" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" style="margin-top:12px">';
function pzDraw() {
  if (!pz) return;
  const it = pz.items[pz.i]; if (!it) return pzFinish();
  pz.cur = it; pz.done = false; const r = $("pr");
  if (it.t === "fill") {
    r.innerHTML = pzHead() + '<p class="sub" style="margin-bottom:4px">Fill in the blank</p><p class="pq">' + esc(it.b.pre) + "<u>_____</u>" + esc(it.b.post) + '</p><p class="hint">Meaning: <b>' + esc(it.c.back) + "</b></p>" + pzIn
      + '<div id="pfb"></div><div class="row" id="prow"><button class="btn alt" id="pskip">I don’t know</button><button class="btn" id="pchk">Check</button></div>';
    $("pin").placeholder = "Type the missing word";
  } else if (it.t === "dict") {
    r.innerHTML = pzHead() + '<p class="sub" style="margin-bottom:4px">Listen and type what you hear</p><div class="row"><button class="btn alt" id="pplay">🔊 Play</button><button class="btn alt" id="pslow">🐢 Slow</button></div>' + pzIn
      + '<div id="pfb"></div><div class="row" id="prow"><button class="btn alt" id="pskip">I don’t know</button><button class="btn" id="pchk">Check</button></div>';
    $("pin").placeholder = "Type the word"; setTimeout(() => say(it.c.front, 0.8), 250);
  } else if (it.t === "say") {
    r.innerHTML = pzHead() + '<p class="sub" style="margin-bottom:0">Say this word</p><div class="pq big">' + esc(it.c.front) + '<button class="say2" id="pplay" aria-label="Listen">🔊</button></div><p class="hint">Meaning: <b>' + esc(it.c.back) + '</b></p>'
      + '<button class="mic" id="pmic" aria-label="Record">🎤</button><p class="hint" id="pst" style="text-align:center">Tap the microphone, say the word, tap again.</p><div id="pfb"></div><p class="hint" id="ptp"></p><div class="row" id="prow"><button class="btn alt" id="pskip">Skip</button></div>';
  } else {
    const cs = it.cs, Lc = shuffle(cs), Rc = shuffle(cs); pz.m = { sel: null, left: cs.length, bad: {}, clean: 0 };
    r.innerHTML = pzHead() + '<p class="sub" style="margin-bottom:0">Match the pairs</p><div class="mt" id="mt">' + Lc.map((c, k) => '<button data-s="e" data-id="' + c.id + '">' + esc(c.front) + '</button><button data-s="u" data-id="' + Rc[k].id + '">' + esc(Rc[k].back) + "</button>").join("") + '</div><div id="pfb"></div><div class="row" id="prow"></div>';
  }
  setTimeout(() => { const i = $("pin"); if (i && !pz.done) i.focus(); }, 60);
}
function pzResult(ok, html) { // show the answer and the Next button
  if (!pz || pz.done) return;
  pz.done = true; pz.tot++; if (ok) { pz.ok++; pz.pend++; }
  if (pz.cur) pzLog(pz.cur.t, ok ? 1 : 0, 1);
  const fb = $("pfb"); fb.className = "pf " + (ok ? "ok" : "no"); fb.innerHTML = html;
  const last = pz.i + 1 >= pz.items.length, pin = $("pin"); if (pin) pin.readOnly = true;
  $("prow").innerHTML = '<button class="btn" id="pnext">' + (last ? "Finish" : "Next") + "</button>";
  const nx = $("pnext"); if (nx) nx.focus();
}
function pzCheck(skip) {
  const it = pz && pz.cur, pin = $("pin"); if (!it || pz.done) return;
  const v = n2(pin ? pin.value : "");
  if (!skip && !v) return pin && pin.focus();
  if (it.t === "fill") {
    const ok = !skip && (v === n2(it.b.ans) || v === n2(it.c.front));
    pzResult(ok, ok ? "✓ Correct!" + (n2(it.b.ans) !== n2(it.c.front) ? " (" + esc(it.b.ans) + ")" : "") : "✗ The answer is <b>" + esc(it.b.ans) + "</b>");
  } else {
    const ok = !skip && v === n2(it.c.front);
    pzResult(ok, (ok ? "✓ Correct! " : "✗ It was <b>" + esc(it.c.front) + "</b>. ") + "— " + esc(it.c.back));
  }
}
function pzNext() { if (!pz) return; pz.i++; pzDraw(); }
async function pzSend() { // only this sends points to the server
  if (!pz || (!pz.pend && !Object.keys(pz.log).length)) return 0;
  const n = pz.pend, log = Object.entries(pz.log).map(([type, [ok, tot]]) => ({ type, ok, tot })); pz.pend = 0; pz.log = {};
  try { const j = await api("/api/practice", "POST", { correct: n, log }); setToday(j.today); return j.added; } catch (e) { return 0; }
}
async function pzFinish() {
  const added = await pzSend(); if (!pz) return;
  const t = tdy;
  $("pr").innerHTML = PX + '<div class="fin"><div class="big">🎉</div><h2>Practice done</h2><p class="sub">' + pz.ok + " correct out of " + pz.tot
    + (added ? "<br>+" + added + " point" + (added === 1 ? "" : "s") + " for today’s goal" : pz.ok ? "<br>You reached today’s practice limit (" + (t ? t.pracMax : 10) + " points). Keep practising for fun!" : "")
    + '</p><div class="row"><button class="btn alt" id="pagain">Practice menu</button><button class="btn" id="pdone">Done</button></div></div>';
}
/* match pairs */
function pzMatch(b) {
  const m = pz.m, s = b.dataset.s, id = +b.dataset.id;
  if (s === "e") { const c = cards.find((x) => x.id === id); if (c) say(c.front); }
  if (!m.sel || m.sel.s === s) { if (m.sel) m.sel.b.classList.remove("sel"); b.classList.add("sel"); m.sel = { s, id, b }; return; }
  const a = m.sel; m.sel = null; a.b.classList.remove("sel");
  if (a.id === id) {
    a.b.classList.add("ok"); b.classList.add("ok"); a.b.disabled = b.disabled = true; m.left--;
    if (!m.bad[id]) m.clean++;
    if (!m.left) {
      const n = pz.items[pz.i].cs.length; pz.tot += n; pz.ok += m.clean; pz.pend += m.clean; pz.done = true; pzLog("match", m.clean, n);
      const fb = $("pfb"); fb.className = "pf " + (m.clean === n ? "ok" : "no"); fb.innerHTML = m.clean === n ? "✓ All pairs without a mistake!" : m.clean + " of " + n + " pairs without a mistake";
      $("prow").innerHTML = '<button class="btn" id="pnext">' + (pz.i + 1 >= pz.items.length ? "Finish" : "Next") + "</button>";
    }
  } else {
    m.bad[a.id] = m.bad[id] = true; a.b.classList.add("no"); b.classList.add("no");
    setTimeout(() => { a.b.classList.remove("no"); b.classList.remove("no"); }, 380);
  }
}
/* say it: record, send to the speech recognizer, compare with the word */
const sayMatch = (target, heard) => {
  const tw = n2(target), hw = n2(heard); if (!hw) return false;
  if (hw === tw || (" " + hw + " ").includes(" " + tw + " ")) return true;
  if (!tw.includes(" ")) return hw.split(" ").some((t) => t === tw || (tw.length >= 5 && lev(t, tw) <= 1));
  return tw.length >= 6 && lev(hw, tw) <= 2;
};
async function to16k(blob) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  let ab; try { ab = await ctx.decodeAudioData(await blob.arrayBuffer()); } finally { try { ctx.close(); } catch (e) {} }
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(ab.duration * 16000)), 16000), s = off.createBufferSource();
  s.buffer = ab; s.connect(off.destination); s.start();
  return (await off.startRendering()).getChannelData(0);
}
async function micToggle() {
  if (rec) { try { rec.stop(); } catch (e) {} return; }
  const st = (t) => { const el = $("pst"); if (el) el.textContent = t; };
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } }); }
  catch (e) { return st("The microphone is blocked. Allow it in the browser settings, then try again."); }
  const mr = new MediaRecorder(stream), parts = []; let tm = 0;
  rec = mr; $("pmic").classList.add("rec"); st("Listening… tap again when you are done.");
  mr.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
  mr.onstop = () => { clearTimeout(tm); stream.getTracks().forEach((t) => t.stop()); rec = null; const m = $("pmic"); if (m) m.classList.remove("rec"); pzHear(new Blob(parts, { type: mr.mimeType || "audio/webm" })); };
  mr.start(); tm = setTimeout(() => { if (rec === mr) { try { mr.stop(); } catch (e) {} } }, 5000);
}
async function pzHear(blob) {
  const it = pz && pz.cur; if (!it || it.t !== "say" || pz.done) return;
  const st = (t) => { const el = $("pst"); if (el) el.textContent = t; }, mic = $("pmic");
  st("Checking…"); if (mic) mic.disabled = true;
  try {
    const pcm = await to16k(blob); let peak = 0; for (let k = 0; k < pcm.length; k += 20) peak = Math.max(peak, Math.abs(pcm[k]));
    if (peak < 0.01) { st("I could not hear you. Hold the phone closer and try again."); return; }
    const r = await api("/api/transcribe", "POST", { audio: b64(wav(pcm)) });
    if (!pz || pz.cur !== it || pz.done) return;
    const heard = (r.segments || []).map((g) => g.text).join(" ").trim(); it.heard = heard;
    if (sayMatch(it.c.front, heard)) { st(""); return pzResult(true, "✓ I understood “" + esc(heard) + "”. Well said!"); }
    st("Tap the microphone to try again.");
    const fb = $("pfb"); fb.className = "pf no"; fb.innerHTML = heard ? "✗ I heard “" + esc(heard) + "”" : "✗ I could not catch any word";
    $("prow").innerHTML = '<button class="btn alt" id="pskip">Skip</button><button class="btn alt" id="ptip">Why? Get a tip</button>';
  } catch (err) { st(err.message || "Something went wrong. Try again."); }
  finally { const m = $("pmic"); if (m) m.disabled = false; }
}
async function pzTip() {
  const it = pz && pz.cur, el = $("ptp"), b = $("ptip"); if (!it || !el) return;
  if (b) b.disabled = true; el.textContent = "Thinking…";
  try { const j = await api("/api/pronounce-tip", "POST", { word: it.c.front, heard: it.heard || "" }); el.textContent = "💡 " + j.tip; }
  catch (err) { el.textContent = err.message; if (b) b.disabled = false; }
}
$("pr").addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("#prx") || t.closest("#pdone")) return closePractice();
  if (t.closest("#pagain")) { pzSend(); return pzMenu(); }
  const m = t.closest("[data-m]"); if (m && !m.disabled) return pzStart(m.dataset.m);
  if (!pz) return;
  const cur = pz.cur;
  if (t.closest("#pchk")) return pzCheck(false);
  if (t.closest("#pskip")) { if (cur && cur.t === "say") return pzResult(false, "Skipped. It is <b>" + esc(cur.c.front) + "</b> — " + esc(cur.c.back)); return pzCheck(true); }
  if (t.closest("#pnext")) return pzNext();
  if (t.closest("#pplay")) return say(cur.c.front, cur.t === "dict" ? 0.8 : 0.9);
  if (t.closest("#pslow")) return say(cur.c.front, 0.5);
  if (t.closest("#pmic")) return micToggle();
  if (t.closest("#ptip")) return pzTip();
  const mb2 = t.closest("#mt button"); if (mb2 && !mb2.disabled) pzMatch(mb2);
});
$("pr").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || !pz) return;
  e.preventDefault(); e.stopPropagation();
  if (pz.done) pzNext(); else if (pz.cur && (pz.cur.t === "fill" || pz.cur.t === "dict")) pzCheck(false);
});
$("prm").addEventListener("mousedown", (e) => { if (e.target === $("prm")) closePractice(); });
