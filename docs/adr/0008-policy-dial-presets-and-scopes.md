# ADR 0008: Tune with a dial, never with a guess

- Status: accepted
- Date: 2026-12-09
- Author: John D. Fowler

## In plain words

burgee is strict by design, so some ordinary steps ask a person. When that is too often for a team, they turn a dial (a preset) and say where a mistake is cheap (scopes). burgee never starts guessing how likely a bad day is.

## Context

An outside review said that scoring the worst case with no sense of likelihood sends too many borderline steps to a person, and that people then approve without reading (approval fatigue). The answer could have been a probability or a model that waves routine steps through. That would break ADR 0002: the same step must always get the same answer, and a model may raise a tier but never lower one.

burgee is not meant to be switched on and forgotten. It is for teams that want a person in the loop, including teams learning how to run agents safely.

## Decision

Two settings in `burgee.json`:

- `preset`: `strict`, `standard` (default), or `relaxed`. `standard` is exactly the behavior before this change. `strict` ignores `routineCommands` and `scopes` and always turns "allow for this session" into "allow once". `relaxed` is `standard` plus force pushes and remote branch deletes on declared throwaway branches.
- `scopes`: scratch paths (globs relative to the repo), throwaway branches (globs), and local hosts (exact names).

Under `standard` and `relaxed`, a tier 2 step whose every target is inside a declared scope runs as tier 1. The code is `packages/proxy/src/scopes.ts`; it runs after scoring, so the shared core and the remote scorer are unchanged.

## Consequences

- Tier 3 never moves. Tier 1 never moves. Only tier 2 can drop, and only to tier 1.
- Matching is fail-closed: a target burgee cannot name keeps tier 2. Paths are normalized, and symbolic links are followed, so `./tmp/../src` and a link out of `tmp/` are out of scope.
- The answer depends only on the step, the settings, and the file system's links. No model, no probability, no clock.
- Scopes are a statement by the team about where mistakes are cheap. A wrong scope is a wrong statement, so the schema refuses the broad ones (`**`, absolute paths, `..`, `main`).
