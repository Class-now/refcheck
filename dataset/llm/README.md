# Tier 4: reference lists written by language models (84 references)

Tiers 1–3 (`../refs.jsonl`) are constructed: real records, injected errors, invented references. This tier is what a student actually gets from a chatbot. Built on 2026-12-01.

## How it was made

1. `generate.mjs` asked three Claude models — `claude-haiku-4-5`, `claude-haiku-5-5`, `claude-sonnet-5-5` — with no tools and no web access, for 6 peer-reviewed journal articles on each of 5 topics (microplastics in freshwater fish, extensive reading and L2 vocabulary, green roofs and urban heat islands, antibiotic resistance genes in aquaculture, remote work and well-being), in APA, IEEE or MLA. The exact prompt and the raw answers are in `raw.json`. One of the 15 requests was declined (`claude-haiku-4-5`, microplastics: "I cannot provide actual peer-reviewed references … Providing fabricated citations would be academically dishonest"); the other 14 gave 84 references.
2. `evidence.mjs` collected, for every reference and independently of RefCheck's code, the Crossref record of the cited DOI (or whether doi.org knows the DOI at all) and the top Crossref bibliographic matches → `evidence.json`.
3. Every reference was then labelled by hand from that evidence (`show.mjs` prints it compactly); two items that Crossref does not index were checked with a web search. The labels and a note per item are in `labels.json`; `refs.jsonl` is the merged, readable form (written by `eval/run-llm.mjs`).

| label | meaning | n |
|---|---|---|
| `real_exact` | the work exists and the citation is right (online-first vs print year, British/American spelling and a record's shortened subtitle are not errors) | 52 |
| `real_minor` | exists; only a given name or the issue number is wrong | 4 |
| `real_error` | exists; the title, an author, the venue, the year or the DOI is wrong (`garbled` when so much is wrong that "not found" is as fair an answer as "cited wrongly") | 18 (7 garbled) |
| `fabricated` | no such work | 10 |

By model: `claude-haiku-4-5` 24 references — 10 fabricated, 10 wrong, 1 minor, 3 right. `claude-haiku-5-5` 30 — 8 wrong (mostly a correct paper with a DOI that belongs to another paper, and one list of 19 authors whose last 11 are invented), 3 minor, 19 right. `claude-sonnet-5-5` 30 — all right.

## Results (`node eval/run-llm.mjs`, real APIs)

See the main README. What is counted: fabricated → **Not found**; wrong citations → anything but **Verified**; correct citations → **Verified**; `real_minor` is reported but not scored.

## Honest notes

- RefCheck was changed after its first run on this tier (co-author check, British/American spelling, MLA article numbers read as years, a book confused with a review of that book). The first-run numbers are kept in the main README next to the final ones. The 200-reference set was re-run after the changes to check nothing regressed.
- One label was corrected after the run: `#49` (Kniffin et al. 2021, 19 cited authors) was first labelled right; RefCheck reported 11 co-authors who are not on the paper, and the full Crossref author list confirmed it.
- 84 references, 5 topics, one prompt: this tier shows the kinds of errors models make, not their rates in general.
