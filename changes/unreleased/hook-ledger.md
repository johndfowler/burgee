---
section: Added
---
- **The Claude Code and Codex hooks keep a decision ledger (#241).** With `ledger` set in `burgee.json`, each pre-action hook call leaves one signed record in `<ledger>.hooks.jsonl`, in the gate's format and with the gate's keys, so `--verify-ledger`, `--anchor`, rotation, and export work on it. Calls that run at the same time take turns through a lock file. The answer is made first and never depends on the record. A record names the host and event (`hook`), and claims no person's answer, because none comes back to a hook. [ADR 0023](docs/adr/0023-a-ledger-for-the-hooks.md).
- **The gate says when it keeps no ledger (#240).** With no ledger set, one line on stderr at start and a `ledger_off` notice to the event sink. `"ledger": false` says it is meant and hides both; `--quiet` hides the line. The README and the team setup guide show a `ledger` block to copy.
