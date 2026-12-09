# ADR 0007: Extending burgee Across the Vercel Platform Without Weakening the Deterministic Gate

- **Date:** 2026-12-09
- **Status:** Accepted

## Context

`burgee` started as a small standalone proxy on Agent Client Protocol (ACP) `session/request_permission`, backed by a deterministic blast-radius scorer (`@johndfowler/burgee-core`) and an `eve` Model Context Protocol (MCP) remote scorer (`mcp.johndfowler.com`). The main open limit documented in `0.2.0` was that `burgee` is a policy gate, not a sandbox, and human tier-2 approvals stopped if the editor disconnected.

When extending `burgee` across Vercel's Agent Stack, Core Platform, Security, Tools, Frameworks, and SDKs, we needed a boundary that prevents platform features or AI models from softening any safety decision.

## Decision

Keep [`@johndfowler/burgee-core`](../../packages/core/src/index.ts) zero-dependency and purely synchronous, and organize the rest of the repository around it as a Turborepo monorepo (`packages/*` and `examples/*`):

1. **Deterministic scoring stays model-free.** Neither Vercel AI SDK, Vercel AI Gateway, nor remote scoring may ever lower a tier (`Math.max(localTier, remoteTier)`). Post-hoc explanations (`/api/explain`) validate fixed decision codes and signal arrays with `z.strictObject` before calling AI Gateway, rejecting raw commands or paths.
2. **Isolation via Vercel Sandbox.** Live `fx` demo runs execute inside `@vercel/sandbox` micro-VMs with SHA-256 binary verification and Layer 7 (L7) network policy header injection so real AI Gateway credentials never enter guest VM memory.
3. **Durable human approvals and policy controls.** Long-lived tier-2 questions use Vercel Workflow SDK hooks (`workflow`), Chat SDK (`chat`), and scoped Vercel Connect / Hash-based Message Authentication Code (HMAC) credentials, while Flags SDK (`flags`) adjusts non-weakening controls without redeploying and fails closed on timeout or malformed input.
4. **Honest separation of core vs. example integrations.** Framework showcases (`Nuxt`, `SvelteKit`, `Nitro`, `TanStack Start`, `FastAPI`, `xmcp`) live strictly under [`examples/`](../../examples/) and are labeled as examples in code and [`COVERAGE.md`](../../COVERAGE.md). Enterprise-only or separate-credit features (`Passport`, `Vercel Agent`, `v0`) are skipped explicitly rather than faked or billed outside Token Pass.

## Consequences

- `burgee-core` remains installable offline with zero runtime dependencies.
- Local and Continuous Integration (CI) checks verify every invariant offline (`pnpm build`, `pnpm typecheck`, `pnpm test`), while Vercel Preview deployments exercise Sandbox, Workflows, Queues, Flags, BotID, WAF, and Observability end-to-end.
