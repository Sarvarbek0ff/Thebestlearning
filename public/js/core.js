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

let token = ls.get("tbl_token"),
  me = null,
  stats = { words: 0, videos: 0 },
  decks = [],
  cards = [];
let segs = [],
  ai = -1,
  aj = -1,
  kind = "file",
  yt = null,
  cur = null,
  tipS = null,
  job = null,
  nowEl = null,
  io = null;
const player = $("player"),
  trc = {},
  fcache = {};
let tdy = null;
let recent = [];

async function api(path, method, body) {
  const h = {};
  if (body) h["Content-Type"] = "application/json";
  if (token) h.Authorization = "Bearer " + token;
  let r;
  try {
    r = await fetch(path, {
      method: method || "GET",
      headers: h,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new Error("No internet connection.");
  }
  let j = null;
  try {
    j = await r.json();
  } catch (e) {}
  if (!r.ok) {
    const auth = path === "/api/login" || path === "/api/register" || path === "/api/auth/login" || path === "/api/auth/register";
    if (r.status === 401 && token && !auth && typeof signedOut === "function") signedOut();
    const err = new Error((j && j.error) || "Server error " + r.status);
    err.status = r.status;
    throw err;
  }
  return j;
}

function toast(t) {
  const el = $("toast");
  if (!el) return;
  el.textContent = t;
  el.classList.add("on");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove("on"), 2400);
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
  document.querySelectorAll(".view").forEach((v) => {
    const on = v.id === "v-" + view;
    v.hidden = !on;
    v.classList.toggle("cur", on);
  });
  document.querySelectorAll("[data-v]").forEach((b) => b.classList.toggle("on", b.dataset.v === view));
  if (view === "words" && typeof paintWords === "function") paintWords();
  if (view === "vocab" && typeof vocLoad === "function") vocLoad();
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-v]");
  if (b) go(b.dataset.v);
});
