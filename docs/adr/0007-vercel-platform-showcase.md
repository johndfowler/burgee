# ADR 0007: Extending burgee Across the Vercel Platform Without Weakening the Deterministic Gate

- **Date:** 2026-12-09
- **Status:** Accepted

## Context

`burgee` started as a small standalone proxy on Agent Client Protocol (ACP) `session/request_permission`, backed by a deterministic blast-radius scorer (`@johndfowler/burgee-core`) and an `eve` Model Context Protocol (MCP) remote scorer (`mcp.johndfowler.com`). The main open limit documented in `0.2.0` was that `burgee` is a policy gate, not a sandbox, and human tier-2 approvals stopped if the editor disconnected.

When extending `burgee` across Vercel's Agent Stack, Core Platform, Security, Tools, Frameworks, and SDKs, we needed a boundary that prevents platform features or AI models from softening any safety decision.

## Decision

Keep [`@johndfowler/burgee-core`](https://github.com/johndfowler/burgee/blob/main/packages/core/src/index.ts) zero-dependency and purely synchronous, and organize the rest of the repository around it as a Turborepo monorepo (`packages/*` and `examples/*`):

1. **Deterministic scoring stays model-free.** Neither Vercel AI SDK, Vercel AI Gateway, nor remote scoring may ever lower a tier (`Math.max(localTier, remoteTier)`). Post-hoc explanations (`/api/explain`) validate fixed decision codes and signal arrays with `z.strictObject` before calling AI Gateway, rejecting raw commands or paths.
2. **Isolation via Vercel Sandbox.** Live `fx` demo runs execute inside `@vercel/sandbox` micro-VMs with SHA-256 binary verification and Layer 7 (L7) network policy header injection so real AI Gateway credentials never enter guest VM memory.
3. **Durable human approvals and policy controls.** Long-lived tier-2 questions use Vercel Workflow SDK hooks (`workflow`), Chat SDK (`chat`), and scoped Vercel Connect / Hash-based Message Authentication Code (HMAC) credentials, while Flags SDK (`flags`) adjusts non-weakening controls without redeploying and fails closed on timeout or malformed input.
4. **Honest separation of core vs. example integrations.** Framework showcases (`Nuxt`, `SvelteKit`, `Nitro`, `TanStack Start`, `FastAPI`, `xmcp`) live strictly under [`examples/`](https://github.com/johndfowler/burgee/tree/main/examples) and are labeled as examples in code and [`COVERAGE.md`](https://github.com/johndfowler/burgee/blob/main/COVERAGE.md). Enterprise-only or separate-credit features (`Passport`, `Vercel Agent`, `v0`) are skipped explicitly rather than faked or billed outside Token Pass.

## Consequences

- `burgee-core` remains installable offline with zero runtime dependencies.
- Local and Continuous Integration (CI) checks verify every invariant offline (`pnpm build`, `pnpm typecheck`, `pnpm test`), while Vercel Preview deployments exercise Sandbox, Workflows, Queues, Flags, BotID, WAF, and Observability end-to-end.

## Update (2026-12-09, after 0.3.0)

A review of the Vercel stack found that parts of points 3 and 4 did not serve the gate. Each piece was checked against one question: can it help the gate safely and simply? If not, it was cut.

- **Kept and locked: Workflow approvals.** Creating and checking an approval needs `BURGEE_AGENT_TOKEN`; listing and answering needs a different `BURGEE_REVIEWER_TOKEN`. Both are server-side settings, and every route answers 503 until both are set. The agent side can never answer. The gate now polls the status URL, so a waiting approval no longer looks like a rejection.
- **Cut: Flags SDK.** One flag could loosen a rule ("allow always: honor"); the rest only tuned the demo. The demo policy is now fixed in code.
- **Cut: Queues SDK.** It stored each event two or three times in one instance's memory, and the send route was open. The gate posts each event once to a token-protected route instead.
- **Cut: Chat SDK.** The web adapter trusted a reviewer name from a header anyone could set. A Slack version with signature checks and an approver list may come back later.
- **Cut: Vercel Connect.** It never proved who the reviewer was.
- **Cut: the Nuxt, TanStack Start, and xmcp examples.** They duplicated the Nitro example, the other TypeScript examples, and `mcp.johndfowler.com`.
- **Fluid compute** is listed in [`COVERAGE.md`](https://github.com/johndfowler/burgee/blob/main/COVERAGE.md) as a platform default, not a feature burgee wires up. Its many-instance model is why in-memory state here (spend cap, event timeline, reviewer list) is best effort only.
