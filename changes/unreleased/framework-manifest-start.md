---
section: Read before you upgrade
---
- **A failing framework manifest stops the gate at start** (1.0 item 37). When `frameworks` is set, the gate runs the same check before it starts the agent and refuses to start (exit 2) when it fails. With no `frameworks` block nothing changes.
