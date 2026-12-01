// Deterministic reference parser.
// Role in the pipeline: (1) splits a pasted list into references, (2) extracts the fields that
// regexes get exactly right (DOI, arXiv id, ISBN, year, URL), (3) gives a best-effort parse of
// APA / IEEE / MLA so RefCheck still works when the LLM extractor is unavailable, and
// (4) serves as the "regex-only baseline" the evaluation compares the LLM extractor against.

const DOI_RE = /\b(10\.\d{4,9}\/[^\s"]+)/i; // SICI DOIs legitimately contain < >
const ARXIV_RE = /\barxiv[:\s/]*(?:abs\/)?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?/i;
const ARXIV_URL_RE = /arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5}|[a-z-]+\/\d{7})(v\d+)?/i;
const ISBN_RE = /\bISBN(?:-1[03])?:?\s*((?:97[89][-\s]?)?\d{1,5}[-\s]?\d{1,7}[-\s]?\d{1,7}[-\s]?[\dX])\b/i;
const URL_RE = /\bhttps?:\/\/[^\s<>"]+/i;
const YEAR_RE = /\b(1[6-9]\d\d|20\d\d)[a-z]?\b/g;

/** Split a pasted bibliography into individual references. */
export function splitReferences(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!src) return [];
  // Numbered styles: "[12] …" or "12. …" at line start.
  const numbered = /^\s*(?:\[\d{1,3}\]|\d{1,3}[.)])\s+/m;
  let parts;
  if (numbered.test(src)) {
    parts = src.split(/\n?^\s*(?:\[\d{1,3}\]|\d{1,3}[.)])\s+/m);
  } else if (/\n\s*\n/.test(src)) {
    parts = src.split(/\n\s*\n/);
  } else {
    // One per line, but re-join hanging-indent continuation lines.
    parts = [];
    for (const line of src.split('\n')) {
      if (parts.length && (/^\s+/.test(line) || /^[a-z(]/.test(line.trim()))) parts[parts.length - 1] += ' ' + line.trim();
      else parts.push(line);
    }
  }
  return parts.map((p) => p.replace(/\s+/g, ' ').trim()).filter((p) => p.length > 15);
}

export function detectStyle(s) {
  if (/^[^"“]*?\(\s*(?:1[6-9]\d\d|20\d\d)[a-z]?\s*\)\s*\./.test(s)) return 'apa';
  if (/,\s*["“][^"”]+[,.]?["”]\s*,?/.test(s) && /\b(vol\.|pp\.|no\.)/.test(s) && /,\s*["“]/.test(s.slice(0, 200))) {
    // IEEE puts the comma inside the closing quote; MLA puts a period.
    if (/[,]["”]/.test(s)) return 'ieee';
  }
  if (/["“][^"”]+\.["”]/.test(s)) return 'mla';
  if (/["“][^"”]+,["”]/.test(s)) return 'ieee';
  return 'unknown';
}

function cleanTitle(t) {
  return t
    .replace(/^["“'‘\s]+|["”'’\s]+$/g, '')
    .replace(/[.,]+$/, '')
    // Edition statements are not part of a book's title: "The power of reading (2nd ed.)".
    .replace(/\s*\((?:\d+(?:st|nd|rd|th)|rev(?:ised)?\.?|new)\s+ed(?:ition|\.)?\)$/i, '')
    .trim();
}

function parseAuthorsApa(s) {
  const out = [];
  const body = s.replace(/,?\s*(?:&|and)\s+/g, ', ').replace(/\.\.\.\s*/g, ', ');
  const re = /([^,]+?),\s*((?:\p{Lu}\.?(?:\s?-\s?|\s)?)+(?:\s?\p{Ll}\.)?)(?=,|$)/gu;
  let m;
  while ((m = re.exec(body))) {
    const family = m[1].trim();
    if (family && !/^\p{Lu}\.$/u.test(family)) out.push({ family, given: m[2].trim() });
  }
  return out;
}

function parseAuthorsGivenFirst(s) {
  // "K. ISHIGURE, T. SAKAI, I. MAKINO et al." / "D. Klotz, M. Herrnegger, and K. Schulz"
  return s
    .replace(/\bet al\.?/i, '')
    .split(/,\s*(?:and\s+)?|\s+and\s+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const w = p.split(/\s+/);
      return { family: w[w.length - 1].replace(/[.,]$/, ''), given: w.slice(0, -1).join(' ') };
    })
    .filter((a) => a.family.length > 1);
}

function parseAuthorsMla(s) {
  // "Prassa, Vaia, and Vasilis Tsioulos" / "Goswami, Shruti, et al."
  const t = s.replace(/,?\s*et al\.?/i, '').trim();
  const m = t.match(/^([^,]+),\s*([^,]+?)(?:,?\s*and\s+(.+))?$/);
  if (!m) return parseAuthorsGivenFirst(t);
  const out = [{ family: m[1].trim(), given: m[2].trim() }];
  if (m[3]) out.push(...parseAuthorsGivenFirst(m[3]));
  return out;
}

/** Parse one reference string into a partial record. Unknown fields are left undefined. */
export function parseReference(raw) {
  const s = String(raw).replace(/\s+/g, ' ').trim();
  const r = { raw: s, style: detectStyle(s), authors: [], etAl: /\bet al\b/i.test(s) };

  const doi = s.match(DOI_RE);
  if (doi) r.doi = doi[1].replace(/[.,;)\]]+$/, '');
  const ax = s.match(ARXIV_URL_RE) || s.match(ARXIV_RE);
  if (ax) r.arxiv = ax[1];
  const isbn = s.match(ISBN_RE);
  if (isbn) r.isbn = isbn[1].replace(/[-\s]/g, '');
  const url = s.match(URL_RE);
  if (url && !/doi\.org/i.test(url[0])) r.url = url[0].replace(/[.,;)]+$/, '');

  const noLinks = s.replace(/\bhttps?:\/\/\S+/g, '').replace(/\b(?:doi|DOI):\s*\S+/g, '');
  const vol = noLinks.match(/\bvol\.\s*([\w-]+)/i) || noLinks.match(/,\s*(\d+)\s*\((\w+)\)\s*,/);
  if (vol) r.volume = vol[1];
  const iss = noLinks.match(/\bno\.\s*([\w-]+)/i) || noLinks.match(/,\s*\d+\s*\((\w+)\)/);
  if (iss) r.issue = iss[1];
  const pp = noLinks.match(/\bpp?\.\s*([\dA-Za-z]+\s*[-–]\s*[\dA-Za-z]+|\d+)/) || noLinks.match(/\)\s*,\s*(\d+\s*[-–]\s*\d+)/);
  if (pp) r.pages = pp[1].replace(/\s|–/g, (c) => (c === '–' ? '-' : ''));

  if (r.style === 'apa') {
    const m = s.match(/^(.*?)\s*\(\s*((?:1[6-9]\d\d|20\d\d))[a-z]?(?:,[^)]*)?\)\.\s*(.+?)(?:[.?!])\s+(.*)$/);
    if (m) {
      r.authors = parseAuthorsApa(m[1]);
      r.year = Number(m[2]);
      r.title = cleanTitle(m[3]);
      const venue = m[4].replace(/\bhttps?:\/\/\S+/g, '').split(/,\s*\d/)[0];
      r.venue = venue.replace(/[.,\s]+$/, '').trim() || undefined;
    }
  } else if (r.style === 'ieee' || r.style === 'mla') {
    const q = s.match(/^(.*?)[,.]?\s*["“](.+?)[,.]?["”]\s*,?\s*(.*)$/);
    if (q) {
      r.authors = r.style === 'mla' ? parseAuthorsMla(q[1].replace(/\.$/, '')) : parseAuthorsGivenFirst(q[1]);
      r.title = cleanTitle(q[2]);
      const rest = q[3].replace(/\bhttps?:\/\/\S+/g, '').replace(/\b(?:doi|DOI):?\s*10\.\S+/g, '');
      r.venue = rest.split(/,\s*(?:vol\.|no\.|pp?\.|\d{4}\b)/i)[0].replace(/[.,\s]+$/, '').trim() || undefined;
    }
  }
  if (!r.year) {
    // Last plausible year outside the DOI (DOIs often contain years).
    // Page ranges ("pp. 1606-1615") and volume/issue numbers look like years: drop them first.
    const yearText = noLinks.replace(/\bpp?\.\s*[\w-]+(?:\s*[-–]\s*[\w-]+)?/gi, ' ').replace(/\b\d+\s*[-–]\s*\d+\b/g, ' ').replace(/\b(?:vol|no)\.\s*\w+/gi, ' ')
      // Article numbers ("article 1870", "Art. no. 2019") look like years too.
      .replace(/\b(?:article|art\.)(?:\s*no\.)?\s*[\w-]+/gi, ' ');
    const ys = [...yearText.matchAll(YEAR_RE)].map((m) => Number(m[1])).filter((y) => y <= new Date().getUTCFullYear() + 1);
    if (ys.length) r.year = ys[ys.length - 1];
  }
  if (!r.title) {
    // Unknown style: take the longest sentence-like chunk as the title guess.
    const chunks = noLinks.split(/(?<=[.?!])\s+/).filter((c) => c.split(' ').length >= 4);
    if (chunks.length) r.title = cleanTitle(chunks.sort((a, b) => b.length - a.length)[0]);
  }
  return r;
}
