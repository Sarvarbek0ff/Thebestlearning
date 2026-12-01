"use strict";

/* ================= install as an app (PWA) ================= */
let instEv = null;
const standalone = () =>
  (window.matchMedia && matchMedia("(display-mode: standalone)").matches) ||
  navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;

if ("serviceWorker" in navigator) {
  addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  });
}

addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  instEv = e;
  paintInst();
});

addEventListener("appinstalled", () => {
  instEv = null;
  paintInst();
  toast("TheBestLearning installed ✓");
});

function paintInst() {
  const std = standalone();
  const off = $("app") ? $("app").hidden : true;
  const stageHidden = $("stage") ? $("stage").hidden : true;
  const canBanner = !std && !!(instEv || isIOS);

  const instb = $("instb");
  if (instb) instb.hidden = !canBanner || off || ls.get("tbl_inst_x") === "1" || !stageHidden;

  const instc = $("instc");
  if (instc) instc.hidden = std || off;

  const instt = $("instt");
  if (instt) {
    instt.textContent = instEv
      ? "Install TheBestLearning as a standalone app on your home screen."
      : isIOS
      ? "Tap the Share button in Safari, then “Add to Home Screen”."
      : "Open the Chrome menu (⋮) and tap “Install app” (or “Add to Home screen” → “Install”, not “Create shortcut”).";
  }

  const instbtn = $("instbtn");
  if (instbtn) instbtn.hidden = !instEv;
}

async function doInstall() {
  if (instEv) {
    const ev = instEv;
    instEv = null;
    try {
      await ev.prompt();
      await ev.userChoice;
    } catch (e) {}
    paintInst();
  } else if (isIOS) {
    toast("Tap Share, then “Add to Home Screen”");
  } else {
    toast("Open Chrome menu (⋮) → “Install app”");
  }
}

if ($("instgo")) $("instgo").onclick = doInstall;
if ($("instbtn")) $("instbtn").onclick = doInstall;
if ($("instx")) $("instx").onclick = () => { ls.set("tbl_inst_x", "1"); paintInst(); };
