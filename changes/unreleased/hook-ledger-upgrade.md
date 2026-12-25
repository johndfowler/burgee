---
section: Read before you upgrade
---
- **Hooks start writing a ledger if `burgee.json` already sets one.** A project whose `burgee.json` has a `ledger` block and that uses `burgee hook claude` or `burgee hook codex` gets a new `<ledger>.hooks.jsonl` file, and the signing keys if there were none. Keep them out of git. Its records can lack `cost`, `spent`, `cap`, and `approver`, and carry `hook`. `"ledger": false` keeps hooks and gate from writing one.
- **A new event-sink notice code, `ledger_off`.** The gate sends it at start when no ledger is set, with session id `startup`. A receiver with a closed list of codes must accept it (an older viewer refuses the event and nothing else changes).
