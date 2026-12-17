# PAARA connector audit of the scorer server (2026-12-16)

An audit of the public scorer server, `https://mcp.johndfowler.com/mcp`, with the [PAARA Connector Audit Kit](https://github.com/vkktask/paara-connector-audit-kit) by Vivek Kumar (MIT, version 1.2.3). PAARA (Privacy-Aware AI Risk Architecture) is described in Kumar's methodology paper, ["Privacy-Aware AI Risk Architecture"](https://doi.org/10.2139/ssrn.6784078) (SSRN, 2026); the kit is also archived at [10.5281/zenodo.24325766](https://doi.org/10.5281/zenodo.24325766).

**Read this first.** This is a self-assessment: the server's owner coded it, with one coder and no second reviewer, using an outside method. The kit's author did not review or endorse the result. PAARA scores what the documentation says, not how the server behaves; the live checks behind it were discovery calls only (`initialize`, `tools/list`, `resources/list`, `prompts/list`, the server card), with no tool calls and no load.

<!-- Write-up: add the blog post link here once it is published (planned: https://johndfowler.com/blog/paara-pilot/). -->

## Result

The kit codes seven factors Y (documented as present), N (documented as absent), or U (undocumented), and scores a band: U as N for the lower bound, U as Y for the upper.

| | F1 | F2 | F3 | F4 | F5 | F6 | F7 | Band | Kit decision |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Before the fixes (live, 2026-12-16 17:46 UTC) | N | N | Y | N | N | N | N | Moderate to Moderate | Approve with conditions |
| After the fixes (1.2.0, deployed 2026-12-16) | N | N | Y | N | N | N | N | Moderate to Moderate | Approve with conditions |

No factor is undocumented, so the band is a single point. The only Y is F3 (credential), because the server has no authentication. Scored with `uvx paara-connector-audit@1.2.3` (`score_connector`). The restricted band does not apply: F7 (action) is already N.

## Method note on F3

F3 is coded Y under the kit's rule, which counts "no authentication" as a credential risk. The server is anonymous on purpose and the coding was not argued down. What sits behind the open door: no credentials of its own, no user data, nothing stored, no outbound requests, and no write or action path. Leaving it open exposes a free public calculator to abuse, meaning cost and availability, not data or actions. That abuse is bounded by the rate limit in [SECURITY.md](https://github.com/johndfowler/burgee/blob/main/SECURITY.md#the-public-scorer-server-mcpjohndfowlercom) (60 requests per 60 seconds per IP address, at the edge and in the server). The kit has no field for this distinction, so it is recorded here rather than recoded. Requiring sign-in on every call would move F3 to N and the band to Low, and would end the no-sign-in use the server exists for.

## What changed because of the audit

The audit found five gaps, all fixed in [#177](https://github.com/johndfowler/burgee/pull/177) and listed under "Scorer server" in the 1.2.0 [changelog](https://github.com/johndfowler/burgee/blob/main/CHANGELOG.md):

- `tools/list` carries MCP tool annotations (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`), so F7 = N is machine-readable. The pinned `score_action` fingerprint did not change.
- Logging: one structured line per request with fixed labels only, and the retention, are documented; Vercel Tracing for production `/mcp` was confirmed on.
- The rate limit, already enforced at the edge, is documented and backed by the same limit in the server (HTTP 429, `Retry-After`, `RateLimit` headers).
- The server card lists every protocol version the server negotiates.
- `agent/agent.ts` names no model ID.

[SECURITY.md](https://github.com/johndfowler/burgee/blob/main/SECURITY.md#the-public-scorer-server-mcpjohndfowlercom) also gained the scorer server's security statement, in the order a connector review asks, including the retrieval boundary that supports F5 = N.

## The kit's scanner

The kit's heuristic scanner (`paara_scanner scan`) suggests codes from documentation for a person to check. On the server's text before the fixes it suggested Y U U U U N Y, Critical at both bounds: it read the sensitivity question's answer guide in the input schema as sensitive-data reach (F1), read a `headers.delete(...)` call as a state-changing action (F7), and did not pick up the "no sign-in" text (F3) or the tracing section (F4). On the new security statement, threat-model section, landing text, and tool list it suggests N N Y N N N N, Moderate, matching the coding above.

## Limits

- Self-assessment by the owner; single coder; no inter-rater check.
- Documentation, not behavior: a control that is documented but not enforced would not show here.
- A snapshot of 2026-12-16. A change to the scorer's tools, transport, logging, or access means scoring it again.
