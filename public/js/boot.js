"use strict";

/* ================= boot ================= */
(async function boot() {
  setMode("login");
  if (!token) return;
  try { const m = await api("/api/me"); await enter(m.user); }
  catch (e) { if (e.status === 401) signedOut(); else { toast(e.message); } }
})();
