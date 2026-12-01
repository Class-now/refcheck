// Evaluate RefCheck on tier 4: reference lists written by language models (dataset/llm/).
//   node eval/run-llm.mjs [--extractor regex|llm] [--out results.jsonl] [-v]
// Live APIs only (the point of this tier is the real world). Builds dataset/llm/refs.jsonl from
// evidence.json + labels.json first, so the labelled set can be read without running anything.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAll } from '../src/pipeline.js';
import { parseReference } from '../src/parse.js';
import { makeLimiters, limitsFor } from '../src/limiter.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, '..', 'dataset', 'llm');
const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};

const ev = JSON.parse(fs.readFileSync(path.join(dir, 'evidence.json'), 'utf8'));
const labels = JSON.parse(fs.readFileSync(path.join(dir, 'labels.json'), 'utf8'));
const rows = [];
ev.forEach((it, i) => {
  if (!it.citation) return;
  const l = labels[String(i)];
  if (!l) throw new Error(`no label for evidence #${i}`);
  const [label, fields, garbled, truth_doi, note] = l;
  rows.push({ id: `L${String(rows.length + 1).padStart(3, '0')}`, label, error_fields: fields, garbled, truth_doi, note, model: it.model, topic: it.topic, style: it.style, citation: it.citation });
});
fs.writeFileSync(path.join(dir, 'refs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

let extract = async (c) => c.map(parseReference);
if (arg('extractor', 'regex') === 'llm') {
  const { extractWithLlm } = await import('../src/extract.js');
  extract = (c) => extractWithLlm(c, { apiKey: process.env.ANTHROPIC_API_KEY });
}
const mailto = arg('mailto', process.env.REFCHECK_MAILTO);
const ctx = { fetch: globalThis.fetch, limiters: makeLimiters(limitsFor({ mailto })), mailto };
const t0 = Date.now();
const results = await checkAll(await extract(rows.map((r) => r.citation)), ctx, { parallel: 4 });
const secs = (Date.now() - t0) / 1000;

const groups = {};
const add = (key, row, r) => {
  const g = (groups[key] ||= { n: 0, fabricated: 0, fabNotFound: 0, fabVerified: 0, error: 0, errFlagged: 0, errVerified: 0, errField: 0, minor: 0, exact: 0, exactVerified: 0, unver: 0 });
  g.n++;
  if (r.verdict === 'unverifiable') g.unver++;
  if (row.label === 'fabricated') {
    g.fabricated++;
    if (r.verdict === 'not_found') g.fabNotFound++;
    if (r.verdict === 'verified') g.fabVerified++;
  } else if (row.label === 'real_error') {
    g.error++;
    if (r.verdict === 'mismatch' || r.verdict === 'not_found') g.errFlagged++;
    if (r.verdict === 'verified') g.errVerified++;
    const hit = r.issues?.some((x) => row.error_fields.includes(x.field) || (x.field === 'authors' && row.error_fields.includes('authors')));
    if (hit || (row.garbled && r.verdict === 'not_found')) g.errField++;
  } else if (row.label === 'real_minor') g.minor++;
  else {
    g.exact++;
    if (r.verdict === 'verified') g.exactVerified++;
  }
};
const out = [];
rows.forEach((row, i) => {
  const r = results[i];
  add('all', row, r);
  add(row.model, row, r);
  out.push({ id: row.id, label: row.label, model: row.model, verdict: r.verdict, issues: r.issues?.map((x) => ({ field: x.field, severity: x.severity, cited: x.cited, found: x.found })), notes: r.notes, matched: r.match?.doi });
  const bad =
    (row.label === 'fabricated' && r.verdict !== 'not_found') ||
    (row.label === 'real_exact' && r.verdict !== 'verified') ||
    (row.label === 'real_error' && r.verdict === 'verified');
  if (bad && process.argv.includes('-v')) console.log(`MISS ${row.id} ${row.label} ${row.error_fields.join('/')} → ${r.verdict} ${JSON.stringify(r.issues?.map((x) => `${x.field}:${x.severity}`))} ${r.notes?.join(' ') ?? ''}\n   ${row.citation.slice(0, 160)}`);
});

console.log(`tier 4 (LLM-written) n=${rows.length} time=${secs.toFixed(1)}s extractor=${arg('extractor', 'regex')}`);
console.log('| group | refs | fabricated → Not found | fabricated → Verified | wrong citations flagged | wrong citations → Verified | correct → Verified | could not check |');
console.log('|---|---|---|---|---|---|---|---|');
for (const [k, g] of Object.entries(groups)) {
  console.log(`| ${k} | ${g.n} | ${g.fabNotFound}/${g.fabricated} | ${g.fabVerified} | ${g.errFlagged}/${g.error} | ${g.errVerified} | ${g.exactVerified}/${g.exact} | ${g.unver} |`);
}
if (arg('out')) fs.writeFileSync(arg('out'), out.map((r) => JSON.stringify(r)).join('\n') + '\n');
