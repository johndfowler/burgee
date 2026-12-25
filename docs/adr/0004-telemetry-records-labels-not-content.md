# ADR 0004: Telemetry records labels, never content

- Status: accepted
- Date: 2026-12-08
- Author: John D. Fowler

## In plain words

You should be able to see what burgee decided without burgee keeping a copy of your commands, paths, or secrets.

## Decision

- One OpenTelemetry span per decision, through `@opentelemetry/api` only. No SDK is registered unless you ask (`--trace-file`), so by default nothing is recorded.
- Attribute names follow the OpenTelemetry generative-AI and MCP conventions where they fit: `gen_ai.tool.name`, `gen_ai.tool.call.id`, `mcp.method.name` (remote call only), `error.type`. These are the names Vercel MCP Observability reads (vercel.com/docs/observability/mcp).
- Every value is from a closed set (tiers, decisions, reason codes, signal codes, tool kinds), a number, or an identifier that matches `^[A-Za-z0-9_.:-]{1,64}$`. Anything else is dropped or replaced with the kind.
- Never recorded: titles, commands, paths, URLs, arguments, output, prompts.
- Amended 2026-12-22 by [ADR 0021](0021-opt-in-display-line-for-remote-reviewers.md): with `approvals.display: true` in the gate and `BURGEE_APPROVAL_DISPLAY=1` on the viewer (both off by default), a tier 2 approval carries one display line, the editor prompt's `Runs`, `Target` and `Rule` parts, to the remote reviewer. Secret-shaped text is withheld. The ledger and the durable approval run keep only keyed hashes and labels, never the text.
- Amended 2026-12-15 by [ADR 0020](0020-outcome-check-reads-agent-text-in-memory.md): with `outcomes.claimCheck: "phrases"`, the agent's final message of a turn is read in memory and only a code is kept. The agent's text is never recorded.

## Consequences

- A test replays a recorded fx session and checks that none of its commands or paths appear in any span.
- Less detail for debugging. The stderr line and the agent's own logs carry the rest, on your machine.
