// Bibliographic sources. Each adapter turns an upstream record into the common Work shape:
// { source, id, url, title, authors:[{family,given}], years:[number], year, venue, venues:[string],
//   volume, issue, pages, doi, type }
// Network access goes through `ctx.fetch` and the per-source limiter in `ctx.limiters`.

import { normDoi } from './text.js';

const UA = 'RefCheck/0.1 (reference verification; https://github.com/Class-now/refcheck)';

function headers(ctx) {
  return { 'user-agent': ctx.mailto ? `${UA} mailto:${ctx.mailto}` : UA, accept: 'application/json' };
}

function crossrefUrl(ctx, pathAndQuery) {
  const u = new URL(`https://api.crossref.org${pathAndQuery}`);
  if (ctx.mailto) u.searchParams.set('mailto', ctx.mailto);
  return u.toString();
}

const datePartsYear = (d) => d?.['date-parts']?.[0]?.[0];

export function fromCrossref(m) {
  const years = [m.issued, m['published-print'], m['published-online'], m.published]
    .map(datePartsYear)
    .filter((y) => Number.isFinite(y));
  const venues = [...(m['container-title'] || []), ...(m['short-container-title'] || []), m.event?.name, m['proceedings-title']]
    .filter(Boolean);
  return {
    source: 'crossref',
    id: m.DOI,
    url: `https://doi.org/${m.DOI}`,
    title: m.subtitle?.[0] && m.title?.[0] ? `${m.title[0]}: ${m.subtitle[0]}` : m.title?.[0] || '',
    altTitles: m.title || [],
    authors: (m.author || []).map((a) => ({ family: a.family || a.name || '', given: a.given || '' })),
    years: [...new Set(years)],
    year: years[0],
    venue: venues[0] || '',
    venues,
    volume: m.volume || '',
    issue: m.issue || '',
    pages: m.page || '',
    doi: normDoi(m.DOI),
    type: m.type || '',
  };
}

/** Resolve a DOI against Crossref. Returns Work or null (404). */
export async function crossrefDoi(ctx, doi) {
  const res = await ctx.limiters['crossref-doi'].run(() =>
    ctx.fetch(crossrefUrl(ctx, `/works/${encodeURIComponent(normDoi(doi))}`), { headers: headers(ctx) }),
  );
  if (res.status === 404) return null;
  const j = await res.json();
  return fromCrossref(j.message);
}

/** Crossref bibliographic search. Returns up to `rows` Works ranked by Crossref. */
export async function crossrefSearch(ctx, { bibliographic, author }, rows = 5) {
  const q = new URLSearchParams({ 'query.bibliographic': bibliographic, rows: String(rows) });
  if (author) q.set('query.author', author);
  q.set('select', 'DOI,title,subtitle,author,issued,published-print,published-online,container-title,short-container-title,volume,issue,page,type,event');
  const res = await ctx.limiters['crossref-search'].run(() => ctx.fetch(crossrefUrl(ctx, `/works?${q}`), { headers: headers(ctx) }));
  if (res.status === 404) return [];
  const j = await res.json();
  return (j.message?.items || []).map(fromCrossref);
}

/**
 * Is this DOI registered anywhere (DataCite, mEDRA, JaLC …)? Uses the doi.org handle API,
 * which answers for every registration agency. Returns true/false.
 */
export async function doiRegistered(ctx, doi) {
  const res = await ctx.limiters.doiorg.run(() =>
    ctx.fetch(`https://doi.org/api/handles/${encodeURIComponent(normDoi(doi))}`, { headers: headers(ctx) }),
  );
  if (res.status === 404) return false;
  const j = await res.json();
  return j.responseCode === 1;
}

function xmlText(block, tag) {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

export function fromArxivAtom(xml) {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
    const id = xmlText(e, 'id').replace(/^https?:\/\/arxiv\.org\/abs\//, '').replace(/v\d+$/, '');
    const published = xmlText(e, 'published');
    const names = [...e.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => m[1].trim());
    const doi = xmlText(e, 'arxiv:doi');
    const year = Number(published.slice(0, 4));
    return {
      source: 'arxiv',
      id,
      url: `https://arxiv.org/abs/${id}`,
      title: xmlText(e, 'title'),
      authors: names.map((n) => {
        const w = n.split(/\s+/);
        return { family: w[w.length - 1], given: w.slice(0, -1).join(' ') };
      }),
      years: [year],
      year,
      venue: 'arXiv',
      venues: ['arXiv', xmlText(e, 'arxiv:journal_ref')].filter(Boolean),
      volume: '',
      issue: '',
      pages: '',
      doi: normDoi(doi || `10.48550/arXiv.${id}`),
      type: 'preprint',
    };
  }).filter((w) => w.title && !/^Error$/i.test(w.title));
}

export async function arxivById(ctx, id) {
  const res = await ctx.limiters.arxiv.run(() => ctx.fetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`, { headers: headers(ctx) }));
  if (res.status === 404) return null;
  return fromArxivAtom(await res.text())[0] || null;
}

export async function arxivSearch(ctx, title, rows = 3) {
  const q = `ti:"${title.replace(/["\\]/g, ' ').slice(0, 200)}"`;
  const res = await ctx.limiters.arxiv.run(() =>
    ctx.fetch(`https://export.arxiv.org/api/query?search_query=${encodeURIComponent(q)}&max_results=${rows}`, { headers: headers(ctx) }),
  );
  if (res.status === 404) return [];
  return fromArxivAtom(await res.text());
}

export function fromS2(p) {
  return {
    source: 's2',
    id: p.paperId,
    url: p.url || `https://www.semanticscholar.org/paper/${p.paperId}`,
    title: p.title || '',
    authors: (p.authors || []).map((a) => {
      const w = String(a.name || '').split(/\s+/);
      return { family: w[w.length - 1], given: w.slice(0, -1).join(' ') };
    }),
    years: p.year ? [p.year] : [],
    year: p.year,
    venue: p.venue || p.journal?.name || '',
    venues: [p.venue, p.journal?.name].filter(Boolean),
    volume: p.journal?.volume || '',
    issue: '',
    pages: p.journal?.pages || '',
    doi: normDoi(p.externalIds?.DOI || ''),
    type: (p.publicationTypes || [])[0] || '',
  };
}

export async function s2Search(ctx, title, rows = 3) {
  const q = new URLSearchParams({ query: title.slice(0, 300), limit: String(rows), fields: 'title,authors,year,venue,journal,externalIds,url,publicationTypes' });
  const h = headers(ctx);
  if (ctx.s2Key) h['x-api-key'] = ctx.s2Key;
  const res = await ctx.limiters.s2.run(() => ctx.fetch(`https://api.semanticscholar.org/graph/v1/paper/search?${q}`, { headers: h }));
  if (res.status === 404) return [];
  const j = await res.json();
  return (j.data || []).map(fromS2);
}

export function fromOpenLibrary(d) {
  return {
    source: 'openlibrary',
    id: d.key,
    url: `https://openlibrary.org${d.key}`,
    title: d.subtitle ? `${d.title}: ${d.subtitle}` : d.title || '',
    altTitles: [d.title].filter(Boolean),
    authors: (d.author_name || []).map((n) => {
      const w = n.split(/\s+/);
      return { family: w[w.length - 1], given: w.slice(0, -1).join(' ') };
    }),
    years: [d.first_publish_year, ...(d.publish_year || [])].filter(Number.isFinite),
    year: d.first_publish_year,
    venue: (d.publisher || [])[0] || '',
    venues: d.publisher || [],
    volume: '',
    issue: '',
    pages: '',
    doi: '',
    isbn: (d.isbn || [])[0] || '',
    type: 'book',
  };
}

export async function openLibrarySearch(ctx, { title, author, isbn }, rows = 3) {
  const q = new URLSearchParams({ limit: String(rows), fields: 'key,title,subtitle,author_name,first_publish_year,publish_year,publisher,isbn' });
  if (isbn) q.set('isbn', isbn);
  else {
    q.set('title', title.split(/:\s/)[0].slice(0, 200)); // catalogues often lack the subtitle
    if (author) q.set('author', author);
  }
  const res = await ctx.limiters.openlibrary.run(() => ctx.fetch(`https://openlibrary.org/search.json?${q}`, { headers: headers(ctx) }));
  if (res.status === 404) return [];
  const j = await res.json();
  return (j.docs || []).map(fromOpenLibrary);
}
