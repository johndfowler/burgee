# burgee xmcp Example

> **Example integration** (`example` role in [`../../COVERAGE.md`](../../COVERAGE.md)).

A standalone `xmcp` Model Context Protocol (MCP) variant of burgee's public `score_action` and `explain_tiers` server without `eve` dependencies. It exposes both Standard Input and Output (STDIO) and stateless Streamable HTTP (`/mcp`, `maxSubscriptions: 0`) and matches `PINNED_SCORE_ACTION` and `PINNED_EXPLAIN_TIERS` fingerprints byte-for-byte.

## Run locally

```sh
pnpm --filter @johndfowler/burgee-example-xmcp build
pnpm --filter @johndfowler/burgee-example-xmcp test
```
