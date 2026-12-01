// Evaluate RefCheck on the labelled set.
//   node eval/run.mjs --mode replay            offline regression run (no network)
//   node eval/run.mjs --mode live --mailto x@y  real APIs (Crossref, doi.org, arXiv, S2, Open Library)
// Options: --limit N  --extractor regex|llm  --out results.jsonl
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReference } from '../src/parse.js';
import { checkAll } from '../src/pipeline.js';
import { makeLimiters, limitsFor } from '../src/limiter.js';
import { makeReplayFetch, corpusFromEval } from './replay.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const mode = arg('mode', 'replay');
const file = arg('data', path.join(here, '..', 'dataset', 'refs.jsonl'));
let rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
if (arg('limit')) rows = rows.slice(0, Number(arg('limit')));

let extract = async (citations) => citations.map(parseReference);
if (arg('extractor', 'regex') === 'llm') {
  const { extractWithLlm } = await import('../src/extract.js');
  extract = (citations) => extractWithLlm(citations, { apiKey: process.env.ANTHROPIC_API_KEY, fetch: globalThis.fetch });
}

const ctx =
  mode === 'live'
    ? (() => {
        const mailto = arg('mailto', process.env.REFCHECK_MAILTO);
        return { fetch: globalThis.fetch, limiters: makeLimiters(limitsFor({ mailto })), mailto };
      })()
    : { fetch: makeReplayFetch(corpusFromEval(rows)), limiters: makeLimiters({}, { sleep: async () => {} }) };

const t0 = Date.now();
const recs = await extract(rows.map((r) => r.citation));
const results = await checkAll(recs, ctx, { parallel: mode === 'live' ? 4 : 16 });
const secs = (Date.now() - t0) / 1000;

const m = { fab: 0, fabHit: 0, tiers: {}, exact: 0, exactOk: 0, exactFlag: [], err: 0, errHit: 0, errAny: 0, unver: 0 };
const outRows = [];
rows.forEach((row, i) => {
  const r = results[i];
  if (r.verdict === 'unverifiable') m.unver++;
  if (row.label === 'fabricated') {
    m.fab++;
    const t = (m.tiers[row.truth.tier] ||= { n: 0, hit: 0 });
    t.n++;
    if (r.verdict === 'not_found') { m.fabHit++; t.hit++; }
  } else if (row.label === 'real_exact') {
    m.exact++;
    if (r.verdict === 'verified') m.exactOk++;
    else m.exactFlag.push(`${row.id} ${r.verdict} ${r.issues?.map((x) => `${x.field}:${x.cited}→${x.found}`).join(', ') || r.notes?.join(' ')}`);
  } else {
    m.err++;
    if (r.verdict === 'mismatch') m.errAny++;
    if (r.issues?.some((x) => x.field === row.error_kind)) m.errHit++;
    else if (process.argv.includes('-v')) console.log(`MISS ${row.id} ${row.error_kind} ${row.error_note} → ${r.verdict} ${JSON.stringify(r.issues?.map((x) => x.field))}`);
  }
  outRows.push({ id: row.id, label: row.label, verdict: r.verdict, issues: r.issues, notes: r.notes, matched: r.match?.doi, confidence: r.confidence });
});
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
console.log(`mode=${mode} n=${rows.length} time=${secs.toFixed(1)}s (${((secs / rows.length) * 1000).toFixed(0)} ms/ref)`);
console.log(`fabricated detected (not_found): ${m.fabHit}/${m.fab} = ${pct(m.fabHit, m.fab)}  ${Object.entries(m.tiers).map(([k, v]) => `${k} ${pct(v.hit, v.n)}`).join('  ')}`);
console.log(`real refs falsely flagged: ${m.exact - m.exactOk}/${m.exact} = ${pct(m.exact - m.exactOk, m.exact)}`);
console.log(`injected errors flagged on the right field (any severity): ${m.errHit}/${m.err} = ${pct(m.errHit, m.err)} (any mismatch ${pct(m.errAny, m.err)})`);
console.log(`unverifiable (upstream unavailable): ${m.unver}`);
if (process.argv.includes('-v')) console.log(m.exactFlag.join('\n'));
if (arg('out')) fs.writeFileSync(arg('out'), outRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
