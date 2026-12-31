---
section: Fixed
---
- **Dependency security updates (2026-12-31).** tar 8.2.3 (GHSA-4fq2-59rh-c7cw, GHSA-q375-c72j-q2hj), minimatch 11.0.31 (GHSA-p9q2-3w37-w9wr), and ws 8.23.4 (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr), all transitive dependencies in this repository's lockfile. The overrides that force tar and minimatch past their parents' pins now require the fixed versions, and `lockfile-floors.test.ts` fails if an older one comes back. Also: `@ai-sdk/mcp` 2.0.122 and the Dockerfile check stage's `node:24-trixie-slim` digest, from Dependabot. glob 14.0.9 (GHSA-ph72-6qx5-m2gq) stays, with a dated `osv-scanner.toml` entry: it is reached only through `@vercel/nft` in the SvelteKit example's build, which never sets the one option the advisory affects.
