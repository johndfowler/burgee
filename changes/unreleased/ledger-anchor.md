---
section: Added
---
- **Ledger anchoring and checkpoints** (1.0 item 11). `burgee --verify-ledger <file> --anchor <anchor-file>` checks that every head saved in the anchor file is still in the ledger at the same place, then adds the current head; a ledger rewritten from the start with the same key, or cut short, fails with `anchor BROKEN` (exit 1). `"ledger": {"checkpointEvery": N}` adds a signed `checkpoint` record after every N decisions, and verify checks its count. Both are opt-in; existing ledgers verify unchanged. New exports `checkAnchor`, `parseAnchor`, `formatAnchor`.
