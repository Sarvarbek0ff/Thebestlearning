"use strict";

/* ================= Full analysis: week / month / year (opens from the Analysis card on Home) ================= */
let anaR = "week";   // the period on screen
let anaSeq = 0;      // a newer request makes an older answer stop
let anTipEl = null;  // the element the tooltip belongs to

const AN_MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], AN_DAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const anD = (d) => new Date(d * 864e5);                                  // study day -> calendar date (the day starts at 04:00 in Tashkent)
const anDate = (d) => AN_MON[anD(d).getUTCMonth()] + " " + anD(d).getUTCDate();
const anWd = (d) => (d + 3) % 7;                                         // 0 = Monday
const anFull = (d) => AN_DAY[anWd(d)] + ", " + anDate(d);
const anN = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const anDur = (m) => { m = Math.round(m); return m < 60 ? m + " min" : Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) + " min" : ""); };
const anPct = (a, b) => (b ? Math.round((100 * a) / b) : null);
const anSum = (list, f) => list.reduce((s, x) => s + f(x), 0);
// a round upper limit for a chart, with an even half
function anNice(v) {
  if (v <= 4) return 4;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const k of [1, 2, 4, 6, 8, 10]) if (k * p >= v) return k * p;
  return 10 * p;
}

/* ---------- data: one bucket per day (week, month) or per week (year) ---------- */
function anBucket(list) {
  const b = { from: list[0].d, to: list[list.length - 1].d, n: list.length, rv: 0, ln: 0, pass: 0, ms: 0, w: 0, sv: 0, pts: 0, wd: 0, ans: 0 };
  for (const x of list) { b.rv += x.rv; b.ln += x.ln; b.pass += x.pass; b.ms += x.ms; b.w += x.w; b.sv += x.sv; b.pts += x.pts; b.wd += x.wd; b.ans += Math.max(x.an, x.rv + x.ln); }
  b.min = b.ms / 60000; b.vid = b.w / 60;
  b.label = b.from === b.to ? anFull(b.from) : anDate(b.from) + " – " + anDate(b.to);
  return b;
}
function anBuckets(a) {
  if (a.range !== "year") return a.days.map((x) => anBucket([x]));
  const out = []; let cur = null;
  for (const x of a.days) {
    const w = x.d - anWd(x.d);
    if (!cur || cur.w !== w) { cur = { w, list: [] }; out.push(cur); }
    cur.list.push(x);
  }
  return out.map((g) => anBucket(g.list));
}
// where the labels under a chart go: [position, text]
function anXl(bk, range) {
  const n = bk.length, out = [];
  if (range === "week") bk.forEach((b, i) => out.push([i, AN_DAY[anWd(b.from)]]));
  else if (range === "month") bk.forEach((b, i) => { if ((n - 1 - i) % 7 === 0) out.push([i, anDate(b.from)]); });
  else {
    let last = -9;
    bk.forEach((b, i) => {
      const we = b.from - anWd(b.from) + 6; // the Sunday of this week
      if (anD(we).getUTCDate() <= 7 && i - last >= 4) { out.push([i, AN_MON[anD(we).getUTCMonth()]]); last = i; }
    });
  }
  return { n, list: out };
}
const anXlHtml = (xl) => '<div class="axl">' + xl.list.map(([i, t]) => '<span style="' + (i / xl.n > 0.9 ? "right:0" : "left:" + ((i + 0.5) / xl.n) * 100 + "%;transform:translateX(-50%)") + '">' + esc(t) + "</span>").join("") + "</div>";
const anLegend = (ser) => '<div class="leg">' + ser.map((s) => '<span><u class="sq" style="background:' + s.col + '"></u>' + esc(s.name) + "</span>").join("") + "</div>";

/* ---------- charts ---------- */
// stacked or single bars. items: [{ t: "title|line|line", v: [values, bottom segment first] }]
function anStack(items, ser, o) {
  const H = 116, tot = items.map((it) => it.v.reduce((x, y) => x + y, 0)), max = anNice(Math.max(1, ...tot)), fmt = o.fmt || anN;
  const bars = items.map((it, k) => {
    let first = true, segs = "";
    for (let s = ser.length - 1; s >= 0; s--) { // the top segment comes first in the markup
      const v = it.v[s]; if (!(v > 0)) continue;
      segs += '<i style="height:' + Math.max(3, Math.round((v / max) * H)) + "px;background:" + ser[s].col + (first ? ";border-radius:4px 4px 0 0" : "") + '"></i>'; first = false;
    }
    return '<div class="abr" data-t="' + esc(it.t) + '"' + (items.length <= 31 ? ' tabindex="0"' : "") + ">" + segs + "</div>";
  }).join("");
  return '<div class="ach"><div class="ay"><span>' + fmt(max) + "</span><span>" + fmt(max / 2) + '</span><span>0</span></div><div class="aw"><div class="apl' + (items.length > 40 ? " thin" : "") + '" role="img" aria-label="' + esc(o.aria) + '">' + bars + "</div>" + anXlHtml(o.xl) + "</div></div>"
    + (ser.length > 1 ? anLegend(ser) : "");
}
// a line (or an area) over time. pts: [{ v: number | null, t: "title|line" }]
function anLine(pts, o) {
  const W = Math.max(200, ($("anb").clientWidth || 340) - 32 - 50), H = 116, n = pts.length, max = o.max, lo = o.min || 0, fmt = o.fmt || anN;
  const X = (i) => ((i + 0.5) * W) / n, Y = (v) => H - 2 - ((Math.max(lo, Math.min(v, max)) - lo) / (max - lo)) * (H - 4);
  let d = "", pen = false, dots = "", area = "", run = [];
  const flush = () => { if (o.area && run.length > 1) area += '<path d="M' + X(run[0]) + "," + (H - 2) + run.map((i) => " L" + X(i) + "," + Y(pts[i].v)).join("") + " L" + X(run[run.length - 1]) + "," + (H - 2) + 'Z" fill="' + o.col + '" opacity=".14"/>'; run = []; };
  pts.forEach((p, i) => {
    if (p.v == null) { pen = false; flush(); return; }
    d += (pen ? " L" : " M") + X(i).toFixed(1) + "," + Y(p.v).toFixed(1); pen = true; run.push(i);
    dots += '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(p.v).toFixed(1) + '" r="' + (n > 40 ? 2.4 : 3.4) + '" fill="' + o.col + '" stroke="var(--card)" stroke-width="2"/>';
  });
  flush();
  const hits = pts.map((p, i) => '<rect class="hit" x="' + ((i * W) / n).toFixed(1) + '" y="0" width="' + (W / n).toFixed(1) + '" height="' + H + '" data-t="' + esc(p.t) + '"></rect>').join("");
  const goal = o.goal != null ? '<line x1="0" x2="' + W + '" y1="' + Y(o.goal) + '" y2="' + Y(o.goal) + '" stroke="var(--muted)" stroke-width="1" stroke-dasharray="4 4"/><text x="' + (W - 2) + '" y="' + (Y(o.goal) - 4) + '" text-anchor="end" class="ggl">' + esc(o.goalText) + "</text>" : "";
  return '<div class="ach"><div class="ay"><span>' + fmt(max) + "</span><span>" + fmt((max + lo) / 2) + "</span><span>" + fmt(lo) + '</span></div><div class="aw"><svg class="asv" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(o.aria) + '">'
    + '<line x1="0" x2="' + W + '" y1="1" y2="1" class="gd"/><line x1="0" x2="' + W + '" y1="' + H / 2 + '" y2="' + H / 2 + '" class="gd"/><line x1="0" x2="' + W + '" y1="' + (H - 1) + '" y2="' + (H - 1) + '" class="gd"/>'
    + area + goal + '<path d="' + d.trim() + '" fill="none" stroke="' + o.col + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>' + dots + hits + "</svg>" + anXlHtml(o.xl) + "</div></div>";
}

/* ---------- sections ---------- */
const anSec = (title, sub, body) => '<section class="ans"><h4>' + esc(title) + "</h4>" + (sub ? '<p class="ansub">' + esc(sub) + "</p>" : "") + body + "</section>";
const anTile = (v, l, small) => '<div class="atile"><b>' + v + "</b><span>" + esc(l) + "</span>" + (small ? "<small>" + small + "</small>" : "") + "</div>";
function anDelta(cur, prev, fmt, a) {
  if (a.range === "year" || (!cur && !prev)) return "";
  const w = a.range === "week" ? "last week" : "last month", d = cur - prev;
  return d === 0 ? "Same as " + w : (d > 0 ? "↑ " : "↓ ") + fmt(Math.abs(d)) + " vs " + w;
}

function anTiles(a) {
  const D = a.days, ans = anSum(D, (x) => Math.max(x.an, x.rv + x.ln)), mins = anSum(D, (x) => x.ms / 60000 + x.w / 60), pmins = a.prev.ms / 60000 + a.prev.w / 60;
  const act = D.filter((x) => x.pts > 0).length, rv = anSum(D, (x) => x.rv), pass = anSum(D, (x) => x.pass), ret = rv >= 5 ? anPct(pass, rv) : null;
  const words = anSum(D, (x) => x.wd), st = tdy ? tdy.streak : null;
  return '<div class="atiles">'
    + anTile(anN(ans), "Cards answered", anDelta(ans, a.prev.ans, anN, a))
    + anTile(anDur(mins), "Time studying", anDelta(Math.round(mins), Math.round(pmins), anDur, a))
    + anTile(act + " / " + a.n, "Days with study", anDelta(act, a.prev.act, (n) => n + (n === 1 ? " day" : " days"), a))
    + anTile(ret == null ? "–" : ret + "%", "Remembered when reviewing", ret == null ? "Not enough reviews yet" : pass + " of " + rv + " review answers")
    + anTile(anN(words), "New words saved", "")
    + anTile(st == null ? "–" : st + (st === 1 ? " day" : " days"), "Study streak", tdy && tdy.best ? "Best: " + tdy.best + (tdy.best === 1 ? " day" : " days") : "")
    + "</div>";
}

// the calendar: every day is a square, the darker the more points
function anHeat(a) {
  const D = a.days, mx = Math.max(1, ...D.map((x) => x.pts)), lv = (p) => (p <= 0 ? 0 : 1 + Math.min(3, Math.floor((3.999 * p) / mx)));
  const tip = (x) => {
    const ans = Math.max(x.an, x.rv + x.ln), mins = x.ms / 60000 + x.w / 60;
    return anFull(x.d) + "|" + (x.pts ? x.pts + (x.pts === 1 ? " point" : " points") : "No study") + (ans ? "|Cards answered: " + ans : "") + (mins >= 1 ? "|Time: " + anDur(mins) : "") + (x.sv ? "|Words saved: " + x.sv : "") + (x.pr ? "|Exercise points: " + x.pr : "");
  };
  const legend = '<div class="hlg">Less<i class="hc l0"></i><i class="hc l1"></i><i class="hc l2"></i><i class="hc l3"></i><i class="hc l4"></i>More</div>';
  if (a.range === "week") {
    return '<div class="hw" role="img" aria-label="Study points for each day of the week">' + D.map((x) => '<div class="hd' + (x.d === a.today ? " td" : "") + '"><i class="hc l' + lv(x.pts) + '" data-t="' + esc(tip(x)) + '"><em>' + (x.pts || "") + "</em></i><span>" + AN_DAY[anWd(x.d)] + "</span><small>" + anDate(x.d) + "</small></div>").join("") + "</div>" + legend;
  }
  const year = a.range === "year", cs = year ? 11 : 36, gap = year ? 3 : 4, start = D[0].d - anWd(D[0].d), cols = Math.floor((a.today - start) / 7) + 1;
  let cells = "", months = [], lastM = -1;
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < 7; r++) {
      const d = start + c * 7 + r, x = d >= D[0].d && d <= a.today ? D[d - D[0].d] : null;
      if (!x) { cells += '<i class="hc" style="visibility:hidden"></i>'; continue; }
      const dt = anD(d);
      if (dt.getUTCMonth() !== lastM && (dt.getUTCDate() <= 7 || c === 0)) { // a month label above the week where the month starts
        const left = c * (cs + gap);
        if (months.length && months[months.length - 1].left === 0 && left - months[months.length - 1].left < 34) months.pop(); // the first label would touch this one
        if (!months.length || left - months[months.length - 1].left >= 34) months.push({ left, t: AN_MON[dt.getUTCMonth()] });
        lastM = dt.getUTCMonth();
      }
      cells += '<i class="hc l' + lv(x.pts) + (d === a.today ? " td" : "") + '" data-t="' + esc(tip(x)) + '">' + (year ? "" : "<em>" + dt.getUTCDate() + "</em>") + "</i>";
    }
  }
  const lab = AN_DAY.map((t, i) => "<span>" + (i % 2 === 0 ? t : "") + "</span>").join("");
  return '<div class="hm" style="--cs:' + cs + "px;--gp:" + gap + 'px"><div class="hml"><span class="sp"></span>' + lab + '</div><div class="hms" id="hms"><div class="hmm">' + months.map((m) => '<span style="left:' + m.left + 'px">' + m.t + "</span>").join("") + '</div><div class="hmg" role="img" aria-label="Study points for every day">' + cells + "</div></div></div>" + legend;
}

function anCards(a, bk) {
  const ser = [{ name: "Review", col: "var(--c1)" }, { name: "Learning", col: "var(--c2)" }], xl = anXlLoc(bk, a);
  const items = bk.map((b) => ({ t: b.label + "|Review: " + b.rv + "|Learning: " + b.ln, v: [b.rv, b.ln] }));
  if (!items.some((i) => i.v[0] + i.v[1])) return '<p class="ansub">No cards answered in this period.</p>';
  return anStack(items, ser, { xl, aria: "Cards answered " + (a.range === "year" ? "per week" : "per day") });
}
const anXlLoc = (bk, a) => anXl(bk, a.range);
function anTime(a, bk) {
  const ser = [{ name: "Card review", col: "var(--c1)" }, { name: "Video", col: "var(--c3)" }], fmt = (m) => (m >= 120 ? Math.round((m / 60) * 10) / 10 + " h" : Math.round(m) + " min");
  const items = bk.map((b) => ({ t: b.label + "|Card review: " + anDur(b.min) + "|Video: " + anDur(b.vid), v: [b.min, b.vid] }));
  if (!items.some((i) => i.v[0] + i.v[1] >= 0.5)) return '<p class="ansub">No study time in this period.</p>';
  return anStack(items, ser, { xl: anXlLoc(bk, a), fmt, aria: "Study time " + (a.range === "year" ? "per week" : "per day") });
}
function anRetention(a, bk) {
  const min = a.range === "year" ? 10 : 3, pts = bk.map((b) => ({ v: b.rv >= min ? Math.round((100 * b.pass) / b.rv) : null, t: b.label + "|" + (b.rv >= min ? "Remembered: " + Math.round((100 * b.pass) / b.rv) + "%|" + b.pass + " of " + b.rv + " reviews" : b.rv ? "Only " + b.rv + (b.rv === 1 ? " review" : " reviews") + " (too few to count)" : "No reviews") }));
  if (!pts.some((p) => p.v != null)) return '<p class="ansub">Review a few more cards and your memory line will appear here.</p>';
  const low = Math.min(...pts.filter((p) => p.v != null).map((p) => p.v)), lo = Math.max(0, Math.min(80, Math.floor((low - 5) / 10) * 10));
  return anLine(pts, { max: 100, min: lo, col: "var(--c1)", goal: 90, goalText: "Goal 90%", fmt: (v) => Math.round(v) + "%", xl: anXlLoc(bk, a), aria: "Share of cards remembered when reviewing" });
}

function anButtons(a) {
  const NAMES = ["Again", "Hard", "Good", "Easy"], row = (title, v) => {
    const n = v.reduce((x, y) => x + y, 0);
    if (!n) return '<div class="bkr"><div class="lvh"><b>' + title + '</b><span>No answers yet</span></div></div>';
    return '<div class="bkr"><div class="lvh"><b>' + title + "</b><span>" + anN(n) + ' answers</span></div><div class="bkb">'
      + v.map((x, i) => (x ? '<i class="bk' + (i + 1) + '" style="flex:' + x + '" data-t="' + esc(title + "|" + NAMES[i] + ": " + x + " (" + Math.round((100 * x) / n) + "%)") + '"></i>' : "")).join("")
      + '</div><div class="bkl">' + v.map((x, i) => '<span><u class="bk' + (i + 1) + '"></u>' + NAMES[i] + " <b>" + Math.round((100 * x) / n) + "%</b></span>").join("") + "</div></div>";
  };
  return row("Review cards", a.btn.review) + row("New and learning cards", a.btn.learn);
}

function anLevels(a) {
  if (!a.words) return '<p class="ansub">Save words to see which level they are.</p>';
  const L = a.levels, haveMax = Math.max(1, ...L.map((l) => l.have)), anyTotal = L.some((l) => l.total);
  const row = (name, l) => {
    const base = anyTotal && l.total ? l.total : haveMax, m = (100 * l.mature) / base, h = (100 * (l.have - l.mature)) / base;
    return '<div class="lv"><div class="lvh"><b>' + name + "</b><span>" + l.mature + " known · " + l.have + " saved" + (anyTotal && l.total ? " · " + anN(l.total) + " in the dictionary" : "") + '</span></div><div class="lvb"><i class="k" style="width:' + m + '%" data-t="' + esc(name + "|Known: " + l.mature + "|Saved, not yet known: " + (l.have - l.mature)) + '"></i><i class="s" style="width:' + h + '%"></i></div></div>';
  };
  const other = a.other && a.other.n ? row("Other words", { have: a.other.n, mature: a.other.m, total: 0 }) : "";
  return L.map((l) => row(l.lvl, l)).join("") + other + '<div class="leg"><span><u class="sq" style="background:var(--h4)"></u>Known (remembered for 21+ days)</span><span><u class="sq" style="background:var(--h2)"></u>Saved</span></div>';
}

function anExercises(a) {
  const NAME = { fill: "Fill the blank", match: "Match", dict: "Dictation", say: "Say it" };
  if (!a.prac.length) return '<p class="ansub">Do an exercise (Practice on your deck) and your accuracy will show here.</p>';
  return a.prac.map((p) => { const pc = anPct(p.ok, p.tot) || 0; return '<div class="lv"><div class="lvh"><b>' + (NAME[p.type] || p.type) + "</b><span>" + pc + "% · " + p.ok + " of " + p.tot + " right · " + p.n + (p.n === 1 ? " round" : " rounds") + '</span></div><div class="lvb"><i class="k" style="width:' + pc + '%"></i></div></div>'; }).join("");
}

function anStates(a) {
  const c = a.counts, wt = Math.max(1, a.words), S = [["New", c.new, "var(--g1)"], ["Learning", c.learning, "var(--c2)"], ["Young", c.young, "var(--h3)"], ["Mature", c.mature, "var(--h4)"], ["Suspended", c.susp, "var(--line)"]];
  return '<div class="stg" role="img" aria-label="Your words by state">' + S.map((s) => (s[1] ? '<i style="width:' + (s[1] / wt) * 100 + "%;background:" + s[2] + '" data-t="' + esc(s[0] + "|" + s[1] + (s[1] === 1 ? " word" : " words")) + '"></i>' : "")).join("") + "</div>"
    + '<div class="leg">' + S.map((s) => '<span><u class="sq" style="background:' + s[2] + '"></u>' + s[0] + " <b>" + s[1] + "</b></span>").join("") + "</div>";
}
function anGrowth(a, bk) {
  let total = a.wordsBefore; const pts = bk.map((b) => { total += b.wd; return { v: total, t: b.label + "|" + total + (total === 1 ? " word" : " words") + (b.wd ? "|+" + b.wd + " added" : "") }; });
  const max = anNice(Math.max(1, total));
  if (total === a.wordsBefore && !a.words) return "";
  return '<div class="ast">Words saved over time</div>' + anLine(pts, { max, col: "var(--c1)", area: true, xl: anXlLoc(bk, a), aria: "Number of saved words over time" });
}
function anForecast(a) {
  const f = a.forecast;
  if (!f.some((n) => n)) return '<p class="ansub">No cards are waiting for the next 30 days.</p>';
  const items = f.map((n, i) => ({ t: (i === 0 ? "Today" : i === 1 ? "Tomorrow" : anFull(a.today + i)) + "|" + n + (n === 1 ? " card" : " cards"), v: [n] }));
  const xl = { n: 30, list: [[0, "Today"], [5, "+5 d"], [10, "+10 d"], [15, "+15 d"], [20, "+20 d"], [25, "+25 d"]] };
  return anStack(items, [{ name: "Cards", col: "var(--c1)" }], { xl, aria: "Cards due in each of the next 30 days" });
}
function anIntervals(a) {
  const names = ["1 d", "2–3 d", "4–7 d", "8–14 d", "15–30 d", "31–90 d", "90+ d"];
  if (!a.ivl.some((n) => n)) return '<p class="ansub">Cards you have learned will show up here.</p>';
  const items = a.ivl.map((n, i) => ({ t: names[i] + "|" + n + (n === 1 ? " card" : " cards"), v: [n] }));
  return anStack(items, [{ name: "Cards", col: "var(--c1)" }], { xl: { n: 7, list: names.map((t, i) => [i, t.replace(" d", "")]) }, aria: "How many cards have each review interval" });
}
function anWeak(a) {
  return a.weak.length ? '<ul class="weak">' + a.weak.map((w) => "<li><b>" + esc(w.en) + "</b> <span>" + esc(w.uz) + " · " + w.lapses + "×</span></li>").join("") + "</ul>" : '<p class="ansub">You have not forgotten any word yet. 👏</p>';
}
function anTable(a, bk) {
  const rows = bk.slice().reverse().map((b) => "<tr><td>" + esc(b.label) + "</td><td>" + b.ans + "</td><td>" + (b.rv ? Math.round((100 * b.pass) / b.rv) + "%" : "–") + "</td><td>" + anDur(b.min + b.vid) + "</td><td>" + b.wd + "</td><td>" + b.pts + "</td></tr>").join("");
  return '<details class="atb"><summary>Show the numbers as a table</summary><div class="tw"><table><thead><tr><th>' + (a.range === "year" ? "Week" : "Day") + "</th><th>Cards</th><th>Remembered</th><th>Time</th><th>New words</th><th>Points</th></tr></thead><tbody>" + rows + "</tbody></table></div></details>";
}

function anaPaintAll(a) {
  const bk = anBuckets(a), box = $("anb"), keep = $("anc").scrollTop, per = a.range === "year" ? "per week" : "per day";
  $("anp").textContent = anDate(a.days[0].d) + (a.range === "year" ? ", " + anD(a.days[0].d).getUTCFullYear() : "") + " – " + anDate(a.today) + ", " + anD(a.today).getUTCFullYear() + " · " + a.n + " days";
  box.innerHTML = anTiles(a)
    + anSec("Activity", "Every square is a day. The darker it is, the more you did (cards, video, new words, exercises).", anHeat(a))
    + anSec("Cards answered " + per, "Review = cards you already knew. Learning = new and forgotten cards.", anCards(a, bk))
    + anSec("Time studying " + per, "Time spent answering cards, plus the video you watched.", anTime(a, bk))
    + anSec("Remembered when reviewing", "The share of review answers that were not “Again”. A good aim is 90%.", anRetention(a, bk))
    + anSec("Answer buttons", "How you answered. Many “Again” answers mean the cards come back too soon or are too hard.", anButtons(a))
    + anSec("Your level, A1 – C2", "The words you saved, by level of the dictionary. “Known” means the card is remembered for 21 days or more.", anLevels(a))
    + anSec("Exercises", "How many answers were right in the exercises of this period.", anExercises(a))
    + anSec("Your words", a.words + (a.words === 1 ? " word" : " words") + " in your decks.", anStates(a) + anGrowth(a, bk))
    + anSec("Cards coming up", "How many cards are due in each of the next 30 days.", anForecast(a))
    + anSec("How long until the next review", "The interval of your cards, in days. Longer is better: it means you remember them.", anIntervals(a))
    + anSec("Words you forget most", "", anWeak(a))
    + anTable(a, bk);
  const sc = $("hms"); if (sc) sc.scrollLeft = sc.scrollWidth; // the year calendar starts at today
  $("anc").scrollTop = keep;
}

/* ---------- opening, loading, tooltips ---------- */
function anaChips() { document.querySelectorAll("#anam [data-r]").forEach((b) => { const on = b.dataset.r === anaR; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); }); }
async function anaShow(range) {
  anaR = range; const seq = ++anaSeq, c = anaC[range], fresh = c && Date.now() - c.at < (range === "year" ? 3e5 : 3e4);
  anaChips(); anTipHide();
  if (c) anaPaintAll(c.a); else { $("anp").textContent = ""; $("anb").innerHTML = '<p class="ansub anload">Loading…</p>'; }
  if (fresh) return;
  try {
    const a = await api("/api/analysis?range=" + range);
    anaC[range] = { at: Date.now(), a };
    if (range === "week") { ana = a; paintAna(); }
    if (seq === anaSeq && !$("anam").hidden) anaPaintAll(a);
  } catch (e) {
    if (seq === anaSeq && !c) $("anb").innerHTML = '<p class="ansub anload">' + esc(e.message || "Could not load.") + '</p><button class="btn alt sm" data-r="' + range + '">Try again</button>';
  }
}
function anaOpen(range) { $("anam").hidden = false; anaShow(range || "week"); $("anx").focus(); }
function anaClose() { $("anam").hidden = true; anTipHide(); anaSeq++; }

function anTip(el) {
  const tp = $("antip"), L = el.dataset.t.split("|");
  if (anTipEl) anTipEl.classList.remove("on");
  tp.innerHTML = "<b>" + esc(L[0]) + "</b>" + L.slice(1).map((s) => "<span>" + esc(s) + "</span>").join("");
  tp.hidden = false; el.classList.add("on"); anTipEl = el;
  const r = el.getBoundingClientRect(), w = tp.offsetWidth, h = tp.offsetHeight;
  tp.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px";
  tp.style.top = (r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8) + "px";
}
function anTipHide() { if (anTipEl) anTipEl.classList.remove("on"); anTipEl = null; $("antip").hidden = true; }
$("anam").addEventListener("pointerover", (e) => { const el = e.pointerType === "mouse" && e.target.closest("[data-t]"); if (el) anTip(el); });
$("anam").addEventListener("pointerout", (e) => { if (e.pointerType === "mouse" && e.target.closest("[data-t]")) anTipHide(); });
$("anam").addEventListener("focusin", (e) => { const el = e.target.closest("[data-t]"); if (el && el.matches(":focus-visible")) anTip(el); }); // only for the keyboard; a tap shows it in the click handler
$("anam").addEventListener("focusout", anTipHide);
$("anam").addEventListener("click", (e) => {
  const r = e.target.closest("[data-r]"); if (r) return anaShow(r.dataset.r);
  const el = e.target.closest("[data-t]");
  if (el && e.pointerType !== "mouse") { if (el === anTipEl) anTipHide(); else anTip(el); return; }
  if (!el) anTipHide();
  if (e.target === $("anam")) anaClose();
});
$("anx").onclick = anaClose;
$("anc").addEventListener("scroll", anTipHide, { passive: true });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("anam").hidden) anaClose(); });
let anRz = 0;
addEventListener("resize", () => { clearTimeout(anRz); anRz = setTimeout(() => { const c = anaC[anaR]; if (c && !$("anam").hidden) anaPaintAll(c.a); }, 200); });
