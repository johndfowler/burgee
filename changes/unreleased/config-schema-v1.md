---
section: Added
---
- **Settings schema version 1** (1.0 item 31). `burgee.json` is frozen for 1.x: keys can be added in a minor release, and removing or renaming one waits for 2.0 after a deprecation warning. New optional `"version": 1` (left out means 1; any other value is refused). Unknown keys, already refused, now name the full key path and the closest known key (`"budget.capp" (did you mean "budget.cap"?)`). New [`burgee.schema.json`](burgee.schema.json), the JSON Schema generated from the gate's settings schema, for `$schema` editor completion; `node scripts/config-schema.mjs --write` regenerates it and a test fails when it drifts. Exports `CONFIG_SCHEMA_VERSION`, `DEPRECATED_KEYS` (empty in 1.0.0), and `configJsonSchema`. Deprecation table in docs/UPGRADING.md.
