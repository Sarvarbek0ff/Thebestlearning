"use strict";

/* ================= Vocabulary: search (English + Uzbek) and categories =================
   The dictionary index (word, meaning, tags) is downloaded once and kept on the phone, so every key press is searched
   locally and instantly. A card's details come from the server when it is opened. A word that is not in the dictionary
   is made by AI on the spot (saved for everybody, limited per day). */
let adm = false; // the admin can upload vocab.json (Profile)
const V = { items: [], list: [], byId: new Map(), lc: {}, cnt: {}, irr: {}, rnd: [], ver: "", ready: false, err: "", loadP: null,
  mode: ls.get("tbl_vmode") === "cats" ? "cats" : "search", cat: null, catN: 120, q: "", open: null, rs: [], ai: null, busy: false, cache: new Map(), sel: null };
const LV = [["A1", "Beginner", "#5CE0A6"], ["A2", "Elementary", "#93F0C7"], ["B1", "Intermediate", "#6EC6FF"], ["B2", "Upper-Int.", "#FFA6D5"], ["C1", "Advanced", "#FF5A36"], ["C2", "Mastery", "#FFD93D"]];
const VSVG = {
  star: '<polygon points="12 2 15.1 8.3 22 9.3 17 14.2 18.2 21 12 17.8 5.8 21 7 14.2 2 9.3 8.9 8.3 12 2"/>',
  tag: '<path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z"/><circle cx="7" cy="7" r="1.5"/>',
  bolt: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  swap: '<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
  spark: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/>',
  compass: '<circle cx="12" cy="12" r="9"/><polygon points="16.2 7.8 14.1 14.1 7.8 16.2 9.9 9.9 16.2 7.8"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  puzzle: '<path d="M19.4 13H21v6a2 2 0 0 1-2 2h-6v-1.6a2.4 2.4 0 1 0-4.8 0V21H5a2 2 0 0 1-2-2v-6h1.6a2.4 2.4 0 1 0 0-4.8H3V5a2 2 0 0 1 2-2h4v1.6a2.4 2.4 0 1 0 4.8 0V3h4a2 2 0 0 1 2 2v4h-1.6a2.4 2.4 0 1 0 0 4.8z"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/>',
  flame: '<path d="M12 2c.5 4-3 6-3 10a5 5 0 0 0 10 0c0-2.5-1.5-4.5-3-6-.2 2-1.5 3-2.5 3 0-2.5.5-5-1.5-7z"/>',
  brief: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  cpu: '<rect x="3" y="4" width="18" height="12" rx="2"/><line x1="8" y1="20" x2="16" y2="20"/><line x1="12" y1="16" x2="12" y2="20"/>',
  home: '<path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/>',
  shirt: '<path d="M20.4 6.6L16 3H8L3.6 6.6 6 10l2-1v11h8V9l2 1 2.4-3.4z"/>',
  leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 19 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10z"/><path d="M2 21c0-3 1.9-5.5 5.1-6"/>',
  cup: '<path d="M18 8h1a4 4 0 0 1 0 8h-1"/><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.3l7.8-7.8 1-1.1a5.5 5.5 0 0 0 0-7.8z"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9"/><path d="M16 3.1a4 4 0 0 1 0 7.8"/>',
  bag: '<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/>',
  plane: '<path d="M22 2L11 13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  pin: '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
  trophy: '<path d="M6 9H4a2 2 0 0 1-2-2V5h4"/><path d="M18 9h2a2 2 0 0 0 2-2V5h-4"/><path d="M6 3h12v7a6 6 0 0 1-12 0V3z"/><line x1="12" y1="16" x2="12" y2="21"/><line x1="8" y1="21" x2="16" y2="21"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'
};
const vic = (k, bg) => '<span class="cic" style="background:' + bg + '"><svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">' + (VSVG[k] || VSVG.star) + '</svg></span>';
const VG = [
  { t: "Collections", c: "vc2 star", it: [["core", "star", "#FFFFFF", "Core words"]] },
  { t: "Parts of speech", c: "vc3", it: [["pos_noun", "tag", "#6EC6FF", "Nouns"], ["pos_verb", "bolt", "#FF5A36", "Verbs"], ["pos_irr", "swap", "#FFA6D5", "Irregular verbs"], ["pos_adj", "spark", "#5CE0A6", "Adjectives"], ["pos_advprep", "compass", "#FFD93D", "Adverbs & prepositions"], ["pos_other", "grid", "#EFE6D2", "Other"]] },
  { t: "Phrases & expressions", c: "vc2", it: [["phr_pv", "link", "#6EC6FF", "Phrasal verbs"], ["phr_idm", "chat", "#FFA6D5", "Idioms"], ["phr_col", "puzzle", "#5CE0A6", "Collocations"], ["phr_phr", "smile", "#FFD93D", "Everyday phrases"], ["phr_slang", "flame", "#FF5A36", "Slang & informal"], ["formal", "brief", "#EFE6D2", "Formal words"]] },
  { t: "Topics", c: "vc2", it: [["top_school", "book", "#FFD93D", "School & subjects"], ["top_tech", "cpu", "#6EC6FF", "Technology & internet"], ["top_home", "home", "#5CE0A6", "Home & household"], ["top_clothes", "shirt", "#FFA6D5", "Clothes & fashion"], ["top_animals", "leaf", "#5CE0A6", "Animals & nature"], ["top_food", "cup", "#FF5A36", "Food & drinks"], ["top_body", "heart", "#FFA6D5", "Body & health"], ["top_family", "users", "#FFD93D", "Family & people"], ["top_emotions", "smile", "#6EC6FF", "Emotions & character"], ["top_jobs", "brief", "#EFE6D2", "Jobs & business"], ["top_money", "bag", "#5CE0A6", "Money & shopping"], ["top_travel", "plane", "#6EC6FF", "Travel & transport"], ["top_city", "pin", "#FF5A36", "City & places"], ["top_sport", "trophy", "#FFD93D", "Sport & entertainment"], ["top_weather", "sun", "#FFA6D5", "Weather, space & ecology"]] },
];
const CATN = {}; LV.forEach((x) => (CATN["lv_" + x[0].toLowerCase()] = "Level " + x[0] + " · " + x[1])); VG.forEach((g) => g.it.forEach((c) => (CATN[c[0]] = c[3])));
// a word without apostrophes, signs or capitals: o‘zbek, o'zbek and ozbek are the same
const fold = (s) => String(s || "").toLowerCase().replace(/[ʻʼ‘’`´']/g, "").replace(/[—\/,;.()!?]+/g, " ").replace(/\s+/g, " ").trim();
const vrec = () => { try { return JSON.parse(ls.get("tbl_vrec") || "[]"); } catch (e) { return []; } };
const vwd = (n) => n + (n === 1 ? " word" : " words");
const vok = (q) => q.length >= 2 && /^[\p{L}][\p{L}'’‘ʻʼ\-. ]*$/u.test(q);

function vocBuild() {
  V.byId = new Map(); V.lc = {}; V.cnt = {}; V.irr = {};
  V.list = V.items.map((r) => {
    const o = { id: r[0], w: r[1], pos: r[2], lvl: r[3], uz: r[4], cats: " " + r[5] + " ", forms: r[6], ai: !!r[7], wk: fold(r[1]), ek: fold(r[1] + " " + r[6]), uk: fold(r[4]), li: LV.findIndex((x) => x[0] === r[3]) };
    V.byId.set(o.id, o);
    for (const t of r[5].split(" ")) if (t) V.cnt[t] = (V.cnt[t] || 0) + 1;
    if (!V.lc[o.wk] || (V.lc[o.wk].pos === "irregular verb" && o.pos !== "irregular verb")) V.lc[o.wk] = o;
    if (o.pos === "irregular verb" && o.forms) V.irr[o.w.toLowerCase()] = o.forms.split(/[—\/]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    return o;
  });
  vocShuffle();
}
function vocShuffle() { V.rnd = shuffle(V.list.filter((o) => o.li >= 0 && o.li <= 2 && !o.ai)).slice(0, 8).map((o) => o.id); }
// The word list is kept on the phone (IndexedDB). The server sends the whole list once, and after that only the words that changed.
function vocMerge(j) {
  const m = new Map(V.items.map((r) => [r[0], r]));
  for (const r of j.items) m.set(r[0], r);
  for (const id of j.del || []) m.delete(id);
  V.items = [...m.values()].sort((a, b) => { const x = a[1].toLowerCase(), y = b[1].toLowerCase(); return x < y ? -1 : x > y ? 1 : a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0; });
}
function vocLoad(force) {
  if (V.loadP) return V.loadP;
  V.loadP = (async () => {
    if (!V.list.length) {
      const c = await kv.get("vidx");
      if (c && Array.isArray(c.items) && c.items.length) { V.items = c.items; V.ver = c.v || ""; vocBuild(); vocRender(); }
      else { // the copy an older version of the app kept in localStorage: shown at once, then the new list replaces it
        try { const o = JSON.parse(ls.get("tbl_vidx") || "null"); if (o && Array.isArray(o.items) && o.items.length) { V.items = o.items; V.ver = ""; vocBuild(); vocRender(); } } catch (e) {}
      }
    }
    const j = await api("/api/vocab/index" + (V.ver && !force && V.items.length ? "?v=" + encodeURIComponent(V.ver) + "&since=" + Math.max(1, (+V.ver || 0) - 60000) : ""));
    if (!j.same) {
      if (j.delta) vocMerge(j); else V.items = j.items;
      V.ver = j.v; vocBuild();
      await kv.set("vidx", { v: j.v, items: V.items });
      ls.del("tbl_vidx");
    }
    V.err = ""; V.ready = true;
  })().catch((e) => { V.err = (e && e.message) || "No connection"; })
    .finally(() => { V.loadP = null; V.tried = true; vocRender(); vadPaint(); });
  return V.loadP;
}
function vocFind(q0) {
  const q = fold(q0); if (!q) return [];
  const out = [];
  for (const o of V.list) {
    let s = 99;
    if (o.wk === q) s = 0;
    else if (o.wk.startsWith(q)) s = 1;
    else if (o.ek.startsWith(q) || (" " + o.ek).includes(" " + q)) s = 2;
    else if (o.uk === q) s = 3;
    else if (o.uk.startsWith(q) || (" " + o.uk).includes(" " + q)) s = 4;
    else if (o.wk.includes(q)) s = 5;
    else if (o.uk.includes(q)) s = 6;
    if (s < 99) out.push([s * 1000 + Math.min(o.wk.length, 40) * 10 + (o.li < 0 ? 5 : o.li), o]);
  }
  out.sort((a, b) => a[0] - b[0]);
  return out.slice(0, 60).map((x) => x[1]);
}
const vrow = (o) => {
  const sv = savedCard(o.w.toLowerCase());
  return '<button class="vrw" data-id="' + o.id + '"><span class="rt"><b>' + esc(o.w) + "</b><small>" + (o.forms ? esc(o.forms) + " · " : "") + esc(o.uz) + "</small></span>"
    + (sv ? '<span class="ck">✓</span>' : "") + '<span class="vtag">' + esc(o.pos) + "</span>" + (o.lvl ? '<span class="vtag g">' + o.lvl + "</span>" : "") + "</button>";
};
function vocHomeHTML() {
  const rec = vrec().map((id) => V.byId.get(id)).filter(Boolean).slice(0, 8);
  let h = "";
  if (!V.list.length) h += '<div class="vmsg"><p>The dictionary is empty for now.' + (adm ? " Upload vocab.json in Profile → Vocabulary admin." : "") + "</p><p>You can still search: new words are made by AI.</p></div>";
  if (rec.length) h += '<div class="vh4">Recent</div><div class="vchips">' + rec.map((o) => '<button data-id="' + o.id + '">' + esc(o.w) + "</button>").join("") + "</div>";
  const ex = V.rnd.map((id) => V.byId.get(id)).filter(Boolean);
  if (ex.length) h += '<div class="vh4">Explore<button id="vshuf">Shuffle</button></div><div class="vrows">' + ex.map(vrow).join("") + "</div>";
  return h + '<p class="hint" style="margin-top:16px;text-align:center">Search in English or Uzbek: <b>apple</b>, <b>olma</b>, <b>give up</b>, <b>went</b></p>';
}
function vocResultsHTML() {
  const q = V.q.trim(), rs = (V.rs = vocFind(q)), can = vok(q);
  let h = rs.length ? '<div class="vrows">' + rs.map(vrow).join("") + "</div>" : "";
  if (V.ai) return (V.ai.err ? '<div class="vmsg"><p>' + esc(V.ai.err) + "</p></div>" : '<div class="vmsg"><div class="vsp"></div><p>Making a card for “' + esc(V.ai.q) + "”…</p></div>") + h;
  if (!rs.length) return '<div class="vmsg"><p>No match for “' + esc(q) + "”</p>" + (can ? '<button class="btn" id="vai">Make a card with AI</button><p class="hint" style="margin-top:10px">AI-made cards are saved for everyone. Up to 20 a day.</p>' : "") + "</div>";
  if (can && q.length >= 3 && rs[0].wk !== fold(q)) h += '<button class="btn alt vaib" id="vai">Make “' + esc(q) + "” with AI</button>";
  return h;
}
function vocGroupsHTML() {
  const n = (t) => V.cnt[t] || 0;
  let h = "";
  const lv = LV.filter((x) => n("lv_" + x[0].toLowerCase()));
  if (lv.length) h += '<div class="vh4">Levels</div><div class="vlv">' + lv.map((x) => '<button data-cat="lv_' + x[0].toLowerCase() + '" style="background:' + x[2] + '"><b>' + x[0] + "</b><small>" + x[1] + "</small><i>" + vwd(n("lv_" + x[0].toLowerCase())) + "</i></button>").join("") + "</div>";
  for (const g of VG) {
    const its = g.it.filter((c) => n(c[0])); if (!its.length) continue;
    h += '<div class="vh4">' + g.t + '</div><div class="' + g.c + '">' + its.map((c) => '<button data-cat="' + c[0] + '">' + vic(c[1], c[2]) + "<span>" + esc(c[3]) + "<small>" + vwd(n(c[0])) + "</small></span></button>").join("") + "</div>";
  }
  return h || '<div class="vmsg"><p>No categories yet.</p></div>';
}
const lvIdx = (o) => (o.li < 0 ? 9 : o.li);
const catList = () => V.list.filter((o) => o.cats.includes(" " + V.cat + " "));
const isSaved = (o) => !!savedCard(o.w.toLowerCase());
const catDeckName = (t) => (/^lv_/.test(t) ? "Level " + t.slice(3).toUpperCase() : CATN[t] || "Vocabulary").slice(0, 40);
function pickRow(o) {
  const sv = isSaved(o), on = !sv && V.sel.has(o.id);
  return '<button class="vrw pick' + (on ? " on" : "") + (sv ? " off" : "") + '" data-pick="' + o.id + '"><span class="cb">' + (on || sv ? "✓" : "") + '</span><span class="rt"><b>' + esc(o.w) + "</b><small>" + (o.forms ? esc(o.forms) + " · " : "") + esc(o.uz) + "</small></span>"
    + '<span class="vtag">' + esc(o.pos) + "</span>" + (o.lvl ? '<span class="vtag g">' + o.lvl + "</span>" : "") + "</button>";
}
function vocListHTML() {
  const t = V.cat, all = catList(), sh = all.slice(0, V.catN), fresh = all.filter((o) => !isSaved(o)).length;
  const head = '<div class="vtop"><button class="vback" id="vcb" aria-label="Back">←</button><h2>' + esc(CATN[t] || t) + '</h2><span class="vtag">' + vwd(all.length) + "</span></div>";
  const acts = V.sel
    ? '<div class="vact"><button id="vselall">Select all (' + fresh + ')</button><button id="vselx">Cancel</button></div>'
    : fresh ? '<div class="vact"><button class="p" id="vall">+ Add all (' + fresh + ')</button><button id="vsel">Select words</button></div>'
      : '<p class="hint" style="margin:0 0 12px">All the words of this list are in My words ✓</p>';
  return head + acts + '<div class="vrows">' + sh.map(V.sel ? pickRow : vrow).join("") + "</div>" + (all.length > sh.length ? '<button class="btn alt" id="vmore" style="margin-top:12px">Show more</button>' : "");
}
function vocCardHTML() {
  const o = V.byId.get(V.open), c = V.cache.get(V.open), full = !!c;
  const d = c || { w: o.w, pos: o.pos, lvl: o.lvl, uz: o.uz, forms: o.forms, ipa: "", df: "", ex: "", exu: "", syn: [], note: "", reg: "", ai: o.ai };
  const sv = savedCard(d.w.toLowerCase());
  const fm = d.forms ? d.forms.split("—").map((x, i) => '<b>V' + (i + 2) + "</b> " + esc(x.trim().replace(/\//g, " / "))).join(" ") : "";
  return '<div class="vtop"><button class="vback" id="vcb" aria-label="Back">←</button></div>'
    + '<article class="vwc"><div class="vt"><h2>' + esc(d.w) + '</h2><button class="say2" data-w="' + esc(d.w) + '" aria-label="Pronounce">🔊</button><button class="vsv' + (sv ? " done" : "") + '" id="vsv">' + (sv ? "✓ Saved" : "+ Save") + "</button></div>"
    + '<div class="vm">' + (d.ipa ? '<span class="vipa">' + esc(d.ipa) + "</span>" : "") + '<span class="vtag">' + esc(d.pos) + "</span>" + (d.lvl ? '<span class="vtag g">' + d.lvl + "</span>" : "") + (d.reg ? '<span class="vtag">' + esc(d.reg) + "</span>" : "") + (d.ai ? '<span class="vtag ai">AI</span>' : "") + "</div>"
    + (fm ? '<div class="vforms">' + fm + "</div>" : "")
    + '<div class="vu">' + esc(d.uz) + "</div>"
    + (full ? (d.df ? '<div class="vd">' + esc(d.df) + "</div>" : "")
      + (d.ex ? '<div class="vex"><button class="say2" data-w="' + esc(d.ex) + '" aria-label="Pronounce the sentence">🔊</button><div>' + esc(d.ex) + (d.exu ? "<small>" + esc(d.exu) + "</small>" : "") + "</div></div>" : "")
      + (d.syn.length ? '<div class="vh4" style="margin-top:14px">Synonyms</div><div class="vsyn">' + d.syn.map((s) => '<button data-syn="' + esc(s) + '">' + esc(s) + "</button>").join("") + "</div>" : "")
      + (d.note ? '<div class="vnote">' + esc(d.note) + "</div>" : "") : '<div class="vsk"></div><div class="vsk s2"></div>')
    + "</article>" + (d.ai ? '<p class="hint">This card was made by AI. It may have small mistakes.</p>' : "");
}
function vocRender() {
  const r = $("vbody"); if (!r) return;
  $("vsS").classList.toggle("on", V.mode === "search"); $("vsC").classList.toggle("on", V.mode === "cats"); $("vqx").hidden = !V.q;
  let h;
  if (!V.list.length && !V.tried) h = '<div class="vmsg"><div class="vsp"></div><p>Loading the dictionary…</p></div>';
  else if (!V.list.length && V.err) h = '<div class="vmsg"><p>' + esc(V.err) + '</p><button class="btn sm" id="vretry">Try again</button></div>' + (V.q.trim() ? vocResultsHTML() : "");
  else if (V.open && V.byId.get(V.open)) h = vocCardHTML();
  else if (V.mode === "cats") h = V.cat ? vocListHTML() : vocGroupsHTML();
  else h = V.q.trim() ? vocResultsHTML() : vocHomeHTML();
  r.innerHTML = h + '<div class="vspace"></div>';
  const selOn = !!(V.sel && V.cat && V.mode === "cats" && !V.open);
  $("v-vocab").classList.toggle("nosb", V.mode !== "search"); $("v-vocab").classList.toggle("sel", selOn); // the search bar is only for Search
  $("selbar").hidden = !selOn;
  if (selOn) { const n = V.sel.size; $("vseladd").textContent = n ? "Add " + vwd(n) : "Tick the words you want"; $("vseladd").disabled = !n; $("vselclr").hidden = !n; }
}
function vocBack() { // the swipe to the right and the ← button
  if (V.sel) V.sel = null; else if (V.open) V.open = null; else if (V.cat) V.cat = null; else return false;
  vocRender(); window.scrollTo(0, 0); return true;
}
function vocShow(mode) { // from the swipes in today.js
  V.mode = mode; V.open = null; V.cat = null; V.sel = null; ls.set("tbl_vmode", mode);
  if (curTab() === "vocab") { $("vq").blur(); vocRender(); window.scrollTo(0, 0); } else nav("vocab");
}
function vocOpen() { vocRender(); vocLoad(); }
function vocOpenCard(id) {
  if (!V.byId.has(id)) return;
  V.open = id; const a = vrec().filter((x) => x !== id); a.unshift(id); ls.set("tbl_vrec", JSON.stringify(a.slice(0, 10)));
  vocRender(); window.scrollTo(0, 0);
  if (!V.cache.has(id)) api("/api/vocab/" + id).then((j) => { V.cache.set(id, j.card); if (V.open === id) vocRender(); }).catch((e) => toast(e.message));
}
function vocWord(s) { // a synonym was tapped: open it, or make it
  const o = V.lc[fold(s)]; if (o) return vocOpenCard(o.id);
  V.q = s; V.mode = "search"; V.open = null; $("vq").value = s; vocAi(s);
}
async function vocAi(q) {
  if (V.busy) return;
  V.busy = true; V.ai = { q }; V.open = null; vocRender();
  try {
    const j = await api("/api/vocab/ai", "POST", { q }), c = j.card;
    V.cache.set(c.id, c);
    if (!V.byId.has(c.id)) { V.items.push([c.id, c.w, c.pos, c.lvl, c.uz, c.cats, c.forms || "", c.ai ? 1 : 0]); vocBuild(); }
    V.ai = null; V.busy = false; vocOpenCard(c.id);
  } catch (e) { V.ai = { q, err: e.message }; V.busy = false; vocRender(); }
}
function vocSave() {
  const id = V.open, o = V.byId.get(id); if (!o) return;
  const c = V.cache.get(id) || { w: o.w, uz: o.uz, ex: "" };
  if (savedCard(c.w.toLowerCase())) return toast("Already in My words");
  closeTip(); addCtx = null; addShow("vocab");
  document.body.appendChild($("addm"));
  setType(ls.get("tbl_type")); fillDecks(+ls.get("tbl_deck") || 0);
  $("addDeckNew").value = decks.length ? "" : "Vocabulary"; // the first deck gets a ready name
  $("addFront").value = c.w; $("addBack").value = c.uz; $("addSent").value = c.ex || ""; $("addBack").placeholder = "";
  $("addm").hidden = false;
}
function vocSavedPaint() { // after a word was saved: the button and the ✓ in the lists
  const b = $("vsv"), o = V.open && V.byId.get(V.open);
  if (b && o) { const sv = savedCard((V.cache.get(V.open) || o).w.toLowerCase()); b.classList.toggle("done", !!sv); b.textContent = sv ? "✓ Saved" : "+ Save"; }
  else if ($("v-vocab").classList.contains("cur")) vocRender();
}
$("vsS").onclick = () => vocShow("search");
$("vsC").onclick = () => vocShow("cats");
$("vq").addEventListener("input", () => { V.q = $("vq").value; V.mode = "search"; V.open = null; V.ai = null; vocRender(); });
$("vq").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault(); const q = V.q.trim(); if (!q) return;
  $("vq").blur();
  if (V.rs.length) vocOpenCard(V.rs[0].id); else if (vok(q)) vocAi(q);
});
$("vqx").onclick = () => { $("vq").value = ""; V.q = ""; V.ai = null; V.open = null; vocRender(); $("vq").focus(); };
$("vbody").addEventListener("click", (e) => {
  const t = e.target;
  let b;
  if ((b = t.closest(".say2"))) return say(b.dataset.w);
  if ((b = t.closest("[data-pick]"))) {
    const o = V.byId.get(+b.dataset.pick); if (!o) return;
    if (isSaved(o)) return toast("Already in My words");
    if (V.sel.has(o.id)) V.sel.delete(o.id); else V.sel.add(o.id);
    const y = scrollY; vocRender(); return window.scrollTo(0, y);
  }
  if ((b = t.closest("[data-id]"))) { $("vq").blur(); return vocOpenCard(+b.dataset.id); }
  if ((b = t.closest("[data-cat]"))) { V.cat = b.dataset.cat; V.catN = 120; V.sel = null; vocRender(); return window.scrollTo(0, 0); }
  if (t.closest("#vall")) return bulkOpen(catList().sort((x, y) => lvIdx(x) - lvIdx(y)).map((o) => o.id));
  if (t.closest("#vsel")) { V.sel = new Set(); return vocRender(); }
  if (t.closest("#vselx")) { V.sel = null; return vocRender(); }
  if (t.closest("#vselall")) { V.sel = new Set(catList().filter((o) => !isSaved(o)).map((o) => o.id)); return vocRender(); }
  if ((b = t.closest("[data-syn]"))) return vocWord(b.dataset.syn);
  if (t.closest("#vcb")) return vocBack();
  if (t.closest("#vmore")) { V.catN += 120; const y = scrollY; vocRender(); return window.scrollTo(0, y); }
  if (t.closest("#vsv")) return vocSave();
  if (t.closest("#vai")) return vok(V.q.trim()) && vocAi(V.q.trim());
  if (t.closest("#vshuf")) { vocShuffle(); return vocRender(); }
  if (t.closest("#vretry")) { V.err = ""; V.tried = false; vocRender(); return vocLoad(true); }
});
$("vseladd").onclick = () => bulkOpen(catList().filter((o) => V.sel && V.sel.has(o.id)).sort((x, y) => lvIdx(x) - lvIdx(y)).map((o) => o.id));
$("vselclr").onclick = () => { V.sel = new Set(); vocRender(); };

/* ---------- adding many words: the deck and the card type are asked ONCE ---------- */
let bulk = null;
function bulkOpen(ids) {
  const fresh = ids.filter((id) => { const o = V.byId.get(id); return o && !isSaved(o); });
  if (!fresh.length) return toast("These words are already in My words.");
  const name = catDeckName(V.cat);
  bulk = { ids: fresh, name, skip: ids.length - fresh.length, t: ls.get("tbl_type") === "rev" ? "rev" : "basic" };
  $("bulkt").textContent = "Add " + vwd(fresh.length);
  $("bulks").textContent = "From “" + (CATN[V.cat] || V.cat) + "”." + (bulk.skip ? " " + vwd(bulk.skip) + " already in My words will be skipped." : "");
  const same = decks.find((d) => d.name.toLowerCase() === name.toLowerCase()); // a deck with the category's name is suggested; otherwise a new one
  $("bulkDeck").innerHTML = decks.map((d) => '<option value="' + d.id + '">' + esc(d.name) + "</option>").join("") + '<option value="__new">＋ New deck…</option>';
  $("bulkDeck").value = same ? String(same.id) : "__new";
  $("bulkDeckNew").value = name; bulkDeckSel(); bulkType(bulk.t);
  $("bulke").textContent = ""; $("bulkok").disabled = false; $("bulkok").textContent = "Add " + vwd(fresh.length);
  $("bulkm").hidden = false;
}
const bulkDeckSel = () => { $("bulkDeckNew").hidden = $("bulkDeck").value !== "__new"; };
function bulkType(t) { if (bulk) bulk.t = t; document.querySelectorAll("#bulkType button").forEach((b) => b.classList.toggle("on", b.dataset.t === t)); }
$("bulkDeck").onchange = () => { bulkDeckSel(); if (!$("bulkDeckNew").hidden) $("bulkDeckNew").focus(); };
$("bulkType").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) bulkType(b.dataset.t); });
$("bulkx").onclick = () => { $("bulkm").hidden = true; bulk = null; };
$("bulkm").addEventListener("mousedown", (e) => { if (e.target === $("bulkm") && !$("bulkok").disabled) { $("bulkm").hidden = true; bulk = null; } });
$("bulkf").addEventListener("submit", async (e) => {
  e.preventDefault();
  const b = bulk; if (!b) return;
  const err = (t) => { $("bulke").textContent = t; };
  const body = { ids: b.ids, type: b.t };
  if ($("bulkDeck").value === "__new") { body.deck_name = $("bulkDeckNew").value.trim(); if (!body.deck_name) return err("Give the deck a name."); }
  else body.deck_id = +$("bulkDeck").value;
  $("bulkok").disabled = true; $("bulkok").textContent = "Adding…"; err("");
  try {
    const r = await api("/api/vocab/add", "POST", body);
    if (!decks.some((d) => d.id === r.deck.id)) decks.push(r.deck);
    const have = new Set(cards.map((c) => c.id));
    cards = cards.concat(r.cards.filter((c) => !have.has(c.id)));
    stats = r.stats; setToday(r.today); paintStats(); markSaved(); saveSnap();
    ls.set("tbl_type", b.t); ls.set("tbl_deck", String(r.deck.id));
    $("bulkm").hidden = true; bulk = null; V.sel = null; vocRender();
    toast("✓ " + vwd(r.added) + " added to “" + r.deck.name + "”" + (r.skipped ? " · " + r.skipped + " already saved" : ""));
  } catch (er) { err(er.message || "Could not add the words."); $("bulkok").disabled = false; $("bulkok").textContent = "Add " + vwd(b.ids.length); }
});

// the search bar stays above the keyboard
const vv = window.visualViewport;
function kbd() { if (!vv) return; const k = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)); document.documentElement.style.setProperty("--kb", k + "px"); $("v-vocab").classList.toggle("kb", k > 120); }
if (vv) { vv.addEventListener("resize", kbd); vv.addEventListener("scroll", kbd); }

/* admin: upload vocab.json */
function vadPaint() {
  $("vadm").hidden = !adm; if (!adm) return;
  const ai = V.list.filter((o) => o.ai).length;
  $("vadt").textContent = V.list.length ? "In the dictionary now: " + vwd(V.list.length) + (ai ? " (" + ai + " made by AI)" : "") + "." : "The dictionary is empty. Upload vocab.json.";
}
$("vadb").onclick = () => $("vadf").click();
$("vadf").onchange = async () => {
  const f = $("vadf").files[0]; $("vadf").value = ""; if (!f) return;
  const st = (t) => ($("vadp").textContent = t);
  try {
    const arr = JSON.parse(await f.text());
    if (!Array.isArray(arr) || !arr.length || !arr[0].w || !arr[0].uz) throw new Error("This is not a vocab.json file.");
    $("vadb").disabled = true;
    let saved = 0, skipped = 0, total = 0;
    for (let i = 0; i < arr.length; i += 150) {
      st("Uploading " + Math.min(i + 150, arr.length) + " / " + arr.length + "…");
      const r = await api("/api/vocab/import", "POST", { entries: arr.slice(i, i + 150) });
      saved += r.saved; skipped += r.skipped; total = r.total;
    }
    V.ver = ""; await vocLoad(true); vadPaint();
    st("Done ✓ " + saved + " added or updated" + (skipped ? ", " + skipped + " skipped (w, pos or uz is missing)" : "") + ". Total in the dictionary: " + total + ".");
  } catch (e) { st(e.message); } finally { $("vadb").disabled = false; }
};
