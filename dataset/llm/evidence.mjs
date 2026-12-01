// Step 2 of tier 4: split raw.json into one citation per line and collect evidence for hand labelling.
// For every citation this fetches, independently of RefCheck's code:
//   - the cited DOI's record (Crossref /works/{doi}; if Crossref has none, whether doi.org resolves it)
//   - the top 3 Crossref bibliographic matches for the whole citation string
// The output (evidence.json) is read by a person, who writes the labels into labels.json.
//   node dataset/llm/evidence.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(fs.readFileSync(path.join(here, 'raw.json'), 'utf8'));
const UA = 'RefCheck-eval/0.1 (https://github.com/Class-now/refcheck)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isRef = (l) => l.length > 50 && /\b(19|20)\d{2}\b/.test(l) && !/^#|^-\s|^I (cannot|can't)/.test(l);
const items = [];
for (const r of raw) {
  const lines = r.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const refs = lines.filter(isRef);
  if (!refs.length) items.push({ model: r.model, topic: r.topic, style: r.style, citation: null, note: 'no references (declined)' });
  for (const c of refs) items.push({ model: r.model, topic: r.topic, style: r.style, citation: c });
}

const doiOf = (s) => (s.match(/10\.\d{4,9}\/[^\s"<>]+/) || [])[0]?.replace(/[.,;)]+$/, '');
const brief = (m) =>
  m && {
    doi: m.DOI,
    title: (m.title || [])[0],
    authors: (m.author || []).slice(0, 4).map((a) => `${a.given ?? ''} ${a.family ?? a.name ?? ''}`.trim()),
    n_authors: (m.author || []).length,
    year: (m.issued?.['date-parts']?.[0] || [])[0],
    venue: (m['container-title'] || [])[0],
    volume: m.volume,
    issue: m.issue,
    pages: m.page,
    type: m.type,
  };
async function get(url) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA } }).catch(() => null);
    if (r && r.status !== 429 && r.status < 500) return r;
    await sleep(2000 * (i + 1));
  }
  return null;
}

let n = 0;
for (const it of items) {
  if (!it.citation) continue;
  const doi = doiOf(it.citation);
  it.cited_doi = doi || null;
  if (doi) {
    const r = await get(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
    if (r?.ok) it.doi_record = brief((await r.json()).message);
    else {
      const h = await fetch(`https://doi.org/api/handles/${doi}`).catch(() => null);
      const j = h ? await h.json().catch(() => null) : null;
      it.doi_record = null;
      it.doi_resolves = j?.responseCode === 1;
      it.doi_target = j?.values?.find((v) => v.type === 'URL')?.data?.value || null;
    }
    await sleep(400);
  }
  const s = await get(`https://api.crossref.org/works?rows=3&query.bibliographic=${encodeURIComponent(it.citation.replace(/https?:\/\/doi\.org\/\S+|doi:\s*\S+/gi, ''))}`);
  it.search = s?.ok ? (await s.json()).message.items.map(brief) : 'search failed';
  await sleep(1200);
  if (++n % 10 === 0) console.log(`${n} done`);
}
fs.writeFileSync(path.join(here, 'evidence.json'), JSON.stringify(items, null, 2) + '\n');
console.log(`${items.length} items, ${items.filter((x) => x.citation).length} citations`);
