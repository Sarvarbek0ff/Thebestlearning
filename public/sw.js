// TheBestLearning service worker: lets the app open like an installed app. It never touches /api/ requests.
// SHELL = every file the page needs. When a new file is added to public/, add it here too.
const V = "tbl-v6";
const SHELL = ["/", "/style.css",
  "/js/core.js", "/js/fsrs.js", "/js/offline.js", "/js/account.js", "/js/player.js", "/js/upload.js", "/js/audio.js", "/js/mkv.js", "/js/subs.js",
  "/js/captions.js", "/js/tip.js", "/js/words.js", "/js/review.js", "/js/today.js",
  "/js/home.js", "/js/analysis.js", "/js/practice.js", "/js/install.js", "/js/vocab.js", "/js/boot.js"];
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).catch(() => {})); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== V).map((x) => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/") || u.pathname.startsWith("/admin")) return;
  const page = r.mode === "navigate";
  if (page || SHELL.includes(u.pathname)) {
    const key = SHELL.includes(u.pathname) ? u.pathname : "/";
    e.respondWith(fetch(r).then((x) => { if (x.ok && (key !== "/" || String(x.headers.get("content-type")).includes("text/html"))) { const c = x.clone(); caches.open(V).then((h) => h.put(key, c)); } return x; }).catch(() => caches.match(key)));
    return;
  }
  if (/\.png$/.test(u.pathname)) e.respondWith(caches.match(r).then((h) => h || fetch(r).then((x) => { const c = x.clone(); caches.open(V).then((k) => k.put(r, c)); return x; })));
});
