# Documentation

burgee is a host-agnostic blast-radius gate for coding agents: an ACP proxy for fx (the most-tested host), `burgee hook` for Claude Code and Codex, and a `burgee acs` Guardian for ACS hosts (experimental). Model-agnostic by design: it judges the command, not the model.

Start with the [main README](https://github.com/johndfowler/burgee/blob/main/README.md): what burgee is, the proof, the limits, and how to use it with each host.

## Guides

- [Design](design.md): the six choices that shape burgee (fixed rules over model judgment, tighten only, a gate and not a sandbox, labels-only records, drift from a declared plan instead of guessed intent, a self-check that fails closed), why, and how burgee compares with sandboxes, policy engines, model reviewers, and fx's own permissions.
- [Threat model](threat-model.md): what burgee protects, the attacker it assumes, what is in and out of scope, the known open gaps, and the MITRE ATT&CK mapping.
- [Standards and frameworks](standards.md): how burgee's controls map to OWASP ACS, the OWASP Top 10 for LLM and Agentic Applications, the Five Eyes agentic AI guidance, CAISI's containment guidelines, NCSC-UK and ASD agentic guidance, NIST AI RMF and SP 800-53, MITRE ATT&CK and ATLAS, the CSA AI Controls Matrix, NSPM-19, and the White House SI Force memo on enforcing existing law. A conformance mapping (self-assessed): no body named there has endorsed or reviewed burgee.
- [burgee as a pre-action hook](harness-hooks.md): `burgee hook claude` for Claude Code's `PreToolUse` hook and `burgee hook codex` for Codex CLI's `PreToolUse` and `PermissionRequest` hooks: the tier-to-answer tables, the settings snippets, fail-closed behavior and its limits, what hook mode guards on its own, and what stays with the ACP gate.
- [Team setup in one command](team-setup.md): `burgee hook claude --install --preset team` writes Claude Code's own guardrails (bypass and auto mode off, network tools and credential reads denied, managed hooks only, sandbox on) with burgee as the hook, tightening only, and `burgee hook codex --install --preset team` the same for Codex's `requirements.toml`; what each line does, what Codex has no setting for, and what it does not do.
- [Pennants](pennants.md): signed update packs that only tighten burgee's built-in rules: turning them on in `burgee.json`, every check a pack must pass (signature, tighten-only, its own drill steps), the format, the ledger record, how the dedicated signing key is made and pinned, and what is not built yet.
- [Run burgee as a separate user](separate-user.md): so the agent's user cannot write burgee's files; the self-check's limits; keeping the ledger's head hash off the machine.
- [Post-quantum readiness](post-quantum.md): what a future quantum computer would change for burgee (the ledger's signatures, now hybrid Ed25519 and ML-DSA-65), what is fine (SHA-256), what is upstream (release signing, npm, TLS), and a dated check of the hosts' TLS key exchange.
- [burgee as an ACS Guardian (experimental)](acs.md): `burgee acs` for agent hosts with an OWASP Agent Control Standard adapter (Claude Code, Codex): the decision mapping, coverage per host, the wire by spec section, and the open questions. Not a conformance claim.
- [PAARA connector audit of the scorer server (2026-12-16)](audits/paara-connector-audit-2026-12-16.md): the public scorer server scored with the PAARA connector audit kit: Moderate, driven only by its open, no-sign-in endpoint; the method note on that, the five fixes it led to, and the limits. A self-assessment.
- [Check a download](VERIFY.md): checksums and keyless build provenance for release files, and what they do and do not prove.
- [Releasing](RELEASING.md): the install channels a version tag feeds (GitHub Release, container image on GHCR, npm, Homebrew) and the one-time setup each needs.
- [Quickstart from npm](quickstart.md): install with npm, run the drill, and score three commands the way a hook does, offline, in five minutes.
- [Local development](local-development.md): build, run, and test each package and example on your own machine.
- [COVERAGE.md](https://github.com/johndfowler/burgee/blob/main/COVERAGE.md): every Vercel product burgee touches, its role (`core`, `example`, `platform default`, `not used`, `removed`, or `skipped`), and the files that implement it.
- [DEPENDENCIES.md](https://github.com/johndfowler/burgee/blob/main/DEPENDENCIES.md): every dependency of every package, with version, license, and why it is here.
- [ROADMAP.md](ROADMAP.md): what is built and what is planned, framed as red team, blue team, and core rules.
- [CHANGELOG.md](https://github.com/johndfowler/burgee/blob/main/CHANGELOG.md): what changed in each release.
- [CONTRIBUTING.md](https://github.com/johndfowler/burgee/blob/main/CONTRIBUTING.md): how to report a bug or ask for a feature, how to propose a change (pull requests, the test policy, what a change must meet), and how a release is made.
- [SECURITY.md](https://github.com/johndfowler/burgee/blob/main/SECURITY.md): how to report a way past the gate, privately, and when to expect an answer.

## Architecture Decision Records (ADRs)

Each record explains one design boundary and why it was chosen. File paths in the older records were updated for the 0.3.0 monorepo layout; the decisions themselves are unchanged.

| ADR | Decision |
| --- | --- |
| [0001](adr/0001-gate-on-the-acp-permission-seam.md) | Gate on the Agent Client Protocol (ACP) permission request. |
| [0002](adr/0002-deterministic-scoring-no-model.md) | Score by rule, never with a model. |
| [0003](adr/0003-session-budget.md) | A session budget, like a spending limit. |
| [0004](adr/0004-telemetry-records-labels-not-content.md) | Telemetry records labels, never content. |
| [0005](adr/0005-one-shared-core-and-remote-scoring.md) | One shared core; remote scoring is optional and can only raise a tier. |
| [0006](adr/0006-read-the-shell-and-remember-the-session.md) | Read the shell like a shell, and remember the session. |
| [0007](adr/0007-vercel-platform-showcase.md) | Extend burgee across the Vercel platform without weakening the deterministic gate (with a later update on what was cut). |
| [0008](adr/0008-policy-dial-presets-and-scopes.md) | A policy dial: presets, and declared scopes that can move tier 2 to tier 1 but never move tier 3. |
| [0009](adr/0009-attack-ids-session-taint-and-drill.md) | MITRE ATT&CK technique IDs, session taint, and the attack-chain drill. |
| [0010](adr/0010-browser-agents-and-local-trust-store.md) | Scoring agent-browser and portless commands inside the existing mapping, taint, and drill. |
| [0011](adr/0011-computer-use-and-fake-apis.md) | Scoring agent-desktop (computer use) commands, and running an agent session against fake APIs from emulate. |
| [0012](adr/0012-honest-suite-fixes.md) | Fixing what the held-out check and live suite found, by class: failed unasked attempts, credential stores, environment dumps, and read-only tools. |
| [0013](adr/0013-windows-and-iis-rules.md) | Windows command shell, PowerShell, and IIS rules for a NemesIIS (CVE-2026-142748) regression check, tighten-only. |
| [0014](adr/0014-read-only-iis-checks.md) | Read-only appcmd listing, appcmd add backup, and a file version read run unasked: a deliberate loosening with pinned look-alikes. |
| [0015](adr/0015-declared-plan-and-drift.md) | A declared plan (just-in-time, task-scoped permission): check drift from it by set membership, never guess intent; tier 3 never moves. |
| [0016](adr/0016-self-check-and-release-provenance.md) | A self-check that pins burgee's own files and fails closed on a change (tamper-resistant only as a separate user), and keyless release provenance with no stored secrets. |
| [0017](adr/0017-hybrid-post-quantum-ledger-signatures.md) | Hybrid post-quantum signatures (Ed25519 and ML-DSA-65, FIPS 204) on the decision ledger; both must verify; old Ed25519-only ledgers still verify. |
| [0018](adr/0018-signed-intent-tokens-and-hand-back.md) | Signed intent tokens (draft-chen-oauth-agent-intent-token-05) verified offline, bound to the ledger key and one session, narrow only; and hand back on drift (`return_to_user`), with repeated drift stopping the session. Amended 2026-12-12: a local record of used tokens, so a token works for one run. |
| [0019](adr/0019-agent-settings-that-run-commands.md) | AI agent settings that run a command on their own (AI Hulud) are `persistence`, other agent settings and rule writes ask (`runs_later`); the ARTEX token steps (Azure Arc identity endpoint, PrintSpoofer, GodPotato) are refused. Tighten-only. |
| [0020](adr/0020-outcome-check-reads-agent-text-in-memory.md) | The outcome check: a signed per-turn count of the steps that ended (failed and not retried successfully among them); with `outcomes.claimCheck: "phrases"`, the agent's final message is read in memory against a fixed phrase list and only a code is kept. Widens ADR 0004 to reading agent text, never storing it. No decision changes. |
| [0021](adr/0021-opt-in-display-line-for-remote-reviewers.md) | An opt-in display line for remote reviewers: with `approvals.display` and `BURGEE_APPROVAL_DISPLAY=1` (both off by default), the reviewer reads the editor prompt's `Runs`, `Target` and `Rule` parts for the tool call the gate decided on, bound to the ledger record by a tag of the keyed `paramsHash`; secret-shaped text is withheld; the ledger keeps a keyed hash, never the text. An exception to ADR 0004 for this one field. No decision changes. |
| [0022](adr/0022-ledger-rotation-export-and-clock.md) | Ledger rotation at start (`ledger.rotateEvery`, off by default) with a signed link from each file to the one before, `burgee ledger export` and `burgee ledger verify` for someone outside the machine, and a note when timestamps go backward |
| [0023](adr/0023-a-ledger-for-the-hooks.md) | A signed ledger for the Claude Code and Codex hooks, in a file beside the gate's with the same keys: one record per call, a lock so parallel calls keep one chain, and never a reason to change the answer |

Search these docs: [GitHub code search in docs/](https://github.com/search?q=repo%3Ajohndfowler%2Fburgee+path%3Adocs&type=code).
