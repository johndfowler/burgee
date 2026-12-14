---
section: Added
---
- **Cost pressure points** (1.0 item 15). The step that brings a budget to 80% of its cap (`cap_80`), and a step that costs at least 3 times the mean of the last 10 paid steps (`cost_jump`), are each reported once: a status line, a `burgee cost_pressure` span, a signed `cost_pressure` ledger record, and an event-sink notice (`code: "cost_pressure"`, also in OCSF `unmapped`). Counts and fixed codes only; labels that never change a decision. New core exports `costPressure`, `newPressure`. The drill summary does not show them (the drill scores single steps, not budgets).
