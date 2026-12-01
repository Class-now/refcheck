# RefCheck architecture

```
browser (GitHub Pages, static)          Cloudflare Worker (worker/index.js)                       upstreams
┌──────────────────────────┐  POST     ┌───────────────────────────────────────────────┐
│ paste list → /api/check  │ ───────▶  │ 1 split      splitReferences (deterministic)  │
│ render NDJSON as it      │           │ 2 extract    Claude Haiku 5.5, JSON schema    │──▶ api.anthropic.com
│ streams: one card per    │  NDJSON   │              + grounding check vs. the text   │
│ reference, trace on tap  │ ◀───────  │ 3 verify     fixed tool plan per reference    │──▶ api.crossref.org  (DOI, search)
└──────────────────────────┘           │              per-source limiter + cache       │──▶ doi.org handle API (all DOI agencies)
                                       │ 4 judge      identity score → field compare   │──▶ export.arxiv.org
                                       └───────────────────────────────────────────────┘──▶ api.semanticscholar.org
                                                                                        ──▶ openlibrary.org
```

All of `src/` is dependency-free ES modules (except the Anthropic SDK in `extract.js`), so the same code runs in the Worker, in Node for the evaluation, and in tests.

## 1. Where the model is allowed to act

The language model does exactly one thing: split a citation into fields (`src/extract.js`). It is constrained twice:

- **Structured output.** The request carries a JSON schema (`output_config.format`), so the response is always parseable — no regex scraping of model text.
- **Grounding.** Every returned field must occur in the citation text (normalised for case, punctuation and diacritics). A field that does not — a "corrected" title, an invented DOI, a co-author the citation never named — is dropped and the deterministic parser's value is used instead (`mergeGrounded`). The UI shows which fields were dropped.

Everything after extraction is deterministic. Verdicts are computed from upstream records, never generated, so every claim RefCheck makes carries a link a human can open. This is the property that matters for a tool whose job is to catch *generated* references: an LLM that verifies citations by judging plausibility fails on exactly the fabricated-but-plausible references it is supposed to catch.

If the LLM call fails (outage, refusal, missing key) the batch silently falls back to the parser (`extractor: "regex"`), so the tool degrades instead of breaking.

## 2. The verification plan (`src/pipeline.js`)

A fixed plan, not a free-form agent loop — cheaper, reproducible, and every step is logged in a trace the UI can expand:

1. **Cited DOI** → Crossref `/works/{doi}`.
   - Found and the title agrees (similarity ≥ 0.6) → judge against that record.
   - Found but the title does not agree → remember "the DOI belongs to *X*" and keep searching for the cited title. A real DOI attached to a non-existent paper is a common fabrication pattern.
   - Not in Crossref → ask the doi.org handle API, which answers for every registration agency (DataCite, JaLC, mEDRA…). "Not registered anywhere" is reported as such.
2. **Cited arXiv id** → arXiv API.
3. **Bibliographic search** → Crossref `query.bibliographic` with title + first author + year. The cited venue is deliberately left out of the query: it may be the error.
4. **Fallbacks** for what Crossref covers poorly → Semantic Scholar (CS venues, preprints), arXiv title search, Open Library for books. A cited book is not settled by a journal record that shares its title (a review of the book has the same title); Open Library is asked first, and a catalogue title without the subtitle counts as the same title.
5. **Nothing matched** → `not_found`, unless any source was unavailable → `unverifiable`.

## 3. Judging: identity first, then fields (`src/match.js`)

Two separate questions:

- **identity(citation, record)** — is this record the work being cited? Weighted title similarity (0.65), first-author presence (0.15), year (0.1), venue (0.1); a matching DOI with an agreeing title short-circuits. Accept at ≥ 0.78.
- **compare(citation, record)** — given it is, which cited fields are wrong? Title (word-level diff; stop-word-only differences are *minor*; British/American spellings such as sulphonamide/sulfonamide are the same title), first author (spelling distance, or "this person is not an author"; citing a co-author first is *minor*), co-authors (a cited name that is nowhere in the record's full author list — Crossref and arXiv only), year (against every date Crossref holds: issued, print, online), venue (abbreviation-aware, flags only clear conflicts), DOI, volume.

Keeping these apart is what stops a real paper with a misspelt author from being called "fabricated": the paper is identified by title, year and venue, and the author is reported as a citation error.

Verdicts: `verified` (no major issue), `mismatch` (≥ 1 major issue, each with cited vs. record value), `not_found`, `unverifiable`.

## 4. Being a good API citizen (`src/limiter.js`)

Each upstream has its own limiter, shared by every request the Worker isolate serves:

| source | rate | concurrency | why |
|---|---|---|---|
| Crossref DOI lookup | 8/s | 3 | polite-pool limit 10/s, concurrency 3 (Crossref, Dec 2025) |
| Crossref search | 2.5/s | 3 | polite-pool search limit 3/s |
| arXiv | 1 per 3 s | 1 | arXiv API terms |
| Semantic Scholar | 1/s | 1 | unauthenticated pool is shared |
| doi.org handles | 5/s | 2 | |
| Open Library | 2/s | 2 | |

- Without a Crossref contact address the limiters use Crossref's public pool instead (DOI 4/s, search 0.9/s, one request in flight each) — the hosted demo runs this way.
- 429 and 5xx are retried (twice by default, four times with a longer first wait for Semantic Scholar's shared anonymous pool), honouring `Retry-After`; the back-off is applied to the whole source, not just the failing call.
- When Semantic Scholar is unavailable, arXiv search stands in for it; only if both fail does the fallback count as unavailable. A cited DOI that no registration agency knows, with a Crossref search that answered and matched nothing, is reported as *Not found* even then.
- After 5 consecutive failures a source's circuit opens for 60 s and calls fail fast.
- A source that could not be reached makes the verdict `unverifiable`. An outage is never evidence that a paper does not exist — the evaluation reports the unverifiable rate separately.
- Lookups are cached in the Workers Cache API for 24 h (keyed by tool + input).
- Public demo limits: 50 references per list, 5 lists per minute per IP.

The Crossref contact address (`mailto`) and the Anthropic key are Worker secrets; neither appears in the page.

## 5. Cost

Extraction is one Claude Haiku 5.5 request per 20 references at effort `low`. At ~700 input / ~250 output tokens per reference that is about $0.0002 per reference; the UI shows the measured cost of each run. Lookups are free public APIs.

## 6. Evaluation

See `dataset/README.md` and `eval/run.mjs`. Two modes:

- `--mode replay` — offline regression run against records built from the eval set's ground truth. Used by tests; it has no distractor records, so its numbers are an upper bound and are not the published results.
- `--mode live` — the real upstream APIs. The published numbers come from this mode.

## Known limits

- Non-English references (CiNii, J-STAGE) are not yet searched.
- Venue comparison is conservative: proceedings names vary too much to flag anything but clear conflicts.
- Rate limiting of the demo is per isolate (best effort), not global.
