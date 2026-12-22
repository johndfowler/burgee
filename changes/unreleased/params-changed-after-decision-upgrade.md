---
section: Read before you upgrade
---
- **A step reported with other inputs than it was approved with can stop the session.** If an agent reports a tool call burgee let run (or you approved) with different `rawInput` under the same tool call id, burgee now reports `params_changed_after_decision` and, when the new inputs score at or above `unasked.haltAtTier` (default 3), stops the session, as it does for an unasked step. Readers of the event sink or the ledger that reject unknown values see a new notice code and a new `context` change, `params_changed_after_decision`, and no `outcome` record for that decision. Agents that resend the same inputs, or none, are unaffected.
