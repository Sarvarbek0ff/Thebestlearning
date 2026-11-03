import html from "./index.html";

// Same project ID you pasted in index.html (Firebase > Project settings)
const PROJECT_ID = "thebestlearning";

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

// Asks Google Gemini (key is stored as a Cloudflare secret named GEMINI_API_KEY, never in the page)
async function claude(env, system, user, max = 1000) {
  const MODEL = "gemini-3.5-flash"; // if this stops working, use the model name shown in Google AI Studio
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + MODEL + ":generateContent", {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens: Math.max(max, 2000) },
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || "AI error " + r.status);
  return j.candidates[0].content.parts[0].text.trim();
}

// Reads the existing English captions of a YouTube video (works only if the video has them)
async function ytCaptions(id) {
  const page = await (
    await fetch("https://www.youtube.com/watch?v=" + id, { headers: { "Accept-Language": "en-US,en;q=0.9", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36" } })
  ).text();
  const m = page.match(/"captionTracks":(\[.*?\]),"(?:audioTracks|translationLanguages|defaultAudioTrackIndex)"/);
  if (!m) throw new Error("no captions");
  const tracks = JSON.parse(m[1]);
  const t = tracks.find((x) => x.languageCode.startsWith("en") && x.kind !== "asr") || tracks.find((x) => x.languageCode.startsWith("en"));
  if (!t) throw new Error("no english captions");
  const j = await (await fetch(t.baseUrl + "&fmt=json3")).json();
  const out = [];
  let cur = null;
  for (const ev of j.events || []) {
    if (!ev.segs) continue;
    const text = ev.segs.map((s) => s.utf8).join("").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const start = ev.tStartMs / 1000, end = (ev.tStartMs + (ev.dDurationMs || 2000)) / 1000;
    if (!cur) cur = { start, end, text };
    else { cur.text += " " + text; cur.end = end; }
    if (cur.text.length >= 70 || /[.!?]$/.test(cur.text)) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  if (!out.length) throw new Error("empty captions");
  return out;
}

const json = (o, status = 200) => Response.json(o, { status });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) {
      return new Response(html, { headers: { "content-type": "text/html;charset=utf-8" } });
    }
    if (req.method !== "POST") return new Response("Not found", { status: 404 });
    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    if (!(await verify(token))) return new Response("Please sign in again", { status: 401 });
    try {
      const body = await req.json();

      if (url.pathname === "/api/transcribe") {
        const r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: body.audio, language: "en" });
        return json({ segments: r.segments || [] });
      }

      if (url.pathname === "/api/yt") {
        if (!/^[A-Za-z0-9_-]{11}$/.test(body.id || "")) return new Response("Bad video id", { status: 400 });
        try { return json({ segments: await ytCaptions(body.id) }); }
        catch (e) { return new Response("No captions", { status: 422 }); }
      }

      if (url.pathname === "/api/translate") {
        const word = String(body.word || "").slice(0, 60), sentence = String(body.sentence || "").slice(0, 400);
        const meaning = await claude(
          env,
          "You translate English words into Uzbek (Latin script, use o‘ and g‘). Given a word and the sentence it appears in, reply with ONLY the Uzbek meaning of that word as used in that sentence: 1 to 4 words, no explanation, no quotes.",
          "Word: " + word + "\nSentence: " + sentence,
          100
        );
        return json({ meaning });
      }

      if (url.pathname === "/api/translate-lines") {
        const lines = (body.lines || []).slice(0, 40).map((l) => String(l).slice(0, 300));
        const out = await claude(
          env,
          "Translate each English subtitle line into natural Uzbek (Latin script, use o‘ and g‘). Reply with ONLY a JSON array of strings, same length and order as the input. No markdown.",
          JSON.stringify(lines),
          3000
        );
        const arr = JSON.parse(out.replace(/^```(?:json)?|```$/g, "").trim());
        return json({ lines: Array.isArray(arr) ? arr : [] });
      }
    } catch (e) {
      return new Response(String(e.message || e).slice(0, 200), { status: 500 });
    }
    return new Response("Not found", { status: 404 });
  },
};
