# ADR 0015: Check drift from a declared plan, never guess intent

- Status: accepted
- Date: 2026-12-11
- Author: John D. Fowler

## In plain words

Before a task starts, someone writes down what the agent is allowed to do for it: "list and delete things under `build/`, for the next 30 minutes". burgee checks every call against that short list. A call on the list can run with less asking, the same way a declared scope does. A call off the list asks a person and is marked `outside_plan`. When the time is up, nothing is on the list any more (`plan_expired`). At the end of the session burgee prints how the actual calls compared with the plan.

This is just-in-time, task-scoped permission: the permission exists for one task, for a short time, and only for the actions written down. burgee does not read the request, does not know what the person meant, and does not guess. It checks set membership.

## Context

burgee scores how much damage one action could do. It does not know whether the action belongs to the task. An agent asked to clean up `build/` that reads `README.md` does something harmless (tier 1) and off task. Nothing in burgee could see that, so an audit of a session could say what was risky but not what drifted.

Asking a model whether a call "serves the request" would break [ADR 0002](0002-deterministic-scoring-no-model.md): the same step must always get the same answer, and a model reads the same untrusted text as the agent. The deterministic version of the question is narrower: is this call inside a list someone approved before the task started?

Kindred work, named so readers can compare (none of it is implemented or depended on here):

- **draft-chen-oauth-agent-intent-token-05**, "The Intent Token - A Credential for Delegated User Intent" ([IETF datatracker](https://datatracker.ietf.org/doc/html/draft-chen-oauth-agent-intent-token-05), posted 11 December 2026). An individual Internet-Draft with no formal standing: a work in progress, not a standard. Its text defines an Intent Token as a signed JWT with `typ` `intent+jwt` (asymmetric `alg` only; `none` and symmetric algorithms are rejected), whose `exp` "MUST be bounded to the expected duration of the task", and whose `authorization_details` array (Rich Authorization Requests, RFC 9396) is the "Upper-Bound Envelope" permitted for the intent. An entry may carry `return_to_user_actions`: operations inside the envelope that require step-up confirmation by the user at the moment of execution. It is consumed by an authorization server or policy decision point, never by a resource server.
- **Microsoft agent-governance-toolkit**: intent-based authorization that declares intent, checks calls against it, verifies, and reports drift.
- **IndyKite Intent Agent** and **AuthZEN**: authorization decisions about what an agent intends to do.
- **AARM**: a requirement that a call serves the stated request.
- **Just-in-time access** in identity and access management: permission granted for one task, for a short time, then gone.

## Decision

A `plan` block in `burgee.json` (inline `actions`, or an `envelope` file next to it), folded into the existing dial. No new command.

Each action lists `kinds` (tool kinds) or `commands` (prefixes matched word by word), plus the `paths`, `branches`, and `hosts` every target must be inside. A call is inside the plan when one action covers it and every target it touches. The rules, all set membership, pure, in the core ([`packages/core/src/plan.ts`](https://github.com/johndfowler/burgee/blob/main/packages/core/src/plan.ts)):

- **Inside the plan:** a tier 2 step whose every signal a scope could cover may drop to tier 1. This is the same rule as declared scopes, and `strict` and a session tainted by injected instructions ignore it.
- **Outside the plan:** never lowers a tier. A tier 1 step becomes tier 2 (`outside: "ask"`, the default) or is only marked (`outside: "note"`). The fixed code is `outside_plan`. A scope cannot carry a step that is outside the plan.
- **Expired:** after `expiresAt` (or the envelope's `expires_at`), every call is treated as outside the plan, with the fixed code `plan_expired`. The clock is passed into the core; the core never reads it.
- **Tier 3 never moves**, inside or outside the plan, under every preset.
- **Fail closed:** a call whose targets burgee cannot name is outside the plan, unless an action covers it by command prefix alone (no paths, branches, or hosts). A command line with `$(...)`, backticks, variables, wildcards, `~`, assignments, or here-documents is never covered by a prefix.

The plan's matching uses the proxy's existing target reader and symbolic-link-aware path checks (`targetsOf`, `pathInScope`), passed into the core as functions, so the core keeps zero dependencies and no `node:` imports.

Audit: each decision span carries `burgee.plan` (`in_plan`, `outside_plan`, `plan_expired`). When the gate closes, each session with a plan gets one `burgee plan_drift` span with counts only (planned actions, actions used, calls, in plan, outside plan, expired, and the tool kinds of calls outside the plan), and the command line tool prints one line, for example `burgee: plan drift: 1 of 2 planned actions used; 6 calls: 2 in plan, 4 outside_plan (execute 4), 0 plan_expired`. The drill scorecard prints the same line for a case that declares a plan.

## What is out of scope

- **Turning a request into a plan.** That is a translation step outside burgee. It may be a person, a script, or a model. burgee checks drift from the plan it is given; whether that plan matches what the person wanted is decided before burgee runs, by whoever wrote or approved it.
- **Signed plans.** This version reads a plain JSON envelope (`"typ": "burgee-plan+json"`) and checks its shape, not who wrote it. It refuses a file that claims to be an `intent+jwt`. Verifying a signed token belongs outside the core, with a maintained library such as `jose`, never hand-rolled. (Built later, in the proxy: [ADR 0018](0018-signed-intent-tokens-and-hand-back.md).)
- **Step-up inside the plan** (the draft's `return_to_user_actions`): not built here. Tier 2 steps that a scope could not cover still ask a person, plan or not. (Built later, with hand back on drift: [ADR 0018](0018-signed-intent-tokens-and-hand-back.md).)

## Consequences

- With no `plan`, nothing changes: same decisions, same spans, same demo output.
- With a plan, a session asks about more tier 1 steps (the ones off the plan). That is the point, and `outside: "note"` turns it into a record only.
- The envelope file is guarded like `burgee.json`: the command line tool adds it to burgee's protected paths, so changing it during a session is tier 3. burgee reads it once, at start.
- In continuous integration (`--no-person`, `whenNoPerson: "deny"`), a step outside the plan is refused.
