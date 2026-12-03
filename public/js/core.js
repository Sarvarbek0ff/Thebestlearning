"use strict";
/* Put a link to your own 10-second loop here (mp4/webm). Leave empty to use the built-in animated demo. */
const LANDING_VIDEO = "";
let adm = false;

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = (w) => w.toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");

const ls = {
  get: (k) => {
    try {
      return localStorage.getItem(k);
    } catch (e) {
      return null;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  },
  del: (k) => {
    try {
      localStorage.removeItem(k);
    } catch (e) {}
  },
};

let toastT = null;
function toast(msg, ms = 2600) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => {
    el.hidden = true;
  }, ms);
}

function status(msg, kind = "") {
  const el = $("st");
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || "";
  el.className = "st" + (kind ? " " + kind : "");
}

async function api(path, method = "GET", body = null) {
  const tok = ls.get("tbl_tok");
  const headers = {};
  if (tok) headers["Authorization"] = "Bearer " + tok;
  if (body !== null) headers["Content-Type"] = "application/json";
  const res = await fetch(path, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try {
    data = await res.json();
  } catch (e) {}
  if (!res.ok) {
    if (res.status === 401 && typeof leave === "function") leave();
    throw new Error(data.error || "Request failed (" + res.status + ")");
  }
  return data;
}

const dayEnd = () => {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d.getTime();
};

const fmtTime = (sec) => {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0");
};

function go(view) {
  document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== "v-" + view));
  document.querySelectorAll("[data-v]").forEach((b) => b.classList.toggle("on", b.dataset.v === view));
  if (view === "words" && typeof loadDecks === "function") loadDecks();
  if (view === "today" && typeof paintToday === "function") paintToday();
  if (view === "vocab" && typeof vocLoad === "function") vocLoad();
  if (view === "practice" && typeof pracOpen === "function") pracOpen();
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-v]");
  if (b) go(b.dataset.v);
});
