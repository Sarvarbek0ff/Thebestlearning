/* TheBestLearning – calls to the Gemini API */

/* ---------- AI helpers ---------- */
// Every model has its own free quota. If one is used up (429) the next one is tried, so a tap rarely fails.
const GEM_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite", "gemini-flash-lite-latest", "gemini-flash-latest"];
const cool = {}; // model -> time until which it is skipped after a 429
// Newer Gemini models reject thinkingBudget:0 and thinkingLevel:"minimal" with a generic
// "Request contains an invalid argument." Word translation does not need thinking.
const GEM_THINK = [null, { thinkingLevel: "low" }, { thinkingBudget: 0 }];
let gemOk = null; // the model + switch that worked last time in this isolate

async function gemCall(env, model, think, system, user, max, ms, partsIn) {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw Object.assign(
      new Error("Gemini API key is not configured. Add GEMINI_API_KEY as a Cloudflare Worker Secret."),
      { gem: "config" }
    );
  }

  const gc = { maxOutputTokens: Math.max(max, 2000) };
  if (think) gc.thinkingConfig = think;
  let r;
  try {
    r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ parts: partsIn || [{ text: user }] }], generationConfig: gc }),
      signal: AbortSignal.timeout(ms),
    });
  } catch (e) {
    throw Object.assign(new Error("The translator did not answer in time. Tap the word again."), { gem: "timeout" });
  }
  let j = null;
  try { j = await r.json(); } catch (e) {}
  if (r.ok) {
    const parts = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
    const text = parts ? parts.map((p) => p.text || "").join("").trim() : "";
    if (text) return text;
    throw Object.assign(new Error("The translator returned nothing."), { gem: "empty" });
  }
  const msg = (j && j.error && j.error.message) || "AI error " + r.status;
  if (r.status === 401 || r.status === 403) {
    throw Object.assign(
      new Error("Gemini rejected the API key. Check GEMINI_API_KEY in Cloudflare Worker Secrets and make sure the key can use the Gemini API."),
      { gem: r.status }
    );
  }
  if (r.status === 429) {
    throw Object.assign(
      new Error("Gemini rate limit reached. Wait a few seconds and try again."),
      { gem: 429 }
    );
  }
  throw Object.assign(new Error(msg), { gem: r.status });
}
export async function gemini(env, system, user, max = 1000, ms = 9000) {
  const run = async (m, t) => { const text = await gemCall(env, m, t, system, user, max, ms); gemOk = { m, t }; return text; };
  if (gemOk && !(cool[gemOk.m] > Date.now())) {
    try { return await run(gemOk.m, gemOk.t); }
    catch (e) {
      if (e.gem === 429) cool[gemOk.m] = Date.now() + 60000;
      else if (e.gem !== 400 && e.gem !== 404) throw e;
      gemOk = null;
    }
  }
  let err = null;
  for (const m of GEM_MODELS) {
    if (cool[m] > Date.now()) continue;
    for (const t of GEM_THINK) {
      try { return await run(m, t); }
      catch (e) {
        err = e;
        if (e.gem === 404) break;                                   // unknown model name: try the next model
        if (e.gem === 429) { cool[m] = Date.now() + 60000; break; } // this model's quota is used up: next model
        if (e.gem === 400) continue;                                // this thinking switch was rejected: try the next
        throw e;                                                    // timeout, bad key ...: report it
      }
    }
  }
  throw err || Object.assign(new Error("The translator is busy. Wait a few seconds and tap again."), { gem: 429 });
}

export async function geminiVision(env, system, userText, b64, mime = "image/jpeg", max = 2500, ms = 22000) {
  const parts = [{ text: userText }, { inlineData: { mimeType: mime, data: b64 } }];
  let err = null;
  for (const m of GEM_MODELS) {
    if (cool[m] > Date.now()) continue;
    for (const t of GEM_THINK) {
      try { return await gemCall(env, m, t, system, userText, max, ms, parts); }
      catch (e) {
        err = e;
        if (e.gem === 404) break;
        if (e.gem === 429) { cool[m] = Date.now() + 60000; break; }
        if (e.gem === 400) continue;
        throw e;
      }
    }
  }
  throw err || Object.assign(new Error("AI is busy. Try again in a few seconds."), { gem: 429 });
}
