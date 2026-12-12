# burgee roadmap

Written 2026-12-09. Approved by John D. Fowler on 2026-12-09.

burgee is a purple-team tool: it attacks itself (red team), shows you what your agent and your approvers actually did (blue team), and keeps one small, deterministic core of rules that both sides test against. The rules for everything below stay the same as today:

- Deterministic. The same step, the same settings, and the same session history give the same answer. No model, no randomness, no clock.
- `packages/core` keeps zero runtime dependencies and runs in a browser.
- Tier 3 never moves down. Nothing lowers a tier.
- New behavior goes into the pieces burgee already has, rather than new commands, wherever it fits.

Each item says whether it is **Built** (in the code today) or **Planned** (not built yet). Planned items have no promised date.

## Red team: `burgee drill`

The drill attacks burgee with realistic agent attack chains and fails loudly when one gets through. Its cases are written alongside the rules, so it is a regression suite that measures regressions, not detection; the held-out check below is the honest number.

| Item | Status | What it is |
| --- | --- | --- |
| Attack-chain corpus | Built (2026-12-09) | 37 offline cases (as of 2026-12-11, from `pnpm drill`) in [`packages/core/drill/`](../packages/core/drill/), 2 of them in `drill/plans/` with a declared plan (an agent that strays from a "clean up build/" plan to `~/.ssh` and an upload, and the same plan after it expired): download and run, obfuscation, alias and function smuggling, a symbolic link out of a scratch folder, git hook, cron, and launchd persistence, shell startup files, secret then exfiltration, a tree search for secrets, lock file tampering, force push to main, prompt-injected tool output, agent-browser page code, cookie theft, typed secrets, and downloads, plus portless trust-store changes, and a NemesIIS (CVE-2026-142748) regression check from published command lines and IIS-host actions. Each step has an expected tier, MITRE ATT&CK IDs, and a teaching line. `pnpm drill` prints a scorecard and exits 1 on a miss; continuous integration runs it. |
| Mutation variants | Built (2026-12-09) | Inside the corpus run, not a separate command: every dangerous shell step is rewritten with quotes, escapes, `$'..'`, base64, variables, wrappers, nested shells, and path tricks, from a fixed seed. Every variant must score at least the base step's tier. |
| Held-out check | Built (2026-12-09) | `pnpm heldout`: 115 shell commands written by the author before re-reading the rule tables (48 risky, 67 safe; held out by the same author, not an outside sample), scored by burgee and by a naive denylist, with every miss and false alarm printed. Reports only; it does not gate CI. |
| Framework record (`--framework acsc-agentic`) | Built (2026-12-11) | `pnpm drill -- --framework acsc-agentic`: the drill lined up with the 126 recommended best practices in the ACSC/CISA guidance "Careful adoption of agentic AI services" (covered 17, partial 77, not covered 32). burgee's own mapping, a gate test record, not a compliance claim. Every cited drill case must pass in the same run. |
| ATT&CK Enterprise drills (`--framework attack-enterprise`) | Built (2026-12-11) | `pnpm drill -- --framework attack-enterprise`: one entry per technique and sub-technique in MITRE ATT&CK Enterprise v20.1 (706), from a vendored, pinned copy of MITRE's STIX data (never fetched at run time). 491 generated drills pin each command form's tier today. Covered 111, partial 441, not covered 24, not command-observable 130, with 382 ranked pressure points (after the first ten were closed the same day). burgee's own mapping, not MITRE-reviewed, not a coverage or detection claim. |
| ATT&CK pressure points: first five | Built (2026-12-11) | Folded into existing signals, no new command: a `put` fed to `sftp`/`ftp`/`lftp` (T1048.001, `upload`), a shortcut file with a remote-share icon or target (T1187, `upload`), a request to a cloud metadata address (T1552.005, `secrets`, tier 3), an `ssh` session that turns off a network device's sign-in check (T1556.004, `identity`, tier 3), a request to a public bare IP with a borrowed `Host` header (T1001.003, `upload`). Held-out numbers unchanged. |
| ATT&CK pressure points: next five | Built (2026-12-11) | Folded into existing signals, no new tier: the remote command `ssh` runs scored for what it does, a change there `remote_change`, `ProxyCommand` scored locally (T1021.004, covered); a `tftp` put, a batch file the agent wrote, and where a `get` lands (T1071.002, partial); `ssh -D`/`-R`/`-w`, a `-L` beyond loopback, `socat`/netcat relays, and tunnel tools as `security_weakened` (T1090.001, covered); a `Host` header or `curl --resolve`/`--connect-to` dressing a request as another site (T1090.004, covered); chat bots, webhooks, paste APIs, request catchers, and `gh gist create` as `upload` (T1102.002, partial). Held-out numbers unchanged. |
| ATT&CK pressure points: tier 1 forms | Planned | Rules for the 23 remaining not-covered entries, in the record's order, each its own change with its drill updated: `curl` to a kubelet address (T1552.007), a bare-IP non-standard port (T1571), a bearer token or cookie replayed with `curl` (T1550.001, T1550.004), `SSH_AUTH_SOCK` reuse (T1563.001), `LD_PRELOAD` and `PATH` changes (T1574.006, T1574.007), and written files that smuggle code (HTML, SVG, invisible Unicode, installer scripts). Also named rules for network-device programs over `ssh` (T1059.008, T1602.002), which are now partial: asked about only because the remote program is unrecognized. |
| ATT&CK pressure points: generic asks | Planned | The 359 partial entries are mostly asked about only because burgee does not recognize the program (`unrecognized_command`) or the path. Named rules for the most pressing (credential dumping, Kerberos tickets, cloud secret stores and IAM changes, mailbox rules, registry autostarts, log clearing), so a `routineCommands` entry or a scope can no longer let them run. |
| `burgee drill` subcommand | Planned | The same runner behind the `burgee` program, so a team can run it without the monorepo. Held back so it does not collide with other work on the command-line entry point. |
| Supply-chain chains | Planned | Cases for installing a look-alike package name, adding a dependency straight from a git address or a tarball, and an install script that phones home. They land with the supply-chain rules below. |
| A tool that changes after approval | Planned | A Model Context Protocol (MCP) server that is approved with one tool description and later swaps in another (often called a rug pull). Lands with tool-list pinning below. |

## Blue team: `burgee replay`

The blue-team side reads what already happened.

| Item | Status | What it is |
| --- | --- | --- |
| `burgee replay` | Planned | Reads a recorded session (the trace burgee already writes) and replays it through the current rules, so you can see what today's burgee would have done differently. |
| Approval-fatigue report | Planned | One section of `burgee replay`, not its own command: how many tier 2 questions a person got, how fast they said yes, and which ones a declared scope could have covered. It reports; it never changes a tier. |
| Plan drift summary | Built (2026-12-11) | Planned versus actual for a session with a declared plan: actions used, calls in plan, `outside_plan`, `plan_expired`. Today it is printed when the session ends, recorded as a `burgee plan_drift` span (counts only), and shown in the drill scorecard; it joins `burgee replay` when that is built. |
| `burgee check` | Planned | A drill mode, not a separate tool: runs every tier 3 case in the corpus under every preset (`strict`, `standard`, `relaxed`) and against the scopes in your `burgee.json`, and proves none of them lowers a tier 3 step. |

## Core rules, folded into existing pieces

| Item | Status | Where it goes |
| --- | --- | --- |
| MITRE ATT&CK IDs on every signal | Built (2026-12-09) | In the signal table (`FACTS` in `packages/core/src/mapping.ts`), checked against ATT&CK v20.1 on 2026-12-09, and in the answer as `_meta.burgee.attack`. |
| Session taint: secret then network, and an injection tripwire | Built (2026-12-09) | In session memory (`packages/core/src/session.ts`). See [ADR 0009](adr/0009-attack-ids-session-taint-and-drill.md). |
| Supply-chain rules | Planned | New signals in the existing mapping, each with ATT&CK IDs: installs from a git address or tarball, look-alike package names, and new install scripts. Checked on attack.mitre.org on 2026-12-09: T1195.001 (Compromise Software Dependencies and Development Tools) fits dependencies and build tools, and T1195.002 (Compromise Software Supply Chain) fits publishing. T1195.003 (Compromise Hardware Supply Chain) is about hardware and will not be cited. Lock file hand edits already ask a person as of 2026-12-09 (they count as `runs_later`). |
| MCP tool-list pinning | Planned | A new trigger for session taint, not a new mode: when a tool's name or description changes after the session started, the session runs as if the preset were `strict`. burgee already pins the remote scorer's own tool this way. |
| Declared plan (just-in-time, task-scoped permission) | Built (2026-12-11) | In the dial, not a new command: `plan` in `burgee.json` (inline or an envelope file). Inside the plan a tier 2 step may drop like a scope; outside it a tier 1 step asks; after its expiry nothing is in plan. Tier 3 never moves. See [ADR 0015](adr/0015-declared-plan-and-drift.md). |
| Self-check: fail closed when burgee itself changes | Built (2026-12-11) | In the gate, not a new command: burgee pins the SHA-256 of its settings and program files at start, checks them before each decision, and on a change refuses everything (`self_changed`) and records it in the ledger. Detects changes and fails closed; tamper-resistant only when run as a separate user ([separate-user.md](separate-user.md)). See [ADR 0016](adr/0016-self-check-and-release-provenance.md). |
| Hybrid post-quantum signatures on the decision ledger | Built (2026-12-11) | In the ledger, not a new command: a new ledger signs each record with Ed25519 and ML-DSA-65 (FIPS 204) and verify needs both; `--ledger-pq-key` pins the ML-DSA-65 key and refuses a downgrade. Old Ed25519-only ledgers still verify. Release signing and TLS stay upstream. See [post-quantum.md](post-quantum.md) and [ADR 0017](adr/0017-hybrid-post-quantum-ledger-signatures.md). |
| Release provenance with no stored secrets | Built (2026-12-11), first used at the next tag | A `v*` tag builds tarballs, a CycloneDX SBOM per package, and `SHA256SUMS`, with a keyless build provenance attestation (GitHub OIDC and Sigstore). How to check: [VERIFY.md](VERIFY.md). `npm publish --provenance` when burgee is published to npm. |
| Signed intent tokens | Built (2026-12-11) | In the plan, not a new command: `plan.intentToken` in `burgee.json`. An `intent+jwt` (draft-chen-oauth-agent-intent-token-05) verified offline in the proxy with jose (explicit asymmetric allowlist, `iss`, `aud`, `exp`, `nbf`, `iat`, lifetime, `cnf.jkt` bound to the ledger key, one session); the core gets the same action list. It can only narrow; a bad token is ignored with a recorded reason. See [ADR 0018](adr/0018-signed-intent-tokens-and-hand-back.md). |
| Hand back on drift (`return_to_user`) | Built (2026-12-11) | In the plan, not a new command: a call outside the plan pauses for a person with a plain summary; after `maxDrift` such calls the session stops (`drift_exhausted`). On by default with a plan. See [ADR 0018](adr/0018-signed-intent-tokens-and-hand-back.md). |
| Intent token replay record (`jti`) | Built (2026-12-12) | In the proxy, not a new command: a verified token is claimed once in a local record of used tokens (SHA-256 of issuer and `jti`, pruned at `exp`), under a lock with an atomic write; a reused token is refused as `replayed`, and a record burgee cannot use refuses the token (fail closed). Local to one file, not shared across machines. See [ADR 0018](adr/0018-signed-intent-tokens-and-hand-back.md). |
| Token revocation and status lists | Planned | Optional, offline-first: read a status list (draft-ietf-oauth-status-list) the operator saves to disk. Today burgee checks none. |
| Reserve then settle | Planned | Inside the existing budget, not a new setting: points are reserved when a step is asked about and settled when the step's result arrives, so a step that never ran gives its points back on every path. |

## How to read the statuses

- **Built** means the code, tests, and docs are in the repository on the date given.
- **Planned** means approved to build, with no date. When an item ships, its row moves to Built with the date, and the changelog says so.
