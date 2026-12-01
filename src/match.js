// Matching a cited reference against a candidate Work, and explaining every disagreement.
// Two separate questions, kept separate on purpose:
//   identity(rec, work)  — "is this candidate the work the citation is trying to cite?"
//   compare(rec, work)   — "given that it is, which cited fields are wrong?"
// Mixing them is what makes naive checkers call a real paper with a typo'd author "fabricated".

import { titleSim, familyKey, lev, normDoi, venueSim, wordDiff, norm, tokens, spellKey } from './text.js';

const GENERIC_VENUE = new Set(['journal', 'proceedings', 'proceeding', 'international', 'conference', 'national', 'annual', 'meeting', 'symposium', 'workshop', 'society', 'sciences', 'science', 'research', 'review', 'reviews', 'letters', 'transactions', 'advances', 'studies', 'ieee', 'acm', 'american', 'european', 'applied', 'engineering', 'technology', 'university', 'bulletin', 'reports', 'section', 'part', 'series', 'academy']);
const ARTICLES = new Set(['a', 'an', 'the', 'of', 'and', 'in', 'on', 'for', 'to', 'with', 'by', 'at', 'from']);

// Book catalogues often hold the main title only: "The power of reading" for
// "The power of reading: Insights from the research".
const mainTitle = (t) => String(t || '').split(/:\s/)[0];
const bookMainMatch = (rec, work) =>
  work.source === 'openlibrary' && mainTitle(rec.title) !== rec.title && [work.title, ...(work.altTitles || [])].some((t) => norm(t) === norm(mainTitle(rec.title)));

function bestTitleSim(rec, work) {
  const s = Math.max(titleSim(rec.title, work.title), ...(work.altTitles || []).map((t) => titleSim(rec.title, t)));
  return bookMainMatch(rec, work) ? Math.max(s, 0.95) : s;
}

function familyMatch(a, b) {
  const x = familyKey(a);
  const y = familyKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // Particles and compound surnames: "Sherbinin" vs "De Sherbinin", "Tuncel" vs "Kaya Tuncel".
  return (x.length >= 4 && y.endsWith(x)) || (y.length >= 4 && x.endsWith(y));
}

/** 0..1 confidence that `work` is the cited work. */
export function identity(rec, work) {
  if (rec.doi && work.doi && normDoi(rec.doi) === normDoi(work.doi)) {
    // A DOI match is strong evidence, but a DOI pasted onto a different title is a classic fabrication.
    return rec.title ? Math.max(0.5, bestTitleSim(rec, work)) : 0.95;
  }
  const t = rec.title ? bestTitleSim(rec, work) : 0;
  const first = rec.authors?.[0]?.family;
  // Cited first author = the record's first author is stronger evidence than "is one of the authors"
  // (a book review lists the book's author after the reviewer).
  const fa = first && work.authors?.length ? (familyMatch(first, work.authors[0].family) ? 1 : work.authors.some((a) => familyMatch(first, a.family)) ? 0.6 : 0) : 0.5;
  const yr = rec.year && work.years?.length ? (work.years.includes(rec.year) ? 1 : work.years.some((y) => Math.abs(y - rec.year) <= 1) ? 0.6 : 0) : 0.5;
  const vs = venueSim(rec.venue, work.venue);
  const vn = vs == null ? 0.5 : vs;
  return 0.65 * t + 0.15 * fa + 0.1 * yr + 0.1 * vn;
}

/**
 * Field-by-field disagreements between the citation and the matched work.
 * Each issue: { field, severity: 'major'|'minor', cited, found, note }
 */
export function compare(rec, work) {
  const issues = [];

  if (rec.title && work.title) {
    const s = bestTitleSim(rec, work);
    const cited = norm(rec.title);
    // Same title = identical after normalisation, or one is the other plus a subtitle.
    const same = [work.title, ...(work.altTitles || [])].some((t) => {
      const f = norm(t);
      // Spacing-only differences (markup removed without a space: "of<i>Saccharomyces</i>" → "ofSaccharomyces") are not errors.
      return f === cited || f.replace(/ /g, '') === cited.replace(/ /g, '') || spellKey(f) === spellKey(cited) || (Math.min(f.length, cited.length) >= 25 && (f.startsWith(cited + ' ') || cited.startsWith(f + ' ')));
    });
    if (!same && !bookMainMatch(rec, work)) {
      const missing = wordDiff(work.title, rec.title);
      const added = wordDiff(rec.title, work.title);
      const content = [...missing, ...added].filter((w) => !ARTICLES.has(w));
      issues.push({
        field: 'title',
        severity: content.length ? 'major' : 'minor',
        cited: rec.title,
        found: work.title,
        note: [missing.length ? `missing: ${missing.join(' ')}` : '', added.length ? `not in record: ${added.join(' ')}` : ''].filter(Boolean).join('; ') || `similarity ${s.toFixed(2)}`,
      });
    }
  }

  const first = rec.authors?.[0]?.family;
  if (first && work.authors?.length) {
    const f0 = work.authors[0].family;
    if (!familyMatch(first, f0)) {
      const idx = work.authors.findIndex((a) => familyMatch(first, a.family));
      if (idx > 0) {
        issues.push({ field: 'author', severity: 'minor', cited: first, found: f0, note: `cited first author is author #${idx + 1} in the record` });
      } else {
        const d = lev(familyKey(first), familyKey(f0), 4);
        issues.push({
          field: 'author',
          severity: 'major',
          cited: first,
          found: f0,
          note: d <= 3 ? `spelling differs (${d} edit${d > 1 ? 's' : ''})` : 'cited first author is not an author of this work',
        });
      }
    }
  }

  // Co-authors: a cited name that appears nowhere in the record's author list. Only against registries
  // that carry the full list (Crossref, arXiv), and only for names the parser read as surnames.
  if (rec.authors?.length > 1 && work.authors?.length > 1 && (work.source === 'crossref' || work.source === 'arxiv')) {
    const strangers = rec.authors
      .slice(1)
      .map((a) => a.family)
      .filter((f) => f && familyKey(f).length >= 2 && !/^(et|al|others)$/i.test(f) && !work.authors.some((a) => familyMatch(f, a.family) || familyMatch(f, a.given || '')));
    if (strangers.length) {
      issues.push({ field: 'authors', severity: 'major', cited: strangers.join(', '), found: work.authors.map((a) => a.family).join(', '), note: `not an author of this work: ${strangers.join(', ')}` });
    }
  }

  if (rec.year && work.years?.length && !work.years.includes(rec.year)) {
    issues.push({ field: 'year', severity: 'major', cited: rec.year, found: work.years.join('/'), note: `record years: ${work.years.join(', ')}` });
  }

  if (rec.venue && work.venues?.length && work.source !== 's2') {
    const s = Math.max(...work.venues.map((v) => venueSim(rec.venue, v) ?? 0));
    // Proceedings titles vary wildly ("Proc. of …", event name vs. book title): only flag clear conflicts.
    const distinctive = (v) => tokens(v).filter((w) => w.length > 3 && !GENERIC_VENUE.has(w));
    // One shared word is not enough: an event name like "Conference on Numerical Analysis" shares
    // "analysis" with "Journal of Policy Analysis and Management". Require half the cited distinctive words.
    const cited = [...new Set(distinctive(rec.venue))];
    const shared = cited.filter((w) => work.venues.some((v) => distinctive(v).includes(w)));
    // A record venue contained whole in the cited one ("… ChemInform" vs "ChemInform") is the parser
    // taking too much, not a wrong venue.
    const contains = work.venues.some((v) => { const n = norm(v); return n.length >= 4 && ` ${norm(rec.venue)} `.includes(` ${n} `); });
    const sharesWord = contains || (cited.length ? shared.length * 2 >= cited.length : false);
    if (s < 0.5 && !sharesWord) issues.push({ field: 'venue', severity: 'major', cited: rec.venue, found: work.venues[0], note: `similarity ${s.toFixed(2)}` });
  }

  if (rec.doi && work.doi && normDoi(rec.doi) !== normDoi(work.doi)) {
    issues.push({ field: 'doi', severity: 'major', cited: normDoi(rec.doi), found: work.doi, note: 'cited DOI belongs to no work or a different work' });
  }

  if (rec.volume && work.volume && String(rec.volume) !== String(work.volume)) {
    issues.push({ field: 'volume', severity: 'minor', cited: rec.volume, found: work.volume, note: '' });
  }
  return issues;
}

/** Pick the most likely candidate. Returns { work, score } or null. */
export function best(rec, candidates) {
  let top = null;
  for (const w of candidates) {
    const score = identity(rec, w);
    if (!top || score > top.score) top = { work: w, score };
  }
  return top;
}

// Thresholds are fixed constants, chosen on the dev split and reported in ARCHITECTURE.md.
export const ACCEPT = 0.78; // identity at/above this: the candidate is the cited work
export const TITLE_FLOOR = 0.6; // below this title similarity a DOI hit is "DOI points elsewhere"
