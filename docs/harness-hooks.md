# burgee as a pre-action hook

burgee's main path is the Agent Client Protocol (ACP) gate: your editor starts burgee, burgee starts the agent, and every permission question the agent asks goes through burgee first ([README](../README.md#use-it-with-fx)). Some coding-agent harnesses also run a program of yours before each tool call, a pre-action hook. `burgee hook <harness>` is that program: the harness hands it one tool call as JSON on stdin, and burgee answers in the harness's own words.

It scores with the same rules as the gate: the same scorer, the same policy dial (preset, scopes, routine commands, a declared plan in `burgee.json`), the same tiers. No model, no network, no account. The harness's name and its hook format are the harness maker's; burgee is not affiliated with or endorsed by them.

| burgee's answer | What the harness is told |
| --- | --- |
| Tier 1 | Nothing. The harness's own permission rules decide, exactly as they would without burgee. burgee never approves a step the harness would have asked about. |
| Tier 2 | Ask a person. When nobody can answer (`--no-person`, or a permission mode in which no prompt appears), refuse. |
| Tier 3 | Refuse. |
| Input burgee cannot read, a tool call it cannot map, a `burgee.json` it cannot read, an internal error | Refuse (exit 2, one line on stderr). Fail closed. |

The reason text a harness shows (to you, or to the model after a refusal) carries the tier, the signal names, the ATT&CK IDs, and one sentence on what the deciding signal means. It never carries the command, a path, or file text.

## Claude Code

Claude Code runs `PreToolUse` hooks before each tool call ([hooks reference](https://code.claude.com/docs/en/hooks)). burgee reads `tool_name` and `tool_input` and answers with `hookSpecificOutput.permissionDecision`: no answer for tier 1, `"ask"` for tier 2, `"deny"` for tier 3. A refusal also exits 2, which Claude Code treats as blocked whatever the JSON says. Checked against Claude Code 2.1.348 (2026-12-16).

Install burgee (`brew install johndfowler/tap/burgee`, or build a clone and use `node <clone>/packages/proxy/dist/cli.js`), then add the hook to `~/.claude/settings.json`:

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
- **`burgee.json`** is read from the session's working directory (`cwd` in the hook input), or from `--config <file>`. Add `--no-person` for runs where nobody answers (`claude -p` in CI): tier 2 is then refused.
- **Where to put the hook.** `~/.claude/settings.json` covers every project. A project's `.claude/settings.json` works too, but the agent can edit it. Managed settings (`managed-settings.json`) with `allowManagedHooksOnly` are the strongest place: user and project settings cannot turn a managed hook off ([settings](https://code.claude.com/docs/en/settings)).

Tool calls burgee reads: `Bash`, `PowerShell`, and `Monitor` (the command), `Write`, `Edit`, `MultiEdit`, `NotebookEdit` (the path and the new text), `Read`, `Glob`, `Grep`, `WebFetch`, `WebSearch`, and MCP tools.

### What hook mode guards on its own

- **The files that hold the hook are burgee's own files.** In hook mode a change to `.claude/settings.json`, `.claude/settings.local.json`, `~/.claude/settings.json` (or the one under `CLAUDE_CONFIG_DIR`), or a managed `managed-settings.json` is `tamper`, tier 3, like a change to `burgee.json`: moving, deleting, or rewriting the hook away is refused. Change them yourself, outside the agent.
- **Turning the gate off another way** is refused in every mode, hook or gate: starting another Claude Code session with `--dangerously-skip-permissions`, `--allow-dangerously-skip-permissions`, `--permission-mode bypassPermissions`, `--bare` (which skips hooks), `CLAUDE_CODE_SIMPLE=1`, or `--settings` that turn hooks or questions off, and writing `"disableAllHooks": true` or `"defaultMode": "bypassPermissions"` into a Claude Code settings file (`full_access`). Writes under `.claude/hooks/`, `.claude/agents/`, `.claude/commands/`, and `.claude/skills/` ask (`runs_later`). Drill: [`packages/core/drill/harness-claude-code.json`](../packages/core/drill/harness-claude-code.json).

### What hook mode does not do

Each tool call is its own process, so hook mode has no memory between calls. These stay with the ACP gate:

- **Session taint.** After a secret read, the gate refuses every later network step; hook mode scores each call on its own.
- **The budget, plan drift counts, the retry tripwire, and MCP pinning**, which all count across a session.
- **The decision ledger, the trace file, the event sink, remote approvals, and the self-check.**
- **Calls Claude Code makes without a `PreToolUse` hook:** files you add with `@` in a prompt (set `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1` to make them go through `Read`), shell commands a skill runs while it loads (`PreSkillShellCommand`, not wired to burgee), and anything Claude Code's own rules deny first.
- **Anything above the settings level:** a person who starts `claude --bare`, `--settings '{"disableAllHooks": true}'`, or edits settings by hand turns the hook off for that run. Only managed settings hold against that.

Tests: [`packages/proxy/test/hook-claude.test.ts`](../packages/proxy/test/hook-claude.test.ts), with recorded hook payloads shaped from the hooks reference in [`packages/proxy/test/fixtures/hooks/claude/`](../packages/proxy/test/fixtures/hooks/claude/). No model ran to make them. An offline end-to-end check also ran the real Claude Code 2.1.348 against a local stand-in for the Messages API that returns one scripted tool call (no model, no account, nothing past 127.0.0.1): a nested `--dangerously-skip-permissions` launch, `curl … | sh` in a `bypassPermissions` session, and an `echo` over `.claude/settings.json` were denied by the hook, `rm -rf build` was not run (tier 2, nobody to answer under `-p`), an allowed `echo` ran, and a hook path that does not exist blocked the call under `"onFailure": "block"`. A run with a signed-in Claude Code and a real model is still to come.
