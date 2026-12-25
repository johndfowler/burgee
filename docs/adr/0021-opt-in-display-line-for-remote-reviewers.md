# ADR 0021: An opt-in display line for remote reviewers

- Status: accepted
- Date: 2026-12-22
- Author: John D. Fowler

## In plain words

A person answering a tier 2 approval on a remote approval server (the viewer) saw labels only: the tool, its kind, the signals and the spend. Two different commands with the same labels looked the same. In an interop run, `mock-action(label=blue)` and `mock-action(label=green)` reached the reviewer as identical requests; only the approval id and the running spend differed. The person in the editor never had that problem: the editor prompt already shows what will run (`Runs:`, `Target:`, `Rule:`).

This change lets an operator turn on one line of that same text for the remote reviewer. It is off unless both sides turn it on.

## Context

[ADR 0004](0004-telemetry-records-labels-not-content.md) keeps commands, paths and other content out of everything burgee sends off the machine. The remote approval body is a closed set of labels for that reason. That is the right default for telemetry, but an approval is different: the person is asked to decide about an operation, and without seeing it they are deciding about labels.

## Decision

1. **Opt-in on both sides, off by default.** The gate sends a display line only with `approvals.display: true` in `burgee.json`. The viewer stores its text only with `BURGEE_APPROVAL_DISPLAY=1`. With the gate setting off, the request body is the closed set it was. With the viewer setting off, the viewer keeps only the two binding labels below and the record says the line was not stored. This is an exception to ADR 0004 for this one field, and only when an operator turns it on.
2. **The line is the editor prompt's own words, for the operation the gate will answer.** It is built from the exact `rawInput` the gate decided on, with the same code as the editor prompt (`approvalDisplayText` shares the `Runs`, `Target` and `Rule` parts with `approvalText`), and the same caps (command 400 characters, three targets). Never the agent's title, `_meta`, or any other field the agent chooses.
3. **Bound to the decision.** The line carries `paramsTag`, 32 hex characters of a domain-separated SHA-256 over the ledger's keyed `paramsHash`, and `hash`, the line's own keyed hash (the ledger's HMAC key, over a wrapper so it never equals a parameters hash). The approval run keeps both labels (never the text) and the status route returns `paramsTag` with the answer. The gate takes an answer only if it carries back the `paramsTag` it sent; a missing or different one is a reject. The ledger's decision record gains `displayHash` and `approval` (the approval id). One reviewer answer then maps to exactly one ledger decision record: same approval id, the record's `paramsHash` gives the approval's `paramsTag`, and the record's `displayHash` is the approval's `hash`.
4. **No secrets, bounded size.** The gate runs burgee's own secret-shape scan (`looksLikeSecret`, the same published shapes as the output scan) over the command, each target and the finished line. Any hit, or text too long to scan, replaces the whole line with `[withheld: secret-shaped text]`. The line is never longer than 1024 characters. The viewer checks the shape again (a fixed set of fields, the editor prompt's wording, no control or invisible characters, the size limit) and runs the same scan before it stores the text.
5. **Never lowers a tier; fails closed.** The line is built after the decision and cannot change it, its tier, or the answer sent to the agent. If it cannot be built, the gate sends `status: "unavailable"` with no text, the approval goes ahead, and the reviewer reads "not shown (burgee could not build the display line for this request)". The ledger then has no `displayHash`.
6. **The ledger never holds the text.** Only the keyed hash. Keyed, so a ledger shared as evidence does not let anyone confirm a guessed command against it.

## Consequences

- With both settings on, the approval server stores and the reviewer sees what will run: a command up to 400 characters, up to three resolved paths (which include the agent's working directory), and the rule ID. Anyone who can read the viewer's memory, or holds the reviewer token, can read those lines. The durable Workflow run holds only the labels.
- The viewer cannot check that the line matches what the gate computed: it never sees the `rawInput` and has no key. What it enforces is the shape. A holder of the agent credential (the gate's side) can send any line of that shape; this does not protect against a gate host that is itself compromised. It does stop the agent under the gate from putting its own words in front of the reviewer, because the gate builds the line from the command and paths only.
- A gate with `approvals.display` on and a viewer from before this change: the viewer's strict schema refuses the unknown field, so every approval is a reject (fail closed). Update the viewer first.
- What the line shows is the agent's request as the gate saw it. In ACP mode the agent runs the tool; after an allow, an agent that runs other inputs is caught after the fact by `params_changed_after_decision` (#238), not by this line.
