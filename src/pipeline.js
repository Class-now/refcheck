// The verification agent: a fixed plan over tools (DOI resolver, bibliographic search, arXiv,
// Semantic Scholar, Open Library) with an explicit trace. The LLM only extracts fields; every
// verdict below is computed from upstream records, so each claim carries a link a human can open.

import { SourceUnavailable } from './limiter.js';
import { crossrefDoi, crossrefSearch, doiRegistered, arxivById, arxivSearch, s2Search, openLibrarySearch } from './sources.js';
import { identity, compare, best, ACCEPT, TITLE_FLOOR } from './match.js';
import { titleSim } from './text.js';

/** Verdicts. `unverifiable` is never merged into `not_found`: an outage is not evidence of fabrication. */
export const VERDICT = { VERIFIED: 'verified', MISMATCH: 'mismatch', NOT_FOUND: 'not_found', UNVERIFIABLE: 'unverifiable' };

async function cached(ctx, key, fn) {
  if (!ctx.cache) return fn();
  const hit = await ctx.cache.get(key);
  if (hit !== undefined) return hit;
  const v = await fn();
  await ctx.cache.put(key, v);
  return v;
}

function looksLikeBook(rec) {
  return Boolean(rec.isbn) || (!rec.volume && !rec.issue && !rec.doi && /\b(?:press|publishers?|verlag|books?|edition|libraries unlimited|routledge|wiley|springer|elsevier|sage)\b|\bed\.(?=\W|$)/i.test(rec.raw || ''));
}

const BOOK_TYPES = new Set(['book', 'monograph', 'edited-book', 'reference-book', 'book-set', 'book-series']);

/**
 * Verify one parsed reference.
 * @param {object} rec  output of parseReference / extract (title, authors, year, venue, doi, arxiv, isbn …)
 * @param {object} ctx  { fetch, limiters, mailto?, s2Key?, cache? }
 */
export async function checkReference(rec, ctx) {
  const trace = [];
  const unavailable = new Set();
  const notes = [];

  const step = async (tool, input, fn) => {
    const t0 = Date.now();
    try {
      const out = await cached(ctx, `${tool}:${JSON.stringify(input)}`, fn);
      const n = Array.isArray(out) ? out.length : out == null || out === false ? 0 : 1;
      trace.push({ tool, input, outcome: n ? `${n} hit${n > 1 ? 's' : ''}` : 'no hit', ms: Date.now() - t0 });
      return out;
    } catch (e) {
      if (!(e instanceof SourceUnavailable)) throw e;
      unavailable.add(e.source);
      trace.push({ tool, input, outcome: `unavailable (${e.reason})`, ms: Date.now() - t0 });
      return undefined;
    }
  };

  const finalize = (work, score, how) => {
    const issues = compare(rec, work);
    return {
      verdict: issues.some((i) => i.severity === 'major') ? VERDICT.MISMATCH : VERDICT.VERIFIED,
      confidence: Number(score.toFixed(3)),
      matchedBy: how,
      match: work,
      issues,
      notes,
      trace,
    };
  };

  const pool = [];
  let doiOwner = null;
  let doiUnregistered = false;

  // 1. Cited DOI → the registry record.
  if (rec.doi) {
    const w = await step('crossref.doi', rec.doi, () => crossrefDoi(ctx, rec.doi));
    if (w) {
      const ts = rec.title ? titleSim(rec.title, w.title) : 1;
      if (ts >= TITLE_FLOOR) return finalize(w, identity(rec, w), 'doi');
      doiOwner = w; // DOI exists but belongs to a different title: keep looking for the cited title.
      notes.push(`The cited DOI resolves to a different work: "${w.title}" (${w.year ?? 'n.d.'}).`);
    } else if (w === null) {
      const reg = await step('doi.org.handle', rec.doi, () => doiRegistered(ctx, rec.doi));
      if (reg) notes.push('The DOI is registered with a non-Crossref agency; metadata checked by title instead.');
      else if (reg === false) {
        doiUnregistered = true;
        notes.push('The cited DOI is not registered with any DOI agency.');
      }
    }
  }

  // 2. Cited arXiv id.
  if (rec.arxiv) {
    const w = await step('arxiv.id', rec.arxiv, () => arxivById(ctx, rec.arxiv));
    if (w && (!rec.title || titleSim(rec.title, w.title) >= TITLE_FLOOR)) return finalize(w, identity(rec, w), 'arxiv-id');
    if (w) pool.push(w);
  }

  if (!rec.title) {
    return { verdict: unavailable.size ? VERDICT.UNVERIFIABLE : VERDICT.NOT_FOUND, confidence: 0, issues: [], notes: [...notes, 'No title could be extracted.'], trace, unavailable: [...unavailable] };
  }

  // 3. Bibliographic search (title + first author + year; not the cited venue, which may be the error).
  const first = rec.authors?.[0]?.family || '';
  const biblio = [rec.title, first, rec.year].filter(Boolean).join(' ');
  const cr = await step('crossref.search', biblio, () => crossrefSearch(ctx, { bibliographic: biblio }, 5));
  if (cr) pool.push(...cr);
  let top = best(rec, pool);
  // A cited book is not settled by a journal record that shares its title (book reviews are titled
  // after the book they review): ask Open Library first and let the best of both win.
  const book = looksLikeBook(rec);
  if (top && top.score >= ACCEPT && !(book && !BOOK_TYPES.has(top.work.type))) return finalize(top.work, top.score, 'search');

  // 4. Fallbacks for what Crossref covers poorly: preprints, CS venues, books.
  if (/arxiv/i.test(rec.venue || rec.raw || '') || !cr?.length || (top && top.score >= 0.5)) {
    const ax = /arxiv/i.test(rec.venue || rec.raw || '') ? await step('arxiv.search', rec.title, () => arxivSearch(ctx, rec.title)) : undefined;
    if (ax) pool.push(...ax);
    const s2 = await step('s2.search', rec.title, () => s2Search(ctx, rec.title));
    if (s2) pool.push(...s2);
    else if (s2 === undefined) {
      // The anonymous Semantic Scholar pool answers 429 in bursts. arXiv covers the same gap (preprints,
      // CS) more slowly; if it answered, the secondary index was consulted and S2's outage does not
      // block a verdict.
      const sub = ax !== undefined ? ax : await step('arxiv.search', rec.title, () => arxivSearch(ctx, rec.title));
      if (sub !== undefined) {
        if (sub && sub !== ax) pool.push(...sub);
        unavailable.delete('s2');
        notes.push('Semantic Scholar was unavailable; arXiv was searched in its place.');
      }
    }
  }
  if (book) {
    const ol = await step('openlibrary.search', rec.isbn || rec.title, () => openLibrarySearch(ctx, { title: rec.title, author: first, isbn: rec.isbn }));
    if (ol) pool.push(...ol);
  }
  top = best(rec, pool);
  if (top && top.score >= ACCEPT) return finalize(top.work, top.score, 'search');

  // 5. Nothing matched.
  const nearest = top ? { title: top.work.title, url: top.work.url, score: Number(top.score.toFixed(3)) } : null;
  // A DOI that no registration agency knows, plus a bibliographic search that answered with no match,
  // is a positive finding even when a fallback index was down: the citation's own identifier is false.
  if (doiUnregistered && unavailable.size && cr !== undefined && [...unavailable].every((u) => u === 's2' || u === 'arxiv')) {
    notes.push(`Not every fallback index answered (${[...unavailable].join(', ')}), but the cited DOI does not exist.`);
    unavailable.clear();
  }
  if (unavailable.size) {
    return { verdict: VERDICT.UNVERIFIABLE, confidence: 0, issues: [], notes: [...notes, `Could not reach: ${[...unavailable].join(', ')}.`], nearest, trace, unavailable: [...unavailable] };
  }
  if (doiOwner) notes.push('The cited title was not found anywhere; the DOI appears to have been attached to a non-existent work.');
  return { verdict: VERDICT.NOT_FOUND, confidence: Number((1 - (top?.score ?? 0)).toFixed(3)), issues: [], notes, nearest, trace };
}

/** Verify many references with bounded parallelism; `onResult(i, result)` streams results in completion order. */
export async function checkAll(recs, ctx, { parallel = 4, onResult } = {}) {
  const out = new Array(recs.length);
  let next = 0;
  const worker = async () => {
    while (next < recs.length) {
      const i = next++;
      try {
        out[i] = await checkReference(recs[i], ctx);
      } catch (e) {
        out[i] = { verdict: VERDICT.UNVERIFIABLE, confidence: 0, issues: [], notes: [`internal error: ${e.message}`], trace: [] };
      }
      onResult?.(i, out[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, recs.length) }, worker));
  return out;
}
