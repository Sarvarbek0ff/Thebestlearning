"use strict";

/* ================= boot ================= */
(async function boot() {
  setMode("login");
  api("/api/config").then((c) => { CFG = c || CFG; paintAuth(); paintNotice(); }).catch(() => {}); // is the email code set up? is Google set up?
  if (!token) return;
  try { const m = await api("/api/me"); if (m.verify) needVerify(m.user); else await enter(m.user); }
  catch (e) { if (e.status === 401) signedOut(); else if (!(await enterOffline())) toast(e.message); }
})();
