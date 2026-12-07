/* TheBestLearning – review scheduler (server side).
   The scheduler itself is public/js/fsrs.js: the phone and the server run exactly the same code. */
import "../public/js/fsrs.js";

export const { dayNum, dayStart, answer, buriesSibling } = globalThis.TBLSRS;
export const NEW_PER_DAY = 20, REV_PER_DAY = 200;         // the daily limits of a new deck (each deck can change them)
export const PRAC_MAX = 10, PRAC_REQ = 20;                // practice: at most 10 points a day, and at most 20 answers counted per request
