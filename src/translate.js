/* TheBestLearning – English -> Uzbek translation */
import { cacheGet, cachePut, ck } from "./db.js";
import { gemini } from "./gemini.js";
import { HttpError, clean } from "./util.js";

// Smart contextual English -> Uzbek translator (v3).
// The versioned cache keys intentionally avoid reusing older, low-quality translations.
const SYS_WORD = `You are an expert English-to-Uzbek (Latin script) translator and English language teacher.
Translate the SELECTED WORD or expression according to its exact meaning in the FULL SENTENCE.

Rules:
- Context is more important than the first dictionary meaning.
- Detect phrasal verbs (give up, look after), idioms, collocations and multi-word expressions.
- If the selected word belongs to a phrasal verb or fixed expression, translate the WHOLE expression and identify it.
- Identify the selected word's part of speech and base/dictionary form (lemma). Preserve tense/person in the Uzbek translation where natural.
- Do not translate names, filler words or grammatical words unnaturally; explain their role briefly when needed.
- Use natural, fluent Uzbek in Latin script. Write Uzbek apostrophes as o‘ and g‘.
- Do not invent context. If the sentence is insufficient, say so in the explanation and lower confidence.
- Give alternatives only when they are genuinely plausible in this context, not a list of unrelated dictionary meanings.
- Examples must be short, natural and correctly translated.

Return ONLY valid JSON with exactly these keys:
{
  "translation": "the best contextual Uzbek meaning",
  "lemma": "English base form",
  "part_of_speech": "Uzbek grammatical label",
  "pronunciation": "simple readable pronunciation, or empty string",
  "expression": "the full phrasal verb/idiom/collocation if relevant, otherwise empty string",
  "explanation": "one short Uzbek explanation of why this meaning fits the sentence",
  "alternatives": ["up to 2 context-relevant Uzbek alternatives"],
  "examples": [{"english": "short English example", "uzbek": "natural Uzbek translation"}],
  "confidence": "high, medium, or low"
}
Keep translation concise. Provide at most 2 examples. Do not include Markdown or text outside JSON.`;

function parseJsonObject(text) {
  const raw = String(text || "").trim();
  const a = raw.indexOf("{");
  const b = raw.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(raw.slice(a, b + 1)); } catch (e) { return null; }
}

function normalizeWordDetails(obj, word, rawText = "") {
  const raw = String(rawText || "").trim();
  const fallback = (/^[{[]/.test(raw) ? "" : clean(raw, 100)).replace(/^['"“”\s]+|['"“”\s]+$/g, "");
  const translation = clean(obj && (obj.translation || obj.meaning), 100) || fallback;
  if (!translation) return null;
  const examples = Array.isArray(obj && obj.examples) ? obj.examples.slice(0, 2).map((x) => ({
    english: clean(x && (x.english || x.en), 180),
    uzbek: clean(x && (x.uzbek || x.uz), 180)
  })).filter((x) => x.english && x.uzbek) : [];
  const alternatives = Array.isArray(obj && obj.alternatives)
    ? obj.alternatives.map((x) => clean(x, 80)).filter(Boolean).slice(0, 2) : [];
  const confidence = ["high", "medium", "low"].includes(String(obj && obj.confidence).toLowerCase())
    ? String(obj.confidence).toLowerCase() : "medium";
  return {
    translation,
    lemma: clean(obj && obj.lemma, 60) || clean(word, 60),
    part_of_speech: clean(obj && obj.part_of_speech, 50),
    pronunciation: clean(obj && obj.pronunciation, 80),
    expression: clean(obj && obj.expression, 100),
    explanation: clean(obj && obj.explanation, 300),
    alternatives,
    examples,
    confidence
  };
}

// Returns the full smart-translation object. Cache format is JSON and is isolated from old cache entries.
export async function translateWordDetails(env, word, sentence) {
  word = clean(word, 60);
  sentence = clean(sentence, 600);
  if (!word) throw new HttpError("Choose an English word first.");
  if (!sentence) sentence = word;
  const key = await ck("wd3", word.toLowerCase(), sentence.toLowerCase());
  const hit = (await cacheGet(env, [key]).catch(() => ({})))[key];
  if (hit) {
    try {
      const cached = normalizeWordDetails(JSON.parse(hit), word);
      if (cached) return cached;
    } catch (e) {}
  }

  const userPrompt = `Selected text: ${word}\nFull sentence: ${sentence}\n\nTranslate the selected text as it is used here. If it is part of a phrasal verb, idiom or fixed expression, identify and translate that expression. Return the required JSON.`;
  let lastError = null;
  try {
    const raw = await gemini(env, SYS_WORD, userPrompt, 500, 14000);
    const details = normalizeWordDetails(parseJsonObject(raw), word, raw);
    if (details) {
      await cachePut(env, [[key, JSON.stringify(details)]]).catch(() => {});
      return details;
    }
    lastError = new Error("The translator returned an unreadable answer. Please tap the word again.");
  } catch (e) { lastError = e; }

  // Workers AI is a fallback if Gemini is unavailable. Keep the response useful even if it returns plain text.
  if (env.AI) {
    for (const model of ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/meta/llama-3.1-8b-instruct"]) {
      try {
        const r = await env.AI.run(model, {
          messages: [{ role: "system", content: SYS_WORD }, { role: "user", content: userPrompt }],
          max_tokens: 500
        });
        const raw = String((r && r.response) || "");
        const details = normalizeWordDetails(parseJsonObject(raw), word, raw);
        if (details) {
          await cachePut(env, [[key, JSON.stringify(details)]]).catch(() => {});
          return details;
        }
      } catch (e) {}
    }
  }
  throw lastError || new Error("Translation failed.");
}

// Backward-compatible helper for existing code that only needs a short Uzbek meaning.
async function translateWord(env, word, sentence) {
  return (await translateWordDetails(env, word, sentence)).translation;
}

// Words are cut exactly like the browser cuts them (split on spaces, punctuation removed at both ends), so every tapped word finds its translation.
const normWord = (w) => w.replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
const SKIP = new Set(["a", "an", "the"]); // the browser answers these itself

// One word, short answer: the fast path for a tap that the line batch has not covered yet. It shares its cache keys with translateWords.
const SYS_QUICK = `Translate the SELECTED English word or expression into Uzbek (Latin script, write o‘ and g‘), exactly as it is used in the FULL SENTENCE. If it is part of a phrasal verb, idiom or fixed expression, translate the whole expression. Answer with the Uzbek meaning only (1-6 words), nothing else.`;
export async function translateQuick(env, word, sentence) {
  word = normWord(clean(word, 60).toLowerCase());
  sentence = clean(sentence, 600) || word;
  if (!word) throw new HttpError("Choose an English word first.");
  const key = await ck("w3", word, sentence.toLowerCase());
  const hit = (await cacheGet(env, [key]).catch(() => ({})))[key];
  if (hit) return hit;
  const raw = await gemini(env, SYS_QUICK, "Selected text: " + word + "\nFull sentence: " + sentence, 60, 9000);
  const v = clean(raw.split("\n")[0], 100).replace(/[*_`]/g, "").replace(/^["“”\s]+|["“”\s]+$/g, "");
  if (!v) throw new Error("The translator returned nothing.");
  await cachePut(env, [[key, v]]).catch(() => {});
  return v;
}

// All words of one subtitle line in ONE request, so the next taps in that line are instant.
export async function translateWords(env, sentence) {
  sentence = clean(sentence, 600);
  const words = [...new Set(sentence.toLowerCase().split(" ").map(normWord).filter((w) => w && !SKIP.has(w)))].slice(0, 40);
  if (!words.length) return {};
  const keys = await Promise.all(words.map((w) => ck("w3", w, sentence.toLowerCase())));
  const hits = await cacheGet(env, keys).catch(() => ({}));
  const out = {}, todo = [];
  words.forEach((w, i) => {
    const value = hits[keys[i]];
    if (value) out[w] = value;
    else todo.push(w);
  });
  if (todo.length) {
    const system = `You are an expert English-Uzbek contextual translator. For every listed target word, infer its exact meaning from the complete sentence. Detect phrasal verbs, idioms and fixed expressions; do not use an unrelated dictionary meaning. Use natural Uzbek Latin script with o‘ and g‘. Return ONLY a valid JSON object mapping every exact lowercase target word to a concise Uzbek meaning (1-6 words). Include every target key; no extra keys or markdown.`;
    let obj = null;
    try {
      const txt = await gemini(env, system,
        "Full sentence: " + sentence + "\nTarget words: " + JSON.stringify(todo), 1200, 14000);
      obj = parseJsonObject(txt);
    } catch (e) {}
    const put = [];
    for (const w of todo) {
      const v = clean(obj && obj[w], 100);
      if (v) {
        out[w] = v;
        put.push([keys[words.indexOf(w)], v]);
      }
    }
    await cachePut(env, put).catch(() => {});
    // A word the model skipped is not retried here (that made the whole line wait). The browser asks for that single word instead.
  }
  return out;
}

// Whole subtitle lines. Lines that were translated before come from the cache.
export async function translateLines(env, lines) {
  const keys = await Promise.all(lines.map((l) => ck("l3", l)));
  const hits = await cacheGet(env, keys).catch(() => ({}));
  const out = lines.map((l, i) => hits[keys[i]] || "");
  const idx = out.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0);
  // Smaller batches improve JSON reliability and reduce truncation on long subtitle selections.
  for (let offset = 0; offset < idx.length; offset += 10) {
    const batch = idx.slice(offset, offset + 10);
    try {
      const txt = await gemini(
        env,
        `Translate English subtitle lines into fluent, natural Uzbek (Latin script; use o‘ and g‘). Preserve the original meaning, tone, negation, names and speaker intent. Translate idioms and phrasal verbs by meaning, not word-for-word. Do not add explanations. Return ONLY a valid JSON array of Uzbek strings in exactly the same order and length as the input.`,
        JSON.stringify(batch.map((i) => lines[i])),
        1800,
        14000
      );
      let arr = null;
      const a = txt.indexOf("[");
      const b = txt.lastIndexOf("]");
      if (a >= 0 && b > a) { try { arr = JSON.parse(txt.slice(a, b + 1)); } catch (e) {} }
      if (Array.isArray(arr) && arr.length === batch.length) {
        const put = [];
        batch.forEach((li, k) => {
          const v = clean(arr[k], 500);
          if (v) { out[li] = v; put.push([keys[li], v]); }
        });
        await cachePut(env, put).catch(() => {});
      }
    } catch (e) {
      // Keep failed lines empty; the client can retry without receiving a misleading translation.
    }
  }
  return out;
}
