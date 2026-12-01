// Cloudflare Worker: the only component that talks to the outside world.
//   POST /api/check   {text, extractor?: 'llm'|'regex'}  → NDJSON stream of results
//   GET  /api/health                                     → per-source limiter stats
// Why a relay and not browser-side calls: arXiv sends no CORS headers, Crossref's polite pool
// wants a contact address we should not publish, and the LLM key must stay server-side.

import { splitReferences, parseReference } from '../src/parse.js';
import { extractWithLlm } from '../src/extract.js';
import { checkAll } from '../src/pipeline.js';
import { makeLimiters, limitsFor } from '../src/limiter.js';

const MAX_REFS = 50;
const LISTS_PER_MIN = 5;

// Per-isolate state: limiters are shared by all requests this isolate serves, so concurrent users
// share one politeness budget per upstream instead of each getting their own. Created on the first
// request because the Crossref pool (polite or public) depends on whether CROSSREF_MAILTO is set.
let limiters;
const recent = new Map(); // ip → [timestamps]

function cors(env, extra = {}) {
  return {
    'access-control-allow-origin': env.ALLOWED_ORIGIN || '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    ...extra,
  };
}

function tooMany(ip) {
  const now = Date.now();
  const list = (recent.get(ip) || []).filter((t) => now - t < 60_000);
  if (list.length >= LISTS_PER_MIN) return true;
  list.push(now);
  recent.set(ip, list);
  return false;
}

/** Workers Cache API as a key-value cache for upstream lookups (24 h). */
function edgeCache() {
  const c = caches.default;
  const key = (k) => new Request(`https://refcheck.cache/${encodeURIComponent(k)}`);
  return {
    async get(k) {
      const hit = await c.match(key(k));
      return hit ? hit.json() : undefined;
    },
    async put(k, v) {
      await c.put(key(k), new Response(JSON.stringify(v ?? null), { headers: { 'cache-control': 'max-age=86400', 'content-type': 'application/json' } }));
    },
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    limiters ||= makeLimiters(limitsFor({ mailto: env.CROSSREF_MAILTO }));
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors(env) });

    if (url.pathname === '/api/health') {
      const stats = Object.fromEntries(Object.entries(limiters).map(([k, l]) => [k, { ...l.stats, circuitOpen: Date.now() < l.openUntil }]));
      return Response.json({ ok: true, stats }, { headers: cors(env) });
    }

    if (url.pathname !== '/api/check' || request.method !== 'POST') return new Response('not found', { status: 404, headers: cors(env) });

    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    if (tooMany(ip)) return Response.json({ error: `limit is ${LISTS_PER_MIN} lists per minute` }, { status: 429, headers: cors(env, { 'retry-after': '60' }) });

    let body;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: 'expected JSON {text}' }, { status: 400, headers: cors(env) });
    }
    const citations = splitReferences(String(body.text || '').slice(0, 60_000));
    if (!citations.length) return Response.json({ error: 'no references found in the text' }, { status: 400, headers: cors(env) });
    const truncated = citations.length > MAX_REFS;
    const list = citations.slice(0, MAX_REFS);

    const { readable, writable } = new TransformStream();
    const w = writable.getWriter();
    const enc = new TextEncoder();
    const send = (o) => w.write(enc.encode(JSON.stringify(o) + '\n'));

    const run = async () => {
      const t0 = Date.now();
      const usage = { input_tokens: 0, output_tokens: 0 };
      const useLlm = body.extractor !== 'regex' && env.ANTHROPIC_API_KEY;
      const recs = useLlm
        ? await extractWithLlm(list, { apiKey: env.ANTHROPIC_API_KEY, onUsage: (u) => { usage.input_tokens += u.input_tokens || 0; usage.output_tokens += u.output_tokens || 0; } })
        : list.map((s) => ({ ...parseReference(s), extractor: 'regex' }));
      await send({ type: 'parsed', total: citations.length, truncated, refs: recs.map(({ raw, title, authors, year, venue, doi, arxiv, extractor, dropped }) => ({ raw, title, authors, year, venue, doi, arxiv, extractor, dropped })) });
      const counts = {};
      const results = await checkAll(recs, { fetch: (u, i) => fetch(u, i), limiters, mailto: env.CROSSREF_MAILTO, s2Key: env.S2_API_KEY, cache: edgeCache() }, {
        parallel: 4,
        onResult: (i, r) => {
          counts[r.verdict] = (counts[r.verdict] || 0) + 1;
          send({ type: 'result', i, result: r });
        },
      });
      // Haiku 5.5 list price $0.10 / $0.50 per MTok.
      const usd = (usage.input_tokens * 0.1 + usage.output_tokens * 0.5) / 1e6;
      await send({ type: 'done', n: results.length, counts, ms: Date.now() - t0, llm: usage, usd: Number(usd.toFixed(5)) });
    };
    ctx.waitUntil(run().catch((e) => send({ type: 'error', message: String(e?.message || e) })).finally(() => w.close()));
    return new Response(readable, { headers: cors(env, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' }) });
  },
};
