// Text normalisation and similarity helpers shared by the parser, the matcher and the evaluator.
// No dependencies: runs unchanged in Node 20+, Cloudflare Workers and the browser.

const STOP = new Set(['a', 'an', 'the', 'of', 'and', 'in', 'on', 'for', 'to', 'with', 'by', 'at', 'from', 'as', 'via', 'its', 'or']);

/** Lower-case, strip diacritics/markup/punctuation, collapse whitespace. Keeps CJK and Greek letters. */
export function norm(s) {
  if (!s) return '';
  return String(s)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/<[^>]+>/g, ' ') // Crossref titles sometimes carry <i>, <sub> …
    .toLowerCase()
    .replace(/&amp;/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function tokens(s, { dropStop = true } = {}) {
  const t = norm(s).split(' ').filter(Boolean);
  return dropStop ? t.filter((w) => !STOP.has(w)) : t;
}

/** Levenshtein distance with an early exit when the distance exceeds `max`. */
export function lev(a, b, max = Infinity) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = new Array(b.length + 1);
  let cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const c = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + c);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

/** 1 - normalised edit distance on the normalised strings (0..1). */
export function ratio(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x && !y) return 1;
  if (!x || !y) return 0;
  return 1 - lev(x, y) / Math.max(x.length, y.length);
}

/** Token-set overlap (Dice) on content words. Robust to word order and dropped subtitles. */
export function tokenDice(a, b) {
  const A = new Set(tokens(a));
  const B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return (2 * inter) / (A.size + B.size);
}

/**
 * Title similarity used for every decision. Takes the better of edit ratio and token Dice,
 * and also accepts "one title is the other plus a subtitle" (common in APA vs. Crossref).
 */
export function titleSim(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  let s = Math.max(ratio(x, y), tokenDice(x, y));
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 25 && long.startsWith(short)) s = Math.max(s, 0.97);
  return s;
}

/**
 * British/American spelling key for one normalised string: "sulphonamide" = "sulfonamide",
 * "behaviour" = "behavior", "organisation" = "organization", "centre" = "center", "analyse" = "analyze".
 * Applied to both sides, so a collision only ever makes two spellings of one word compare equal.
 */
export function spellKey(s) {
  return norm(s)
    .split(' ')
    .map((w) =>
      w
        .replace(/ph(?=o|a|i|u)/g, (m, i) => (/sul$/.test(w.slice(0, i)) ? 'f' : m))
        .replace(/(?<=\w{3})our(?=s?$|ed$|ing$|ite|able|ful)/, 'or')
        .replace(/(?<=\w{3})is(?=e[sd]?$|ing$|ation)/, 'iz')
        .replace(/(?<=\w{2})ys(?=e[sd]?$|ing$)/, 'yz')
        .replace(/(?<=\w{3})tre(?=s?$)/, 'ter')
        .replace(/(?<=\w)ae(?=m|t|d|s)/, 'e')
        .replace(/^oe(?=s|d)/, 'e'),
    )
    .join(' ');
}

/** Words that appear in `a` but not in `b` (for "title word changed" explanations). */
export function wordDiff(a, b) {
  const B = new Set(tokens(b, { dropStop: false }));
  return tokens(a, { dropStop: false }).filter((w) => !B.has(w));
}

/** Family-name key: ascii, lower, no spaces/hyphens/particles. "De Francisci" → "defrancisci". */
export function familyKey(s) {
  return norm(s).replace(/\s+/g, '');
}

export function normDoi(s) {
  if (!s) return '';
  return String(s)
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)\]]+$/, '')
    .toLowerCase();
}

export function venueSim(a, b) {
  if (!a || !b) return null;
  // "Journal of X / Society of X" (IEEE style container + publisher) → compare against both halves.
  const parts = String(a).split(/\s+\/\s+/);
  return Math.max(...parts.map((p) => Math.max(ratio(p, b), tokenDice(p, b), abbrevMatch(p, b) ? 0.9 : 0)));
}

/** "J. Am. Soc. Echocardiogr." vs "Journal of the American Society of Echocardiography". */
function abbrevMatch(a, b) {
  const short = tokens(a, { dropStop: true });
  const long = tokens(b, { dropStop: true });
  if (short.length < 2 || short.length !== long.length) return false;
  return short.every((w, i) => long[i].startsWith(w));
}
