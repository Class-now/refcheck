// How well does the deterministic parser recover the truth fields? (offline, no network)
// node eval/parse-report.mjs [path/to/refs.jsonl]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReference } from '../src/parse.js';
import { titleSim, familyKey, normDoi, venueSim } from '../src/text.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv.slice(2).find((a) => !a.startsWith('-')) || path.join(here, '..', 'dataset', 'refs.jsonl');
const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const c = { n: 0, title: 0, year: 0, first: 0, doi: 0, doiN: 0, venue: 0, style: 0 };
const bad = [];
for (const row of rows) {
  if (row.label === 'real_error') continue; // the citation deliberately differs from truth
  const p = parseReference(row.citation);
  const t = row.truth;
  c.n++;
  if (p.style === row.style) c.style++;
  const ts = titleSim(p.title, t.title);
  if (ts >= 0.95) c.title++;
  else bad.push(`${row.id} title ${ts.toFixed(2)} | ${p.title} | ${t.title}`);
  if (p.year === t.year) c.year++;
  if (p.authors[0] && familyKey(p.authors[0].family) === familyKey(t.authors[0]?.family)) c.first++;
  else bad.push(`${row.id} first ${JSON.stringify(p.authors[0])} | ${t.authors[0]?.family}`);
  if (row.has_doi) { c.doiN++; if (normDoi(p.doi) === normDoi(t.doi)) c.doi++; }
  if ((venueSim(p.venue, t.venue) ?? 0) >= 0.85) c.venue++;
  else bad.push(`${row.id} venue | ${p.venue} | ${t.venue}`);
}
const pct = (a, b) => `${((100 * a) / b).toFixed(1)}%`;
console.log(`n=${c.n} style ${pct(c.style, c.n)} title ${pct(c.title, c.n)} year ${pct(c.year, c.n)} first-author ${pct(c.first, c.n)} venue ${pct(c.venue, c.n)} doi ${pct(c.doi, c.doiN)} (of ${c.doiN})`);
if (process.argv.includes('-v')) console.log(bad.join('\n'));
