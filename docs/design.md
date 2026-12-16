# Design: why burgee is built this way

This page explains the six choices that shape burgee, the reasons behind them, and how burgee compares with the other ways to keep a coding agent in bounds. The detailed records are in [`docs/adr/`](https://github.com/johndfowler/burgee/tree/main/docs/adr); this page is the overview.

## The problem in one paragraph

A coding agent acts on text it reads. Some of that text is written by people who want it to do something else: a planted line in a README, an issue, a web page, a tool's output. The agent cannot reliably tell instructions from data, and the more capable and less hesitant the model, the faster it carries them out. So the decision about what the agent may do should not rest only with the agent, and it should not rest only with another model reading the same text. It should rest with something outside the model that reads the action itself and gives the same answer every time.

## Decision 1: score by fixed rules, never with a model

burgee reads the actual command or file change and scores it with written rules: the four questions of John D. Fowler's [blast-radius model](https://johndfowler.com/scorer/) (can it be undone, how far does it reach, how sensitive is what it touches, who else cares), each scored 0 to 3, worst answer wins. No model is called, nothing is averaged, and there is no likelihood column.

Why:

- **The same action always gets the same answer.** A model's judgment varies from run to run and can be argued with. A rule cannot be talked out of a decision, so asking twice, rewording, or adding urgency gains an attacker nothing.
- **A reviewer model reads the same untrusted text as the agent.** If a planted instruction can steer the agent, it can be aimed at the reviewer too. A rule that only reads the command has nothing to be persuaded by.
- **You can read why.** Every decision comes with fixed signal labels (`secrets`, `remote_code`, `persistence`, ...) and the rule that set them. Every rule has a test.
- **It costs nothing to run.** No tokens, no network, no latency budget.

This is also why burgee is **model-agnostic by design: it judges the command, not the model.** It has been tested live only on fx (0.0.19 and 0.0.20), with seven models. The scoring core cannot reach a model even by accident: [`packages/core/test/purity.test.ts`](https://github.com/johndfowler/burgee/blob/main/packages/core/test/purity.test.ts) fails the build if the core gains a runtime dependency, imports anything outside its own files (no packages, no `node:` modules, no model SDKs), calls the network, reads the environment, or uses the clock or randomness.

The cost of this choice is honest: rules match patterns, and a command written to look harmless can slip past a pattern. burgee answers that in three ways. It reads commands the way a shell does, so quoting and wrapper tricks do not hide the program ([ADR 0006](adr/0006-read-the-shell-and-remember-the-session.md)). It treats anything it cannot follow as uncertain, which means a person decides. And the drill replays every dangerous step in disguised forms to check the rules hold ([`pnpm drill`](https://github.com/johndfowler/burgee/blob/main/README.md#pnpm-drill)). Treating the unknown as uncertain has a limit: an ask for an unrecognized program is waved through by a matching `routineCommands` entry. So when a published attack names the commands it ran, burgee gives them a named signal rather than leaving them to the generic ask; since 1.1 the credential-discovery commands Microsoft published for the DEUTZ SerDia updater attack (`cmdkey /list`, browser credential databases, saved PuTTY and WinSCP sessions) are `secrets`, and a routine entry for `reg query` or `findstr` no longer covers them.

## Decision 2: tighten only

Nothing in burgee can lower a tier except your own settings, and then only from tier 2 to tier 1, only for targets you declared (scratch folders, throwaway branches, local hosts). Tier 3 never moves. The optional remote scorer can only raise a tier. An agent's confidence buys nothing; its doubt can raise a tier. Signs of prompt injection in a tool's output make the rest of the session stricter, never looser. Taint, once set, stays set for the session.

Why: every way to loosen a rule is a way for an attacker to loosen it. Keeping the loosening in one place (a settings file the agent cannot edit, because editing it is tier 3) makes it easy to audit. A routine-command entry names a command, not every address it can be pointed at, so a named signal beats it: since 1.1 an install pointed at another package source asks (`update_source`) even when the install command is routine, and only a declared host scope can move that step back to tier 1. See [ADR 0005](adr/0005-one-shared-core-and-remote-scoring.md) and [ADR 0008](adr/0008-policy-dial-presets-and-scopes.md).

## Decision 3: a gate, not a sandbox

burgee sits on the one message in the Agent Client Protocol (ACP) where an editor answers "may the agent do this?" (`session/request_permission`). It decides whether an action runs. It does not limit what a running program can touch.

### Why a gate and not a sandbox

A sandbox and a gate answer different questions, and you want both.

- A **sandbox** limits the damage of whatever runs. It cannot tell a test run from a key theft inside the box, and anything the box is allowed to reach (the repository, a token in the environment, the network it needs) is still reachable. It also has no notion of "ask a person first".
- A **gate** decides, per action and before it runs, whether it should run at all. It can send one action to a person and refuse another outright, and it can remember the session ("this session read a secret, so the network is closed now"). It cannot limit what an allowed program does once it starts.

burgee is the gate. For machine-level isolation, run the agent in a container, a virtual machine, or Vercel Sandbox, with burgee in front. The trace viewer's live demo does exactly that. See [ADR 0001](adr/0001-gate-on-the-acp-permission-seam.md).

## Decision 4: remember the session, record labels only

burgee remembers, for one session and only in memory, what the agent wrote into files, the aliases and functions it defined, whether a secret was read, and whether a tool's output carried instructions aimed at the agent. That is how a two-step attack (write a script, then run it; read a secret, then post it) is scored as what it is. A coding agent's own model key file counts as a secret like any cloud credential (since 1.1): a stolen model key is money and access, not configuration. What burgee records in its traces is fixed labels and numbers, never the command, the path, or the output, so the audit trail cannot leak what it audits. The rotate list (since 1.1) follows the same rule: when a session saw a secret, burgee names the kind of credential (`cloud_aws`, `env_file`, `unknown`) and how many steps, never which file or what value, and it says it revokes nothing. The outcome check (since 1.1) is the one place burgee reads the agent's own words: with `outcomes.claimCheck: "phrases"` it reads the final message of a turn in memory, keeps one code (`claimed`, `not_claimed`, `unscanned`) next to a signed count of the turn's failed steps, and drops the text; by default it reads none ([ADR 0020](adr/0020-outcome-check-reads-agent-text-in-memory.md)). See [ADR 0004](adr/0004-telemetry-records-labels-not-content.md) and [ADR 0009](adr/0009-attack-ids-session-taint-and-drill.md).

### Decision notes a person can read, and a track record a machine can check

The same fixed labels drive two outputs. On stderr, each decision is a short note with a fixed-width verb (`RUNS`, `ASKS YOU`, `REFUSED`), the tier, what the step is in plain words, the MITRE ATT&CK techniques burgee's mapping links to its signals (by ID and name), and one plain sentence of why. The verb and the columns carry the meaning, so the note reads the same with colors off; colors are only the basic ANSI set, so they work on light and dark themes. The command is never in the note: the editor shows it, and a captured stderr log should not hold it.

On disk, an optional decision ledger keeps one record per decision, hash-chained and signed twice, with Ed25519 and ML-DSA-65 (hybrid post-quantum signatures, FIPS 204; see [post-quantum.md](post-quantum.md)), so an edit, a deletion, or a reordering shows up when `burgee --verify-ledger` replays it. Verify also requires each line to be byte for byte what burgee writes (canonical base64 signatures, no added whitespace), so a record has one valid spelling. Why a hash chain and signatures, not a database or a service: it adds no dependency, works offline, and anyone can check it with the public key. Why the I/O and the key live in the proxy package: the scoring core stays pure (no I/O, no clock, no randomness), and the purity test still enforces that. Verify is a flag on the existing `burgee` command rather than a new subcommand. The ledger is tamper-evident, not a lock: whoever holds the key can rewrite it, which is why the docs say to pin the public key and keep the head hash elsewhere ([threat model](threat-model.md#decision-ledger-optional-tamper-evident-only)).

### Retrying a refused step: count by rule, never by time (opt-in, since 1.2.0)

An agent that is refused often tries again in another spelling. With `tripwire.retriesAfterRefusal` set, burgee remembers each refused step by the rule ID that decided it and counts later requests that hit that rule; at the limit it refuses and stops the session, reusing the stop that `drift_exhausted` uses (`retry_tripwire`). Why the rule and not the command text: a rewritten spelling (`wget` for `curl`, base64, `sh -c`) is the same attempt, and a rule ID is a label the ledger already records, so nothing new about the command is kept. Why not time: a count gives the same answer on every machine and in the drill, and a slow agent is not a safer one. Why a person's yes clears the count: the point is pushing past a refusal, not doing a kind of thing often. Why off by default: a session that is stopped is a cost, and the right limit depends on the team; turning it on can only add refusals.

### MCP pinning: a changed tool list is a taint trigger, on by default (since 1.2.0)

A Model Context Protocol server can look fine when the session starts and swap its tools later, once the agent trusts it. burgee pins each session's first server list (from ACP `session/new`, `session/load`, `session/resume`) and each server's first `tools/list` it sees over the connection (MCP over ACP), and treats a server added or changed, or a tool added, later in the session as a third taint rule: the session runs as if the preset were `strict`, the stop rule b already uses, and a call to a tool that appeared mid-session gets the `other_tool` signal, so it scores at least like an unknown tool. Why a taint trigger and not a refusal: a new tool is not proof of an attack (servers do add tools), but it means the approvals the person gave at the start were for something else, so burgee stops trusting shortcuts and lets a person see every tier 2 step. Why names and how a server is reached, not descriptions: names and addresses are labels burgee can compare exactly and record without content; a description is free text, so comparing it would mean keeping it, and a hash of it would still miss a change in behavior. Why env values and headers are left out of identity: they carry tokens, and a rotated token is not a new server. Why on by default: it can only add scrutiny, the lists it reads are already on the wire, and a session whose lists never change scores exactly as before (every existing drill case is byte-for-byte unchanged with it on). `"mcp": {"pin": "off"}` turns it off. The pinning code lives in the core (`mcp-pin.ts`, pure, no clock); the proxy and `burgee replay` feed it what they see. Limits are in the [threat model](threat-model.md).

## Decision 5: check drift from a declared plan, never guess intent

burgee can be given a short list of what the agent may do for one task, with an optional expiry: a declared plan. It checks each call against that list and nothing else. This is just-in-time, task-scoped permission in plain words: the permission exists for one task, for a short time, and only for the actions written down. When the time is up, it is gone.

- **Inside the plan**, a tier 2 step that a scope could cover may run as tier 1 (the same rule as scopes; `strict` ignores it).
- **Outside the plan**, nothing gets easier: the call is handed back to a person with a plain summary (planned versus actual, the tier, the reasons), and marked `outside_plan`. After a set number of such calls (`maxDrift`, default 3) the session stops, as when the blast-radius budget runs out.
- **After the expiry**, every call is treated as outside the plan (`plan_expired`).
- **Tier 3 never moves.**
- At the end of a session burgee reports planned versus actual: how many planned actions were used, and how many calls fell outside the plan. Counts and fixed codes only.

Why: blast radius says how bad a step could be, not whether it belongs to the task. Asking a model "does this call serve the request?" would bring back everything Decision 1 rules out. A list someone approved before the task started can be checked by set membership, the same way every time, and the gap between the plan and what the agent did becomes something you can audit instead of a black box.

**burgee checks actions against a declared, signed plan; it does not read intent.** Turning a request into a plan is a translation step outside burgee. It may be a person, a script, or a model; whether the plan matches what the person meant is settled before burgee runs, by whoever writes or approves it. The plan can be a plain JSON file (checked for shape) or a signed intent token, the IETF individual draft draft-chen-oauth-agent-intent-token-05 (a signed `intent+jwt` with an upper-bound envelope of allowed actions, an expiry bounded to the task, and step-up actions; a work in progress with no formal standing). burgee verifies the token offline, in the proxy and not the core, with jose against local public keys and an explicit asymmetric algorithm allowlist, binds it to its own ledger key (`cnf.jkt`) and to one session, and lets it only narrow: a call must be inside both `burgee.json`'s plan and the token's, a token alone never lowers a tier, and a token that does not verify is ignored with a recorded reason (fail closed to `burgee.json`). The core still sees only an action list. Kindred work, for comparison: the same draft, Microsoft agent-governance-toolkit's intent-based authorization (declare, check, verify, drift), IndyKite Intent Agent and AuthZEN, AARM's requirement that a call serve the stated request, and just-in-time access in identity and access management. See [ADR 0015](adr/0015-declared-plan-and-drift.md) and [ADR 0018](adr/0018-signed-intent-tokens-and-hand-back.md).

## Decision 6: watch itself, and say plainly where that stops

A gate the agent can edit is not a gate. burgee already refuses the changes the agent asks to make to its own files (tier 3). For a change made anyway, it pins the SHA-256 of its settings and program files at start and checks them before each decision; on a change it refuses everything until it is restarted, and the signed ledger records it. Why fail closed rather than warn: a gate that keeps answering after its own rules or code changed is answering with rules nobody approved. Why a stat first and a hash only on change: the check runs on every decision, so it has to cost about nothing, and a file's status-change time is something an ordinary user cannot set. Why no new command: it is part of the gate, on by default, with one setting (`selfCheck`) to turn it off.

What it cannot be is a lock. The agent runs as the same operating-system user as burgee by default, and that user can change anything burgee can. So the claim is exactly this: burgee detects changes to itself and fails closed, and it is tamper-resistant when run as a separate user ([separate-user.md](separate-user.md)). The ledger is tamper-evident. Release files carry keyless build provenance (GitHub OIDC and Sigstore, no stored key, so the repository is not a place to steal one from), which proves where a file was built, not that the code is safe ([VERIFY.md](VERIFY.md)).

### When burgee itself throws

A bug in burgee's own scoring must not become a way past it, or a way to stop it. So an exception while scoring or learning one step refuses that step (tier 3, reason `internal_error`), records it in the ledger like any refusal, and leaves the gate running for the next request. Why refuse rather than retry or ask a person: the step could not be read, so nothing about it is known, and the highest tier is the only answer that does not trust it. Why keep running rather than stop: stopping the gate used to leave the agent process running with nobody answering it, and one bad input would end every session. Why taint the session: the throw may have happened halfway through learning what the session did, so burgee assumes the worst it tracks (a secret was seen, text aimed at the agent was read) and only tightens from there. Only the error's class name is printed, because the message and stack of an error thrown on user input can carry that input.

## How burgee compares

None of these is a competitor. They sit at different points, and a careful setup uses more than one.

| Approach | What it decides with | Strong at | Where it stops | burgee's relation |
| --- | --- | --- | --- | --- |
| **Sandbox** (container, VM, Vercel Sandbox) | Isolation: what the process can reach | Limiting damage from anything that runs, including things no gate saw | Cannot ask a person; cannot tell a safe action from a harmful one inside the box | Complementary. Run the agent in one, with burgee in front. |
| **Policy engine** (allow and deny lists, rule files, OPA-style policies) | Rules you write per command or path | Predictable, auditable, fast | Usually matches command text, so quoting and wrappers can dodge it; no built-in sense of how bad an action is | burgee is a policy engine with a fixed scoring model, a shell reader in front of it, and session memory. |
| **Model-based reviewer** (a second model judges each action) | Another model's judgment | Understands intent and unusual commands no rule anticipated | Varies between runs; reads the same untrusted text as the agent; costs tokens per review | burgee answers by rule instead. A reviewer could still sit behind burgee on tier 2, as advice to a person. |
| **Intent or plan checks** (signed intent tokens, intent-based authorization) | A declared list of allowed actions for one task | Showing drift: calls that do not belong to the task, even harmless ones | Only as good as the plan; turning a request into a plan is a separate step, often a model | burgee checks a declared plan by set membership (Decision 5) on top of blast radius, and verifies a signed intent token offline when one is given. It does not write the plan, and a token can only narrow it. |
| **fx's own permissions** ([fx docs](https://fx.sh/docs/configure-fx/permissions)) | Modes, allow rules (chaining-aware), and in auto mode a reviewer model with a quote check and a second review | Built in, well integrated, already careful | Allow rules apply before any outside gate; in auto mode the reviewer is a model | burgee runs with fx in ask mode, so fx's reviewer is not called and burgee answers instead. fx's allow rules still apply first. |

## What would change these decisions

- Evidence that a specific rule is wrong (an action that lands too low or too high). Report it; it becomes a test and a drill case.
- An agent besides fx (0.0.19, 0.0.20) tested end to end. Until then burgee claims only what was tested.
- A way to see inside running programs cheaply. Until then, "allowed once, run once" is the limit.
- A settled standard for signed intent or plan tokens. burgee reads draft-chen-oauth-agent-intent-token-05 today (a work in progress); if a standard settles, burgee would follow it, verify outside the core, and keep the same set-membership check.
