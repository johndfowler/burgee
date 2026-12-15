---
section: Scorer server
---
- **`eve` 1.12.0.** The scorer moves from `eve` 1.11.0 to 1.12.0, installed once it passed the one-day `minimumReleaseAge` rule (no exemption). `@opentelemetry/api` stays `^1.10.0`, and the test that checks `eve` shares the scorer's own `trace` and `context` still passes, so the `burgee score` span (with `burgee.tier` and `burgee.score`) still records as a child of `execute_tool score_action`. The scorer's answers and the pinned `score_action` definition are unchanged.
