---
section: Added
---
- **Gate property tests** (1.0 item 35). A seeded generator built into the test (no added dependency) runs every tier 3 step in the drill corpus through random presets, scopes, routine commands, declared plans, intent-token bounds, taint states, and budget states: none lowers the step, a tier 3 step is refused at any budget state and costs nothing, and the same session sequence gives the same decisions every time. CI runs a fixed seed; `BURGEE_FUZZ_RUNS` and `BURGEE_FUZZ_SEED` run a longer hunt. Tests only; no behavior change.
