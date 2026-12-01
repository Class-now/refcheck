# RefCheck

**Paste a reference list; find out which references don't exist and which are cited wrongly — with a link to the record behind every verdict.**

Language models write plausible references that do not exist, and students and reviewers rarely have time to click through forty DOIs. RefCheck checks each reference against Crossref, the DOI registry, arXiv, Semantic Scholar and Open Library, and returns one of:

| verdict | meaning |
|---|---|
| **Verified** | the work exists and the citation matches its record |
| **Cited wrongly** | the work exists, but the year / first author / title / venue / DOI in the citation is wrong — shown side by side with the record |
| **Not found** | no source has this work (and, when relevant: "the DOI is not registered anywhere" or "the DOI belongs to a different paper") |
| **Could not check** | an upstream service was down; never counted as "not found" |

The language model only splits citations into fields, under a JSON schema, and any field it returns that is not literally in your text is thrown away. Every verdict is computed from bibliographic records. Details: [ARCHITECTURE.md](ARCHITECTURE.md).

![RefCheck on the built-in sample: two verified, one cited with the wrong year, one fabricated](docs/demo.png)

## Results (real APIs, 2026-12-01)

On the 200-reference evaluation set, run against the live services from a home connection without a Crossref contact address (public pool):

| | parser only | with Claude extraction |
|---|---|---|
| fabricated references reported **Not found** (n = 60) | **59 / 60** (98.3%) | 55 / 60 (91.7%) |
| — `hard` tier / `chimera` tier | 96.7% / 100% | 86.7% / 96.7% |
| real references falsely flagged (n = 100) | **0 / 100** | **0 / 100** |
| injected errors flagged on the right field (n = 40) | 39 / 40 (97.5%) | 39 / 40 (97.5%) |
| could not check (upstream unavailable) | 1 | 5 |
| fabricated references reported as **Verified** | **0** | **0** |

Every miss on fabricated references was "Could not check" (Semantic Scholar and arXiv both rate-limited at that moment), never "Verified"; the two columns were run one after the other, so the difference between them is upstream availability, not extraction. Raw per-reference results: [`eval/results/`](eval/results/). The evaluation set's citations are machine-formatted, which is why the parser alone does as well as the model here; the model earns its place on messy, hand-typed lists.

## Try it

- Live demo: https://class-now.github.io/refcheck/ (API: https://refcheck.shotaro-takakura.workers.dev)
- Locally, offline: `npm install && node dev/serve.mjs --replay` → http://localhost:8787 (upstreams replaced by recorded eval records)
- Locally, real APIs: `ANTHROPIC_API_KEY=… node dev/serve.mjs` (optionally `REFCHECK_MAILTO=you@example.org` to use Crossref's polite pool)

## Tests and evaluation

```
npm test                                  # 13 unit/integration tests, no network
node eval/run.mjs --mode replay           # offline regression run on the 200-reference set
node eval/run.mjs --mode live            # the published numbers (real APIs)
node eval/run.mjs --mode live --extractor llm   # same, with Claude extraction
```

The evaluation set (200 references: 100 real, 40 real with one injected error, 60 fabricated in two difficulty tiers) and how it was built are described in [`dataset/README.md`](dataset/README.md).

## Layout

```
src/text.js       normalisation and similarity
src/parse.js      deterministic splitter/parser (fallback and baseline)
src/extract.js    Claude extraction with structured output + grounding check
src/sources.js    Crossref, doi.org, arXiv, Semantic Scholar, Open Library adapters
src/limiter.js    per-source rate limit, concurrency, retry, circuit breaker
src/match.js      identity score and field-by-field comparison
src/pipeline.js   the verification plan and verdicts
worker/index.js   Cloudflare Worker: /api/check (NDJSON stream), /api/health
web/index.html    the static demo page
eval/             evaluation runner, replay backend, parser report
test/             node:test suites
```

## Built with

Claude Haiku 5.5 (Anthropic API, structured outputs) · Cloudflare Workers · Crossref REST API · doi.org handle API · arXiv API · Semantic Scholar Graph API · Open Library Search API. No other third-party code.

Built during the Zyrelyx Global AI Hackathon sprint, Dec 1–7, 2026. The evaluation set was prepared beforehand (see its README).

## License

MIT. The evaluation set contains bibliographic metadata from Crossref (CC0).
