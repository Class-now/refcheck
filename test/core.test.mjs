import test from 'node:test';
import assert from 'node:assert/strict';
import { splitReferences, parseReference } from '../src/parse.js';
import { compare, identity } from '../src/match.js';
import { Limiter, SourceUnavailable, makeLimiters } from '../src/limiter.js';
import { checkReference } from '../src/pipeline.js';
import { fromCrossref } from '../src/sources.js';
import { mergeGrounded, extractWithLlm } from '../src/extract.js';
import { makeReplayFetch, toCrossrefMessage } from '../eval/replay.mjs';

const TRUTH = {
  title: 'Symbolic Regression for the Estimation of Transfer Functions of Hydrological Models',
  authors: [{ family: 'Klotz', given: 'D.' }, { family: 'Herrnegger', given: 'M.' }, { family: 'Schulz', given: 'K.' }],
  year: 2017,
  venue: 'Water Resources Research',
  volume: '53',
  issue: '11',
  pages: '9402-9423',
  doi: '10.1002/2017wr021253',
  type: 'journal-article',
};
const CITE = 'D. Klotz, M. Herrnegger, K. Schulz, "Symbolic Regression for the Estimation of Transfer Functions of Hydrological Models," Water Resources Research, vol. 53, no. 11, pp. 9402-9423, 2017. DOI: 10.1002/2017wr021253.';
const quiet = () => makeLimiters({}, { sleep: async () => {} });
const ctxFor = (records, o) => ({ fetch: makeReplayFetch(records, o), limiters: quiet() });

test('splitReferences handles numbered lists and hanging indents', () => {
  const refs = splitReferences('[1] A. Author, "One title here," J. X, 2020.\n[2] B. Author, "Two title here," J. Y, 2021.');
  assert.equal(refs.length, 2);
  const apa = splitReferences('Smith, J. (2020). A long title that wraps\n  onto the next line. Journal, 1(2), 3-4.\nDoe, A. (2019). Another title. Venue, 2, 5-6.');
  assert.equal(apa.length, 2);
  assert.match(apa[0], /wraps onto/);
});

test('parser: IEEE fields, year not taken from page numbers, SICI DOI kept whole', () => {
  const p = parseReference(CITE);
  assert.equal(p.style, 'ieee');
  assert.equal(p.title, TRUTH.title);
  assert.equal(p.year, 2017);
  assert.equal(p.authors[0].family, 'Klotz');
  assert.equal(p.doi, '10.1002/2017wr021253');
  const mla = parseReference('He, Fei, et al. "Equatorial aurora." National Science Review, vol. 7, no. 10, 2020, pp. 1606-1615.');
  assert.equal(mla.year, 2020);
  const sici = parseReference('X, "T," P, 1996. DOI: 10.1002/(sici)1097-0134(199603)24:3<292::aid-prot2>3.0.co;2-j.');
  assert.equal(sici.doi, '10.1002/(sici)1097-0134(199603)24:3<292::aid-prot2>3.0.co;2-j');
});

test('compare: explains each kind of citation error', () => {
  const work = fromCrossref(toCrossrefMessage(TRUTH));
  const base = parseReference(CITE);
  assert.deepEqual(compare(base, work), []);
  const f = (patch) => compare({ ...base, ...patch }, work).map((i) => `${i.field}:${i.severity}`);
  assert.deepEqual(f({ year: 2018 }), ['year:major']);
  assert.deepEqual(f({ authors: [{ family: 'Klots' }] }), ['author:major']);
  assert.deepEqual(f({ authors: [{ family: 'Schulz' }] }), ['author:minor']); // cited a co-author first
  assert.deepEqual(f({ title: TRUTH.title.replace('Estimation', 'Prediction') }), ['title:major']);
  assert.deepEqual(f({ title: TRUTH.title.replace(' of Hydrological', ' Hydrological') }), ['title:minor']); // stop-word only
  assert.deepEqual(f({ venue: 'Inventiones Mathematicae' }), ['venue:major']);
  assert.deepEqual(f({ venue: 'Water Resour. Res.' }), []);
});

test('identity: a real DOI on an unrelated title is not accepted as a match', () => {
  const work = fromCrossref(toCrossrefMessage(TRUTH));
  const rec = { ...parseReference(CITE), title: 'Quantum entanglement in migratory birds: a randomized trial' };
  assert.ok(identity(rec, work) < 0.78);
});

test('limiter retries 429 then succeeds, and opens the circuit after repeated failures', async () => {
  const l = new Limiter('t', { rps: 1000, concurrency: 1, retries: 2, breakAfter: 2, sleep: async () => {} });
  let n = 0;
  const res = await l.run(async () => (++n < 3 ? new Response('', { status: 429, headers: { 'retry-after': '0' } }) : new Response('ok')));
  assert.equal(res.status, 200);
  assert.equal(l.stats.retries, 2);
  const fail = () => l.run(async () => new Response('', { status: 503 }));
  await assert.rejects(fail, SourceUnavailable);
  await assert.rejects(fail, SourceUnavailable);
  await assert.rejects(fail, /circuit open/);
});

test('limiter never exceeds its concurrency', async () => {
  const l = new Limiter('t', { rps: 1e6, concurrency: 2 });
  let live = 0;
  let peak = 0;
  const job = () => l.run(async () => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); live--; return new Response('ok'); });
  await Promise.all(Array.from({ length: 8 }, job));
  assert.equal(peak, 2);
});

test('pipeline: verified, wrong DOI, fabricated, and outage are four different verdicts', async () => {
  const corpus = [toCrossrefMessage(TRUTH)];
  const ok = await checkReference(parseReference(CITE), ctxFor(corpus));
  assert.equal(ok.verdict, 'verified');
  assert.equal(ok.matchedBy, 'doi');

  const wrongDoi = await checkReference(parseReference(CITE.replace('021253', '021258')), ctxFor(corpus));
  assert.equal(wrongDoi.verdict, 'mismatch');
  assert.deepEqual(wrongDoi.issues.map((i) => i.field), ['doi']);
  assert.match(wrongDoi.notes.join(' '), /not registered/);

  const fake = 'Hsu, C. Y., & Yang, M. T. (2023). Lithium-ion batteries and fast charging degradation: New evidence from a randomized controlled trial. Journal of Communication, 17(7), 178-190. https://doi.org/10.1093/aj5c.2023.90286';
  const nf = await checkReference(parseReference(fake), ctxFor(corpus));
  assert.equal(nf.verdict, 'not_found');

  const down = await checkReference(parseReference(fake), ctxFor(corpus, { down: new Set(['api.crossref.org', 'api.semanticscholar.org']) }));
  assert.equal(down.verdict, 'unverifiable');
});

test('pipeline: incomplete references are unverifiable unless a cited identifier resolves', async () => {
  const ctx = ctxFor([toCrossrefMessage(TRUTH)]);
  const incomplete = await checkReference(parseReference('Smith, J. (2020).'), ctx);
  assert.equal(incomplete.verdict, 'unverifiable');
  assert.deepEqual(incomplete.trace, []);
  assert.match(incomplete.notes[0], /Include the title/);

  const doiOnly = await checkReference(parseReference(`https://doi.org/${TRUTH.doi}`), ctx);
  assert.equal(doiOnly.verdict, 'verified');
  assert.equal(doiOnly.matchedBy, 'doi');
});

test('venue: one word shared with an event name is not agreement; a venue swallowed by the parser is', () => {
  const work = { title: 'On exponential ergodicity', authors: [{ family: 'Czapla' }], years: [2020], venues: ['AIP Conference Proceedings', 'International Conference of Numerical Analysis and Applied Mathematics'], source: 'crossref' };
  const wrong = compare({ title: 'On exponential ergodicity', authors: [{ family: 'Czapla' }], year: 2020, venue: 'Journal of Policy Analysis and Management' }, work);
  assert.deepEqual(wrong.map((i) => i.field), ['venue']);
  const swallowed = compare({ title: 'On exponential ergodicity', authors: [{ family: 'Czapla' }], year: 2020, venue: 'Part 4. Something. AIP Conference Proceedings' }, work);
  assert.deepEqual(swallowed, []);
});

test('pipeline: a Semantic Scholar outage is covered by arXiv; an unregistered DOI is a finding on its own', async () => {
  const corpus = [toCrossrefMessage(TRUTH)];
  const noDoi = 'Hsu, C. Y., & Yang, M. T. (2023). Lithium-ion batteries and fast charging degradation: New evidence from a randomized controlled trial. Journal of Communication, 17(7), 178-190.';
  const sub = await checkReference(parseReference(noDoi), ctxFor([], { down: new Set(['api.semanticscholar.org']) }));
  assert.equal(sub.verdict, 'not_found');
  assert.match(sub.notes.join(' '), /arXiv was searched in its place/);

  const both = await checkReference(parseReference(noDoi), ctxFor([], { down: new Set(['api.semanticscholar.org', 'export.arxiv.org']) }));
  assert.equal(both.verdict, 'unverifiable');

  const fakeDoi = `${noDoi} https://doi.org/10.1093/aj5c.2023.90286`;
  const doiFalse = await checkReference(parseReference(fakeDoi), ctxFor([], { down: new Set(['api.semanticscholar.org', 'export.arxiv.org']) }));
  assert.equal(doiFalse.verdict, 'not_found');
  assert.match(doiFalse.notes.join(' '), /cited DOI does not exist/);
});

test('pipeline: a real DOI attached to a made-up title is reported, not verified', async () => {
  const corpus = [toCrossrefMessage(TRUTH)];
  const cite = 'Doe, J. (2017). Neural bird migration under quantum fields. Water Resources Research, 53(11), 1-9. https://doi.org/10.1002/2017wr021253';
  const r = await checkReference(parseReference(cite), ctxFor(corpus));
  assert.equal(r.verdict, 'not_found');
  assert.match(r.notes.join(' '), /resolves to a different work/);
});

test('extractor: ungrounded LLM fields are dropped in favour of the parser', () => {
  const m = mergeGrounded(CITE, {
    title: 'Symbolic Regression for Transfer Functions in Hydrology', // paraphrase → not grounded
    authors: [{ family: 'Klotz', given: 'Daniel' }, { family: 'Nobody', given: 'X' }],
    year: '2017', venue: 'Water Resources Research', volume: '53', issue: '11', pages: '9402-9423',
    doi: '10.1002/2017wr021253', arxiv: '', isbn: '', kind: 'article', index: 0,
  });
  assert.equal(m.title, TRUTH.title);
  assert.ok(m.dropped.includes('title'));
  assert.deepEqual(m.authors.map((a) => a.family), ['Klotz']);
});

test('extractor: uses structured output and falls back to the parser when the API fails', async () => {
  const calls = [];
  const client = {
    messages: {
      create: async (req) => {
        calls.push(req);
        if (calls.length === 2) throw new Error('overloaded');
        return {
          stop_reason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 5 },
          content: [{ type: 'text', text: JSON.stringify({ references: [{ index: 0, title: TRUTH.title, authors: [{ family: 'Klotz', given: 'D.' }], year: '2017', venue: 'Water Resources Research', volume: '53', issue: '11', pages: '9402-9423', doi: '10.1002/2017wr021253', arxiv: '', isbn: '', kind: 'article' }] }) }],
        };
      },
    },
  };
  const out = await extractWithLlm([CITE, CITE], { client, batch: 1 });
  assert.equal(calls[0].output_config.format.type, 'json_schema');
  assert.equal(out[0].extractor, 'llm');
  assert.equal(out[1].extractor, 'regex');
  assert.equal(out[1].title, TRUTH.title);
});

test('tier 4 fixes: co-authors, spelling variants, article numbers, edition statements', () => {
  const work = fromCrossref(toCrossrefMessage(TRUTH));
  const base = parseReference(CITE);
  const f = (patch) => compare({ ...base, ...patch }, work).map((i) => `${i.field}:${i.severity}`);
  // A co-author who is not on the paper (an LLM swapped "Schulz" for "Simmons").
  assert.deepEqual(f({ authors: [{ family: 'Klotz' }, { family: 'Simmons' }, { family: 'Schulz' }] }), ['authors:major']);
  // British vs American spelling of one word is the same title.
  const uk = fromCrossref(toCrossrefMessage({ ...TRUTH, title: 'Sulphonamide resistance genes persist in sediments at aquaculture farms' }));
  assert.deepEqual(compare({ ...base, title: 'Sulfonamide resistance genes persist in sediments at aquaculture farms' }, uk).filter((i) => i.field === 'title'), []);
  // MLA "article 1870" is not a year; "(2nd ed.)" is not part of a book title.
  assert.equal(parseReference('Reverter, Miriam, et al. "Aquaculture at the Crossroads of Global Warming and Antimicrobial Resistance." Nature Communications, vol. 11, 2020, article 1870.').year, 2020);
  assert.equal(parseReference('Krashen, S. D. (2004). The power of reading: Insights from the research (2nd ed.). Libraries Unlimited.').title, 'The power of reading: Insights from the research');
});
