/* TheBestLearning – extract & translate word lists from photos or pasted text */
import { gemini, geminiVision } from "./gemini.js";
import { limit, burst } from "./limits.js";
import { HttpError, clean } from "./util.js";

const SYS_EXTRACT = `You are an English-Uzbek vocabulary assistant for Uzbek learners.
Extract vocabulary items from the input (image or text) and output pairs where "front" is ALWAYS English and "back" is ALWAYS Uzbek (Latin script; write o‘ and g‘ with ‘ and tutuq belgisi as ’).

How to handle mixed English & Uzbek content:
1. Paired English + Uzbek (e.g., from a student notebook or glossary table): pair the exact English word/phrase ("front") with its Uzbek translation ("back"). Keep the user's intended Uzbek meaning, only normalizing Uzbek apostrophes (o‘, g‘, ’).
2. English-only word/phrase: translate it accurately into natural Uzbek ("back").
3. Uzbek-only word/phrase: provide its most natural English equivalent as "front" and keep the Uzbek word/phrase as "back".
4. Ignore page numbers, dates, headers, exercise instructions, or random symbols.
5. Return at most 45 unique items in order of appearance.

Return ONLY a valid JSON array, no markdown:
[{"front":"english word or phrase","back":"o'zbekcha tarjimasi","sentence":"short natural English example (optional)"}]`;

function parseList(raw) {
  const s = String(raw || "");
  const a = s.indexOf("["), b = s.lastIndexOf("]");
  if (a < 0 || b <= a) return [];
  let arr = [];
  try { arr = JSON.parse(s.slice(a, b + 1)); } catch (e) { return []; }
  if (!Array.isArray(arr)) return [];
  const seen = new Set(), out = [];
  for (const x of arr) {
    const front = clean(x && (x.front || x.w || x.en), 80);
    const back = clean(x && (x.back || x.uz || x.meaning), 120);
    const sentence = clean(x && (x.sentence || x.ex), 240);
    if (!front || !back) continue;
    const k = front.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ front, back, sentence });
    if (out.length >= 45) break;
  }
  return out;
}

export async function extractWords(env, uid, b) {
  burst("scan:" + uid, 6, 60);
  await limit(env, "scan_day:" + uid, 30, 86400, "Daily scan/batch limit reached. Try again tomorrow.");
  if (b && b.image) {
    const m = String(b.image).match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
    if (!m) throw new HttpError("Invalid image format.");
    if (m[2].length > 2_400_000) throw new HttpError("Image is too large. Try a smaller photo.");
    const txt = await geminiVision(
      env,
      SYS_EXTRACT,
      "Extract all English and Uzbek vocabulary words/pairs from this image. Always put English in 'front' and Uzbek in 'back'. Return JSON array only.",
      m[2],
      m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase(),
      2800,
      24000
    );
    const items = parseList(txt);
    if (!items.length) throw new HttpError("No vocabulary words found in this image.");
    return { items };
  }
  const text = clean(b && b.text, 4000);
  if (!text) throw new HttpError("Paste some words first.");
  const txt = await gemini(
    env,
    SYS_EXTRACT,
    "Extract and translate the vocabulary words/pairs from this list (front=English, back=Uzbek). Return JSON array only:\n\n" + text,
    2600,
    18000
  );
  const items = parseList(txt);
  if (!items.length) throw new HttpError("Could not extract words from the list.");
  return { items };
}
