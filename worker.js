import html from "./index.html";

// Same project ID you pasted in index.html (Firebase > Project settings)
const PROJECT_ID = "PASTE_PROJECT_ID";

const b64u = (s) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

// Checks that the request comes from a signed-in Firebase user
async function verify(token) {
  try {
    const [h, p, s] = token.split(".");
    const dec = (x) => JSON.parse(new TextDecoder().decode(b64u(x)));
    const head = dec(h), pay = dec(p);
    if (pay.aud !== PROJECT_ID || pay.iss !== "https://securetoken.google.com/" + PROJECT_ID || pay.exp < Date.now() / 1000) return false;
    const { keys } = await (await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")).json();
    const jwk = keys.find((k) => k.kid === head.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(s), new TextEncoder().encode(h + "." + p));
  } catch (e) {
    return false;
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/api/transcribe" && req.method === "POST") {
      const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
      if (!(await verify(token))) return new Response("Please sign in again", { status: 401 });
      const { audio } = await req.json();
      const r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio, language: "en" });
      return Response.json({ segments: r.segments || [] });
    }
    return new Response(html, { headers: { "content-type": "text/html;charset=utf-8" } });
  },
};
