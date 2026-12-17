# burgee as an ACS Guardian (experimental)

`burgee acs` runs burgee as a Guardian for the [OWASP Agent Control Standard](https://owaspacs.org/docs) (ACS), specification v0.1.0 as shipped in ACS release 0.1.6. An agent host with an ACS adapter asks burgee before each step, over JSON-RPC 2.0 on HTTP, and burgee answers with the same scoring core it uses for fx: allow, ask, or deny.

`burgee acs` is an experimental command: its options and answers may change between releases. It is **not an ACS conformance claim**. ACS conformance is self-declared: in v0.1.0 there is no registry of conformant implementations, no official conformance suite, and nobody who checks a claim. burgee's ServerHello accepts no conformance profile (`profiles_accepted: []`). The ACS claim template is licensed CC BY-SA 4.0, so a self-assessed conformance claim is kept outside this MIT repository.

## Why

burgee's ACP gate sits on fx's Agent Client Protocol permission seam, and `burgee hook` covers Claude Code and Codex through their own pre-action hooks ([harness-hooks.md](harness-hooks.md)). ACS is a third way in. The ACS reference adapters already connect Claude Code, Codex, Cursor, and NVIDIA NAT to any ACS Guardian without changing the agent. A burgee Guardian puts the same tiers, budget, taint, tripwires, and outcome check in front of those hosts, and the hosts' own hooks reach steps the ACP seam does not (Claude Code's `PreToolUse` fires for file reads too).

## Quick start

```sh
# A shared secret: at least 32 bytes from a random source, readable only by you.
head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > ~/.config/acs/secret && chmod 600 ~/.config/acs/secret

# The Guardian, on loopback (the default and the only address it takes without --allow-remote-bind).
burgee acs --secret-file ~/.config/acs/secret --key-id 2026-12 --port 8787 --audit-file acs-audit.jsonl
```

Then point the adapter at it, with the same secret file and label. For the reference Claude Code adapter:

```sh
export ACS_GUARDIAN_URL=http://127.0.0.1:8787/
export ACS_HMAC_SECRET_FILE=~/.config/acs/secret
export ACS_HMAC_KEY_ID=2026-12
acs-claude-code-wire   # from the ACS adapters package; writes the hooks into Claude Code's settings
```

The Codex adapter (`acs-codex-hook`) reads the same three variables. Settings come from `burgee.json` as for the fx gate (`--config`, or `./burgee.json` when it exists): preset, scopes, routine commands, `budget`, `tripwire`, `whenNoPerson`. When `burgee.json` lists `frameworks`, the Guardian checks the [framework manifest](https://github.com/johndfowler/burgee/blob/main/README.md#framework-manifest-know-before-your-code-ships) before it listens, as the fx gate does before it starts the agent, and refuses to start (exit 2) when the check fails.

| Option | What it does |
| --- | --- |
| `--secret-file <file>` | The shared secret (or `ACS_HMAC_SECRET_FILE`). At least 32 bytes after trailing whitespace; refused when group or others can read or write it. |
| `--key-id <label>` | The label that names the secret (or `ACS_HMAC_KEY_ID`). A request under any other label is refused unsigned, and no other secret is tried (§10). |
| `--config <file>` | Settings file. |
| `--host`, `--port` | Default `127.0.0.1:8787`. A non-loopback address is refused unless `--allow-remote-bind`. HMAC authenticates requests; it does not encrypt them. |
| `--no-ask` | No host can answer an ask: tier 2 is refused with `approver_unavailable`. |
| `--audit-file <file>` | One JSON line per audit event (mode 0600): decisions, refusals, substitutions, taint changes, the retry tripwire, turn outcomes, session open, end, and expiry. Labels, codes, counts, and the IDs the host sent; never a command, a path, tool output, or a message. |
| `--quiet` | No decision lines on stderr. |

## How burgee decisions become ACS dispositions

| burgee | ACS disposition | `reason_codes` |
| --- | --- | --- |
| Tier 1 | `allow` | `tier_1` |
| Tier 2 | `ask`, with `ask_details` for the host's own permission prompt (approver `human`, `timeout_disposition: deny`) | `tier_2` |
| Tier 3 | `deny` | `tier_3` |
| Budget exhausted | `deny` | `budget_exhausted` |
| Budget hand-back (`budget.handBackAt`, default 80% of the cap) | `ask`, with the spend summary in `reasoning` | `budget_hand_back` |
| Retry tripwire (`tripwire.retriesAfterRefusal`, #168) | `deny`, and the session stops: every later step that can be refused is refused | `retry_tripwire` |
| Delete tripwire | `deny` | `delete_tripwire` |
| Tier 2 for a host that cannot hold a step for a person (§9.2) | `deny` | `no_person`, `approver_unavailable` |
| A step burgee could not read | `deny` | `malformed_request` |
| A step burgee failed to decide | `deny` (fail closed; the session is treated as tainted) | `internal_error` |
| Any `modify` (burgee never rewrites a step) | `deny` (§6.5) | `modify_unsupported` |
| Agent's `chain_hash` differs from the Guardian's | `deny` (§8.6) | `chain_mismatch` |

`policy_data.burgee` carries the tier, the signals, the deciding rule, the ATT&CK IDs, and the points spent (labels and numbers only), and `policy_references` names the deciding rule (`signal.remote_code`, `policy.budget_exhausted`). `metadata.evaluator` is `deterministic`.

`steps/toolCallResult` feeds the post-hoc audit and is always allowed: its output is scanned as at the fx gate (a secret or instructions aimed at the agent taint the session, so a later network step is tier 3), the step is counted for the turn's outcome check, and an ask is settled. A result with `exit_status: "blocked"` gives the call's points back and, after an ask, counts as a person's no for the retry tripwire; any other status after an ask counts as a yes (which clears that rule's retry count and finishes a budget hand-back). `steps/turnEnd` carries the outcome check: a failed step left unresolved and a final message that claims success give `reason_codes: ["outcome_mismatch"]` on an `allow`, as a label.

`steps/subagentStart` is scored like an unknown tool (tier 2, ask). `steps/sessionStart`, `turnStart`, `userMessage`, `agentResponse`, and `agentTrigger` are allowed, or denied once the session is stopped. `turnEnd`, `sessionEnd`, and `subagentStop` are audit-only and always allowed. `sessionEnd` seals the session: later requests for it are refused (`-32000`, `data.reason: "session_ended"`).

## Coverage per host

What was tested: traffic recorded on loopback between the ACS reference adapters 0.1.6 (`acs-claude-code-hook`, `acs-codex-hook`) and `burgee acs`, fed masked hook events, replayed offline in `packages/proxy/test/acs.test.ts`. No live agent and no model was involved. Cursor, NVIDIA NAT, and the OpenAI Responses gateway were not tested.

| | Claude Code adapter | Codex adapter |
| --- | --- | --- |
| Steps it sends | handshake, `sessionStart`, `turnStart` + `userMessage` (prompt), `toolCallRequest` (`PreToolUse`), `subagentStart` (the `Agent` tool), `toolCallResult` (`PostToolUse`, `PostToolUseFailure`), `agentResponse` + `turnEnd` (`Stop`), `sessionEnd` | handshake, `toolCallRequest` (`PreToolUse`) only |
| Tier 2 | `ask`: Claude Code shows its own permission prompt | `deny` (`approver_unavailable`): the Codex adapter cannot hold a call for a person, so the Guardian substitutes, matched on the adapter's `metadata.platform: "codex"` |
| Output scan (taint from tool output) | yes | no: no results are sent |
| Outcome check | yes | no: no turn or result steps |
| A stopped session | refuses tool calls and new prompts (`turnStart`, `userMessage`) | refuses tool calls |
| Budget | points spent on allow or ask; given back on `blocked` | points spent on allow; never given back |

Gaps the hosts leave, from the adapters' own documentation and observed traffic:

- **A person's no is not reported by Claude Code.** When someone declines at Claude Code's native prompt, no `PostToolUse` fires, so the Guardian never hears of it: the call's points stay spent, and the retry tripwire does not count that no. Tier 3 refusals, the delete tripwire, and `no_person` are counted, since burgee decides them.
- **Claude Code `SubagentStop`, `PreCompact`, skill lifecycle, and `Notification`** are not forwarded by the adapter. MCP surfaces other than tool calls (resources, prompts, notifications) are not sent; MCP tool calls arrive as ordinary `toolCallRequest`s.
- **Codex sends tool calls only.** No result, turn, or session step, and its `spawn_agent` arrives as a tool call.
- **The workspace is the first `metadata.cwd` a session sends** (both adapters send it on steps). A later one does not move it. Paths outside it score as outside the workspace, as at the fx gate.

## What the fx gate does that ACS mode does not (yet)

The declared plan and signed intent tokens, the signed decision ledger (the audit file is unsigned JSON Lines), `budget.stateFile` (budgets live in memory, per ACS session, and a restart resets them), the self-check of burgee's own files, the remote scorer, MCP server pinning (no ACP server list is seen), the approvals webhook (the host's own prompt answers asks), OpenTelemetry spans, the event sink, and the rotate list.

## The wire, by spec section

- **§4 handshake.** `handshake/hello` is required before any step for a session. ServerHello: `negotiated_version` `0.1.0`, `methods_evaluated` (the offered methods this Guardian evaluates: the session, turn, message, tool, subagent steps and `system/ping`; nothing in `agbom/*`, `protocols/*`, memory, knowledge, compaction, or skill hooks), `selected_transport` `http`, `signature_algorithms_supported` `["HMAC-SHA256"]`, `timeout_config.default_ms` 5000, `skew_window_ms` 300000, `on_decision_failure` `deny`, `approver_types_supported` `["human"]`, `policy_requires_provenance` false, `profiles_accepted` `[]`. A second handshake for an open session answers again and resets nothing.
- **§6.4 failure posture.** Declared `deny`, per the leads' decision D-036 (the v0.1.0 text still says `proceed`). A request the Guardian fails to decide gets a signed `-32603` error, which the declared posture turns into a block at the adapter.
- **§6.5, §9.2.** No MODIFY and no DEFER are sent; either would become `deny` (`modify_unsupported`, `defer_unsupported`), and an ask to a host that cannot answer one becomes `deny` (`approver_unavailable`), each recorded as an audit event.
- **§8 audit chain.** One ContextEntry per content-bearing step: `entry_id` and `step_id` = `request_id`, `step_type` = method, `request_hash` = SHA-256 of the JCS form of `params`, `timestamp` = the request's, `previous_hash`. `entry_hash` per §8.2. The head is published as `chain_hash` on every such response and covered by the response signature. `system/ping` and `handshake/hello` are not chained.
- **§10 signatures.** HMAC-SHA256 over the RFC 8785 (JCS) form of the envelope without its `signature`, under a per-session key: HKDF-SHA256, no salt, `info` = `metadata.session_id` exactly as sent, 32-byte output, from the secret `key_id` names. Every request but `system/ping` must be signed; every answer is signed with the key of the request it answers (the ServerHello in `result.signature`, an error in `error.signature`), except an unknown `key_id`, nothing readable, and ping. Only the canonical base64 spelling of a 32-byte value is accepted. Node.js built-ins only: `hkdfSync`, `createHmac`, `timingSafeEqual`.
- **§10.3 replay.** `timestamp` within 5 minutes either way (`-32006`, `data.skew_window_ms`), `request_id` once per session (`-32005`), `nonce` once in a sliding window of twice the skew window (`-32005`).
- **§13.** `system/ping` is always `allow`, needs no signature, and is never chained.
- **§17.** `-32700` parse error (HTTP 400), `-32600` invalid request (a batch, a malformed envelope, nesting past 64 levels, a body over 1 MiB with HTTP 413), `-32602` invalid ClientHello, `-32001` another major version (`data.supported_versions`), `-32003` a method not negotiated or no negotiated session (`data.method` or `data.reason`), `-32004`, `-32005`, `-32006`, `-32000` an ended session or a limit reached.

Limits: at most 1000 open sessions; a session idle for an hour is dropped (its next step gets `-32003`); a body is read for at most 30 seconds.

## Open questions

Things the specification does not settle, and what this command chose. Each is a question for the ACS project, not a claim about what it means.

1. **Default failure posture.** The v0.1.0 text says `on_decision_failure` defaults to `proceed`; D-036 decided `deny` but the text has not changed. burgee declares `deny`.
2. **A step before the handshake.** §4 requires the handshake first but names no error for a step without one. burgee answers `-32003 CAPABILITY_NOT_NEGOTIATED` with `data.reason: "no_negotiated_session"`. An ended session gets `-32000 SESSION_REFUSED`, `data.reason: "session_ended"`; a re-handshake of an ended session is refused the same way.
3. **`request_hash` input.** §8.1 says the JCS form of the request params; whether `params.signature` is included is not stated. burgee hashes `params` with it, as the reference example Guardian does.
4. **Where an error's signature goes.** §10 signs "the request or response envelope"; the reference client reads it from `result` or `error`. burgee puts it in `error.signature`.
5. **Is the ping answer signed?** D-039 says every response is signed; §13 exempts only the request. burgee sends ping answers unsigned, as the reference example Guardian does.
6. **Approver identity.** §9 says the Guardian must verify the approver's identity. Asks here are answered by the host's own permission prompt, which ACS does not report back; burgee infers a yes or a no from the later `toolCallResult` only, and cannot verify who answered.
7. **Which clients can answer an ask.** §9.2 leaves it to deployment-defined means. burgee uses the adapter's `metadata.platform` (`codex` cannot) and `--no-ask`.
8. **The chain cross-check.** §8.6 lets the agent send `session_state.chain_hash`, without saying whether it is the head before or after the step. burgee compares it with the head before the step and denies (`chain_mismatch`) on a difference.
9. **Large integers.** JCS has no form for an integer past 2^53 in an IEEE double; JavaScript's JSON parser rounds it, so such a request fails signature verification and is refused. The reference client replaces such values before signing.
10. **Renegotiation.** v0.1 defers it to v0.2; burgee answers a second handshake for an open session without resetting anything.
11. **Channel binding.** §10 allows a TLS exporter as key material but defines no exporter label; only a pre-shared secret is supported.
12. **Batching.** Permitted but optional; burgee refuses arrays with `-32600`, as §3 allows.

## Security notes

- The shared secret is the whole trust: anyone holding it can sign requests the Guardian accepts and can forge Guardian answers the adapter accepts (§8.6: under HMAC a decision is attributable to neither side). Keep it in a file only the agent host's user and burgee's user can read, and rotate it under a new label.
- Loopback only by default. With `--allow-remote-bind`, traffic is authenticated but not encrypted; put it behind TLS you control.
- The Guardian trusts what the signed adapter reports: the tool name and arguments, `metadata.cwd`, `metadata.platform`, and `exit_status`. A host whose own hooks skip a step leaves burgee blind to it.
- State is in memory. Restarting `burgee acs` forgets every session (budgets, taint, retry counts, chains); the adapters then get `-32003` and fail closed until a new session handshakes.

## Tests

`packages/proxy/test/acs.test.ts`, offline: RFC 8785 examples, the §10 HKDF example key, signing and verification both ways, the handshake, each refusal code, replay, freshness, stale and ended sessions, the chain recomputed per §8.2, each mapping in the table above, the substitutions, the declared failure posture, the HTTP layer, and a replay of the recorded Claude Code and Codex adapter traffic in `packages/proxy/test/fixtures/acs/traffic/`, every request, payload, and answer checked against the ACS schemas vendored in `packages/proxy/test/fixtures/acs/schema/` (pinned to tag v0.1.6, commit `8eae5e395a30fae5ea106406bab9d16c9306b276`, Apache-2.0; see `VENDORED.md`). The recorded answers are a regression check of this command's behavior, not a measure of how much it stops.
