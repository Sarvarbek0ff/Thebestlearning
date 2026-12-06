"use strict";

/* Put a link to your own 10-second loop here (mp4/webm). Leave empty to use the built-in animated demo. */
const LANDING_VIDEO = "";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = (w) => w.toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
const ls = {
  get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} },
  del: (k) => { try { localStorage.removeItem(k); } catch (e) {} },
};

let token = ls.get("tbl_token"), me = null, stats = { words: 0, videos: 0 }, decks = [], cards = [];
let segs = [], ai = -1, aj = -1, kind = "file", yt = null, cur = null, tipS = null, job = null, nowEl = null, io = null;
const player = $("player"), trc = {}, fcache = {};
let tdy = null;   // today: daily goal, points, streak, limits (from the server)
let recent = [];  // recently opened videos and the second where each one stopped

/* ================= API ================= */
async function api(path, method, body) {
  const h = {};
  if (body) h["Content-Type"] = "application/json";
  if (token) h.Authorization = "Bearer " + token;
  let r;
  try { r = await fetch(path, { method: method || "GET", headers: h, body: body ? JSON.stringify(body) : undefined }); }
  catch (e) { setOffline(true); throw new Error("No internet connection."); }
  if (offline) setTimeout(netBack, 0);
  let j = null;
  try { j = await r.json(); } catch (e) {}
  if (j && j.today) noteClock(j.today.now);
  if (!r.ok) {
    const auth = /^\/api\/(login|register|verify-signup|forgot|reset|google)$/.test(path);
    if (r.status === 401 && token && !auth) signedOut();
    const err = new Error((j && j.error) || "Server error " + r.status);
    err.status = r.status; err.code = (j && j.code) || "";
    if (err.code === "verify" && token && me) { const u = me; signedOut(true); needVerify(u); } // codes were switched on: this account confirms its email first
    throw err;
  }
  return j;
}
function toast(t) { const el = $("toast"); el.textContent = t; el.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove("on"), 2400); }
