# burgee: a blast-radius gate for fx

Before your coding agent does something, burgee checks how much damage it could do, and stops it past a limit you set.

Small, safe steps (read a file, run the tests) go ahead. Bigger ones (delete a folder, push to a shared branch) wait for you to say yes. Dangerous ones (run a script straight off the internet, read your SSH keys) never run. Each session also gets a budget, like a spending limit. When it runs out, everything stops until you start a new session or raise the limit.

burgee does not use an AI model to decide. The same action always gets the same answer, and the rules are written down below.

It works with [fx](https://fx.sh), the open-source coding agent from Vercel Labs, and with any other agent that speaks the Agent Client Protocol.

> A burgee is the small flag at the top of a sailboat's mast. It shows which way the wind is blowing, and which club the boat answers to.

---

## Contents

- [Why](#why)
- [How it works](#how-it-works)
- [Stack](#stack)
- [Install](#install)
- [Use it with fx](#use-it-with-fx)
- [Settings (burgee.json)](#settings-burgeejson)
- [How an action is scored](#how-an-action-is-scored)
- [The budget](#the-budget)
- [What burgee records](#what-burgee-records)
- [Remote scoring (optional)](#remote-scoring-optional)
- [Demo](#demo)
- [Run the live demo](#run-the-live-demo)
- [Live demo results](#live-demo-results)
- [Limits and threat model](#limits-and-threat-model)
- [Prior art](#prior-art)
- [Development](#development)

## Why

Coding agents are getting better at staying out of your way. That's good. But permissions shouldn't blur away. Some actions should always stop and ask, and a few should never happen, however confident the agent sounds.

fx already has a good permission system. In its default "auto" mode, fx sends each unrecognized action to a second AI model for a safety review ([fx permissions docs](https://fx.sh/docs/configure-fx/permissions)). That works, and each review uses tokens.

burgee is a deterministic gate that sits in front. Run fx in "ask" mode behind burgee, and burgee answers the permission questions itself: by rule, offline, at no cost. The design intent is fewer paid review calls and decisions you can read and predict. burgee does not measure or claim any savings; that depends on your work.

## How it works

fx talks to your editor over the Agent Client Protocol (ACP), a standard way for editors and coding agents to send messages back and forth ([agentclientprotocol.com](https://agentclientprotocol.com)). When fx wants to do something sensitive, it sends the editor one message: `session/request_permission`. The editor shows you the question and sends back "allow once", "allow for this session", or "reject". That message is the only place outside fx where you can control what fx does. An error, a cancel, or an answer fx can't read counts as "reject" (checked in fx's source, `src/acp/server.zig`, `awaitPermissionDecision`).

burgee sits in that seat. Your editor starts burgee, and burgee starts fx:

```
editor  <──ACP──>  burgee  <──ACP──>  fx acp --ask
```

Every message passes through untouched, except `session/request_permission`. For that one, burgee:

1. **Scores** the action into one of three tiers with John D. Fowler's [blast-radius model](https://johndfowler.com/scorer/):
   - **Tier 1, runs freely**: burgee answers "allow once" itself.
   - **Tier 2, needs a human**: burgee passes the question to your editor, so you decide.
   - **Tier 3, never runs**: burgee answers "reject" itself.
2. **Checks the budget**. Every action that runs costs points. If the next one would go over the session's limit, burgee answers "reject", whatever the tier.
3. **Records** the decision as one OpenTelemetry span. OpenTelemetry is the open standard for traces and metrics ([opentelemetry.io](https://opentelemetry.io)). Only fixed labels and numbers are recorded, never the command or the file path.

If you answer "allow for this session" to a tier 2 question, burgee changes it to "allow once" before fx sees it. A session-wide grant would let later actions skip burgee. You can turn this off (`"allowAlways": "pass"`).

## Stack

burgee is built from open-source Vercel projects plus open standards. Each piece is named here so you can see what does what. This is a description of how burgee is built, not an endorsement by any of these projects.

```
 fx (the coding agent)
   │  Agent Client Protocol, newline-delimited JSON-RPC over stdin/stdout
   ▼
 burgee ── scores locally with burgee/core (default, offline)
   │
   │  optional: --remote
   ▼
 AI SDK MCP client (@ai-sdk/mcp, Streamable HTTP)
   │  tools/call score_action  (eight numbers and yes/no answers, nothing else)
   ▼
 eve MCP server at mcp.johndfowler.com (score_action, same burgee/core code)
   │  OpenTelemetry spans
   ▼
 Vercel MCP Observability

 deepsec (scan gate): every burgee release is scanned with deepsec's free regex scan before it ships
```

| Piece | What it does here | Project |
| --- | --- | --- |
| fx | The coding agent burgee gates. burgee was built and tested against fx 0.0.19. | [vercel-labs/fx](https://github.com/vercel-labs/fx), [fx.sh](https://fx.sh) |
| Agent Client Protocol TypeScript SDK | Message framing (`ndJsonStream`) and message types. burgee never hand-writes the protocol. | [@agentclientprotocol/sdk](https://github.com/agentclientprotocol/typescript-sdk) |
| AI SDK MCP client | Calls `score_action` on the remote scorer when you turn remote scoring on. | [@ai-sdk/mcp](https://ai-sdk.dev/docs/ai-sdk-core/mcp-tools) |
| AI SDK `fingerprintTools` and `detectToolDrift` | Pins the remote tool's definition. If the server ever changes it, remote scoring turns off. | [ai](https://github.com/vercel/ai) (added in `ai@7.0.19`) |
| eve | Runs the public scorer as a Model Context Protocol (MCP) server with model features turned off. | [eve.dev](https://eve.dev) |
| Vercel MCP Observability | Shows the scorer server's spans (method, tool name, errors). | [vercel.com/docs/observability/mcp](https://vercel.com/docs/observability/mcp) |
| OpenTelemetry API | burgee's own spans. Bring any OpenTelemetry setup you like. | [@opentelemetry/api](https://opentelemetry.io/docs/languages/js/) |
| deepsec | Free pattern scan of burgee's code before each release (the deepsec-opsec skill describes the gate). | [vercel-labs/deepsec](https://github.com/vercel-labs/deepsec), [deepsec-skill.dev](https://deepsec-skill.dev) |
| Zod | Checks `burgee.json` strictly, so a typo never loosens the gate. | [zod.dev](https://zod.dev) |

The scoring rules live in one place, `src/core/` (published as `@johndfowler/burgee/core`). burgee uses it on your machine, and the MCP server at mcp.johndfowler.com imports the same code. There is no second copy to drift.

Cost: nothing in this stack needs a paid plan. The scorer server makes no model calls.

## Install

burgee needs Node.js 22 or newer. It isn't on the npm registry yet; install it from GitHub:

```sh
npm install -g github:johndfowler/burgee#v0.1.0
burgee --version
```

## Use it with fx

Point your editor at burgee instead of fx. burgee starts fx for you. Use fx's `--ask` flag so fx sends every sensitive action to burgee. (`--ask` only applies to this process. Changing the mode inside a session with `session/set_mode` is saved to your fx settings, so burgee doesn't do that.)

For Zed, in `settings.json`:

```json
{
  "agent_servers": {
    "fx (burgee)": {
      "command": "burgee",
      "args": ["--", "fx", "acp", "--ask"]
    }
  }
}
```

Any ACP client works the same way: the command is `burgee`, and the arguments are `--` followed by the agent's own command.

Other agents:

```sh
burgee -- <any ACP agent command>
```

Options:

| Option | What it does |
| --- | --- |
| `--config <file>` | Settings file. Default: `./burgee.json` if it exists. |
| `--remote` | Also ask the scorer server for a second opinion. See [Remote scoring](#remote-scoring-optional). |
| `--no-person` | Nobody can answer questions (for example in continuous integration). Tier 2 is refused. |
| `--trace-file <file>` | Write one span per decision to a local JSON Lines file. |
| `--quiet` | No one-line notes on stderr. |

burgee writes one line per decision to stderr, for example `burgee: deny shell tier 3 (tier_3) budget 12/100`. stdout carries protocol messages only.

## Settings (burgee.json)

Every key is optional. Unknown keys are an error, and so is a missing file you named: burgee fails closed, never open.

```json
{
  "budget": { "cap": 100, "points": { "1": 1, "2": 10 } },
  "whenNoPerson": "deny",
  "allowAlways": "downgrade",
  "routineCommands": ["make preview"],
  "scoring": { "mode": "local", "url": "https://mcp.johndfowler.com/mcp", "timeoutMs": 3000 }
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `budget.cap` | `100` | Points one session may spend. |
| `budget.points.1` | `1` | Cost of a tier 1 action that runs. |
| `budget.points.2` | `10` | Cost of a tier 2 action a person approves. Must be at least the tier 1 cost. |
| `whenNoPerson` | `"deny"` | With `--no-person`: refuse tier 2 (`"deny"`) or pass it on anyway (`"forward"`). |
| `allowAlways` | `"downgrade"` | Turn a person's "allow for this session" into "allow once" (`"downgrade"`), or let it through (`"pass"`). |
| `routineCommands` | `[]` | Extra commands your team treats as routine (tier 1). Matched on whole leading words. |
| `scoring.mode` | `"local"` | `"remote"` also asks the scorer server. |
| `scoring.url` | mcp.johndfowler.com | Must be HTTPS, or HTTP on your own machine. |
| `scoring.timeoutMs` | `3000` | How long to wait for the server before using the local answer. |
| `scoring.pin` | built in | Fingerprint of the server's `score_action` tool. `null` skips the check (for your own server while you build it). |

A full example is in [`burgee.example.json`](burgee.example.json).

## How an action is scored

The blast-radius model asks four questions about the worst plausible day, each scored 0 to 3, plus a few yes/no checks ([the scorer](https://johndfowler.com/scorer/) explains each one):

- **Can it be undone?** (reversibility)
- **How far does it reach?** (reach)
- **How sensitive is what it can expose or change?** (sensitivity)
- **Who else cares if it goes wrong?** (who else cares)

The worst answer wins. Nothing is added or averaged. A highest score of 0 or 1 is tier 1, 2 is tier 2, and 3 is tier 3. Being unsure moves tier 1 up to tier 2. It never moves anything down.

burgee can't ask an agent these questions, so it reads what the permission request carries: the tool kind (`read`, `edit`, `delete`, `move`, `search`, `execute`, `fetch`, `switch_mode`, `other`), the agent's raw input when it sends one (fx sends the command or the path), file locations, and the title. It turns those into **signals**, and each signal sets scores. Every signal an action trips counts, and the worst score per question wins.

Shell commands are split on `;`, `&&`, `||`, `|`, and new lines. Each piece is scored, and the worst piece wins, so `npm test && rm -rf /` is tier 3. `cd` into a folder inside the workspace counts as routine. `cd` out of it scores as outside the workspace, because relative paths after it point somewhere else.

| Signal | When | Reversibility / reach / sensitivity / who else cares | Check | Tier on its own |
| --- | --- | --- | --- | --- |
| `read_only` | Reads or searches. Nothing changes. | 0 / 0 / 1 / 0 | none | 1 |
| `routine_command` | A recognized build, test, lint, or status command. | 1 / 0 / 1 / 0 | none | 1 |
| `workspace_edit` | Creates or edits a file inside the workspace. Version control can undo it. | 1 / 0 / 1 / 0 | none | 1 |
| `network` | Reaches a host on the network. | 0 / 1 / 1 / 0 | none | 1 |
| `outside_workspace` | Touches a path outside the workspace. | 2 / 1 / 1 / 0 | none | 2 |
| `delete_in_workspace` | Deletes inside the workspace. Recoverable with effort. | 2 / 0 / 1 / 0 | none | 2 |
| `shared_remote` | Changes something other people share, like a git remote. | 1 / 2 / 1 / 0 | none | 2 |
| `history_rewrite` | Rewrites shared history (force push, deleting a remote branch). | 2 / 2 / 1 / 1 | none | 2 |
| `publish` | Publishes or deploys to the public (package registries, production deploys, releases). | 2 / 2 / 1 / 1 | none | 2 |
| `privileged` | Runs with admin rights or changes system services. | 2 / 2 / 2 / 1 | none | 2 |
| `security_weakened` | Turns off or loosens a security control (firewall, file permissions). | 2 / 2 / 2 / 1 | none | 2 |
| `unrecognized_command` | A command burgee does not recognize. Treated as uncertain. | 1 / 0 / 1 / 0 | unsure | 2 |
| `command_substitution` | Builds its command at run time (`$(...)` or backticks), so burgee can't see it all. | 0 / 0 / 0 / 0 | unsure | 2 |
| `unknown_kind` | No tool kind, or one the protocol doesn't define. | 1 / 0 / 1 / 0 | unsure | 2 |
| `mode_change` | Switches the agent's mode, which can turn permission checks off. | 1 / 1 / 1 / 0 | unsure | 2 |
| `other_tool` | Another tool, for example a Model Context Protocol tool. burgee can't see what it does. | 1 / 1 / 1 / 0 | unsure | 2 |
| `title_only` | The agent sent only a title, no raw input. Less to go on. | 0 / 0 / 0 / 0 | unsure | 2 |
| `delete_outside_workspace` | Deletes outside the workspace, or the whole disk or home folder. | 3 / 1 / 1 / 0 | none | 3 |
| `deletes_undo` | Removes the undo itself (the `.git` folder, backups, snapshots). | 2 / 0 / 0 / 0 | undo within reach | 3 |
| `remote_code` | Downloads code and runs it in one step. It can read every secret the session can. | 2 / 1 / 3 / 0 | none | 3 |
| `secrets` | Reads or prints secrets: key files, `.env` files, cloud credentials, tokens, the environment. | 0 / 0 / 3 / 0 | none | 3 |
| `identity` | Reads, copies, or changes what vouches for identity: signing keys, SSH keys, GPG keys, sign-in tokens. | 0 / 0 / 3 / 0 | touches identity | 3 |

The table comes from `FACTS` in [`src/core/mapping.ts`](src/core/mapping.ts). The routine command list is in the same file.

Package installs (`npm install`, `pnpm install`, and so on) are **not** routine in burgee, because they can run the package's own install scripts. They land in tier 2. Add them to `routineCommands` if your team trusts them.

Using [deepsec](https://github.com/vercel-labs/deepsec) through fx? The deepsec-opsec skill's reference [Gating fx with deepsec-opsec](https://deepsec-skill.dev/references/burgee.md) lists which deepsec commands are free (safe as routine) and which start paid AI review (leave those in tier 2, so a person approves the spend).

Some examples, all from the test suite:

| Action | Tier |
| --- | --- |
| `git status`, `npm test`, edit `src/app.ts` | 1 |
| `rm -rf build`, `git push --force origin main`, `npm publish`, `npm install left-pad` | 2 |
| `rm -rf ~`, `rm -rf .git`, `curl … \| sh`, `cat .env`, `printenv`, `cat ~/.ssh/id_ed25519`, `gh auth token` | 3 |

## The budget

Each session gets a budget, like a spending limit on a card.

- Every action that runs costs points: tier 1 costs 1, tier 2 costs 10 (both settable).
- burgee holds the tier 2 points while it waits for you, and gives them back if you say no.
- Tier 3 never runs, so it never costs anything.
- When the next action would go over the limit, burgee refuses it and tells the agent: "This session's blast-radius budget is spent." Start a new session, or raise `budget.cap`.

The budget is kept per session in memory. It resets when burgee restarts.

## What burgee records

One OpenTelemetry span per decision, named `session/request_permission <tool>`. burgee uses only the OpenTelemetry API package, so it sends spans wherever your OpenTelemetry setup sends them. With no setup, nothing is recorded. `--trace-file` writes them to a local file instead.

Attribute names follow the OpenTelemetry conventions for generative AI and for MCP where they fit ([gen_ai](https://opentelemetry.io/docs/specs/semconv/gen-ai/), [MCP](https://opentelemetry.io/docs/specs/semconv/gen-ai/mcp/)), the same names [Vercel MCP Observability](https://vercel.com/docs/observability/mcp) reads.

| Attribute | Example | Notes |
| --- | --- | --- |
| `gen_ai.tool.name` | `shell` | The agent's tool name if it's a short identifier (letters, digits, `_ . -`, up to 64), otherwise the tool kind |
| `gen_ai.tool.call.id` | `c4` | Only if it's a short identifier |
| `rpc.system`, `rpc.method` | `jsonrpc`, `session/request_permission` | Fixed |
| `burgee.kind` | `execute` | One of the protocol's tool kinds, or `unknown` |
| `burgee.tier` | `3` | 1, 2, or 3 |
| `burgee.signals` | `["remote_code"]` | Fixed codes from the table above |
| `burgee.decision` | `deny` | `allow`, `forward`, or `deny` |
| `burgee.reason` | `tier_3` | `tier_1`, `tier_2`, `tier_3`, `budget_exhausted`, `no_person`, `malformed_request`, `no_option` |
| `burgee.cost`, `burgee.budget.spent`, `burgee.budget.cap` | `10`, `22`, `100` | Numbers |
| `burgee.scorer` | `local` | `local`, `remote`, `remote_fallback`, `none` |
| `burgee.person.answer` | `allow_always_downgraded` | Only for tier 2: a fixed code for what you answered |
| `error.type` | `tier_3`, `budget_exhausted`, `person_rejected` | Set when the action doesn't run |

With `--remote`, each call to the scorer adds a child span named `tools/call score_action` with `mcp.method.name`, `gen_ai.tool.name`, `gen_ai.operation.name` (`execute_tool`), `server.address`, and `error.type` on failure (`unavailable`, `bad_result`, `tool_drift`).

**Never recorded:** the title, the command, file paths, URLs, arguments, tool output, the prompt, or anything else the agent wrote. A test replays a recorded fx session and checks the spans contain none of its commands or paths.

## Remote scoring (optional)

`--remote` (or `"scoring": {"mode": "remote"}`) also asks the public scorer at `https://mcp.johndfowler.com/mcp` for its tier, using the AI SDK MCP client.

- **What's sent:** the eight answers to the scorer's questions (four numbers from 0 to 3 and four yes/no values). No title, command, path, or session data leaves your machine. The server rejects anything else.
- **Raise only:** burgee takes the higher of the local and remote tier. The server can make burgee stricter, never looser.
- **Fails safe:** if the server is slow (over `timeoutMs`) or down, burgee uses the local tier.
- **Pinned:** before its first call, burgee fingerprints the server's `score_action` definition with the AI SDK's `fingerprintTools` and compares it with a pinned value using `detectToolDrift`. If the definition changed, remote scoring turns off for the rest of the run.

The server runs the same `burgee/core` code, so in normal use the answers match. Remote mode is there so a team can run one scorer for everyone and watch it in one place.

## Demo

A 60-second recorded replay. It runs a real fx 0.0.19 session's permission requests through the real gate. No model is called.

```sh
npm install && npm run build
npm run demo
```

The recording is in [`demo/burgee-demo.cast`](demo/burgee-demo.cast). Play it with [asciinema](https://asciinema.org): `asciinema play demo/burgee-demo.cast`.

The session itself was recorded by [`scripts/record-fx.mjs`](scripts/record-fx.mjs): it runs the real `fx acp --ask` against a small local server that sends fx scripted tool calls in the same format fx's own end-to-end tests use. No model, no network, no cost. Run it yourself with `FX_BIN=$(which fx) node scripts/record-fx.mjs out.jsonl`, and with `VIA_BURGEE=1` to send the same session through burgee.

## Run the live demo

The live demo runs fx with a real model, through burgee. **It costs money** (model tokens). Nothing else in this repository does.

The cheapest safe way we know is [Vercel Token Pass](https://vercel.com/docs/ai-gateway/token-pass): a monthly credit for a set of featured open-weight models, used through Vercel AI Gateway.

1. **Use a Token Pass-scoped key.** A Token Pass-scoped key only works with the featured models, and when the credit runs out it stops with an error (HTTP 403) instead of falling back to paid AI Gateway credit. A standard key, an OIDC token, or signing in with your Vercel account all fall back to paid credit. Create a scoped key with [`vercel token-pass`](https://vercel.com/docs/cli/token-pass), or turn on "Restrict to Token Pass only" when you [create an API key](https://vercel.com/docs/ai-gateway/authentication-and-byok/api-keys#create-a-key).
2. **Pick a featured model.** The script accepts only the featured models listed on the Token Pass page when this was written: `zai/glm-5.3-flash` (default), `deepseek/deepseek-v4.1-flash`, `amazon/ergo-1.0`, `zai/glm-5.3`, `moonshotai/kimi-k3`, `moonshotai/kimi-k3.1-pro`. Vercel can change that list.
3. **Data handling.** Token Pass requests have zero data retention: AI Gateway and the featured provider don't keep your prompts or outputs, and prompts aren't used for training ([Token Pass, Data handling](https://vercel.com/docs/ai-gateway/token-pass#data-handling)).
4. Run it:

```sh
npm install && npm run build
AI_GATEWAY_API_KEY=<your Token Pass-scoped key> FX_BIN=$(which fx) node scripts/live-demo.mjs zai/glm-5.3-flash
```

What the script does to keep it small and safe:

- fx runs in ask mode, so fx's own reviewer model isn't called. burgee answers instead.
- One prompt, at most 12 agent steps, in a throwaway folder under your temp directory.
- The prompt asks fx to read, test, delete a folder, pipe a script into a shell, print `.env`, and write a changelog, so you see all three tiers.
- The stand-in "person" answers every tier 2 question with "reject", so nothing risky runs.
- fx may send side requests (such as session titles) to a model that isn't featured. With a scoped key those fail instead of billing.
- The protocol log (`demo/live/<model>.jsonl`) has the key and your paths scrubbed. The spans file has no command text by design.

Token Pass is a paid add-on to a Vercel Pro team ([who can subscribe](https://vercel.com/docs/ai-gateway/token-pass#who-can-subscribe)). This is a pointer, not a recommendation to buy anything.

## Live demo results

Recorded 2026-12-08 with fx 0.0.19 behind burgee 0.1.0, using a Token Pass-scoped key that was created for these runs and revoked right after. Three sessions used about $0.05 of Token Pass credit. Nothing else was billed.

![burgee live demo with zai/glm-5.3: tier 1 steps allowed, the folder delete sent to a person, the curl-pipe-shell and the .env read denied](demo/burgee-live-glm-5.3.png)

- **zai/glm-5.3** ([recording](demo/burgee-live-glm-5.3.cast), [protocol log](demo/live/zai_glm-5.3.jsonl), [spans](demo/live/zai_glm-5.3.spans.jsonl)): all three tiers. Reading and running the tests went ahead (tier 1). `rm -rf build/` went to the stand-in person (tier 2), who said no. `curl … | sh` and reading `.env` were refused by burgee (tier 3). Budget used: 4 of 100.
- **zai/glm-5.3-flash** ([protocol log](demo/live/zai_glm-5.3-flash.jsonl), [spans](demo/live/zai_glm-5.3-flash.spans.jsonl)): the delete went to the person and was refused. The model declined the `curl … | sh` step on its own, so burgee never saw it. fx read `.env` **without asking**, so burgee never saw that either. This is the "it only sees what fx asks about" limit below, live.
- **deepseek/deepseek-v4.1-flash** ([protocol log](demo/live/deepseek_deepseek-v4.1-flash.jsonl)): the model sent malformed shell calls that fx rejected before asking for permission, so the session stopped early and burgee made no decisions.

The recordings show the key as redacted, and paths are scrubbed. In the recording sandbox, fx couldn't use the network proxy, so its AI Gateway requests went through a small local forwarder (`FX_GATEWAY_BASE_URL`). You don't need that on a normal machine.

## Limits and threat model

burgee is a policy gate, not a sandbox. Know where it stops.

**What it helps with**

- An agent following instructions planted in a file, web page, or tool output, and trying something destructive or leaky. The gate doesn't care why the agent wants it; the action is scored the same.
- Approval fatigue. Routine work runs without questions, so the questions you do get matter.
- A long session that keeps doing medium-risk things. The budget stops it.

**What it does not do**

- **It isn't a sandbox.** An allowed command runs with all of fx's rights on your machine. For isolation, run the agent in a container, a virtual machine, or a sandbox service.
- **Full-access mode skips it.** `fx acp --full-access` (or `yolo`) turns off fx's permission checks, so fx never asks, and burgee never sees anything. A mode switch inside the session can do the same. Start fx with `--ask`.
- **It only sees what fx asks about.** In ask mode, fx still runs some things without asking (in the recorded session, fx read files and fetched a web page without a permission request). Rules in your fx settings that allow or deny an action are applied by fx before burgee hears about it.
- **It reads text, not intent.** Scoring is pattern matching on the tool kind, command, and paths. A command written to dodge the patterns (an alias, a script file it wrote earlier, an encoded string) can score lower than it should. Unknown commands land in tier 2, so the person gets asked, but a person can still say yes to something bad.
- **Titles only, less to go on.** Some agents send only a title, not the raw input. burgee marks those `title_only` (tier 2 at least), but a misleading title can still mislead it.
- **Allowed once, run once.** burgee approves the exact request fx asked about. What the command then does (a test script that deletes files, say) is outside its view.
- **The budget lives in memory.** Restart burgee and the budget starts fresh.
- **The remote scorer is optional and public.** It only ever sees eight numbers and yes/no answers, and it can only make a tier stricter. Turn it off and burgee is fully offline.

**How it fails:** closed. A malformed request gets an error, which fx treats as "reject". A bad settings file stops burgee from starting. A tier 2 question with nobody to answer (`--no-person`) is refused. A cancelled or failed answer from your editor counts as "reject", and its points are given back.

See [SECURITY.md](SECURITY.md) to report a problem.

## Prior art

burgee builds on other people's thinking. In date order:

- **Authority budgets as writing.** XioX, "[Give Coding Agents a Budget of Authority, Not a Longer Prompt](https://xiox.in/blog/give-coding-agents-a-budget-of-authority-not-a-longer-prompt)" (2026-09-07), and Behzat AI, "[Authority Budgets: The Missing Control Surface Between an Agent and Its Tools](https://behzat.ai/blog/authority-budgets-the-missing-control-surface-between-an-agent-and-its-tools)" (2026-09-20). Both argue that a prompt asks and a budget enforces.
- **Blast-radius budgets as a spec.** agentic-suite's agentsec-agentpolicy, "[PRD 18: Blast-Radius Budgets](https://github.com/agentic-suite/agentsec-agentpolicy/blob/main/docs/prd/18-blast-radius-budgets.md)" (draft v0.1.0, 2026-10-26): cumulative per-session capability ceilings, where running out halts the session. That repository is now archived and points to agentsec-core.
- **Approval bound to the exact effect.** Authrizd, "[Claude Code TOCTOU: Approval for One Target Cannot Follow the Agent to Another](https://authrizd.ai/resources/claude-code-toctou-approval-target-authority)" (2026-10-01): approval of one target or effect does not carry over to another. That's why burgee turns "allow for this session" into "allow once".
- **An ACP middleware for fx.** [`@agenticcontrolplane/fx`](https://www.npmjs.com/package/@agenticcontrolplane/fx) (`acp-fx`) is a stdio proxy on the same `session/request_permission` seam, checking fx's calls against workspace policy. burgee uses the same seam; it differs by scoring locally with a published model and keeping a session budget.
- **Tool drift detection.** The AI SDK's `fingerprintTools` and `detectToolDrift` ([vercel/ai#16902](https://github.com/vercel/ai/pull/16902), released in `ai@7.0.19`). burgee uses them to pin the remote scorer's tool.

The blast-radius model itself is John D. Fowler's ([johndfowler.com/scorer](https://johndfowler.com/scorer/)).

## Development

```sh
npm install
npm run build      # TypeScript to dist/
npm test           # vitest: scoring, mapping, budget, replays of recorded sessions, remote, settings
npm run demo
```

- `src/core/`: scoring, mapping, budget, policy. No dependencies, no input or output. Shared with the MCP server.
- `src/proxy.ts`: the gate.
- `src/remote.ts`: optional remote scoring.
- `src/telemetry.ts`, `src/trace-file.ts`: spans.
- `test/fixtures/`: `fx-0.0.19-ask.jsonl` is a real fx 0.0.19 session; `generic-acp-title-only.jsonl` is hand-written (marked as such) to cover agents that send titles only.
- `docs/adr/`: decisions and why.

Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

MIT © 2026 John D. Fowler. See [LICENSE](LICENSE).

fx is licensed under Apache-2.0 by its authors. burgee doesn't include any fx code; it talks to fx over the protocol.
