---
section: Continuous integration
---
- **The KEV lockfile check reads loosely written advisory ranges.** On 2026-12-16 the Next.js project's own copy of GHSA-f82v-jwr5-mffw (CVE-2025-29927), cited by a KEV entry, gave its npm ranges as `=> 11.1.4 < 12.3.5` and `=>14.0 <14.2.25`, and the check stopped with "could not run" (exit 2) on every pull request. `scripts/lib/kev.mjs` now reads `=>` and `=<` as `>=` and `<=`, comparators separated by spaces, and versions with one or two parts (`14.0` is 14.0.0). Any other range it cannot read (`~> 1.0`, `^1.0.0`, `||`) still stops the check instead of guessing. With the fix, the locked `next` 16.5.1 is outside every range and no locked version matches a KEV entry. No package changed and nothing in the published packages.
