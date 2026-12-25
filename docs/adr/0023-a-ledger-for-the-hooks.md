# ADR 0023: A ledger for the hooks

- Status: accepted
- Date: 2026-12-25
- Author: John D. Fowler

## In plain words

The Claude Code and Codex hooks used the gate's rules but left no signed record. Now, when `burgee.json` sets a `ledger`, each hook call leaves one record in a ledger file kept for the hooks, in the same format the gate writes.

## Context

The gate is one process for a whole session. It opens its ledger once and holds its place in the chain in memory. A hook call is its own process: it reads one event, answers, and exits, and a harness can run several at once. Two processes appending to one ledger fork the chain.

## Decision

1. **On when `burgee.json` sets `ledger`.** The same setting as the gate. There is no hook flag. With no `ledger`, or `"ledger": false`, a hook writes nothing.
2. **A file of their own.** `decisions.jsonl` gives `decisions.hooks.jsonl`. The gate cannot share its file without a lock on every record and a re-read before each one, and both could be running in one project. The two files share the signing keys, so one pinned key covers both, and `paramsHash` values can be compared. Relative paths are from `burgee.json`'s folder, because a hook runs in whatever folder the session is in.
3. **One lock per file.** A call takes `<file>.lock`, opens the ledger, appends, and lets go. It waits up to 2 seconds for another call. A lock left by a killed hook is never broken automatically, the same rule as burgee's other small files; the message names the file to remove.
4. **The record never decides.** The answer is made first and does not change if the record cannot be written; burgee says so on stderr. This is the gate's rule too: the ledger is a record, not a control.
5. **The record says only what a hook knows.** `hook` names the host and event (`claude_pre_tool_use`, `codex_pre_tool_use`, `codex_permission_request`). `allow` means burgee had no objection and the host's own rules went on to decide. `forward` means a person was asked; the answer never comes back to a hook, so there is no `personAnswer` and no `approver`. There is no budget, so no `cost`, `spent`, or `cap`.
6. **No whole-file check per call.** The gate verifies its existing ledger at start. Doing that for every tool call would make each one slower as the file grows, so hooks skip it. `--verify-ledger` finds a break. `rotateEvery` keeps the file a call has to read small.

## Consequences

- A hook call that burgee cannot place leaves no record: input that is not JSON, an event with no readable name or tool name, or a `burgee.json` that cannot be read (it names the ledger). Those calls are refused, as before.
- A hook that never started, or was killed, leaves no record and does not know it. A gap in the file is not visible as one.
- Codex sends `PreToolUse` and then `PermissionRequest` for one call it asks about, so that call has two records.
- With a ledger, every hook call writes to disk and signs twice.
- Session taint, budgets, drift counts, and the self-check still stay with the gate.
