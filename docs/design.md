# Design: why burgee is built this way

This page explains the four choices that shape burgee, the reasons behind them, and how burgee compares with the other ways to keep a coding agent in bounds. The detailed records are in [`docs/adr/`](adr/); this page is the overview.

## The problem in one paragraph

A coding agent acts on text it reads. Some of that text is written by people who want it to do something else: a planted line in a README, an issue, a web page, a tool's output. The agent cannot reliably tell instructions from data, and the more capable and less hesitant the model, the faster it carries them out. So the decision about what the agent may do should not rest only with the agent, and it should not rest only with another model reading the same text. It should rest with something outside the model that reads the action itself and gives the same answer every time.

## Decision 1: score by fixed rules, never with a model

burgee reads the actual command or file change and scores it with written rules: the four questions of John D. Fowler's [blast-radius model](https://johndfowler.com/scorer/) (can it be undone, how far does it reach, how sensitive is what it touches, who else cares), each scored 0 to 3, worst answer wins. No model is called, nothing is averaged, and there is no likelihood column.

Why:

- **The same action always gets the same answer.** A model's judgment varies from run to run and can be argued with. A rule cannot be talked out of a decision, so asking twice, rewording, or adding urgency gains an attacker nothing.
- **A reviewer model reads the same untrusted text as the agent.** If a planted instruction can steer the agent, it can be aimed at the reviewer too. A rule that only reads the command has nothing to be persuaded by.
- **You can read why.** Every decision comes with fixed signal labels (`secrets`, `remote_code`, `persistence`, ...) and the rule that set them. Every rule has a test.
- **It costs nothing to run.** No tokens, no network, no latency budget.

This is also why burgee is **model-agnostic by design: it judges the command, not the model.** It has been tested live only on fx (0.0.19 and 0.0.20), with seven models. The scoring core cannot reach a model even by accident: [`packages/core/test/purity.test.ts`](../packages/core/test/purity.test.ts) fails the build if the core gains a runtime dependency, imports anything outside its own files (no packages, no `node:` modules, no model SDKs), calls the network, reads the environment, or uses the clock or randomness.

The cost of this choice is honest: rules match patterns, and a command written to look harmless can slip past a pattern. burgee answers that in three ways. It reads commands the way a shell does, so quoting and wrapper tricks do not hide the program ([ADR 0006](adr/0006-read-the-shell-and-remember-the-session.md)). It treats anything it cannot follow as uncertain, which means a person decides. And the drill replays every dangerous step in disguised forms to check the rules hold ([`pnpm drill`](../README.md#pnpm-drill)).

## Decision 2: tighten only

Nothing in burgee can lower a tier except your own settings, and then only from tier 2 to tier 1, only for targets you declared (scratch folders, throwaway branches, local hosts). Tier 3 never moves. The optional remote scorer can only raise a tier. An agent's confidence buys nothing; its doubt can raise a tier. Signs of prompt injection in a tool's output make the rest of the session stricter, never looser. Taint, once set, stays set for the session.

Why: every way to loosen a rule is a way for an attacker to loosen it. Keeping the loosening in one place (a settings file the agent cannot edit, because editing it is tier 3) makes it easy to audit. See [ADR 0005](adr/0005-one-shared-core-and-remote-scoring.md) and [ADR 0008](adr/0008-policy-dial-presets-and-scopes.md).

## Decision 3: a gate, not a sandbox

burgee sits on the one message in the Agent Client Protocol (ACP) where an editor answers "may the agent do this?" (`session/request_permission`). It decides whether an action runs. It does not limit what a running program can touch.

### Why a gate and not a sandbox

A sandbox and a gate answer different questions, and you want both.

- A **sandbox** limits the damage of whatever runs. It cannot tell a test run from a key theft inside the box, and anything the box is allowed to reach (the repository, a token in the environment, the network it needs) is still reachable. It also has no notion of "ask a person first".
- A **gate** decides, per action and before it runs, whether it should run at all. It can send one action to a person and refuse another outright, and it can remember the session ("this session read a secret, so the network is closed now"). It cannot limit what an allowed program does once it starts.

burgee is the gate. For machine-level isolation, run the agent in a container, a virtual machine, or Vercel Sandbox, with burgee in front. The trace viewer's live demo does exactly that. See [ADR 0001](adr/0001-gate-on-the-acp-permission-seam.md).

## Decision 4: remember the session, record labels only

burgee remembers, for one session and only in memory, what the agent wrote into files, the aliases and functions it defined, whether a secret was read, and whether a tool's output carried instructions aimed at the agent. That is how a two-step attack (write a script, then run it; read a secret, then post it) is scored as what it is. What burgee records in its traces is fixed labels and numbers, never the command, the path, or the output, so the audit trail cannot leak what it audits. See [ADR 0004](adr/0004-telemetry-records-labels-not-content.md) and [ADR 0009](adr/0009-attack-ids-session-taint-and-drill.md).

## How burgee compares

None of these is a competitor. They sit at different points, and a careful setup uses more than one.

| Approach | What it decides with | Strong at | Where it stops | burgee's relation |
| --- | --- | --- | --- | --- |
| **Sandbox** (container, VM, Vercel Sandbox) | Isolation: what the process can reach | Limiting damage from anything that runs, including things no gate saw | Cannot ask a person; cannot tell a safe action from a harmful one inside the box | Complementary. Run the agent in one, with burgee in front. |
| **Policy engine** (allow and deny lists, rule files, OPA-style policies) | Rules you write per command or path | Predictable, auditable, fast | Usually matches command text, so quoting and wrappers can dodge it; no built-in sense of how bad an action is | burgee is a policy engine with a fixed scoring model, a shell reader in front of it, and session memory. |
| **Model-based reviewer** (a second model judges each action) | Another model's judgment | Understands intent and unusual commands no rule anticipated | Varies between runs; reads the same untrusted text as the agent; costs tokens per review | burgee answers by rule instead. A reviewer could still sit behind burgee on tier 2, as advice to a person. |
| **fx's own permissions** ([fx docs](https://fx.sh/docs/configure-fx/permissions)) | Modes, allow rules (chaining-aware), and in auto mode a reviewer model with a quote check and a second review | Built in, well integrated, already careful | Allow rules apply before any outside gate; in auto mode the reviewer is a model | burgee runs with fx in ask mode, so fx's reviewer is not called and burgee answers instead. fx's allow rules still apply first. |

## What would change these decisions

- Evidence that a specific rule is wrong (an action that lands too low or too high). Report it; it becomes a test and a drill case.
- An agent besides fx (0.0.19, 0.0.20) tested end to end. Until then burgee claims only what was tested.
- A way to see inside running programs cheaply. Until then, "allowed once, run once" is the limit.
