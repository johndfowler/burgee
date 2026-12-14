---
section: Changed
---
- **CHANGELOG fragments.** Each pull request now adds a small file under [`changes/unreleased/`](changes/README.md) instead of editing `CHANGELOG.md`; [`scripts/changelog.mjs`](scripts/changelog.mjs) checks the fragments (the test suite runs it) and assembles them into the release section. Node.js built-ins only. Nothing in the published packages changed.
