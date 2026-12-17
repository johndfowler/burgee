---
section: Docs
---
- **`burgee drill --check` exit codes, stated exactly.** An unknown framework id (a typo such as `nemesis`) exits 1, as a failed check that names the closest known id; 2 is for a `burgee.json` that cannot be read (bad JSON or an unknown key). The README said 2 for any invalid `burgee.json`; the code and its test pin 1 for an unknown id, and changing an exit code waits for 2.0, so the README now says so. Found by the newcomer smoke test (2026-12-17, B7).
