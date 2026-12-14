---
section: Added
---
- **Public API freeze and versioning policy** (1.0 item 32). The exported names of `@johndfowler/burgee-core`, `@johndfowler/burgee`, and `@johndfowler/burgee/dial` (types and values) are committed in `api/*.api.txt`, and a test fails when they change without the snapshot being regenerated on purpose (`node scripts/api-surface.mjs --write`); it also checks the snapshot's values against the built modules. New docs/API.md, and a versioning section in README and CONTRIBUTING: semver from 1.0.0, what is breaking, the tighten-only asymmetry, and ledger compatibility. Names only, not type shapes.
