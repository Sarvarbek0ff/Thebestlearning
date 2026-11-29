"use strict";

/* ================= Home: analysis ================= */
let ana = null;
async function loadAna() { if (!token) return; try { ana = await api("/api/analysis"); paintAna(); } catch (e) {} }
function paintAna() {
  const box = $("ana"), a = ana;
  box.hidden = !a || $("app").hidden || !$("stage").hidden;
  if (box.hidden) return;
  const tot = a.days.reduce((x, d) => x + d.pts, 0);
  if (!tot && !a.words) { box.innerHTML = "<h3>Analysis</h3><p class=\"sub\" style=\"margin:6px 0 0\">Your progress will show up here after you learn something today.</p>"; return; }
  const mx = Math.max(5, ...a.days.map((d) => d.pts)), L = "SMTWTFS", diff = a.week.now - a.week.prev;
  const c = a.counts, wt = Math.max(1, a.words), seg = (n, col) => (n ? '<i style="width:' + (n / wt) * 100 + "%;background:" + col + '"></i>' : "");
  const fmx = Math.max(1, ...a.forecast);
  box.innerHTML = '<div class="anh"><h3>Analysis</h3><span>' + a.week.now + " points this week" + (a.week.prev ? " · " + (diff >= 0 ? "↑ " : "↓ ") + Math.abs(diff) + " vs last week" : "") + "</span></div>"
    + '<div class="bars" role="img" aria-label="Points per day, last 14 days">' + a.days.map((d, i) => '<i class="' + (d.pts ? "on" : "") + (i === 13 ? " td" : "") + '" style="height:' + Math.max(3, Math.round((d.pts / mx) * 100)) + '%" title="' + d.pts + ' points"></i>').join("") + "</div>"
    + '<div class="bl">' + a.days.map((d) => "<span>" + L[(d.day + 4) % 7] + "</span>").join("") + "</div>"
    + '<div class="atl"><div><b>' + (a.retention == null ? "–" : a.retention + "%") + "</b><span>Remembered when reviewing (30 days)</span></div><div><b>" + a.minutes7 + ' min</b><span>Video watched this week</span></div>'
    + "<div><b>" + a.reviews30 + "</b><span>Cards reviewed (30 days)</span></div><div><b>" + a.words + "</b><span>Words saved</span></div></div>"
    + (a.words ? '<div class="ast">Your words</div><div class="stg">' + seg(c.new, "#0ea5e9") + seg(c.learning, "#f59e0b") + seg(c.young, "var(--a)") + seg(c.mastered, "var(--ok)") + '</div><div class="leg"><span><u style="background:#0ea5e9"></u>New <b>' + c.new + '</b></span><span><u style="background:#f59e0b"></u>Learning <b>' + c.learning + '</b></span><span><u style="background:var(--a)"></u>Young <b>' + c.young + '</b></span><span><u style="background:var(--ok)"></u>Mastered <b>' + c.mastered + "</b></span></div>" : "")
    + (a.forecast.some((n) => n) ? '<div class="ast">Cards coming up (next 7 days)</div><div class="fcs">' + a.forecast.map((n, i) => "<div>" + (n ? n : "") + '<i style="height:' + Math.max(2, Math.round((n / fmx) * 44)) + 'px"></i>' + (i ? L[(a.today + i + 4) % 7] : "Today") + "</div>").join("") + "</div>" : "")
    + (a.weak.length ? '<div class="ast">Words you forget most</div><ul class="weak">' + a.weak.map((w) => "<li><b>" + esc(w.en) + "</b> <span>" + esc(w.uz) + " · " + w.lapses + "×</span></li>").join("") + "</ul>" : "");
}
