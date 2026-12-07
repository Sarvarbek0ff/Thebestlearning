"use strict";

/* ================= Home: the short analysis card (the full analysis is in analysis.js) ================= */
let ana = null;     // the last 7 days, from the server
let anaC = {};      // period -> { at, a }: the last answers of the server for the full analysis
async function loadAna() {
  if (!token) return;
  try { ana = await api("/api/analysis?range=week"); anaC.week = { at: Date.now(), a: ana }; paintAna(); } catch (e) {}
}
function paintAna() {
  const box = $("ana"), a = ana;
  box.hidden = !a || $("app").hidden || !$("stage").hidden;
  if (box.hidden) return;
  const D = a.days, pts = D.reduce((x, d) => x + d.pts, 0), L = "SMTWTFS";
  if (!pts && !a.words) { box.innerHTML = "<h3>Analysis</h3><p class=\"sub\" style=\"margin:6px 0 0\">Your progress will show up here after you learn something today.</p>"; return; }
  const mx = Math.max(5, ...D.map((d) => d.pts)), diff = pts - a.prev.pts, rv = D.reduce((x, d) => x + d.rv, 0), pass = D.reduce((x, d) => x + d.pass, 0);
  const mins = Math.round(D.reduce((x, d) => x + d.ms / 60000 + d.w / 60, 0)), ans = D.reduce((x, d) => x + Math.max(d.an, d.rv + d.ln), 0);
  box.innerHTML = '<div class="anh"><h3>Analysis</h3><span>' + pts + " points this week" + (a.prev.pts ? " · " + (diff >= 0 ? "↑ " : "↓ ") + Math.abs(diff) + " vs last week" : "") + "</span></div>"
    + '<div class="bars" role="img" aria-label="Points per day, last 7 days">' + D.map((d, i) => '<i class="' + (d.pts ? "on" : "") + (i === D.length - 1 ? " td" : "") + '" style="height:' + Math.max(3, Math.round((d.pts / mx) * 100)) + '%" title="' + d.pts + ' points"></i>').join("") + "</div>"
    + '<div class="bl">' + D.map((d) => "<span>" + L[(d.d + 4) % 7] + "</span>").join("") + "</div>"
    + '<div class="atl"><div><b>' + (rv >= 5 ? Math.round((100 * pass) / rv) + "%" : "–") + "</b><span>Remembered when reviewing</span></div><div><b>" + (mins < 60 ? mins + " min" : Math.floor(mins / 60) + " h " + (mins % 60) + " min") + "</b><span>Studying this week</span></div>"
    + "<div><b>" + ans + "</b><span>Cards answered this week</span></div><div><b>" + a.words + "</b><span>Words saved</span></div></div>"
    + '<button class="btn alt sm" id="anaopen">Open the full analysis →</button>';
  $("anaopen").onclick = () => anaOpen("week");
}
