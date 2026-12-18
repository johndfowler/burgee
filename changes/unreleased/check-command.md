---
section: Added
---
- **`burgee check '<command>'`: see a decision without wiring up a host.** Scores one shell command with the same scorer, `burgee.json` (preset, scopes, routine commands, plan), and plan-aware dial as the gate and the hooks, and prints the answer in the terminal style: `✓ RUNS`, `? ASKS YOU`, or `✗ REFUSED`, the tier, then the ATT&CK row, why, and signals, every row within 80 columns. It runs, writes, and records nothing. `--json` prints the same answer as one JSON object; `--` takes the command as separate words. Exit 0 when the step would run, 1 when it would ask, 3 when it would be refused, 2 on a usage or settings error. A new entry point to the existing scorer, not a new rule set: no signal, score, or tier changes.
