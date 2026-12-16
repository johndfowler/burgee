# ADR 0003: A session budget, like a spending limit

- Status: accepted
- Date: 2026-12-08
- Author: John D. Fowler

## In plain words

Lots of medium-sized actions can add up to a big one. A budget puts a ceiling on the whole session, the way a card limit does.

## Context

Per-action scoring misses accumulation. Prior art makes the case: authority budgets (XioX 2026-09-07; Behzat AI 2026-09-20) and blast-radius budgets as cumulative per-session ceilings (agentsec-agentpolicy PRD 18, draft 2026-10-26).

## Decision

Each session has a point budget (default cap 100). Tier 1 costs 1, tier 2 costs 10 (settable; tier 2 must cost at least tier 1). Tier 3 is refused and costs nothing. Tier 2 points are held while a person decides and given back if they say no. When the next action wouldn't fit, burgee refuses it with `budget_exhausted`.

The budget logic is pure (`packages/core/src/budget.ts`); the proxy keeps the state per session ID, in memory.

## Consequences

- Simple to explain and to test.
- The budget resets when burgee restarts. A persistent budget would need storage and identity; out of scope for 0.1.0. (Since 2026-12-15, unreleased: `budget.stateFile` keeps it in a local file, opt-in, with reserve then settle and a lock file; the in-memory budget stays the default. See the README's "Budget state file" section.)
- Costs are by tier, not by kind of action. A future version could budget files, requests, and commands separately.
