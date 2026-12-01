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

## Results (real APIs, 2026-12-01 and 12-02)

### References written by language models (tier 4, 84 references)

Three Claude models were asked, with no tools, for six journal articles on each of five topics — the way a student asks a chatbot. Every reference was then labelled by hand against Crossref and doi.org ([`dataset/llm/`](dataset/llm/README.md)).

| model | references | fabricated → **Not found** | wrong citations flagged | correct citations → **Verified** |
|---|---|---|---|---|
| claude-haiku-4-5 | 24 | **10 / 10** | **10 / 10** | 3 / 3 |
| claude-haiku-5-5 | 30 | – | **8 / 8** | 19 / 19 |
| claude-sonnet-5-5 | 30 | – | – | 30 / 30 |
| **all** | **84** | **10 / 10** | **18 / 18** | **52 / 52** |

Nothing fabricated or wrong was reported as **Verified**, and nothing came back "Could not check". The parser and Claude extraction give the same table. "Flagged" means reported **Cited wrongly** with the wrong fields shown (13 of 18 with Claude extraction, 14 with the parser) or **Not found** (the other 4–5: real papers cited with a wrong title *and* a wrong journal or DOI, so nothing in the citation identifies the work any more). What the models got wrong is the reason a checker has to compare fields, not just look titles up: claude-haiku-5-5 invented no papers, but 8 of its 30 references were real papers cited wrongly — mostly a correct title with a DOI that belongs to a different paper, and one list of 19 authors whose last 11 are not on the paper. Across the three models, four more had only a wrong given name or issue number (not scored).

These are the numbers after fixing what the first run on this tier exposed. **First run: 10 / 10, 16 / 18, 49 / 52** — it missed a co-author swap (co-authors were not checked), the 19-author list, British vs American spelling ("sulphonamide"), an MLA "article 1870" read as the year, and a book matched to a review of that book. Each fix has a test, and the 200-reference set below was re-run afterwards with no regressions.

### Constructed set (200 references)

Run against the live services from a home connection without a Crossref contact address (public pool):

| | parser only (12-01) | with Claude extraction (12-02) |
|---|---|---|
| fabricated references reported **Not found** (n = 60) | **60 / 60** (100%) | **60 / 60** (100%) |
| — `hard` tier / `chimera` tier | 100% / 100% | 100% / 100% |
| real references falsely flagged (n = 100) | **0 / 100** | **0 / 100** |
| injected errors flagged on the right field (n = 40) | 39 / 40 (97.5%) | 39 / 40 (97.5%) |
| could not check (upstream unavailable) | 0 | 0 |
| fabricated references reported as **Verified** | **0** | **0** |

Both columns are from runs after the tier-4 fixes. In earlier runs (before the limiter fixes) some fabricated references came back "Could not check" when Semantic Scholar and arXiv were both rate-limiting — never "Verified" — so differences between runs are mostly upstream availability. Raw per-reference results: [`eval/results/`](eval/results/). This set's citations are machine-formatted, which is why the parser alone does as well as the model here; the model earns its place on messy, hand-typed lists.

## Try it

- Live demo: https://class-now.github.io/refcheck/ (API: https://refcheck.shotaro-takakura.workers.dev)
- Locally, offline: `npm install && node dev/serve.mjs --replay` → http://localhost:8787 (upstreams replaced by recorded eval records)
- Locally, real APIs: `ANTHROPIC_API_KEY=… node dev/serve.mjs` (optionally `REFCHECK_MAILTO=you@example.org` to use Crossref's polite pool)

## Tests and evaluation

```
npm test                                  # 14 unit/integration tests, no network
node eval/run.mjs --mode replay           # offline regression run on the 200-reference set
node eval/run.mjs --mode live            # the published numbers (real APIs)
node eval/run.mjs --mode live --extractor llm   # same, with Claude extraction
node eval/run-llm.mjs                     # tier 4: references written by language models (real APIs)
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
