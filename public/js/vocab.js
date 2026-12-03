"use strict";
/* ================= Vocabulary: search (English + Uzbek) and categories =================
   The dictionary index (word, meaning, tags) is downloaded once and kept on the phone,
   so every key press is searched locally and instantly. A card's details come from the server
   when it is opened. A word that is not in the dictionary is made by AI on the spot
   (saved for everybody, limited per day). */

const V = {
  items: [],
  list: [],
  byId: new Map(),
  lc: {},
  cnt: {},
  irr: {},
  rnd: [],
  ver: "",
  ready: false,
  err: "",
  loadP: null,
  mode: ls.get("tbl_vmode") === "cats" ? "cats" : "search",
  cat: null,
  catN: 120,
  q: "",
  open: null,
  rs: [],
  ai: null,
  busy: false,
  cache: new Map(),
  sel: new Set(),
};

const CATN = {
  lv_a1: "A1 Beginner",
  lv_a2: "A2 Elementary",
  lv_b1: "B1 Intermediate",
  lv_b2: "B2 Upper-Intermediate",
  lv_c1: "C1 Advanced",
  lv_c2: "C2 Mastery",
  pos_noun: "Nouns",
  pos_verb: "Verbs",
  pos_adj: "Adjectives",
  pos_adv: "Adverbs",
  pos_prep: "Prepositions",
  pos_phrasal: "Phrasal verbs",
  pos_idiom: "Idioms",
  pos_colloc: "Collocations",
  pos_other: "Other expressions",
  ai: "AI generated",
};

const vwd = (n) => n + " word" + (n === 1 ? "" : "s");

function vocParse(raw) {
  V.items = Array.isArray(raw) ? raw : [];
  V.byId.clear();
  V.cnt = {};
  V.list = V.items.map((r) => {
    const o = {
      id: r[0],
      w: r[1],
      wl: String(r[1] || "").toLowerCase(),
      pos: r[2],
      lvl: r[3],
      uz: r[4],
      uzl: String(r[4] || "").toLowerCase(),
      cats: String(r[5] || "").split(/\s+/).filter(Boolean),
      forms: r[6] || "",
      ai: !!r[7],
    };
    V.byId.set(o.id, o);
    for (const c of o.cats) V.cnt[c] = (V.cnt[c] || 0) + 1;
    return o;
  });
}

async function vocLoad(force = false) {
  if (V.loadP && !force) return V.loadP;
  V.loadP = (async () => {
    try {
      if (!force && !V.ready) {
        const cached = ls.get("tbl_vidx");
        if (cached) {
          const p = JSON.parse(cached);
          if (p && Array.isArray(p.items)) {
            V.ver = p.v || "";
            vocParse(p.items);
            V.ready = true;
            vocPaint();
          }
        }
      }
      const r = await api("/api/vocab/index?v=" + encodeURIComponent(force ? "" : V.ver));
      if (!r.same && Array.isArray(r.items)) {
        V.ver = r.v || "";
        vocParse(r.items);
        try {
          ls.set("tbl_vidx", JSON.stringify({ v: V.ver, items: r.items }));
        } catch (e) {}
      }
      V.ready = true;
      V.err = "";
    } catch (e) {
      V.err = e.message;
    } finally {
      V.loadP = null;
      vocPaint();
      vadPaint();
    }
  })();
  return V.loadP;
}

function vocSearch(q) {
  const s = String(q || "").trim().toLowerCase();
  if (!s) return [];
  const exact = [], starts = [], contains = [];
  for (const o of V.list) {
    if (o.wl === s || o.uzl === s) exact.push(o);
    else if (o.wl.startsWith(s) || o.uzl.startsWith(s)) starts.push(o);
    else if (o.wl.includes(s) || o.uzl.includes(s) || o.forms.toLowerCase().includes(s)) contains.push(o);
  }
  return exact.concat(starts, contains).slice(0, 80);
}

function vocPaint() {
  const box = $("vlist");
  if (!box) return;
  if (!V.ready) {
    box.innerHTML = '<div class="emp">' + esc(V.err || "Loading dictionary…") + "</div>";
    return;
  }
  if (V.mode === "cats" && !V.cat) {
    const keys = Object.keys(V.cnt).sort((a, b) => (CATN[a] || a).localeCompare(CATN[b] || b));
    if (!keys.length) {
      box.innerHTML = '<div class="emp">The dictionary is empty yet.</div>';
      return;
    }
    box.innerHTML = keys
      .map(
        (k) =>
          '<button class="vcat" data-cat="' +
          esc(k) +
          '"><b>' +
          esc(CATN[k] || k.replace(/^cat_/, "").replace(/_/g, " ")) +
          "</b><span>" +
          vwd(V.cnt[k]) +
          "</span></button>"
      )
      .join("");
    return;
  }

  let rows = [];
  if (V.mode === "cats" && V.cat) {
    rows = V.list.filter((o) => o.cats.includes(V.cat)).slice(0, V.catN);
  } else {
    rows = V.q ? vocSearch(V.q) : V.list.slice(0, 60);
  }
  V.rs = rows;

  let head = "";
  if (V.mode === "cats" && V.cat) {
    head =
      '<div class="vbar"><button id="vback">← Categories</button><b>' +
      esc(CATN[V.cat] || V.cat) +
      "</b></div>";
  }

  if (!rows.length) {
    const aiBtn =
      V.q && V.q.length >= 2
        ? '<button class="pri" id="vaiBtn">Ask AI for “' + esc(V.q) + "”</button>"
        : "";
    box.innerHTML = head + '<div class="emp">No matches found.<br><br>' + aiBtn + "</div>";
    return;
  }

  box.innerHTML =
    head +
    rows
      .map(
        (o) =>
          '<div class="vi" data-id="' +
          o.id +
          '"><div class="vw"><b>' +
          esc(o.w) +
          "</b> <small>" +
          esc(o.pos) +
          (o.lvl ? " · " + esc(o.lvl) : "") +
          '</small></div><div class="vu">' +
          esc(o.uz) +
          "</div></div>"
      )
      .join("");
}

async function vocOpenCard(id) {
  try {
    let c = V.cache.get(id);
    if (!c) {
      const r = await api("/api/vocab/card/" + id);
      c = r.card;
      V.cache.set(id, c);
    }
    V.open = c;
    vocShowModal(c);
  } catch (e) {
    toast(e.message);
  }
}

function vocShowModal(c) {
  const m = $("vmod");
  if (!m) return;
  $("vmw").textContent = c.w;
  $("vmmeta").textContent = [c.pos, c.lvl, c.ipa].filter(Boolean).join(" · ");
  $("vmuz").textContent = c.uz;
  $("vmdf").textContent = c.df || "";
  $("vmex").textContent = c.ex || "";
  $("vmexu").textContent = c.exu || "";
  $("vmnote").textContent = c.note || "";
  $("vmnote").hidden = !c.note;
  m.hidden = false;
}

if ($("vq")) {
  $("vq").addEventListener("input", (e) => {
    V.q = e.target.value.trim();
    V.mode = "search";
    V.cat = null;
    vocPaint();
  });
}

document.addEventListener("click", async (e) => {
  const tab = e.target.closest("[data-vmode]");
  if (tab) {
    V.mode = tab.dataset.vmode;
    V.cat = null;
    ls.set("tbl_vmode", V.mode);
    document.querySelectorAll("[data-vmode]").forEach((b) => b.classList.toggle("on", b.dataset.vmode === V.mode));
    vocPaint();
    return;
  }
  const cat = e.target.closest("[data-cat]");
  if (cat) {
    V.cat = cat.dataset.cat;
    vocPaint();
    return;
  }
  if (e.target.id === "vback") {
    V.cat = null;
    vocPaint();
    return;
  }
  const item = e.target.closest(".vi[data-id]");
  if (item) {
    vocOpenCard(+item.dataset.id);
    return;
  }
  if (e.target.id === "vaiBtn" && !V.busy && V.q) {
    V.busy = true;
    e.target.disabled = true;
    e.target.textContent = "Creating card…";
    try {
      const r = await api("/api/vocab/ai", "POST", { q: V.q });
      if (r.card) {
        V.cache.set(r.card.id, r.card);
        await vocLoad(true);
        vocShowModal(r.card);
      }
    } catch (err) {
      toast(err.message);
    } finally {
      V.busy = false;
    }
    return;
  }
  if (e.target.id === "vmAdd" && V.open) {
    try {
      await api("/api/cards", "POST", {
        front: V.open.w,
        back: V.open.uz,
        sentence: V.open.ex || "",
        deckName: CATN[V.cat] || "Vocabulary",
      });
      toast("Saved to My Words ✓");
      if ($("vmod")) $("vmod").hidden = true;
    } catch (err) {
      toast(err.message);
    }
  }
  if (e.target.id === "vmClose" && $("vmod")) {
    $("vmod").hidden = true;
  }
});

const vv = window.visualViewport;
function kbd() {
  if (!vv) return;
  const k = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
  document.documentElement.style.setProperty("--kb", k + "px");
  if ($("v-vocab")) $("v-vocab").classList.toggle("kb", k > 120);
}
if (vv) {
  vv.addEventListener("resize", kbd);
  vv.addEventListener("scroll", kbd);
}

/* admin: upload vocab.json */
function vadPaint() {
  const box = $("vadm");
  if (!box) return;
  box.hidden = !adm;
  if (!adm) return;
  const ai = V.list.filter((o) => o.ai).length;
  $("vadt").textContent = V.list.length
    ? "In the dictionary now: " + vwd(V.list.length) + (ai ? " (" + ai + " made by AI)" : "") + "."
    : "The dictionary is empty. Upload vocab.json.";
}

if ($("vadb")) $("vadb").onclick = () => $("vadf").click();
if ($("vadf")) {
  $("vadf").onchange = async () => {
    const f = $("vadf").files[0];
    $("vadf").value = "";
    if (!f) return;
    const st = (t) => ($("vadp").textContent = t);
    try {
      const arr = JSON.parse(await f.text());
      if (!Array.isArray(arr) || !arr.length || !arr[0].w || !arr[0].uz) throw new Error("This is not a vocab.json file.");
      $("vadb").disabled = true;
      let saved = 0, skipped = 0, total = 0;
      for (let i = 0; i < arr.length; i += 150) {
        st("Uploading " + Math.min(i + 150, arr.length) + " / " + arr.length + "…");
        const r = await api("/api/vocab/import", "POST", { entries: arr.slice(i, i + 150) });
        saved += r.saved;
        skipped += r.skipped;
        total = r.total;
      }
      ls.del("tbl_vidx");
      V.ver = "";
      await vocLoad(true);
      vadPaint();
      st(
        "Done ✓ " +
          saved +
          " added or updated" +
          (skipped ? ", " + skipped + " skipped (w, pos or uz is missing)" : "") +
          ". Total in the dictionary: " +
          total +
          "."
      );
    } catch (e) {
      st(e.message);
    } finally {
      $("vadb").disabled = false;
    }
  };
}
