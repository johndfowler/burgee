# Team setup in one command

One command gives a team Claude Code's own guardrails and burgee as its pre-action hook, together, on day one:

```sh
sudo burgee hook claude --install --preset team --managed
```

A recording of the project form, offline: [`demo/burgee-team-preset.cast`](../demo/burgee-team-preset.cast).

That writes the system `managed-settings.json` (macOS `/Library/Application Support/ClaudeCode/managed-settings.json`, Linux and WSL `/etc/claude-code/managed-settings.json`, Windows `C:\Program Files\ClaudeCode\managed-settings.json`, the paths on Anthropic's [managed settings](https://code.claude.com/docs/en/managed-settings) page). Managed settings are the strongest place: nothing in a user's or project's own files overrides a managed key ([settings precedence](https://code.claude.com/docs/en/settings)).

Other targets:

| Command | Writes |
| --- | --- |
| `burgee hook claude --install --preset team --managed` | the system managed settings file (needs administrator rights) |
| `burgee hook claude --install --preset team --file <path>` | the managed preset into a file you choose, to review it or hand it to your device management or the admin console |
| `burgee hook claude --install --preset team --project [dir]` | `<dir>/.claude/settings.json` (default: this folder), to commit for the team |
| add `--dry-run` | shows each change and writes nothing |
| add `--hook-command <path>` | the program the hook runs (default `burgee` on `PATH`; managed settings are better with an absolute path in a folder only an administrator can write) |
| `burgee hook codex --install --preset team` | prints the Codex CLI equivalent for `requirements.toml`; writes nothing ([Codex](#codex-cli)) |

## What it writes, line by line

Every key below is documented in Anthropic's Claude Code docs, linked beside it. The keys and their meanings were checked against those pages on 2026-12-17; a key that could not be found there is not in the preset.

| Setting | Value | What it does, and why |
| --- | --- | --- |
| `permissions.disableBypassPermissionsMode` | `"disable"` | Nobody can enter `bypassPermissions` mode; `--dangerously-skip-permissions` is ignored while it is set. Bypass mode skips every question, burgee's included. [settings reference](https://code.claude.com/docs/en/settings-reference#permissions-disablebypasspermissionsmode) |
| `disableAutoMode` | `"disable"` | Takes auto mode out of the mode cycle; a session that would start in auto mode starts in `default`. In auto mode a model, not a person, approves routine steps. [settings reference](https://code.claude.com/docs/en/settings-reference#disableautomode) |
| `permissions.deny` | `Bash(curl *)`, `Bash(wget *)`, `Bash(nc *)`, `Bash(ncat *)` | Claude Code refuses these commands outright. A plain fetch with one of them is tier 1 for burgee (it runs without a question), and a hook keeps no memory between calls, so burgee cannot link an earlier secret read to a later send. [permissions.deny](https://code.claude.com/docs/en/settings-reference#permissions-deny), [Bash rules](https://code.claude.com/docs/en/permissions) |
| `permissions.deny` | `Read(~/.ssh/**)`, `Read(~/.gnupg/**)`, `Read(~/.aws/**)`, `Read(~/.azure/**)`, `Read(~/.config/gcloud/**)`, `Read(~/.kube/**)`, `Read(~/.docker/config.json)`, `Read(~/.config/gh/**)`, `Read(~/.git-credentials)`, `Read(~/.netrc)`, `Read(~/.npmrc)`, `Read(**/.env)`, `Read(**/.env.*)`, `Read(**/*.pem)`, `Read(**/*.key)` | Credential files. burgee already refuses a direct read of these (tier 3, `secrets` or `identity`). Claude Code's Read deny adds what a hook cannot: it leaves the matching files out of file discovery and search results, where burgee sees only the `Grep` or `Glob` call, not what comes back. Path syntax (`~/` is the home folder, `**` any depth): [how path patterns match](https://code.claude.com/docs/en/permissions) |
| `allowManagedHooksOnly` | `true` | Only managed hooks run; user, project, local, and most plugin hooks do not. A project cannot add a hook that runs first or a user turn burgee's hook off. Managed scope only, so `--project` leaves it out. [settings reference](https://code.claude.com/docs/en/settings-reference#allowmanagedhooksonly) |
| `hooks.PreToolUse` | `burgee hook claude` for every tool (`"matcher": "*"`), `"timeout": 30`, `"onFailure": "block"` | burgee scores each tool call before it runs: tier 1 no answer, tier 2 ask a person, tier 3 refuse ([harness hooks](harness-hooks.md)). `onFailure: "block"` refuses the call when the hook itself fails, times out, or cannot start (needs Claude Code 2.1.295 or later); without it a broken hook lets the call through. [hooks](https://code.claude.com/docs/en/hooks) |
| `sandbox.enabled` | `true` | Runs the Bash commands Claude runs inside the operating system's sandbox (macOS, Linux, WSL2; Linux needs `bubblewrap` and `socat`). [settings reference](https://code.claude.com/docs/en/settings-reference#sandbox-enabled), [sandboxing](https://code.claude.com/docs/en/sandboxing) |
| `sandbox.allowUnsandboxedCommands` | `false` | Strict sandbox mode: Claude cannot retry a blocked command outside the sandbox (the `dangerouslyDisableSandbox` parameter is ignored). [settings reference](https://code.claude.com/docs/en/settings-reference#sandbox-allowunsandboxedcommands) |
| `sandbox.network.allowedDomains` | `[]` | The hosts sandboxed commands may reach without a question. It starts empty on purpose: the preset names no company's hosts. Until you fill it, each new host goes to your permission mode (usually a question). Add your package registries, git host, and internal hosts. [settings reference](https://code.claude.com/docs/en/settings-reference#sandbox-network-alloweddomains) |

The project preset (`--project`) is the same without `allowManagedHooksOnly`. A project file is weaker in two ways Anthropic's docs spell out: some sandbox keys are limited there, and an agent can edit the file. burgee's hook refuses an agent's edit to `.claude/settings.json` (`tamper`, tier 3), but a person can still change it, so prefer managed settings for a team.

## How it treats a file that already exists

- **Only tightens.** A list (`permissions.deny`, `sandbox.network.allowedDomains`, your other hooks) gains the preset's entries and never loses one of yours. The five switches above (`disableBypassPermissionsMode`, `disableAutoMode`, `allowManagedHooksOnly`, `sandbox.enabled`, `sandbox.allowUnsandboxedCommands`) move only toward their strict value. Every other key, including `allow` and `ask` rules and your own hooks, stays exactly as it is.
- **A burgee hook already there** is not added twice; it gains `"onFailure": "block"` if it lacked it.
- **Checks before it writes.** burgee compares the result with the old file and refuses to write if any list entry would be lost or any other value would change.
- **Shows the diff.** Each change prints as one line (`+` added, `~` tightened). Settings it leaves alone that weaken the result are named as notes: `disableAllHooks: true` (no hook runs, burgee's included), or a `defaultMode` of `bypassPermissions` or `auto` (the two `disable` keys keep sessions out of those modes).
- **Backs up first.** The old file is copied to `<name>.<YYYY-MM-DD>.bak.json` beside it (then `-2`, `-3`, never over an earlier backup), and the new file is written to a temporary name and moved into place.
- **Refuses what it cannot read.** A file that is not plain JSON (Claude Code settings files allow no comments or trailing commas) or not a JSON object is refused and left byte for byte.
- **Running it again** changes nothing and says so.

## Codex CLI

`burgee hook codex --install --preset team` prints a block for Codex's managed `requirements.toml` (`/etc/codex/requirements.toml` on macOS and Linux, `%ProgramData%\OpenAI\Codex\requirements.toml` on Windows). It writes nothing: burgee has no TOML parser and does not edit TOML files, so an administrator merges the block by hand.

| Line | What it does | Docs |
| --- | --- | --- |
| `allowed_approval_policies = ["untrusted", "on-request"]` | No `never` approval policy (no approve-everything mode). Copied from the example on Codex's page. | [managed configuration](https://developers.openai.com/codex/enterprise/managed-configuration) |
| `default_permissions = ":workspace"` and `[allowed_permission_profiles]` with `":read-only"` and `":workspace"` | Read-only and workspace access only; full access is left out, so it is denied. | [managed configuration](https://developers.openai.com/codex/enterprise/managed-configuration) |
| `allow_managed_hooks_only = true` | Skips user, project, session, and plugin hooks; managed hooks still load. | [hooks](https://developers.openai.com/codex/hooks) |
| `[features] hooks = true` | Pins hooks on, so a user cannot turn them off locally. | [hooks](https://developers.openai.com/codex/hooks) |
| `[[hooks.PreToolUse]]` and `[[hooks.PermissionRequest]]` running `burgee hook codex` | burgee scores each tool call, and each approval Codex is about to ask for. | [hooks](https://developers.openai.com/codex/hooks), [harness hooks](harness-hooks.md#codex-cli) |

Gaps against the Claude Code preset, plainly:

- **No written merge.** The block is printed; you merge it. burgee does not check your existing `requirements.toml` for looser values.
- **No deny list for network tools or credential reads in this block.** Codex expresses command rules in its own rules files, not in `requirements.toml`; burgee's hook still scores those calls (credential reads are tier 3).
- **No network allowlist in this block.** The Claude Code preset's `sandbox.network.allowedDomains` has no line here; set network access in Codex's own configuration.
- **Tier 2 is refused, not asked, in Codex's `PreToolUse`,** and a hook that cannot start may let a call run; Codex has no `onFailure` setting ([harness hooks](harness-hooks.md#codex-cli)).
- **Managed hook commands should be absolute paths** under Codex's managed hook folder; pass `--hook-command /absolute/path/to/burgee`.

## What this does not do

- **It does not deploy anything.** It writes one file on this machine, or prints a block. Getting the file onto every machine (device management, the Claude admin console, an image you build) is yours.
- **It does not fill in your network allowlist** or pick your hosts. Until you add them, sandboxed commands ask (or are refused, by your permission mode) on each new host.
- **It does not stop an administrator.** Anyone with administrator rights on a machine can edit or remove managed settings ([what a developer can change](https://code.claude.com/docs/en/managed-settings)).
- **It does not make the deny rules complete.** A Bash deny rule matches the command as written, so `/usr/bin/curl` or `sh -c 'curl …'` is not matched by `Bash(curl *)` ([permissions.deny](https://code.claude.com/docs/en/settings-reference#permissions-deny)); the sandbox and burgee's hook are the other layers. Read deny rules do not cover a script that opens files itself.
- **It does not add session memory to hook mode.** Taint after a secret read, budgets, drift counts, and the decision ledger stay with the ACP gate ([what hook mode does not do](harness-hooks.md#what-hook-mode-does-not-do-claude-code)).
- **It is not a run with a real model.** The hook is tested offline; see [harness hooks](harness-hooks.md) for how each host is tested.
- **It does not loosen anything,** and it does not remove settings you already have, even ones that weaken the result: it names them and leaves the call to you.

Tests: [`packages/proxy/test/hook-install.test.ts`](../packages/proxy/test/hook-install.test.ts) (the preset output is golden in [`packages/proxy/test/fixtures/team-preset/`](../packages/proxy/test/fixtures/team-preset/), the merge only tightens across a few hundred generated files, and an existing file is never loosened), offline.
