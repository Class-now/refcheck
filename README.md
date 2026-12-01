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

## Try it

- Live demo: *(GitHub Pages URL)*
- Locally, offline: `npm install && node dev/serve.mjs --replay` → http://localhost:8787 (upstreams replaced by recorded eval records)
- Locally, real APIs: `ANTHROPIC_API_KEY=… REFCHECK_MAILTO=you@example.org node dev/serve.mjs`

## Tests and evaluation

```
npm test                                  # 11 unit/integration tests, no network
node eval/run.mjs --mode replay           # offline regression run on the 200-reference set
node eval/run.mjs --mode live --mailto …  # the published numbers (real APIs)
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
