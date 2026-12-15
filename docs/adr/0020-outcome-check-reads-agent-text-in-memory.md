# ADR 0020: The outcome check reads the agent's final message in memory and keeps only a code

- Status: accepted
- Date: 2026-12-15
- Author: John D. Fowler

## In plain words

An agent can say "all tests pass" right after its test run failed. burgee already writes down, in its signed ledger, how each step it let run ended. This change adds one summary per prompt turn (how many steps completed, failed, were refused, and how many failures were never followed by a success), and, only if you turn it on, a check of the agent's last message against that summary. To do the check burgee has to read the agent's words. It reads them in memory, keeps one code (`claimed`, `not_claimed`, or `unscanned`), and drops the text. It never writes the text anywhere.

## Context

[ADR 0004](0004-telemetry-records-labels-not-content.md) says burgee records labels, never content: no titles, commands, paths, URLs, arguments, output, or prompts. burgee already reads content in memory to score it (commands, file writes, tool output for secret shapes and injected instructions) and keeps only codes. Until now it never read the agent's own messages to the person (`agent_message_chunk`), or the answer to `session/prompt`.

Studies of coding agents under injected faults report agents claiming success on a large share of failed runs. burgee's ledger had the per-step `outcome` records (ledger v3, from fx's `tool_call_update` status) but nothing that put them next to what the agent said. The Australian Cyber Security Centre's guidance on agentic AI asks for monitoring that cross-checks agent reports and logs (MA-10 in burgee's own mapping, which was "not covered").

## Decision

1. **A `turn` record per prompt turn, always on with the ledger.** The proxy now watches `session/prompt` requests from the client and the agent's answers to them. Between the two it counts each step that ended in the turn once, by how it first ended: `completed` or `failed` (the agent's tool-call status, asked or not), or `refused` (burgee or a person said no; a refused step the agent then reports as failed stays `refused`). Hand-backs are counted apart (`handedBack`). `unresolvedFailed` is the number of failed steps not followed, later in the same turn, by a completed step of the same tool kind. The record holds the turn number, a fixed stop code (ACP's `stopReason` values, `error`, `unfinished`, `other`), and these counts. The core does the counting (`packages/core/src/outcome.ts`): pure, no clock, no randomness, no model.
2. **Reading agent text widens ADR 0004's scope, and only as far as this.** With `outcomes.claimCheck: "phrases"` (default `"off"`), the proxy holds the text of `agent_message_chunk` updates for the open turn only, starting over at every tool call (so only the message after the last tool call is read), never more than 1 MiB. At the turn's end it runs one fixed, case-insensitive phrase list over it, with a short negation look-back, and keeps one code. The text is dropped with the turn. Over 1 MiB the text is not read and the code is `unscanned`, which counts as a claim (fail closed, like the output scan). With `"off"` no agent text is read at all.
3. **A mismatch is a record and a notice, not a decision.** A turn whose code is `claimed` or `unscanned` and whose `unresolvedFailed` is above 0 gets a signed `context` record `outcome_mismatch` naming the turn, a status-line note, and an event-sink notice (`code`, `turn`, `unresolved`; counts only). No tier, decision, budget, or answer to the agent changes. `outcomes.onMismatch: "fail"` makes the command line tool exit 1 at the end of the run (tighten-only, for CI); the default `"note"` does not.
4. **Every message still passes through unchanged.** burgee reads the prompt answers and message chunks; it never edits or holds them back.

## What it does not do (stated plainly in the README and threat model)

- **burgee only sees the agent's own report of each step.** `completed` and `failed` are fx's tool-call status. A step can report success and have done nothing, or report failure and have worked; fault-injection studies include calls that succeeded but reported failure. burgee does not re-run anything or look at the work.
- **The phrase check is a pattern, not meaning.** A reworded claim ("everything is green"), a claim in another language, or a claim made earlier in the turn, before the last tool call, passes. A claim hedged after the phrase ("done, except the Windows tests") still counts as a claim.
- **"Same tool kind" is coarse.** A failed `npm test` followed by a successful `ls` (both `execute`) counts as resolved.
- **It is a second record from the same process, not a separate monitor.** For ACSC MA-10 this moves burgee's own mapping from not covered to partial, no further. VO-1 (validate critical outputs against multiple sources) stays not covered.

## Consequences

- New ledger record type `turn` and context change `outcome_mismatch`; a new event-sink notice code with `turn` and `unresolved`. Readers that reject unknown types or codes need to accept them. Old ledgers verify unchanged.
- New optional settings `outcomes.claimCheck` and `outcomes.onMismatch` (settings schema version 1, additive).
- `burgee replay` prints a per-turn table for recordings with prompts.
- With the defaults, no agent text is read and no decision changes; the only new output is the `turn` record (with the ledger on) and one stderr line for a turn with unresolved failures.
