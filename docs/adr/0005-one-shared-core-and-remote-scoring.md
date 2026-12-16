# ADR 0005: One shared core; remote scoring is optional and can only raise

- Status: accepted
- Date: 2026-12-08
- Author: John D. Fowler

## In plain words

The scoring rules are written once. burgee uses them on your machine, and the public scorer server uses the very same code, so they can't disagree. Asking the server is optional, and it can only make burgee stricter.

## Decision

- The core (scorer, mapping, budget, policy) has no dependencies and no input or output. Since 0.3.0 it is its own package, `@johndfowler/burgee-core` in `packages/core/`; `@johndfowler/burgee/core` still re-exports it. The MCP server at mcp.johndfowler.com (built with eve, source in `packages/scorer/`) imports it instead of keeping its own copy.
- Remote scoring uses the AI SDK MCP client (`@ai-sdk/mcp`, `createMCPClient`, Streamable HTTP) to call `score_action`. Only the eight answers are sent. The final tier is the higher of local and remote. Errors and timeouts fall back to local.
- Before the first remote call, burgee fingerprints `score_action` with the AI SDK's `fingerprintTools` and compares it with a pinned digest using `detectToolDrift`. On any drift, remote scoring turns off for the run.
- Local is the default. burgee works fully offline.

## Consequences

- Changing a rule means one change and one release; the server picks it up when it updates its dependency.
- Changing the server's `score_action` description or schema changes its fingerprint, so burgee's pin must be updated in the same release.
- The fingerprint covers the tool's description, input schema, and title (AI SDK `fingerprintTools`). The MCP tool annotations the server adds (since 2026-12-16: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) are not part of it, so adding them needed no pin change. An annotation `title` would be: the AI SDK MCP client copies it into the tool's title, so the server sets none.
