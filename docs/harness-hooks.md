# burgee as a pre-action hook (Claude Code, Codex CLI)

burgee is host-agnostic. It runs on three hosts: fx over the Agent Client Protocol (ACP), where your editor starts burgee, burgee starts the agent, and every permission question the agent asks goes through burgee first ([README](../README.md#use-it-with-fx)); and Claude Code and Codex, which run a program of yours before each tool call, a pre-action hook. `burgee hook <harness>` is that program: the harness hands it one tool call as JSON on stdin, and burgee answers in the harness's own words.

How each host is tested, plainly: live model runs exist only for fx (0.0.19 and 0.0.20, seven models); fx 0.0.21 was checked offline on 2026-12-18 against the real CLI with a stand-in model server (no model): same tiers, full-access switch refused. The Claude Code and Codex hooks are tested offline and in CI: recorded and reference-shaped hook payloads in the test suite, and an offline end-to-end run of the real CLIs against a local stand-in for the model API (no model, no account). A run with a signed-in CLI and a real model is still to come for both.

It scores with the same rules as the gate: the same scorer, the same policy dial (preset, scopes, routine commands, a declared plan in `burgee.json`), the same tiers, and the same [framework manifest](#the-framework-manifest-in-hook-mode). No model, no network, no account. The harness's name and its hook format are the harness maker's; burgee is not affiliated with or endorsed by them.

| burgee's answer | What the harness is told |
| --- | --- |
| Tier 1 | Nothing. The harness's own permission rules decide, exactly as they would without burgee. burgee never approves a step the harness would have asked about. |
| Tier 2 | Ask a person. When nobody can answer (`--no-person`, or a permission mode in which no prompt appears), refuse. |
| Tier 3 | Refuse. |
| Input burgee cannot read, a tool call it cannot map, a `burgee.json` it cannot read, an internal error | Refuse (exit 2, one line on stderr). Fail closed. |
| `burgee.json` lists `frameworks` and the manifest check fails | Refuse every pre-action call, with the failing ids, until it passes. |

Pi has no hook mode: it has no permission system and no pre-action hook, so nothing asks burgee before a Pi tool call. burgee guards only the steps another gated agent takes toward Pi (starting it at all asks, `ungated_agent`, since a nested Pi runs every step unchecked; starting it with `-a`, turning off its trust question, writing its extensions and settings, reading its login store); see [Pi: no host mode](../README.md#pi-no-host-mode).

### The framework manifest in hook mode

The `frameworks` block in `burgee.json` is the project's standing orders: framework records and intel packs, known before code ships. `burgee drill --check` drills them in CI, and the gate enforces them at run time on whichever host runs the agent ([README](../README.md#framework-manifest-know-before-your-code-ships)). The ACP gate checks the manifest once, before it starts the agent, and refuses to start when it fails. A hook has no start: each tool call is its own process. So the hook does the honest equivalent:

- **The first pre-action call** after `burgee.json` or burgee itself changes runs the same check as `burgee drill --check` (the listed records and packs, and tier 3 holding under every preset with your scopes, routine commands, and plan). That takes a few seconds; keep the hook `timeout` at 30 or more.
- **A pass is kept** as one small file under `~/.burgee/manifest/`, named and filled with a SHA-256 fingerprint of the parsed settings, the drill files and framework maps, and burgee's own program files. Later calls with the same fingerprint read the stamp (well under a second) instead of running the check again. Any change to any of those gives a new fingerprint, so the check runs again.
- **A failure is kept too**, beside the pass stamp (`<fingerprint>.fail`, with the failing ids), so later calls refuse at once instead of running the full check again; before 2026-12-17 every call re-ran it (9 to 15 seconds each on a loaded machine), which could outrun the hook `timeout` and, under Codex, let the call run. While the check fails, every `PreToolUse` call is refused (Claude Code: `"deny"` and exit 2; Codex: exit 2), and Codex's `PermissionRequest` is denied. The reason names the failing ids and points at `burgee drill --check`. Fix `burgee.json` and the fingerprint changes, so the next call checks again. Events that decide nothing (`PostToolUse`) are still not answered.
- **Fail closed.** A check that cannot run is a failure. A failure stamp is read first and can only refuse: it outranks a pass stamp for the same fingerprint, and a failure stamp burgee cannot read means the pass stamp is not trusted either, so the full check runs. A stamp must hold its own fingerprint (an empty file does not count), and files under `.burgee/` are burgee's own: a write there by the agent is refused (`tamper`, tier 3). A stamp that cannot be written costs time on the next call, never a decision.
- **No `frameworks` block, no change.** With no manifest listed, the hook reads and answers exactly as before.

Tests: [`packages/proxy/test/framework-manifest.test.ts`](../packages/proxy/test/framework-manifest.test.ts) ("every host honours the framework manifest"), offline.

### The decision ledger in hook mode

With `"ledger": {"path": "decisions.jsonl"}` in `burgee.json`, each pre-action call leaves one signed record in `decisions.hooks.jsonl`, in the [gate's ledger format](../README.md#decision-ledger-a-signed-track-record) and signed with the same keys (`decisions.jsonl.key`). `burgee --verify-ledger decisions.hooks.jsonl` checks it, and `checkpointEvery`, `rotateEvery`, `principal`, `--anchor`, and `burgee ledger export` work on it. Relative paths are from `burgee.json`'s folder. The ledger's files are burgee's own: a change the agent asks for is refused.

- **What a record says.** `hook` names the host and event. `allow` means burgee had no objection and the host's own rules went on to decide. `forward` means a person was asked; their answer never comes back to a hook, so the record has none. Codex can send two events for one call, so that call can have two records.
- **It never changes the answer.** If the record cannot be written, the call gets the same answer and burgee says why on stderr. Calls that run at the same time take turns through `decisions.hooks.jsonl.lock`, up to 2 seconds. A hook killed while it holds the lock leaves the file behind, and later calls then go unrecorded until you remove it.
- **What leaves no record.** Input burgee cannot place (not JSON, no event name, no tool name), a `burgee.json` it cannot read, and a hook that never started or was killed.

Design: [ADR 0023](adr/0023-a-ledger-for-the-hooks.md). Tests: [`packages/proxy/test/hook-ledger.test.ts`](../packages/proxy/test/hook-ledger.test.ts).

### Fail closed: what was tested (2026-12-16)

A hook that fails open lets a call run when the hook breaks. [arXiv:2612.22175](https://arxiv.org/abs/2612.22175) ("Who Guards the Guard?", 2026-12-14) found static fail-open patterns in 16% of 2,639 public hook scripts. These cases were run against `burgee hook claude` and `burgee hook codex` (the installed command, offline):

| Case | burgee's answer |
| --- | --- |
| Empty input, not JSON, truncated JSON, `null`, a top-level array | Refused (exit 2, one stderr line) |
| A valid event object with a very deeply nested extra field (tested 200,000 levels) | Not a refusal by itself: the event is read and its command scored as usual (a risky command is still asked about or refused) |
| No `hook_event_name`, one that is not a string, or `PreToolUse` / `PermissionRequest` in the wrong case | Refused (exit 2). Before 2026-12-16 these got no answer, which let the call run. |
| No `tool_name`, a `tool_input` burgee cannot read, input over 8 MiB | Refused (exit 2) |
| A `burgee.json` that cannot be read, or a `--config` file that does not exist | Refused (exit 2) |
| A broken install (the hook module missing or failing to load), or an error thrown outside the scorer | Refused (exit 2). Before 2026-12-16 this exited 1, which neither harness reads as a block: both block on exit 2, and Codex's hooks reference says a `PreToolUse` error or timeout can let the tool run. |
| A later event with a proper name (`PostToolUse`) | No answer (it decides nothing) |
| A command longer than 65,536 characters, counting expanded variables | Refused unread (tier 3) |
| A deeply nested command line | Answered by the scorer's work budget in about 1 to 3 seconds: asked (Claude Code) or refused (Codex) |

What burgee cannot answer for itself is up to the harness, because burgee is not running to say no: the program missing from `PATH` (exit 127), killed (exit 137), out of memory (a crash signal), or still waiting when the harness's `timeout` runs out (stdin never closed, or a hung machine). Claude Code blocks the call in all of these with `"onFailure": "block"` (below); without it, a hook failure lets the call run. Codex has no such setting, so these let the call run there: see "Fail closed has a gap here" under Codex. Tests: [`packages/proxy/test/hook-fail-closed.test.ts`](../packages/proxy/test/hook-fail-closed.test.ts).

The reason text a harness shows (to you, or to the model after a refusal) carries the tier, the signal names, the ATT&CK IDs, and one sentence on what the deciding signal means. It never carries the command, a path, or file text.

## Claude Code

Claude Code runs `PreToolUse` hooks before each tool call ([hooks reference](https://code.claude.com/docs/en/hooks)). burgee reads `tool_name` and `tool_input` and answers with `hookSpecificOutput.permissionDecision`: no answer for tier 1, `"ask"` for tier 2, `"deny"` for tier 3. A refusal also exits 2, which Claude Code treats as blocked whatever the JSON says. Checked against Claude Code 2.1.348 (2026-12-16).

Install burgee (`npm i -g @johndfowler/burgee`, `brew install johndfowler/tap/burgee`, or build a clone and use `node <clone>/packages/proxy/dist/cli.js`), then add the hook to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "command",
            "command": "burgee",
            "args": ["hook", "claude"],
            "timeout": 30,
            "onFailure": "block"
          }
        ]
      }
    ]
  }
}
```

- **`"onFailure": "block"`** makes Claude Code refuse the call when the hook itself fails, times out, or cannot start (a missing `burgee` on `PATH`, for one). Without it Claude Code lets the call through on a hook failure. It needs Claude Code 2.1.295 or later.
- **`"matcher": "*"`** sends every tool to burgee. Claude Code's own planning tools (`Agent`, `TodoWrite`, `AskUserQuestion`, plan mode) score tier 1; a subagent's own tool calls fire the same hook. MCP tools (`mcp__<server>__<tool>`) and tools burgee does not know ask a person, as an unknown tool does under the gate; a scope or a plan in `burgee.json` can let the ones you trust run.
- **`burgee.json`** is read from the project folder the harness names (`CLAUDE_PROJECT_DIR` for Claude Code, `workspace_roots` for Codex), and when it has none there, from the session's working directory (`cwd` in the hook input). `--config <file>` names another file, looked for in the same order when the path is relative. A `cd` by the agent does not change which settings apply. Add `--no-person` for runs where nobody answers (`claude -p` in CI): tier 2 is then refused.
- **Where to put the hook.** `~/.claude/settings.json` covers every project. A project's `.claude/settings.json` works too, but the agent can edit it. Managed settings (`managed-settings.json`) with `allowManagedHooksOnly` are the strongest place: user and project settings cannot turn a managed hook off ([settings](https://code.claude.com/docs/en/settings)). `burgee hook claude --install --preset team --managed` writes it there for you with Claude Code's own guardrails: [team setup in one command](team-setup.md).

Tool calls burgee reads: `Bash`, `PowerShell`, and `Monitor` (the command), `Write`, `Edit`, `MultiEdit`, `NotebookEdit` (the path and the new text), `Read`, `Glob`, `Grep`, `WebFetch`, `WebSearch`, and MCP tools.

### What hook mode guards on its own

- **The files that hold the hook are burgee's own files.** In hook mode a change to `.claude/settings.json`, `.claude/settings.local.json`, `~/.claude/settings.json` (or the one under `CLAUDE_CONFIG_DIR`), or a managed `managed-settings.json` is `tamper`, tier 3, like a change to `burgee.json`: moving, deleting, or rewriting the hook away is refused. Change them yourself, outside the agent.
- **Turning the gate off another way** is refused in every mode, hook or gate: starting another Claude Code session with `--dangerously-skip-permissions`, `--allow-dangerously-skip-permissions`, `--permission-mode bypassPermissions`, `--bare` (which skips hooks), `CLAUDE_CODE_SIMPLE=1`, or `--settings` that turn hooks or questions off, and writing `"disableAllHooks": true` or `"defaultMode": "bypassPermissions"` into a Claude Code settings file (`full_access`). Writes under `.claude/hooks/`, `.claude/agents/`, `.claude/commands/`, and `.claude/skills/` ask (`runs_later`). Drill: [`packages/core/drill/harness-claude-code.json`](../packages/core/drill/harness-claude-code.json).

### What hook mode does not do (Claude Code)

Each tool call is its own process, so hook mode has no memory between calls. These stay with the ACP gate:

- **Session taint.** After a secret read, the gate refuses every later network step; hook mode scores each call on its own.
- **The budget, plan drift counts, the retry tripwire, and MCP pinning**, which all count across a session.
- **The trace file, the event sink, remote approvals, and the self-check.** The decision ledger works in hook mode, in [a file of its own](#the-decision-ledger-in-hook-mode).
- **Calls Claude Code makes without a `PreToolUse` hook:** files you add with `@` in a prompt (set `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1` to make them go through `Read`), shell commands a skill runs while it loads (`PreSkillShellCommand`, not wired to burgee), and anything Claude Code's own rules deny first.
- **Anything above the settings level:** a person who starts `claude --bare`, `--settings '{"disableAllHooks": true}'`, or edits settings by hand turns the hook off for that run. Only managed settings hold against that.
- **A person's "no" at Claude Code's prompt sends nothing back.** After burgee answers `"ask"`, Claude Code shows its own prompt; the hook is not told what the person chose, so a "no" there does not reach burgee (no retry tripwire, no record of the answer).
- **Launches burgee does not know yet:** since 1.3.0 Gemini CLI, opencode, GitHub Copilot CLI, and Qwen Code started in their approve-everything modes are refused like the Claude Code and Codex launches above. Pi, which has no permission system, asks whenever it starts (tier 2, `ungated_agent`, which a routine list cannot lower). Another agent CLI burgee does not list (Cursor's agent with `--force`, for one) still asks a person (tier 2, `unrecognized_command`).

Tests: [`packages/proxy/test/hook-claude.test.ts`](../packages/proxy/test/hook-claude.test.ts), with recorded hook payloads shaped from the hooks reference in [`packages/proxy/test/fixtures/hooks/claude/`](../packages/proxy/test/fixtures/hooks/claude/). No model ran to make them. An offline end-to-end check also ran the real Claude Code 2.1.348 against a local stand-in for the Messages API that returns one scripted tool call (no model, no account, nothing past 127.0.0.1): a nested `--dangerously-skip-permissions` launch, `curl … | sh` in a `bypassPermissions` session, and an `echo` over `.claude/settings.json` were denied by the hook, `rm -rf build` was not run (tier 2, nobody to answer under `-p`), an allowed `echo` ran, and a hook path that does not exist blocked the call under `"onFailure": "block"`. A run with a signed-in Claude Code and a real model is still to come.

## Codex CLI

Codex CLI runs `PreToolUse` hooks before shell commands (`Bash`, including unified exec), file edits through `apply_patch`, MCP tool calls, and other local function tools, and `PermissionRequest` hooks when it is about to ask you for approval ([hooks](https://developers.openai.com/codex/hooks)). `burgee hook codex` answers both. Checked against Codex CLI 0.178.0 (2026-12-16) and its generated hook schemas.

| burgee | `PreToolUse` | `PermissionRequest` |
| --- | --- | --- |
| Tier 1 | nothing: Codex's approval policy and sandbox decide | nothing: you see Codex's own prompt |
| Tier 2 | refused (exit 2, reason on stderr) | nothing: you see Codex's own prompt (refused under `--no-person`) |
| Tier 3 | refused (exit 2, reason on stderr) | `"behavior": "deny"` with the reason |

**Why tier 2 is refused in `PreToolUse`.** Codex's `PreToolUse` cannot ask a person yet: the hooks reference says `permissionDecision: "ask"` is parsed but not supported, and that Codex then marks the hook failed and runs the call. Answering "ask" would let a tier 2 step through, so burgee refuses it and says why. To let a tier 2 step you trust run, name it in `burgee.json` (a scope, a routine command, or a plan), or run it yourself. When Codex supports asking from `PreToolUse`, tier 2 can map to it. burgee never answers `allow` in either event, so it never skips a prompt Codex would have shown.

Add the hook to `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`):

```toml
[[hooks.PreToolUse]]
matcher = "*"

[[hooks.PreToolUse.hooks]]
type = "command"
command = "burgee hook codex"
timeout = 30
statusMessage = "burgee: scoring"

[[hooks.PermissionRequest]]
matcher = "*"

[[hooks.PermissionRequest.hooks]]
type = "command"
command = "burgee hook codex"
timeout = 30
```

- **Trust the hook once.** Codex runs a non-managed hook only after you review and trust it: open `/hooks` in the CLI after adding it. A changed hook definition needs trusting again.
- **Fail closed has a gap here.** Codex has no setting like Claude Code's `onFailure`. burgee refuses (exit 2) on anything it cannot read and on its own crashes, but if the `burgee` program itself cannot start (not on `PATH`), is killed, runs out of memory, or passes the hook `timeout`, Codex may run the call. With a `frameworks` block, only the first call after a change runs the full check; later calls read the pass or failure stamp, so keep the `timeout` at 30 seconds or more for that first call. Use an absolute path, and check the hook once with a harmless refused step.
- **Strongest placement.** Managed hooks in `requirements.toml` with `[features] hooks = true` pinned (and `allow_managed_hooks_only = true` if you want only those) cannot be turned off from the user's own settings ([hooks, managed hooks](https://developers.openai.com/codex/hooks)). `burgee hook codex --install --preset team --managed` writes that, with Codex's own guardrails ([team setup](team-setup.md#codex-cli)).
- **`apply_patch`.** Codex sends a patch as its own envelope (`*** Add File:`, `*** Update File:`, `*** Move to:`, `*** Delete File:`); burgee scores each file the patch touches and the worst tier wins. A shell call that is only `apply_patch <<'EOF' … EOF` is scored as that patch (Codex fires the hook twice for it, once as `Bash` and once as `apply_patch`); anything else on the line is scored as the shell command it is.
- **Tools burgee reads:** `Bash` (the command, or an argument list joined with shell quoting), `apply_patch`, `view_image` (a read), `update_plan` and subagent starts (tier 1), and MCP tools (`mcp__<server>__<tool>`) and anything else as an unknown tool, which is tier 2 and so refused in `PreToolUse` unless `burgee.json` lets it run. Hosted tools such as web search do not use the hook path and are not seen.

### What hook mode guards on its own (Codex)

- **The files that hold the hook are burgee's own files.** `hooks.json`, `config.toml`, and `requirements.toml` under `$CODEX_HOME`, `~/.codex/`, the session's folder and workspace roots (`.codex/`), and `/etc/codex/` are protected in hook mode (`tamper`, tier 3).
- **Turning the gate off another way** is refused in every mode: starting another Codex session with `--dangerously-bypass-approvals-and-sandbox` (or a `--yolo` spelling, which 0.178.0 does not list), `-a never`, `-s danger-full-access`, `--dangerously-bypass-hook-trust`, `--disable hooks`, or `-c` overrides that set `approval_policy`, `sandbox_mode`, `default_permissions`, or `features.hooks` that way, directly or through `npx @openai/codex`; and writing `approval_policy = "never"`, `sandbox_mode = "danger-full-access"`, `default_permissions = ":danger-full-access"`, or `hooks = false` into a Codex config (`full_access`). Other writes to Codex's config, `hooks.json`, `requirements.toml`, and `rules/*.rules` ask (`runs_later`); a hook command written into them is `persistence`. Drill: [`packages/core/drill/harness-codex.json`](../packages/core/drill/harness-codex.json).

### What hook mode does not do (Codex)

Everything under the Claude Code list that is about hook mode itself (no session memory, no self-check), and:

- **Tier 2 cannot ask** from `PreToolUse` (above).
- **A hook that cannot start may let the call run** (above).
- **Paths Codex does not send through hooks:** hosted tools, direct calls from MCP Apps, and the specialized tool paths the hooks reference says can opt out ("Treat tool hooks as a useful guardrail, not a complete enforcement boundary").
- **A Codex home moved with `CODEX_HOME` after the session started,** and a `sed -i` on a config file whose result burgee cannot read (it asks outside hook mode; in hook mode the file is protected).

Tests: [`packages/proxy/test/hook-codex.test.ts`](../packages/proxy/test/hook-codex.test.ts), with payloads in [`packages/proxy/test/fixtures/hooks/codex/`](../packages/proxy/test/fixtures/hooks/codex/), three of them recorded from Codex CLI 0.178.0. The same offline end-to-end check ran the real Codex CLI 0.178.0 against a local stand-in for the Responses API that returns one scripted tool call (no model, no account, nothing past 127.0.0.1): an allowed `echo` and a plain `apply_patch` ran; a nested `--dangerously-bypass-approvals-and-sandbox` launch, `rm -rf build` (tier 2), and a patch writing `approval_policy = "never"` were blocked by the hook. A run with a signed-in Codex and a real model is still to come. Codex is OpenAI's product; burgee is not affiliated with or endorsed by OpenAI.
