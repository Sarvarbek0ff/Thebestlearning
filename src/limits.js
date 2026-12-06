/* TheBestLearning – request limits, so one person cannot use up the free services */
import { HttpError } from "./util.js";

// At most `max` requests per `seconds` for one key (for example "login:1.2.3.4"). Counted in the database.
export async function limit(env, key, max, seconds, message) {
  const win = Math.floor(Date.now() / (seconds * 1000));
  const row = await env.DB.prepare("INSERT INTO rate(k,win,n) VALUES(?1,?2,1) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN win = ?2 THEN n + 1 ELSE 1 END, win = ?2 RETURNING n").bind(key, win).first();
  if (row && row.n > max) throw new HttpError(message || "Too many requests. Wait a little and try again.", 429);
}

// A quick limit kept in the memory of the running Worker (no database write): protects against bursts, e.g. a script calling the AI in a loop.
// It is not exact (several copies of the Worker may run), so the important limits use limit() above.
const mem = new Map();
export function burst(key, max, seconds, message) {
  const now = Date.now(), e = mem.get(key);
  if (!e || now > e.until) { if (mem.size > 5000) mem.clear(); mem.set(key, { n: 1, until: now + seconds * 1000 }); return; }
  if (++e.n > max) throw new HttpError(message || "Too many requests. Wait a little and try again.", 429);
}
