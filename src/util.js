/* TheBestLearning – small helpers used everywhere */

export const enc = new TextEncoder();
export const DAY = 864e5;

export class HttpError extends Error {
  constructor(message, status = 400, code = "") { super(message); this.status = status; this.code = code; }
}

/* ---------- small helpers ---------- */
export const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const rand = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
export const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
export const json = (o, status = 200) => Response.json(o, { status, headers: { "cache-control": "no-store" } });
export const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
