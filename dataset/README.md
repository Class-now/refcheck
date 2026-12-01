# RefCheck evaluation set (200 references)

Labelled citations used to measure RefCheck. The data and `build_eval.py` were prepared on 2026-11-27, before the hackathon's build window; the checker itself (`src/`, `worker/`, `web/`) was written from 2026-12-01.

| label | n | how it was made |
|---|---|---|
| `real_exact` | 100 | real works drawn with Crossref `sample` (journal articles and proceedings), formatted as citations |
| `real_error` | 40 | real works with exactly one injected error: venue 10, first-author spelling 9, a title word 8, year 7, DOI digits 6. `error_kind` names the field, `error_note` shows the change |
| `fabricated` | 60 | invented. `hard` (30): plausible titles in large real journals (PLOS ONE, Scientific Reports, IEEE Access …) with realistic-looking DOIs. `chimera` (30): real author names + invented title + real journal + a fake DOI on that journal's prefix. When built, none had a Crossref bibliographic match with title similarity above 0.74 and none of the DOIs resolved |

- Citation styles: APA 109, IEEE-like 47, MLA 44. 113 carry a DOI; the other 87 must be matched by bibliographic search alone.
- `refs.jsonl`: one reference per line (`id`, `label`, `citation`, `style`, `has_doi`, `truth` = the correct record, or the invented one). `refs.txt`: the citation strings only, same order, for pasting into the demo.
- Rebuild: `python3 build_eval.py` (fixed seed; Crossref `sample` changes over time, so contents differ while counts stay the same).

## What is measured (`eval/run.mjs`)

- Fabricated references reported as **Not found**, overall and per tier.
- Real references falsely flagged (anything other than **Verified**).
- Injected errors flagged on the right field.
- References that could not be checked because an upstream was unavailable (reported separately — never counted as "not found").
- Time per reference, and the LLM cost when `--extractor llm` is used.

## Known gaps

- No Japanese-language references (CiNii, J-STAGE).
- The fabricated tiers here are constructed. References actually written by language models are tier 4, a separate hand-labelled set in [`llm/`](llm/README.md) (84 references from three Claude models).
