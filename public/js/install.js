"use strict";

/* ================= install as an app (PWA) ================= */
let instEv = null;
const standalone = () => (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
const UA = navigator.userAgent;
const isIOS = (/iphone|ipad|ipod/i.test(UA) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) && !window.MSStream; // (new iPads call themselves a Mac)
const inApp = /FBAN|FBAV|Instagram|Telegram|; wv\)/i.test(UA); // a link opened inside Telegram / Instagram / Facebook: these cannot install the app
if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); instEv = e; paintInst(); });
addEventListener("appinstalled", () => { instEv = null; paintInst(); toast("App installed ✓"); });
function paintInst() {
  const std = standalone(), can = !std && !!(instEv || isIOS || inApp), off = $("app").hidden;
  $("instb").hidden = !can || off || ls.get("tbl_inst_x") === "1" || !$("stage").hidden;
  $("instc").hidden = std || off;
  $("instt").textContent = instEv ? "Add TheBestLearning to your home screen. It opens full screen, like a normal app." : inApp ? "This page is open inside another app (Telegram, Instagram…). Open it in Chrome or Safari first (⋮ menu, then “Open in browser”), then install." : isIOS ? "Tap the Share button in Safari, then “Add to Home Screen”." : "Open the browser menu (⋮) and choose “Install app” or “Add to Home screen”.";
  $("instbtn").hidden = !instEv;
}
async function doInstall() {
  if (instEv) { const ev = instEv; instEv = null; try { ev.prompt(); await ev.userChoice; } catch (e) {} paintInst(); }
  else if (inApp) toast("Open this page in Chrome or Safari to install");
  else if (isIOS) toast("Tap Share, then “Add to Home Screen”");
}
$("instgo").onclick = doInstall; $("instbtn").onclick = doInstall;
$("instx").onclick = () => { ls.set("tbl_inst_x", "1"); paintInst(); };
