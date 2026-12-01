// LLM field extraction with grounding.
// The model is only allowed to *copy* fields out of the citation. Every field it returns is checked
// against the citation text; anything not grounded is discarded and the deterministic parser's value
// is used instead. So a hallucinating extractor can lose a field, but can never invent a title that
// then "verifies" — the failure mode that would defeat the whole tool.

import Anthropic from '@anthropic-ai/sdk';
import { parseReference } from './parse.js';
import { norm, familyKey, normDoi } from './text.js';

export const EXTRACT_MODEL = 'claude-haiku-5-5';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['references'],
  properties: {
    references: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['index', 'title', 'authors', 'year', 'venue', 'volume', 'issue', 'pages', 'doi', 'arxiv', 'isbn', 'kind'],
        properties: {
          index: { type: 'integer', description: 'Index of the citation in the input list, starting at 0' },
          title: { type: 'string', description: 'Title of the cited work exactly as written, without quotes. Empty if absent.' },
          authors: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['family', 'given'],
              properties: { family: { type: 'string' }, given: { type: 'string' } },
            },
          },
          year: { type: 'string', description: 'Four-digit publication year as written, or empty' },
          venue: { type: 'string', description: 'Journal, conference, book or repository name as written, or empty' },
          volume: { type: 'string' },
          issue: { type: 'string' },
          pages: { type: 'string' },
          doi: { type: 'string', description: 'DOI without https://doi.org/ prefix, or empty' },
          arxiv: { type: 'string', description: 'arXiv identifier such as 2401.01234, or empty' },
          isbn: { type: 'string' },
          kind: { type: 'string', enum: ['article', 'conference', 'book', 'chapter', 'preprint', 'thesis', 'web', 'other'] },
        },
      },
    },
  },
};

const SYSTEM = `You split bibliographic citations into fields.
Copy each field verbatim from the citation text. Never correct, complete, translate or guess a field:
if the citation has a typo, keep the typo; if a field is missing, return an empty string.
Return one object per input citation, in the same order, with its index.`;

/** Is `field` actually present in `citation`? (normalised substring, tolerant of quotes/punctuation) */
export function grounded(field, citation) {
  const f = norm(field);
  if (!f) return false;
  return norm(citation).includes(f);
}

/** Keep only LLM fields that are present in the citation; fill the rest from the regex parse. */
export function mergeGrounded(citation, llm, rx = parseReference(citation)) {
  const out = { ...rx, extractor: 'llm', dropped: [] };
  const take = (k, v, ok) => {
    if (!v) return;
    if (ok) out[k] = v;
    else out.dropped.push(k);
  };
  take('title', llm.title, grounded(llm.title, citation));
  take('venue', llm.venue, grounded(llm.venue, citation));
  const year = Number(llm.year);
  take('year', Number.isFinite(year) && year > 1500 ? year : 0, String(citation).includes(String(year)));
  take('doi', llm.doi && normDoi(llm.doi), llm.doi && norm(citation).includes(norm(normDoi(llm.doi))));
  take('arxiv', llm.arxiv, llm.arxiv && citation.includes(llm.arxiv));
  take('isbn', llm.isbn, llm.isbn && citation.replace(/[-\s]/g, '').includes(llm.isbn.replace(/[-\s]/g, '')));
  for (const k of ['volume', 'issue', 'pages']) take(k, llm[k], grounded(llm[k], citation));
  const authors = (llm.authors || []).filter((a) => a.family && norm(citation).replace(/\s/g, '').includes(familyKey(a.family)));
  if (authors.length) out.authors = authors;
  else if (llm.authors?.length) out.dropped.push('authors');
  if (llm.kind) out.kind = llm.kind;
  return out;
}

/**
 * Extract fields for many citations. Batches of `batch` citations per request.
 * On any API failure the batch silently falls back to the regex parser (extractor: 'regex').
 * @param {string[]} citations
 * @param {{client?: Anthropic, apiKey?: string, model?: string, batch?: number, onUsage?: Function}} o
 */
export async function extractWithLlm(citations, { client, apiKey, model = EXTRACT_MODEL, batch = 20, onUsage } = {}) {
  const c = client || new Anthropic({ apiKey, maxRetries: 2 });
  const out = citations.map((s) => ({ ...parseReference(s), extractor: 'regex' }));
  for (let start = 0; start < citations.length; start += batch) {
    const chunk = citations.slice(start, start + batch);
    try {
      const res = await c.messages.create({
        model,
        max_tokens: 8000,
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: 'user', content: chunk.map((s, i) => `[${i}] ${s}`).join('\n') }],
      });
      onUsage?.(res.usage);
      if (res.stop_reason === 'refusal' || res.stop_reason === 'max_tokens') continue;
      const text = res.content.find((b) => b.type === 'text')?.text;
      const parsed = JSON.parse(text);
      for (const r of parsed.references || []) {
        if (!Number.isInteger(r.index) || r.index < 0 || r.index >= chunk.length) continue;
        out[start + r.index] = mergeGrounded(chunk[r.index], r);
      }
    } catch {
      // keep the regex parse for this batch; the UI shows extractor: 'regex'
    }
  }
  return out;
}
