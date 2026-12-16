---
section: Changed
---
- **The intent token replay record and the budget state file share one lock and atomic-write helper (`packages/proxy/src/locked-file.ts`).** Same lock file (`wx`, mode `0600`, never broken automatically), same messages, same temporary-file-then-rename write; the write now also flushes the folder where the platform allows it (not on Windows). No change to what is recorded or refused.
