"use strict";

/* Install as a real app (WebAPK). "Add to Home screen" / "Create shortcut" keeps the Chrome badge. */
let instEv = null;
const standalone = () =>
  (window.matchMedia && matchMedia("(display-mode: standalone)").matches) ||
  navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((err) => {
    console.warn("SW register failed:", err);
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
  toast("App installed. Delete the old icon that still has the Chrome badge.");
});

function paintInst() {
  const std = standalone();
  const can = !std && !!(instEv || isIOS);
  const off = $("app").hidden;
  $("instb").hidden =
    !can || off || ls.get("tbl_inst_x") === "1" || !$("stage").hidden;
  $("instc").hidden = std || off;
  const land = $("landinst");
  if (land) land.hidden = std || !instEv;
  $("instt").textContent = instEv
    ? "Tap Install. That adds a real app with no Chrome badge. Do not use Add to Home screen or Create shortcut."
    : isIOS
      ? "In Safari tap Share, then “Add to Home Screen”."
      : "Chrome menu (⋮) → Install app. Do not choose Add to Home screen or Create shortcut — that icon keeps the Chrome badge.";
  $("instbtn").hidden = !instEv;
}

async function doInstall() {
  if (instEv) {
    const ev = instEv;
    instEv = null;
    try {
      ev.prompt();
      await ev.userChoice;
    } catch (e) {}
    paintInst();
  } else if (isIOS) {
    toast("Tap Share, then “Add to Home Screen”");
  } else {
    toast("Open the Chrome menu and tap Install app, not Add to Home screen");
  }
}

$("instgo").onclick = doInstall;
$("instbtn").onclick = doInstall;
const landBtn = $("landinst");
if (landBtn) landBtn.onclick = doInstall;
$("instx").onclick = () => {
  ls.set("tbl_inst_x", "1");
  paintInst();
};

// sahifa yuklanganda ham holatni yangilash
paintInst();