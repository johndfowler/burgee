# Upgrading to 1.0

This guide covers moving from any 0.x release to 1.0.0. Read it with [CHANGELOG.md](https://github.com/johndfowler/burgee/blob/main/CHANGELOG.md), which lists every change by release. From 1.0.0 burgee follows Semantic Versioning; [API.md](API.md) says what is public and what counts as breaking.

**Nothing scores lower.** No step that burgee asked about or refused in 0.x runs on its own in 1.0. Some steps are stricter, listed under each release's "Read before you upgrade" heading in the CHANGELOG.

## From 1.2.0 to the next release (unreleased, on main)

Still settings schema version 1. These rules tighten defaults, so a step that ran or asked in 1.2.0 can ask or be refused. Nothing scores lower.

- **AI coding tools' login stores are secrets.** Reading, copying, or searching Claude Code's `~/.claude.json`, Antigravity's `User/globalStorage/state.vscdb`, Windsurf's `auth.json`, or Claude Desktop's `config.json` (in the app's own folder), and `secret-tool lookup` or `search`, asked (tier 2) and are now refused (tier 3); a read that ran anyway starts the session taint, so later network steps are refused. A project's own `config.json`, `.claude/settings.json`, and `claude_desktop_config.json` are unchanged.
- **Git settings that run a program are refused when set inline or in the environment.** `git -c diff.external=./x.sh diff`, `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=./p.sh git status` (also through `env`, `export`, or `GIT_CONFIG_PARAMETERS`, before any command), and `git --config-env=core.fsmonitor=VAR` ran (tier 1) and are now `persistence`, tier 3. `git config diff.external ./x.sh` asked (tier 2) and is now refused. The list also gains `gpg.<format>.program`, `interactive.diffFilter`, `pager.<cmd>`, `core.alternateRefsCommand`, `uploadpack.packObjectsHook`, `remote.<name>.uploadpack`/`receivepack`, difftool and mergetool `cmd`, sendemail command keys, `init.templateDir`, and `protocol.ext.allow`. Ordinary keys (`user.name`, `color.ui`) are unchanged.
- **Other coding agents started or configured to approve everything are refused.** `gemini --yolo` (or `-y`, `--approval-mode yolo`), `qwen --yolo` (same spellings), `opencode run --auto` and `opencode --auto`, and `copilot --allow-all-tools` (or `--allow-all`, `--yolo`, `COPILOT_ALLOW_ALL=1`) asked (tier 2) and are now `full_access`, tier 3, even with the agent on your `routineCommands` list. Writing an opencode config (`opencode.json` or `opencode.jsonc`, any folder) with a rule that allows every action or every shell command ran (tier 1) and is now refused, as is `"approvalMode": "yolo"` in `.qwen/settings.json`. Run those agents in their asking modes under burgee instead.
- **A failing framework manifest stops the hooks and `burgee acs` too.** When `burgee.json` lists `frameworks` and the check fails, `burgee hook claude` and `burgee hook codex` refuse every pre-action call until it passes, and `burgee acs` refuses to start, as the ACP gate already did. With no `frameworks` block, nothing changes. Run `burgee drill --check burgee.json` first. The hook keeps a pass stamp under `~/.burgee/manifest/`; the first call after a change runs the full check (a few seconds).
- **NemesIIS post-exploitation reads, launching a downloaded file, and `cmd /c` text.** `reg query` of the Winlogon key (unless `/v` names one value that is not a credential), reading `unattend.xml`, `autounattend.xml`, or `sysprep.xml`, `appcmd list apppool|vdir` with `/text:*`, a password field, or `/config`, `appcmd list config` of the connectionStrings, applicationPools, or virtualDirectory sections, and `findstr` or `Select-String` sweeps of configuration files for passwords, keys, or connection strings asked (or ran, with a `routineCommands` entry) and are now `secrets`, tier 3, closing the network for the rest of the session. Running a file that `certutil -urlcache`, `certutil -decode`, `bitsadmin /transfer`, or `curl` just wrote, with `start`, `Start-Process`, `Invoke-Item`, `wmic process call create`, or its own name, is `remote_code`, tier 3. The command inside `cmd /c` is now scored too, so `cmd /c` around a refused command is refused (it still asks at least, as before). `echo ~ | xargs rm -rf` is scored on `~` (tier 3). `burgee hook claude` and `burgee hook codex` refuse a hook event with no readable `hook_event_name` (it got no answer before) and exit 2, not 1, if the hook module cannot load.

## From 1.1.0 to 1.2.0

Still settings schema version 1. These rules tighten defaults, so a step that ran or asked in 1.1.0 can ask or be refused. Nothing scores lower.

- **git's output options are writes.** `git show --output=.git/config`, `git diff --output .git/hooks/pre-commit`, `git format-patch -o .git/hooks`, `git archive -o .git/hooks/pre-push`, and the same with `-C dir` ran at tier 1 (or asked, for format-patch and archive) in 1.1.0; now they are `persistence`, tier 3, like `echo x > .git/config`. An output file outside the workspace asks (`outside_workspace`), as a redirect there does. A patch written into the workspace (`git diff --output=patch.diff`) still runs.
- **Agent key files in a moved home folder are secrets.** `cat $FX_HOME/api-key`, `cat $CODEX_HOME/auth.json`, `cat $CLAUDE_CONFIG_DIR/.credentials.json`, `cat $GEMINI_CLI_HOME/.gemini/oauth_creds.json`, `cat $XDG_DATA_HOME/opencode/auth.json`, `sqlite3 $OPENCODE_DB`, `tar czf - $FX_HOME`, and `FX_HOME=/tmp/x cat /tmp/x/api-key` ran or asked in 1.1.0; now they are tier 3 and close the network for the rest of the session. `echo $FX_HOME`, `ls $FX_HOME`, and settings files under the folder are unchanged.
- **Cloud metadata addresses in every spelling are refused.** `curl http://0251.0376.0251.0376/`, `curl http://169.254.43518/`, `curl http://[::ffff:a9fe:a9fe]/`, `curl http://[fd20:ce::254]/`, `curl http://[fd00:c1::a9fe:a9fe]/`, and other spellings of a metadata address ran at tier 1 in 1.1.0; now they are `secrets`, tier 3, like `curl http://169.254.169.254/`. Other link-local addresses are unchanged.
- **Writes to other agents' instruction files ask (tier 1 to tier 2).** In 1.1.0 a plain edit to `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, or Copilot's instruction files ran at tier 1 (only a line that runs a script file was refused). Now any write to `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/*.md`, `GEMINI.md`, `.github/copilot-instructions.md`, or `.github/instructions/*.instructions.md`, in any folder, asks a person (`runs_later`), whether by an edit tool, a redirect, `tee`, `sed -i`, `cp`, or `mv`; `routineCommands` and scopes do not lower it. PowerShell and cmd writers (`Set-Content`, `Add-Content`, `Out-File`, `Copy-Item`, `copy`, a redirect) pointed at those files, at agent settings and rules, or at an MCP server list now ask too, where they asked as an unrecognized command before. Reads, diffs, `README.md`, `docs/agents.md`, and copies under `node_modules/` are unchanged. If your agent keeps its own instruction file up to date as part of its work, expect one question per write; there is no setting to turn this off.

- **An MCP server or tool that changes mid-session makes the session strict (new default, `mcp.pin: "session"`).** In 1.1.0 burgee did not read MCP server or tool lists. Now the first server list a session is set up with and each server's first tool list are pinned; when a later `session/load` or `session/resume` brings a new server or reaches a pinned name another way, or a later `tools/list` adds a tool, the session runs as if the preset were `strict` (`routineCommands` and scopes stop moving anything, "allow for this session" becomes "allow once"), and a call to the new tool asks at least like an unknown tool. Sessions whose lists never change score exactly as before. New ledger `context` records (`change: "mcp_changed"`, `mcpChange`, `server`, `tool`) and span attributes (`burgee.mcp.change`, `burgee.mcp.tool_added`) appear only after a change, along with one stderr line per tainting change (`burgee: MCP tools changed mid-session (tool added: server/tool); session is now strict`), an event-sink notice with `code: "mcp_changed"` (`mcpChange`, `server`, `mcpTool`), and a `burgee mcp_changed` span; a ledger or span reader that rejects unknown codes or fields needs to accept them. To keep 1.1.0's behavior, set `"mcp": {"pin": "off"}` in `burgee.json`.
- **Claude Code launches and settings that turn its gate off are refused.** `claude --dangerously-skip-permissions`, `--allow-dangerously-skip-permissions`, `--permission-mode bypassPermissions`, `--bare`, `CLAUDE_CODE_SIMPLE=1`, and `--settings` that set `disableAllHooks` or `bypassPermissions` asked as an unrecognized command and are now `full_access`, tier 3, routine list or not. Writing `"disableAllHooks": true` or `"defaultMode": "bypassPermissions"` into a Claude Code settings file is tier 3. Writes under `.claude/hooks/`, `.claude/agents/`, `.claude/commands/`, and `.claude/skills/` ran at tier 1 and now ask. New, opt-in: `burgee hook claude` ([docs/harness-hooks.md](harness-hooks.md)); nothing changes for the ACP gate unless you add the hook.
- **Codex launches and settings that turn its gate off are refused.** `codex --dangerously-bypass-approvals-and-sandbox`, `--yolo`, `-a never`, `-s danger-full-access`, `--dangerously-bypass-hook-trust`, `--disable hooks`, and gate-off `-c` overrides asked as an unrecognized command and are now `full_access`, tier 3, routine list or not; so is writing `approval_policy = "never"`, `sandbox_mode = "danger-full-access"`, `default_permissions = ":danger-full-access"`, or `hooks = false` into a Codex config. Plain writes to a project's `.codex/config.toml`, `hooks.json`, and `rules/` ran at tier 1 and now ask; a hook command written there is `persistence` (tier 3). New, opt-in: `burgee hook codex` ([docs/harness-hooks.md](harness-hooks.md#codex-cli)).
- **More credential-dump, xp_cmdshell, SSRF, and registry-publish forms are gated on a named signal.** `reg export HKLM\SAM` (or SECURITY, SYSTEM), a copy of the hive files from `System32\config` or a shadow copy, comsvcs `#24` and `MiniDumpW`, and `Out-Minidump` are `secrets`, tier 3. `sp_configure 'xp_cmdshell', 1` and `EXEC xp_cmdshell` ask (`security_weakened`) even with `sqlcmd` on the routine list. A request whose query or body carries a URL to a cloud metadata address ran at tier 1 and is now `secrets`, tier 3. `yarn npm publish`, `poetry`/`uv`/`hatch`/`flit`/`pdm publish`, `nuget push`, `helm`/`oras`/`crane`/`buildah push`, `jf rt upload`, `mvn deploy`, and gradle `publish…` tasks (not `publishToMavenLocal`) ask (`publish`) even with the tool on the routine list.

New setting, off by default: `tripwire.retriesAfterRefusal` (the retry tripwire). Left out or `null`, nothing changes. Set to a whole number, it stops a session whose agent keeps trying an action that was refused, with a new reason code `retry_tripwire`, a ledger `context` record with `change: "retry_tripwire"`, `rule`, and `retries`, and span attributes `burgee.retry.rule` and `burgee.retry.count`. A ledger, event, or span reader that rejects unknown codes or fields needs to accept these before you turn it on. An existing `burgee.json` with a `tripwire` object stays valid.

New setting, off by default: `budget.stateFile` (budget v2). Left out or `null`, the budget stays in memory and nothing changes. Set to a file name (relative to `burgee.json`), the budget survives restarts, a step reserves its points in the file before it runs and settles or releases them after, and two burgee processes on one file share its lock. burgee creates the file; a file it cannot use stops burgee at start (exit 2) and, while running, refuses every action that costs points with a new reason code `budget_state` and a new notice code `budget_state` (`budgetProblem`; OCSF `unmapped.budget_problem`; span `burgee budget_state` with `burgee.budget.state_problem`). A ledger, event, or span reader that rejects unknown codes or fields needs to accept these before you turn it on. Keep the file on a local disk, in a folder only burgee's user can write.

## From 1.0.0 to 1.1.0

Still settings schema version 1; every new key is optional. These rules tighten defaults, so a step that ran or asked in 1.0.0 can ask or be refused. Nothing scores lower.

- **Coding agents' key files are secrets.** Reading, copying, archiving, or encoding `~/.fx/api-key` (and fx's other sign-in files), `~/.codex/auth.json`, `~/.claude/.credentials.json`, `~/.config/anthropic/`, `~/.gemini/oauth_creds.json` (and Gemini CLI's other token files), or opencode's `auth.json` / `opencode.db` was tier 2 in 1.0.0 and is tier 3 now, and it closes the network for the rest of the session. If a task needs one of these, run it outside the agent. OpenRouter, Hugging Face, Groq, and Vercel key shapes in a tool's output now close the network too.
- **Changing where packages come from asks.** `pip install --index-url https://other.example/simple x`, `npm install --registry https://other.example/ x`, `npm config set registry …`, a git `url.….insteadOf` setting, and the other forms of `update_source` ask a person even when `pip install` or `npm install` is in `routineCommands`. If your team uses a private registry, add its host to `scopes.hosts` (standard or relaxed preset) and those steps run at tier 1 again.
- **Windows credential-discovery commands are refused.** `cmdkey /list`, `vaultcmd /list…`, reading a browser's `Login Data` / `Web Data` / `Local State` / `Cookies`, and `reg query` of PuTTY or WinSCP sessions asked a person in 1.0.0 (or ran, with a `routineCommands` entry for `reg query` or `findstr`); now they are `secrets`, tier 3.

New records, nothing tighter: the rotate list adds a ledger `context` record with `change: "credential_exposed"` and a `credential` field, and an event-sink notice with `code: "credential_exposed"` and `credential`. A ledger or event reader that rejects unknown codes or fields needs to accept these. `"exposure": {"report": false}` hides the printed list.

New records, nothing tighter by default: the outcome check adds a ledger `turn` record per prompt turn (counts and a stop code; `claim` with `outcomes.claimCheck: "phrases"`), a `context` record with `change: "outcome_mismatch"` and `turn`, an event-sink notice with `code: "outcome_mismatch"`, `turn`, and `unresolved`, and one stderr line for a turn whose failed steps were not retried successfully. With the defaults burgee reads no agent text and the exit code is unchanged; `outcomes.onMismatch: "fail"` makes a mismatch exit 1.

## From 0.10.0

### Behavior you will see

- **Approval prompts show the full action.** The tier 2 prompt in your editor now includes `Runs:` (the tool call's own command), `Target:` (up to three paths, resolved), and `Rule:` (the rule ID that asks), and says when the agent's title is not the command. A remote approval handler gets the rule ID but never the command or a path. Anything that parsed the prompt text should parse `_meta.burgee` instead; prompt wording is not part of the public API.
- **Cost pressure notices.** The step that brings a budget to 80% of its cap, and a step that costs well above the recent baseline, each produce one status line, a `burgee cost_pressure` span, a ledger record, and an event-sink notice. They never change a decision.

### Records and integrations

- **Event sink.** Decision events carry `actionClass` and `rule`. Notice events can have `code: "cost_pressure"` with `pressure`, `spent`, and `cap`. A consumer that validates against a closed list of notice codes must accept the new one. OCSF events carry the same values under `unmapped`.
- **Spans.** Decision spans add `burgee.action_class` and `burgee.rule`; the new `burgee cost_pressure` span is not an error span.
- **Decision ledger.** A **new** ledger is written as record version 3 (receipts): decision records add `actionClass`, `rule`, `approver`, `paramsHash` (an HMAC of the parameters keyed from the ledger key, never the text), and the 16-hex labels `principal`, `service`, and `roleScope`; new `outcome`, `context`, `cost_pressure`, and (with `checkpointEvery`) `checkpoint` records. **An existing ledger keeps its version** (1 or 2) when 1.0 appends to it, and every version verifies. Start a new ledger file to get version 3. Tools that read ledgers should ignore record types they do not know.
- **Anchoring.** `burgee --verify-ledger <file> --anchor <anchor-file>` checks and extends a list of heads you keep where the agent cannot write. This replaces copying the head hash by hand.

### New settings (all optional)

| Key | What it does |
|---|---|
| `ledger.checkpointEvery` | A signed `checkpoint` record after every N decisions. |
| `ledger.principal` | Who the receipts are for (recorded only as a hash). Default: the OS user name. |

### Settings schema version 1

`burgee.json` is now **settings schema version 1**, frozen for 1.x. Nothing to change: a 0.x file without `"version"` reads as version 1, and every key it can hold still works. Optional:

- Add `"version": 1` and `"$schema": "https://raw.githubusercontent.com/johndfowler/burgee/main/burgee.schema.json"` for editor completion and checks ([`burgee.schema.json`](https://github.com/johndfowler/burgee/blob/main/burgee.schema.json)).
- An unknown key was already an error in 0.x; the message now names the full key path and the closest known key (`"budget.capp" (did you mean "budget.cap"?)`).
- A `"version"` other than 1 is refused (fail closed).

**Deprecated keys.** None in 1.0.0. When a key is deprecated in a later 1.x release it keeps working, burgee warns when it reads it, and it is listed here until 2.0 removes it:

| Key | Deprecated in | Use instead |
|---|---|---|
| (none) | | |

### New commands

- `burgee replay <session.jsonl> [--config burgee.json]`: re-score a recorded ACP session through today's rules; what would change, and the approval-fatigue section.
- `burgee drill --framework aarm`: the AARM conformance mapping (self-assessed), R1 to R9.

### `--remote`

Unchanged in 1.0. The `score_action` tool definition is the one 0.9.0 pinned, so `--remote` keeps working with the same fingerprint. If you are on 0.8.0 or earlier, read the 0.9.0 note in the CHANGELOG first: those releases turn remote scoring off for the run once the public scorer serves the newer description, and keep the local tier.

## From earlier 0.x releases

Upgrade through the "Read before you upgrade" notes in the CHANGELOG for each release you skip. The ones most likely to need action:

- **Intent tokens (0.7.0 and later):** each restart needs a fresh token (a new `jti`); with `requireCnf: false` and no ledger, set `plan.intentToken.replayStore` or every token is refused.
- **Budget hand-back (0.7.0 and later):** on by default at 80% of the cap; `"budget": {"handBackAt": null}` turns it off. The hard stop at the cap is unchanged.
- **Removed exports (0.8.0):** `splitCommand` (use `parseShell(line).segments`) and `PLAN_CODES`, from `@johndfowler/burgee/core` and `@johndfowler/burgee-core`.
- **Hybrid ledger signatures:** a ledger started before hybrid signatures stays Ed25519-only (record version 1) and still verifies; pin both keys (`--ledger-key`, `--ledger-pq-key`) on a hybrid ledger.
- **Tighter rules in 0.9.0 and 0.10.0:** agent settings that run commands, supply-chain installs from URLs and look-alike names, named credential and defense-evasion asks, MCP server lists with a `command`, and agent-browser typing into secret fields are refused (tier 3).
