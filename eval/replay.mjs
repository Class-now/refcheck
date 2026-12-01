// Offline stand-in for the upstream APIs, used by tests and by `run.mjs --mode replay`.
// It serves Crossref-shaped records built from the `truth` of the real references in the eval set,
// so the matcher/verdict logic can be regression-tested without network. Numbers from this mode
// are NOT the published results: the live mode against the real APIs is (see dataset/README.md).

import { titleSim, normDoi } from '../src/text.js';

export function toCrossrefMessage(t) {
  return {
    DOI: t.doi,
    title: [t.title],
    author: t.authors.map((a) => ({ family: a.family, given: a.given })),
    issued: { 'date-parts': [[t.year]] },
    'container-title': [t.venue],
    volume: t.volume || undefined,
    issue: t.issue || undefined,
    page: t.pages || undefined,
    type: t.type,
  };
}

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/**
 * @param {object[]} records  Crossref `message` objects (the corpus)
 * @param {object} [o]
 * @param {Set<string>} [o.down]  hosts that answer 503 (to test the "unverifiable" path)
 * @param {number} [o.flaky]      probability of a 429 on any call (to test retries)
 * @param {() => number} [o.rand]
 */
export function makeReplayFetch(records, { down = new Set(), flaky = 0, rand = Math.random } = {}) {
  const byDoi = new Map(records.map((m) => [normDoi(m.DOI), m]));
  const calls = [];
  const fetch = async (url) => {
    const u = new URL(url);
    calls.push(u.hostname + u.pathname);
    if (down.has(u.hostname)) return json(503, { error: 'down' });
    if (flaky && rand() < flaky) return json(429, { error: 'slow down' }, { 'retry-after': '0' });
    if (u.hostname === 'api.crossref.org') {
      const m = u.pathname.match(/^\/works\/(.+)$/);
      if (m) {
        const rec = byDoi.get(normDoi(decodeURIComponent(m[1])));
        return rec ? json(200, { status: 'ok', message: rec }) : json(404, { status: 'error', message: 'Resource not found.' });
      }
      if (u.pathname === '/works') {
        const q = u.searchParams.get('query.bibliographic') || '';
        const rows = Number(u.searchParams.get('rows') || 5);
        const items = records
          .map((r) => ({ r, s: titleSim(q, r.title[0]) + (q.includes(r.author?.[0]?.family || '\u0000') ? 0.05 : 0) }))
          .sort((a, b) => b.s - a.s)
          .slice(0, rows)
          .map((x) => x.r);
        return json(200, { status: 'ok', message: { items } });
      }
    }
    if (u.hostname === 'doi.org' && u.pathname.startsWith('/api/handles/')) {
      const d = normDoi(decodeURIComponent(u.pathname.slice('/api/handles/'.length)));
      return byDoi.has(d) ? json(200, { responseCode: 1, handle: d }) : json(404, { responseCode: 100 });
    }
    if (u.hostname === 'api.semanticscholar.org') return json(200, { total: 0, data: [] });
    if (u.hostname === 'export.arxiv.org') return new Response('<feed></feed>', { status: 200 });
    if (u.hostname === 'openlibrary.org') return json(200, { docs: [] });
    return json(404, {});
  };
  fetch.calls = calls;
  return fetch;
}

/** Corpus for the eval set: the true records of every real reference (fabricated ones are absent). */
export function corpusFromEval(rows) {
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    if (r.label === 'fabricated' || seen.has(r.truth.doi)) continue;
    seen.add(r.truth.doi);
    out.push(toCrossrefMessage(r.truth));
  }
  return out;
}
