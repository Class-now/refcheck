// Print evidence.json compactly for hand labelling: node dataset/llm/show.mjs [from] [to]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ev = JSON.parse(fs.readFileSync(path.join(here, 'evidence.json'), 'utf8'));
const [from = 0, to = ev.length] = process.argv.slice(2).map(Number);
const f = (m) => (m ? `${m.authors?.join('; ')} (${m.n_authors}) | ${m.year} | ${m.title} | ${m.venue} ${m.volume ?? ''}(${m.issue ?? ''}) ${m.pages ?? ''} | ${m.doi} [${m.type}]` : '-');
ev.slice(from, to).forEach((it, k) => {
  const i = from + k;
  console.log(`\n#${i} ${it.model} | ${it.topic}`);
  if (!it.citation) return console.log('  (declined)');
  console.log(`  C: ${it.citation}`);
  if (it.cited_doi) console.log(`  D: ${it.doi_record ? f(it.doi_record) : `no Crossref record; doi.org resolves=${it.doi_resolves} ${it.doi_target ?? ''}`}`);
  if (Array.isArray(it.search)) it.search.slice(0, 2).forEach((m, j) => console.log(`  S${j}: ${f(m)}`));
  else console.log(`  S: ${it.search}`);
});
