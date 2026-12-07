"use strict";

/* ================= tooltip: translation, pronunciation, + Save ================= */
const say = (t, rate) => { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = "en-US"; u.rate = rate || 0.9; speechSynthesis.speak(u); } catch (e) {} };
$("stage").addEventListener("click", (e) => {
  const el = e.target.closest(".w"); if (!el) return;
  pauseP(); openTip(el);
});
document.addEventListener("click", (e) => { if (tipS && !e.target.closest(".w,#tip")) closeTip(); });
addEventListener("resize", () => placeTip());
addEventListener("scroll", () => placeTip(), true);

const savedCard = (k) => cards.find((c) => c.dir === 0 && c.front.toLowerCase() === k) || null;

function openTip(el) {
  const i = +el.dataset.i, j = +el.dataset.j, g = segs[i]; if (!g) return;
  const w = g.w[j], k = norm(w.t); if (!k) return;
  const saved = savedCard(k);
  const me2 = (tipS = { el, i, j, k, g, w, saved, t0: Date.now(), tr: null });
  const t = $("tip");
  (($("stage").classList.contains("fs")) ? $("stage") : document.body).appendChild(t);
  t.innerHTML = '<div class="tw">' + esc(k) + '</div><input id="tm" type="text" autocomplete="off" placeholder="Translating…" class="' + (saved || trc[k + "|" + g.text] ? "" : "ld") + '" value="' + esc(saved ? saved.back : trc[k + "|" + g.text] || "") + '">'
    + '<div class="ta"><button class="say" id="tsp" aria-label="Pronounce">🔊</button><button class="btn' + (saved ? " done" : "") + '" id="tsv">' + (saved ? "✓ Saved" : "+ Save") + "</button>" + (saved ? '<button class="rm" id="trm" aria-label="Remove">🗑</button>' : "") + '</div><p class="te" id="te" hidden></p><i class="arrow"></i>';
  t.classList.add("open"); placeTip();
  $("tsp").onclick = () => say(k);
  $("tsv").onclick = () => { if (!me2.saved) openAdd(); };
  if (saved) $("trm").onclick = removeTip;
  say(k);
  if (saved) return;
  const ck = k + "|" + g.text;
  me2.tr = trc[ck] ? Promise.resolve(trc[ck]) : quickWord(k, g, ck);
  me2.tr.then((m) => { if (tipS === me2 && $("tm")) { $("tm").classList.remove("ld"); if (!$("tm").value) $("tm").value = m; } })
    .catch((err) => { if (tipS === me2 && $("tm")) { $("tm").classList.remove("ld"); $("tm").placeholder = "Type the meaning"; tipErr(err.message); } });
}
function placeTip() {
  if (!tipS) return;
  let el = tipS.el;
  if (!el.isConnected) {
    el = document.querySelector('#stage .w[data-i="' + tipS.i + '"][data-j="' + tipS.j + '"]');
    if (!el) return closeTip(); tipS.el = el;
  }
  const r = el.getBoundingClientRect(), t = $("tip"), tw = t.offsetWidth, th = t.offsetHeight;
  let left = r.left + r.width / 2 - tw / 2; left = Math.max(8, Math.min(left, innerWidth - tw - 8));
  let top = r.top - th - 12, below = false;
  if (top < 8) { top = r.bottom + 12; below = true; }
  t.style.left = left + "px"; t.style.top = top + "px";
  t.style.setProperty("--ax", Math.max(14, Math.min(tw - 14, r.left + r.width / 2 - left)) + "px");
  t.classList.toggle("below", below);
}
function closeTip() { tipS = null; const t = $("tip"); t.classList.remove("open"); try { speechSynthesis.cancel(); } catch (e) {} }
function tipErr(m) { const e = $("te"); if (e) { e.textContent = m; e.hidden = false; placeTip(); } }

async function removeTip() {
  const s = tipS; if (!s || !s.saved) return;
  try {
    const j = await api("/api/cards/" + s.saved.id, "DELETE");
    cards = cards.filter((c) => c.nid !== s.saved.nid && c.id !== s.saved.id);
    stats = j.stats; paintStats(); markSaved(); closeTip(); saveSnap();
  } catch (err) { tipErr(err.message); }
}

/* ================= Add screen: 1 word | 20+ List | Photo ================= */
let addCtx = null, addMode = "tip", addId = 0, addT = "basic", addTab = "single", batchItems = [];
const deckName = (id) => { const d = decks.find((x) => x.id === id); return d ? d.name : ""; };
function fillDecks(sel) {
  const s = $("addDeck");
  s.innerHTML = decks.map((d) => '<option value="' + d.id + '">' + esc(d.name) + "</option>").join("") + '<option value="__new">＋ New deck…</option>';
  s.value = decks.some((d) => d.id === sel) ? String(sel) : decks.length ? String(decks[0].id) : "__new";
  deckSel();
}
function deckSel() { $("addDeckNew").hidden = $("addDeck").value !== "__new" || addMode === "edit"; }
$("addDeck").onchange = () => { deckSel(); if (!$("addDeckNew").hidden) $("addDeckNew").focus(); };
function setType(t) { addT = t === "rev" ? "rev" : "basic"; document.querySelectorAll("#addType button").forEach((b) => b.classList.toggle("on", b.dataset.t === addT)); }
$("addType").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setType(b.dataset.t); });

function setAddTab(tab) {
  addTab = tab;
  document.querySelectorAll("#addTabs button").forEach((b) => b.classList.toggle("on", b.dataset.m === tab));
  const bulk = tab === "list" || tab === "photo";
  $("addSingle").hidden = bulk;
  $("addBulkPane").hidden = !bulk;
  $("addListBox").hidden = tab !== "list";
  $("addPhotoBox").hidden = tab !== "photo";
  $("adderr").textContent = "";
}
$("addTabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setAddTab(b.dataset.m); });

function renderBatch() {
  const wrap = $("addBatchWrap"), list = $("addBatchList");
  if (!batchItems.length) { wrap.hidden = true; list.innerHTML = ""; return; }
  wrap.hidden = false;
  const sel = batchItems.filter((x) => x.on).length;
  $("addBatchCnt").textContent = sel + " / " + batchItems.length + " selected";
  $("addBatchAll").checked = sel > 0 && sel === batchItems.length;
  list.innerHTML = batchItems.map((x, i) =>
    '<div class="brow' + (x.on ? "" : " off") + '" data-i="' + i + '">'
    + '<input type="checkbox" class="bpick"' + (x.on ? " checked" : "") + '>'
    + '<div class="bfields">'
      + '<input type="text" class="bf" value="' + esc(x.front) + '" placeholder="English">'
      + '<input type="text" class="bb" value="' + esc(x.back) + '" placeholder="Uzbek">'
    + '</div>'
    + '<button type="button" class="brm" aria-label="Remove">×</button>'
    + '</div>'
  ).join("");
}

$("addBatchAll").onchange = () => {
  const v = $("addBatchAll").checked;
  batchItems.forEach((x) => (x.on = v));
  renderBatch();
};
$("addBatchClr").onclick = () => { batchItems = []; $("addBulkTxt").value = ""; $("addPhotoIn").value = ""; if ($("addCamIn")) $("addCamIn").value = ""; renderBatch(); };
$("addBatchList").addEventListener("input", (e) => {
  const row = e.target.closest(".brow"); if (!row) return;
  const it = batchItems[+row.dataset.i]; if (!it) return;
  if (e.target.classList.contains("bf")) it.front = e.target.value;
  if (e.target.classList.contains("bb")) it.back = e.target.value;
});
$("addBatchList").addEventListener("change", (e) => {
  if (!e.target.classList.contains("bpick")) return;
  const row = e.target.closest(".brow"); if (!row) return;
  batchItems[+row.dataset.i].on = e.target.checked;
  renderBatch();
});
$("addBatchList").addEventListener("click", (e) => {
  if (!e.target.classList.contains("brm")) return;
  const row = e.target.closest(".brow"); if (!row) return;
  batchItems.splice(+row.dataset.i, 1);
  renderBatch();
});

function parseLocalLines(raw) {
  const lines = String(raw || "").split(/\r?\n/).map((l) => l.replace(/^\s*\d+[.)]\s*/, "").trim()).filter(Boolean);
  const out = []; let needAi = false;
  for (const l of lines.slice(0, 60)) {
    const m = l.match(/^(.+?)\s*(?:[-–—:=|→]|\t)\s*(.+)$/);
    if (m && m[1].trim() && m[2].trim()) out.push({ front: m[1].trim(), back: m[2].trim(), sentence: "", on: true });
    else { out.push({ front: l, back: "", sentence: "", on: true }); needAi = true; }
  }
  return { out, needAi };
}

$("addBulkParse").onclick = async () => {
  const raw = $("addBulkTxt").value.trim();
  if (!raw) return $("addBulkTxt").focus();
  $("adderr").textContent = "";
  const { out, needAi } = parseLocalLines(raw);
  if (!needAi && out.length) {
    batchItems = out;
    renderBatch();
    return toast(out.length + " words ready — press ✓ to add all");
  }
  const btn = $("addBulkParse"); btn.disabled = true; btn.textContent = "⏳ Translating…";
  try {
    const r = await api("/api/scan-words", "POST", { text: raw });
    batchItems = (r.items || []).map((x) => ({ front: x.front, back: x.back, sentence: x.sentence || "", on: true }));
    renderBatch();
    toast(batchItems.length + " words translated — press ✓ to add all");
  } catch (err) { $("adderr").textContent = err.message; }
  finally { btn.disabled = false; btn.textContent = "✨ Translate & prepare list"; }
};

function compressPhoto(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const max = 1100;
      let w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      if (w > max || h > max) {
        if (w > h) { h = Math.round((h * max) / w); w = max; }
        else { w = Math.round((w * max) / h); h = max; }
      }
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      resolve(c.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not read image.")); };
    img.src = url;
  });
}

async function handlePhotoInput(e) {
  const inp = e.target;
  const file = inp.files && inp.files[0];
  if (!file) return;
  $("adderr").textContent = "";
  const st = $("addPhotoSt");
  const orig = st.textContent;
  st.textContent = "⏳ Reading words from photo…";
  try {
    const dataUrl = await compressPhoto(file);
    const r = await api("/api/scan-words", "POST", { image: dataUrl });
    batchItems = (r.items || []).map((x) => ({ front: x.front, back: x.back, sentence: x.sentence || "", on: true }));
    renderBatch();
    toast(batchItems.length + " words found — press ✓ to add all");
  } catch (err) { $("adderr").textContent = err.message; }
  finally { st.textContent = orig; inp.value = ""; }
}
$("addCamIn").onchange = handlePhotoInput;
$("addPhotoIn").onchange = handlePhotoInput;

function addShow(mode) {
  addMode = mode;
  const tip = mode === "tip", man = mode === "manual" || mode === "vocab", ed = mode === "edit";
  $("addTitle").textContent = ed ? "Edit word" : mode === "vocab" ? "Save word" : "Add";
  $("addTypeBox").hidden = ed; $("addDeckBox").hidden = ed; if (ed) $("addDeckNew").hidden = true;
  $("addTabs").hidden = mode !== "manual";
  setAddTab("single");
  $("addSentBox").hidden = tip; $("addCtx").hidden = !tip; $("addTr").hidden = mode !== "manual";
  $("addFl").textContent = man ? "English word" : "Front"; $("addBl").textContent = man ? "Uzbek meaning" : "Back";
  $("adderr").textContent = "";
}
function openAdd() {
  const s = tipS; if (!s || s.saved) return;
  const back = ($("tm") && $("tm").value.trim()) || "", ctx = (addCtx = { k: s.k, sentence: s.g.text }), pending = s.tr;
  closeTip(); addShow("tip");
  const m = $("addm");
  ($("stage").classList.contains("fs") ? $("stage") : document.body).appendChild(m);
  setType(ls.get("tbl_type"));
  fillDecks(+ls.get("tbl_deck") || 0);
  $("addFront").value = s.k; $("addBack").value = back; $("addBack").placeholder = back ? "" : "Translating…";
  $("addCtx").textContent = "“" + s.g.text + "”"; $("adderr").textContent = "";
  m.hidden = false;
  if (!back && pending) pending.then((x) => { if (addCtx === ctx && !$("addBack").value) { $("addBack").value = x; $("addBack").placeholder = ""; } })
    .catch(() => { if (addCtx === ctx) $("addBack").placeholder = "Type the meaning"; });
  if (!$("addDeckNew").hidden) setTimeout(() => $("addDeckNew").focus(), 80);
}
function openAddManual(deckId) {
  closeTip(); addCtx = null; batchItems = []; renderBatch(); addShow("manual");
  document.body.appendChild($("addm"));
  setType(ls.get("tbl_type")); fillDecks(deckId || +ls.get("tbl_deck") || 0);
  $("addFront").value = $("addBack").value = $("addSent").value = $("addBulkTxt").value = ""; $("addBack").placeholder = "";
  $("addm").hidden = false; setTimeout(() => $("addFront").focus(), 80);
}
function openEdit(id) {
  const c = cards.find((x) => x.id === id); if (!c) return;
  closeTip(); addCtx = null; addShow("edit"); addId = id;
  document.body.appendChild($("addm"));
  $("addFront").value = c.front; $("addBack").value = c.back; $("addSent").value = c.sentence || ""; $("addBack").placeholder = "";
  $("addm").hidden = false; setTimeout(() => $("addFront").focus(), 80);
}
function closeAdd() { addCtx = null; $("addm").hidden = true; }
function applyEdit(id, front, back, sentence) {
  const c = findCard(id); if (!c) return;
  const main = c.dir === 0 ? c.id : c.nid, en = c.dir === 0 ? front : back, uz = c.dir === 0 ? back : front;
  for (const s of cards) {
    if (s.id === main) Object.assign(s, { front: en, back: uz, sentence });
    else if (s.nid === main && s.dir === 1) Object.assign(s, { front: uz, back: en, sentence });
  }
}
$("addx").onclick = closeAdd;
$("addm").addEventListener("mousedown", (e) => { if (e.target === $("addm")) closeAdd(); });
$("addm").addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") closeAdd(); });
$("addTr").onclick = async () => {
  const w = $("addFront").value.trim(); if (!w) return $("addFront").focus();
  const b = $("addTr"); b.disabled = true; $("addBack").placeholder = "Translating…"; $("adderr").textContent = "";
  try { const r = await api("/api/translate", "POST", { word: w, sentence: $("addSent").value.trim() }); if (r.meaning) $("addBack").value = r.meaning; }
  catch (err) { $("adderr").textContent = err.message; }
  finally { b.disabled = false; $("addBack").placeholder = ""; }
};
$("addf").onsubmit = async (e) => {
  e.preventDefault();
  const er = (t) => ($("adderr").textContent = t);
  const isNew = $("addDeck").value === "__new", newName = $("addDeckNew").value.trim();
  er("");

  if (addMode === "manual" && (addTab === "list" || addTab === "photo")) {
    if (isNew && !newName) { $("addDeckNew").focus(); return er("Give the new deck a name."); }
    if (!batchItems.length && addTab === "list" && $("addBulkTxt").value.trim()) {
      await $("addBulkParse").onclick();
      if (!batchItems.length) return;
    }
    const chosen = batchItems.filter((x) => x.on && x.front.trim() && x.back.trim()).map((x) => ({
      front: x.front.trim(), back: x.back.trim(), sentence: (x.sentence || "").trim()
    }));
    if (!chosen.length) return er(addTab === "photo" ? "Take a photo first, then press ✓." : "No ready words selected.");
    const b = $("addok"); b.disabled = true;
    try {
      const payload = isNew ? { deck_name: newName, type: addT, items: chosen } : { deck_id: +$("addDeck").value, type: addT, items: chosen };
      const j = await api("/api/cards/bulk", "POST", payload);
      if (j.deck) { decks = decks.filter((x) => x.id !== j.deck.id).concat(j.deck); }
      if (Array.isArray(j.cards) && j.cards.length) cards = cards.concat(j.cards);
      else await reloadCards();
      stats = j.stats; if (j.today) setToday(j.today);
      ls.set("tbl_type", addT); if (j.deck) ls.set("tbl_deck", String(j.deck.id));
      paintStats(); bump(); markSaved(); saveSnap(); renderWords();
      closeAdd();
      toast("Added " + j.added + " words" + (j.skipped ? " (" + j.skipped + " skipped)" : "") + " ✓");
    } catch (err) { er(err.message); }
    finally { b.disabled = false; }
    return;
  }

  const front = $("addFront").value.trim(), back = $("addBack").value.trim();
  if (!front) return er("Front is empty.");
  if (!back) return er("Back is empty. Type the meaning or wait for the translation.");
  const b = $("addok");
  if (addMode === "edit") {
    b.disabled = true;
    try {
      const sentence = $("addSent").value.trim();
      await api("/api/cards/" + addId, "PUT", { front, back, sentence });
      applyEdit(addId, front, back, sentence); renderWords(); markSaved(); reviewAfterEdit(); saveSnap(); closeAdd(); toast("Saved ✓");
    } catch (err) { er(err.message); }
    finally { b.disabled = false; }
    return;
  }
  if (isNew && !newName) { $("addDeckNew").focus(); return er("Give the new deck a name."); }
  b.disabled = true;
  try {
    let deckId = +$("addDeck").value;
    if (isNew) {
      const d = (await api("/api/decks", "POST", { name: newName })).deck;
      decks = decks.filter((x) => x.id !== d.id).concat(d); deckId = d.id;
    }
    const sentence = addMode === "tip" ? (addCtx ? addCtx.sentence : "") : $("addSent").value.trim();
    const j = await api("/api/cards", "POST", { deck_id: deckId, type: addT, front, back, sentence });
    stats = j.stats; if (j.today) setToday(j.today);
    await reloadCards();
    ls.set("tbl_type", addT); ls.set("tbl_deck", String(deckId));
    paintStats(); bump(); markSaved();
    if (addMode === "manual") {
      toast("Saved to “" + deckName(deckId) + "” ✓");
      $("addFront").value = $("addBack").value = $("addSent").value = ""; fillDecks(deckId); $("addFront").focus(); renderWords();
    } else { closeAdd(); toast("Saved to “" + deckName(deckId) + "”"); }
  } catch (err) { er(err.message); }
  finally { b.disabled = false; }
};
