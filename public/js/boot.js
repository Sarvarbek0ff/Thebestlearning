"use strict";

/* ================= boot ================= */
(async function boot() {
  setMode("login");
  api("/api/config").then((c) => { CFG = c || CFG; paintAuth(); paintNotice(); }).catch(() => {}); // is the email code set up? is Google set up?
  if (!token) return;
  try { const m = await api("/api/me"); if (m.verify) needVerify(m.user); else await enter(m.user); }
  catch (e) { if (e.status === 401) signedOut(); else if (!(await enterOffline())) toast(e.message); }
})();

document.querySelectorAll("#nav button").forEach((b) => {
  const svg = b.querySelector("svg");
  if (svg && !b.querySelector(".nic")) {
    const sp = document.createElement("span");
    sp.className = "nic";
    svg.parentNode.insertBefore(sp, svg);
    sp.appendChild(svg);
  }
});
const otpInputs = [...document.querySelectorAll("#otpbox input")];
if (otpInputs.length === 6 && $("ccode")) {
  const syncOtp = () => { $("ccode").value = otpInputs.map((x) => x.value).join(""); };
  otpInputs.forEach((inp, idx) => {
    inp.addEventListener("input", () => {
      inp.value = inp.value.replace(/\D/g, "").slice(-1);
      syncOtp();
      if (inp.value && idx < 5) otpInputs[idx + 1].focus();
    });
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !inp.value && idx > 0) otpInputs[idx - 1].focus();
    });
    inp.addEventListener("paste", (e) => {
      const txt = (e.clipboardData.getData("text") || "").replace(/\D/g, "").slice(0, 6);
      if (txt.length) {
        e.preventDefault();
        txt.split("").forEach((ch, k) => { if (otpInputs[k]) otpInputs[k].value = ch; });
        syncOtp();
        otpInputs[Math.min(5, txt.length)].focus();
      }
    });
  });
}
