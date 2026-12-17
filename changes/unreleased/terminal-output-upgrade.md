---
section: Read before you upgrade
---
- **Decision notes and ledger checks changed shape.** A script that greps stderr for `RUNS`, `ASKS YOU`, or `REFUSED` still finds them (now after a glyph). The trailing codes no longer repeat `tier_1`/`tier_2`/`tier_3` (the tier column says it); grep `tier 3` or the decision code (`deny`) instead. `--verify-ledger` prints `burgee: ✓ ledger OK  <n> records ...` with the file, key, and head on their own rows. The ledger file, its records, and every exit code are unchanged.
