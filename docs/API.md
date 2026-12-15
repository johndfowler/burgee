# Public API and versioning (from 1.0.0)

burgee follows [Semantic Versioning](https://semver.org/) from 1.0.0. This page says what counts as the public API, what a breaking change is, and how the freeze is checked.

## The public API

- **Packages and entry points:** `@johndfowler/burgee-core` (`.`), `@johndfowler/burgee` (`.`, `./core`, `./dial`). Every exported name, type or value, is listed in a committed snapshot: [`api/core.api.txt`](https://github.com/johndfowler/burgee/blob/main/api/core.api.txt), [`api/proxy.api.txt`](https://github.com/johndfowler/burgee/blob/main/api/proxy.api.txt), [`api/proxy-dial.api.txt`](https://github.com/johndfowler/burgee/blob/main/api/proxy-dial.api.txt). On 2026-12-14: 170, 355 and 20 names (121, 249 and 13 of them values).
- **The `burgee` command:** its flags and subcommands (`--help` lists them), and its exit codes as `--help` and the README document them (for example `--verify-ledger`: 0 intact, 1 broken, 2 could not read).
- **`burgee.json`:** every key and its meaning ([README, Settings](https://github.com/johndfowler/burgee/blob/main/README.md#settings-burgeejson)).
- **Records burgee writes:** ledger record fields and types, event-sink fields (burgee schema and the OCSF mapping in [ocsf.md](ocsf.md)), and span attribute names.

Not public: anything not exported from an entry point, file paths inside `dist/`, the wording of human-readable lines (decision notes, the status line, approval text), and the drill corpus' case ids.

## What is breaking

A removed or renamed export, CLI flag, `burgee.json` key, ledger field, event-sink field, span attribute, or exit code; or a changed type of one. Breaking changes wait for 2.0, with a deprecation warning for at least one minor release first.

**The one asymmetry.** A rule that makes burgee stricter (a step that now asks, or is refused) is the product working: it ships in a minor release under a "Read before you upgrade" heading. Loosening a tier 3 step never ships. Loosening a tier 2 step is a minor change with a changelog line and a drill case.

**Ledgers.** Every 1.x release verifies every ledger version written before it (version 1 Ed25519, version 2 hybrid, version 3 receipts). Pinned keys still refuse a downgrade.

## How the freeze is checked

[`packages/proxy/test/api-freeze.test.ts`](https://github.com/johndfowler/burgee/blob/main/packages/proxy/test/api-freeze.test.ts) reads each entry point's source ([`scripts/api-surface.mjs`](https://github.com/johndfowler/burgee/blob/main/scripts/api-surface.mjs)) and compares the exported names with the snapshot, then checks that the snapshot's values are exactly what the built module exports. An intended change: run `node scripts/api-surface.mjs --write`, commit the snapshot, and say in the pull request whether it adds (minor) or removes or renames (major) a name. Limits: the snapshot records names and whether each is a type or a value, not type shapes; a changed signature under the same name is caught only by review and the type checks of the packages' own tests.

## Support

The latest minor release gets fixes. Report a security problem through GitHub's private vulnerability reporting ([SECURITY.md](https://github.com/johndfowler/burgee/blob/main/SECURITY.md)).
