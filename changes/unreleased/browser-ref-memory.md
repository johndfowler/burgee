---
section: Tightened
---
- **agent-browser refs remember what the snapshot said** (1.0 item 6). Session memory now reads `agent-browser snapshot` output (`textbox "Password" [ref=e2]`) and remembers which element refs name a password, one-time code, card number, security code, or similar field, so `agent-browser fill @e2 …` or `type @e2 …` into one is `browser_secret`, tier 3, even when the value does not look like a credential (before, only the value shape was checked). Each new snapshot replaces the set, since agent-browser numbers refs afresh. New drill `packages/core/drill/browser-ref-memory.json` (2 cases, 15 steps, including a search box that reuses a ref and must stay tier 1). New export `snapshotSecretRefs`. agent-desktop refs are not read yet.
