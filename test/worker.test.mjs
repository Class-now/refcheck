import test from 'node:test';
import assert from 'node:assert/strict';
import { makeReplayFetch, toCrossrefMessage } from '../eval/replay.mjs';

const TRUTH = {
  title: 'Symbolic Regression for the Estimation of Transfer Functions of Hydrological Models',
  authors: [{ family: 'Klotz', given: 'D.' }],
  year: 2017,
  venue: 'Water Resources Research',
  doi: '10.1002/2017wr021253',
  type: 'journal-article',
};

test('worker streams parsed → result × n → done, and rate-limits per IP', async () => {
  const store = new Map();
  globalThis.caches = {
    default: {
      match: async (req) => (store.has(req.url) ? new Response(store.get(req.url)) : undefined),
      put: async (req, res) => { store.set(req.url, await res.text()); },
    },
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = makeReplayFetch([toCrossrefMessage(TRUTH)]);
  try {
    const { default: worker } = await import('../worker/index.js');
    const text = [
      '[1] D. Klotz, "Symbolic Regression for the Estimation of Transfer Functions of Hydrological Models," Water Resources Research, vol. 53, 2017. DOI: 10.1002/2017wr021253.',
      '[2] Hsu, C. Y. (2023). Lithium-ion batteries and fast charging degradation: New evidence. Journal of Communication, 17(7), 178-190.',
    ].join('\n');
    const waits = [];
    const call = () =>
      worker.fetch(
        new Request('https://w.example/api/check', { method: 'POST', headers: { 'cf-connecting-ip': '1.2.3.4' }, body: JSON.stringify({ text, extractor: 'regex' }) }),
        {},
        { waitUntil: (p) => waits.push(p) },
      );
    const res = await call();
    assert.equal(res.headers.get('content-type'), 'application/x-ndjson');
    const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
    await Promise.all(waits);
    assert.equal(lines[0].type, 'parsed');
    assert.equal(lines[0].refs.length, 2);
    const results = lines.filter((l) => l.type === 'result').sort((a, b) => a.i - b.i);
    assert.deepEqual(results.map((r) => r.result.verdict), ['verified', 'not_found']);
    assert.equal(lines.at(-1).type, 'done');
    assert.ok(store.size > 0, 'lookups are cached at the edge');

    for (let i = 0; i < 4; i++) { const r = await call(); await r.text(); }
    await Promise.all(waits);
    const limited = await call();
    assert.equal(limited.status, 429);
  } finally {
    globalThis.fetch = realFetch;
  }
});
