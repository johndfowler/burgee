# Changelog

All notable changes to burgee. Dates are UTC.

## Unreleased

### Added

- Live demo results in the README: three recorded fx sessions on Vercel Token Pass featured models (`demo/live/`, `demo/burgee-live-glm-5.3.cast`, `demo/burgee-live-glm-5.3.png`).
- Prior art: Authrizd on binding approval to the exact effect.

### Fixed

- `scripts/live-demo.mjs` wrote the spans file inside the throwaway folder instead of `demo/live/`.

## 0.1.0 (2026-12-08)

First release.

### Added

- A gate for the Agent Client Protocol (ACP): sits between an editor and an agent, passes every message through, and answers `session/request_permission` by rule. Built and tested against fx 0.0.19 (`fx acp --ask`); works with any ACP agent.
- Deterministic scoring with John D. Fowler's blast-radius model: tier 1 runs, tier 2 asks a person, tier 3 never runs. No model is used.
- A mapping from what a permission request carries (tool kind, raw input, locations, title) to the model's answers, with 22 named signals. Shell commands are split and the worst piece wins.
- A session budget, like a spending limit: tier 1 and tier 2 actions cost points; running out refuses everything after.
- "Allow for this session" from a person becomes "allow once" by default, so later actions still pass the gate.
- One OpenTelemetry span per decision, with fixed labels and numbers only (never commands, paths, or arguments). Optional local JSON Lines output with `--trace-file`.
- Optional remote scoring through the AI SDK MCP client against `score_action` on mcp.johndfowler.com. The remote answer can only raise a tier. The tool's definition is pinned with the AI SDK's `fingerprintTools` and `detectToolDrift`.
- `src/core/` as one shared module (`@johndfowler/burgee/core`), also used by the MCP server.
- Strict settings file (`burgee.json`), checked with Zod. Unknown keys and missing files fail closed.
- Tests: a real fx 0.0.19 session recorded against a local fake model server, replayed through the gate; a hand-written title-only agent session; scoring, mapping, budget, remote, and settings tests.
- A 60-second recorded demo (`demo/burgee-demo.cast`, `npm run demo`) and a ready-to-run live demo script for Vercel Token Pass featured models.
