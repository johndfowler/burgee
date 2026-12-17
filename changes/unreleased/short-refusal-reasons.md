---
section: Changed
---
- **Refusal reasons are short.** Every long rule text now opens with one plain sentence under 120 characters, and the full list of forms follows it. A Claude Code or Codex hook refusal and a tier 2 approval prompt show that first sentence, so `cat .env` now reads "Reads or prints secrets: .env files, key files, tokens, or cloud credentials." instead of a 1,600-character catalog. The README signal table keeps the full text. Wording only: no signal, score, or tier changed (golden: only the table output moved; every drill step, variant and held-out case scores the same, byte for byte).
