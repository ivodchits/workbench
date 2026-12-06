// A lenient compare of a typed answer with the expected one (tutors plan T1.5, shared with
// T3.2's Type game). Case, accents (so ñ = n), punctuation, spacing and a leading article are
// ignored. What's left is exact, close (a slip or two, for the learner to judge: never graded
// for them) or different. The expected text may list alternatives, split on `/` or `;`, and a
// note in brackets is no part of the answer: `la mano / el brazo (f.)`.

export type Match = "exact" | "close" | "different";

/** Leading articles dropped before comparing: Spanish, and English for answers on the back. */
const ARTICLES = new Set(["el", "la", "los", "las", "lo", "un", "una", "unos", "unas", "the", "a", "an"]);

/** The answer as compared: lower case, no accents or punctuation, single spaces, no leading article. */
export function normalize(text: string): string {
  const words = text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  // A lone article is kept: then it is the answer.
  if (words.length > 1 && ARTICLES.has(words[0])) words.shift();
  return words.join(" ");
}

/** The answers `expected` accepts, normalized: split on `/` and `;`, notes in brackets left out. */
export function accepted(expected: string): string[] {
  return expected
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .split(/[/;]/)
    .map(normalize)
    .filter(Boolean);
}

/** Edits (insert, delete, change, swap two neighbours) from `a` to `b`. */
function distance(a: string, b: string): number {
  const rows: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}

/** How many slips still count as close to `target`: one, and one more per six letters past six. */
function slack(target: string): number {
  return target.length < 3 ? 0 : 1 + Math.floor(Math.max(0, target.length - 6) / 6);
}

/** How `answer` compares with `expected` (which may list alternatives); the best match wins. */
export function compare(answer: string, expected: string): Match {
  const typed = normalize(answer);
  if (!typed) return "different";
  let best: Match = "different";
  for (const target of accepted(expected)) {
    if (typed === target) return "exact";
    if (distance(typed, target) <= slack(target)) best = "close";
  }
  return best;
}
