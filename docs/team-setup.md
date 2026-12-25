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
| `burgee hook codex --install --preset team --managed --hook-command <absolute path>` | the Codex equivalent in its system `requirements.toml`; without a target it prints the preset and writes nothing ([Codex](#codex-cli)) |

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
| `sandbox.network.allowedDomains` | `[]` | The hosts sandboxed commands may reach without a question. It starts empty on purpose: the preset names no company's hosts. Until you fill it, each new host goes to your permission mode (usually a question). Add your package registries, git host, and internal hosts; then see [when to turn on the strict network switches](#when-to-turn-on-the-strict-network-switches). [settings reference](https://code.claude.com/docs/en/settings-reference#sandbox-network-alloweddomains) |

The project preset (`--project`) is the same without `allowManagedHooksOnly`. A project file is weaker in two ways Anthropic's docs spell out: some sandbox keys are limited there, and an agent can edit the file. burgee's hook refuses an agent's edit to `.claude/settings.json` (`tamper`, tier 3), but a person can still change it, so prefer managed settings for a team.

## Keep a record

The preset sets the harness up; it does not write `burgee.json`. For a signed record of every decision, commit this one to the project (or add the `ledger` block to the one you have):

```json
{
  "version": 1,
  "preset": "standard",
  "ledger": { "path": "decisions.jsonl", "checkpointEvery": 100, "rotateEvery": 10000 }
}
```

Each person's hooks then write `decisions.hooks.jsonl` beside it, and the gate, where someone runs it, `decisions.jsonl`. Add `decisions*.jsonl*` to `.gitignore`: it covers the ledgers and the private signing key each machine makes for itself. Copy the public keys and the head hash that `burgee --verify-ledger` prints somewhere the agent cannot write ([what the hooks record](harness-hooks.md#the-decision-ledger-in-hook-mode), [rotate and export](../README.md#rotate-export-and-check-the-clock)).

## How it treats a file that already exists

- **Only tightens.** A list (`permissions.deny`, `sandbox.network.allowedDomains`, your other hooks) gains the preset's entries and never loses one of yours. The five switches above (`disableBypassPermissionsMode`, `disableAutoMode`, `allowManagedHooksOnly`, `sandbox.enabled`, `sandbox.allowUnsandboxedCommands`) move only toward their strict value. Every other key, including `allow` and `ask` rules and your own hooks, stays exactly as it is.
- **A burgee hook already there** is not added twice; it gains `"onFailure": "block"` if it lacked it.
- **Checks before it writes.** burgee compares the result with the old file and refuses to write if any list entry would be lost or any other value would change.
- **Shows the diff.** Each change prints as one line (`+` added, `~` tightened). Settings it leaves alone that weaken the result are named as notes: `disableAllHooks: true` (no hook runs, burgee's included), or a `defaultMode` of `bypassPermissions` or `auto` (the two `disable` keys keep sessions out of those modes).
- **Backs up first.** The old file is copied to `<name>.<YYYY-MM-DD>.bak.json` beside it (then `-2`, `-3`, never over an earlier backup), and the new file is written to a temporary name and moved into place.
- **Refuses what it cannot read.** A file that is not plain JSON (Claude Code settings files allow no comments or trailing commas) or not a JSON object is refused and left byte for byte.
- **Running it again** changes nothing and says so.

## Codex CLI

```sh
sudo burgee hook codex --install --preset team --managed --hook-command "$(command -v burgee)"
```

That writes Codex's system `requirements.toml` (`/etc/codex/requirements.toml` on macOS and Linux, `%ProgramData%\OpenAI\Codex\requirements.toml` on Windows; [locations and precedence](https://developers.openai.com/codex/enterprise/managed-configuration)). Requirements are the admin-enforced layer: when a user's `config.toml`, a profile, or a `-c` override asks for something a requirement does not allow, Codex falls back to an allowed value and tells the user. A cloud policy (Agent security in the admin console) or a macOS device profile ranks above the system file; the same TOML can go there.

| Command | Writes |
| --- | --- |
| `burgee hook codex --install --preset team --managed --hook-command <absolute path>` | the system `requirements.toml` (needs administrator rights) |
| `burgee hook codex --install --preset team --file <path> --hook-command <absolute path>` | the preset into a file you choose, to review it or paste it into the admin console or a device profile |
| `burgee hook codex --install --preset team` | prints the preset; writes nothing |
| add `--dry-run` | shows each change and writes nothing |

A recording, offline: [`demo/burgee-team-preset-codex.cast`](../demo/burgee-team-preset-codex.cast).

`--hook-command` must be an absolute path to write a file: Codex loads managed hooks from a managed hook folder (`[hooks] managed_dir`, which must be absolute and exist), and the preset sets that folder to the one holding burgee. Codex does not install the program there; your device management does.

### What it writes, line by line

Every key below is in OpenAI's Codex docs, linked beside it, checked on 2026-12-17. A key that could not be found there is not in the preset.

| Setting | Value | What it does, and why |
| --- | --- | --- |
| `allowed_approval_policies` | `["untrusted", "on-request"]` | No `never` approval policy (`--ask-for-approval never`), so nobody approves everything. Copied from OpenAI's example; `untrusted` here allows the stricter behavior of an untrusted project and is not the retired `approval_policy = "untrusted"`. [managed configuration](https://developers.openai.com/codex/enterprise/managed-configuration) |
| `allowed_sandbox_modes` | `["read-only", "workspace-write"]` | No `danger-full-access` sandbox mode, including `--yolo`, for deployments that still use `sandbox_mode`. [managed configuration](https://developers.openai.com/codex/enterprise/managed-configuration) |
| `allowed_permission_profiles` and `default_permissions` | `":read-only"` and `":workspace"` allowed; default `":workspace"` | The same for permission profiles: full access (`:danger-full-access`) is left out, so it is denied, including built-ins added later. [managed configuration](https://developers.openai.com/codex/enterprise/managed-configuration) |
| `allowed_web_search_modes` | `["cached"]` | No live web search (`disabled` stays allowed). Codex's hosted search does not go through hooks, so burgee never sees it; the Claude Code preset leaves web tools to burgee's hook, which sees them there. [managed configuration](https://developers.openai.com/codex/enterprise/managed-configuration) |
| `deny_read` under `[permissions.filesystem]` | the Claude Code preset's credential files under the home folder: `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.azure`, `~/.config/gcloud`, `~/.kube`, `~/.docker/config.json`, `~/.config/gh`, `~/.git-credentials`, `~/.netrc`, `~/.npmrc` | Admin-enforced read denials a user cannot weaken. With them present Codex also refuses full-access permissions so it can enforce them. burgee already refuses a direct read of these (tier 3); the deny also covers reads burgee's hook does not see. On native Windows it applies to Codex's file tools, not to shell commands. The Claude Code preset's any-depth `.env`, `.env.*`, `*.pem`, and `*.key` patterns are left out: Codex CLI 0.178.0 on Linux refuses to start a session with a glob from `/` ("cannot be safely expanded; use a pattern with a non-root directory prefix"), and a glob under `~` is expanded by a scan of the whole home folder, with no depth limit, before the sandbox starts. Add one under a folder of yours (`/srv/code/**/.env`) if you want it; burgee's hook refuses a direct read of these files either way (tier 3). [managed configuration](https://developers.openai.com/codex/enterprise/managed-configuration) |
| `prefix_rules` under `[rules]` | `curl`, `wget`, `nc`, `ncat` → `"forbidden"` | Codex refuses these commands outright, as the Claude Code preset's `Bash(curl *)` rules do. Requirement rules can only prompt or forbid, merge with `.rules` files, and the most restrictive decision wins. [managed configuration](https://developers.openai.com/codex/enterprise/managed-configuration) |
| `enabled` under `[network_proxy]` | `true`, with no domain rules | Starts Codex's managed network proxy for sandboxed commands, with an empty admin allowlist: the preset names no company's hosts. It grants no network access the sandbox does not already allow (OpenAI's recommended defaults keep `network_access = false` for `workspace-write`); where a command does get network access, each new host goes through Codex's network approval. Add your hosts under `[network_proxy.domains]`. Support is limited on Windows. [config reference](https://developers.openai.com/codex/config-reference) |
| `allow_managed_hooks_only` | `true` | Skips user, project, session, and plugin hooks; managed hooks still load. [hooks](https://developers.openai.com/codex/hooks) |
| `hooks` under `[features]` | `true` | Pins hooks on, so a user cannot turn them off locally. [hooks](https://developers.openai.com/codex/hooks) |
| `managed_dir` under `[hooks]` (`windows_managed_dir` on Windows) | the folder of `--hook-command` | The managed hook folder Codex requires for hooks in `requirements.toml`. [hooks](https://developers.openai.com/codex/hooks) |
| `PreToolUse` and `PermissionRequest` under `[hooks]` | `<burgee> hook codex` for every tool, `timeout = 30` | burgee scores each tool call, and each approval Codex is about to ask for. Managed hooks are trusted by policy and cannot be turned off in the user's hook browser. [hooks](https://developers.openai.com/codex/hooks), [harness hooks](harness-hooks.md#codex-cli) |

### How it treats a requirements.toml that already exists

The same rules as for Claude Code, with one difference that allowlists need:

- **Only tightens.** Deny lists (`deny_read`, `prefix_rules`, your other hooks) gain the preset's entries and never lose one of yours. The allowlists (`allowed_approval_policies`, `allowed_sandbox_modes`, `allowed_web_search_modes`) only narrow: a value the preset does not allow is removed, and nothing is added to a list you already have; a list that has nothing in common with the preset is left alone with a note. In an existing `allowed_permission_profiles` table, `:danger-full-access` is turned to `false` and no profile is added; `default_permissions` is set only when you have none and your table allows `:workspace`. The switches (`allow_managed_hooks_only`, `features.hooks`, the proxy's `enabled`) move only toward on. If your file already uses `[experimental_network]`, the documented alias, the preset writes there (Codex wants one name per file). Everything else stays as it is.
- **A burgee hook already there** (a command running `burgee hook codex`) is not added twice. A different `managed_dir` of yours is kept, with a note.
- **Checks before it writes.** burgee refuses to write if any list entry would be lost, any allowlist would gain a value, a profile would be turned back on, or any other value would change, and it reads the new text back to check it holds exactly the merged values.
- **Backs up first.** The old file is copied to `<name>.<YYYY-MM-DD>.bak.toml` beside it (then `-2`, `-3`), and the new file is written to a temporary name and moved into place. Comments are not carried over (the file is written from its values); the backup keeps them, and burgee says so.
- **Refuses what it cannot read.** A file that is not valid TOML, or that holds a date or an integer too large to rewrite exactly (no requirements key takes one), is refused and left byte for byte.
- **TOML is read and written with [smol-toml](https://github.com/squirrelchat/smol-toml)** (TOML 1.1, BSD-3-Clause, no dependencies; see [DEPENDENCIES.md](../DEPENDENCIES.md)). burgee does not parse TOML itself.

**Checked with the real Codex CLI, offline.** Codex CLI 0.178.0 on Linux, with the preset written to `/etc/codex/requirements.toml` and a local stand-in for the model API that returns one scripted shell call (no model, no account, nothing past 127.0.0.1): `codex doctor` read the requirements (approval `on-request`, 11 deny-read rules from the system source, restricted network, managed proxy configured); `echo` ran after burgee's managed `PreToolUse` hook; `rm -rf build` was refused by the hook (tier 2); `curl` was rejected by the preset's requirement rule before it ran; and a user hook in `config.toml` did not run (`allow_managed_hooks_only`). A run with a signed-in Codex and a real model is still to come.

There is no `--project` for Codex: a project's `.codex/config.toml` holds defaults a user can change, and hooks there run only after the user trusts them.

### What Codex has no setting for

- **Fail closed when the hook cannot run.** Codex has no setting like Claude Code's `onFailure: "block"`. burgee refuses (exit 2) on anything it cannot read and on its own errors, but if the program cannot start, is killed, or passes the `timeout`, Codex may run the call ([harness hooks](harness-hooks.md#codex-cli)). Install burgee in the managed folder and check the hook once with a harmless refused step.
- **Refuse to start without a sandbox.** OpenAI's docs list no equivalent of Claude Code's `sandbox.failIfUnavailable` (checked 2026-12-17). The `deny_read` requirements do keep Codex out of full access.
- **Ask from `PreToolUse`.** Codex's `PreToolUse` cannot ask a person yet, so burgee refuses tier 2 there ([harness hooks](harness-hooks.md#codex-cli)).
- **The same deny rules for every spelling.** A prefix rule matches the command as written, so `/usr/bin/curl` is not matched by the `curl` token; the sandbox and burgee's hook are the other layers. Hosted tools, direct calls from MCP Apps, and some specialized tool paths do not go through hooks at all.

## When to turn on the strict network switches

The preset leaves three Claude Code switches off. On day one, with an empty allowlist, they would refuse every host or stop Claude Code from starting on a machine with no working sandbox. Turn each on once its condition holds; `--preset team` never turns one back off (it only tightens).

| Claude Code setting | What it does | Turn it on when | Codex |
| --- | --- | --- | --- |
| `sandbox.network.strictAllowlist` (user or managed) | A sandboxed command's host outside the allowlist is denied instead of asked. A repository cannot turn it on or off. [settings reference](https://code.claude.com/docs/en/settings-reference#sandbox-network-strictallowlist) | `sandbox.network.allowedDomains` lists every host your team's work needs (package registries, git host, internal hosts), and a refusal is better than a question. | `managed_allowed_domains_only = true` under `[network_proxy]`: user settings and per-domain approvals can no longer add hosts, so a host not allowed under `[network_proxy.domains]` is not reached. One switch covers both Claude Code settings. With no allow entries, managed commands reach no host. [managed configuration](https://developers.openai.com/codex/enterprise/managed-configuration) |
| `sandbox.network.allowManagedDomainsOnly` (managed) | Only the managed settings' domains count; domains in user, project, and local settings are ignored, and a host outside is blocked instead of asked. [settings reference](https://code.claude.com/docs/en/settings-reference#sandbox-network-allowmanageddomainsonly) | As above, and only the administrator's list should count. | The same `managed_allowed_domains_only`. |
| `sandbox.failIfUnavailable` | Claude Code exits at startup when `sandbox.enabled` is on but the sandbox cannot start (a platform it does not support, or a failed dependency check). Without it, commands run unsandboxed. [settings reference](https://code.claude.com/docs/en/settings-reference#sandbox-failifunavailable) | Every machine the settings reach can run the sandbox (Linux and WSL2 need `bubblewrap` and `socat`). Otherwise Claude Code does not start there. | No equivalent in OpenAI's docs (checked 2026-12-17). |

In that order: fill the allowlist, check on each kind of machine your team uses that a request to a listed host works and one to an unlisted host is refused, then turn the switches on in managed settings (or `requirements.toml`). burgee's hook still scores each command either way; these switches decide what the sandbox lets through.

## Other hosts

A team preset is written only where the host has managed or administrator settings to write it into: Claude Code and Codex, above. For the other hosts burgee works with, this section says what exists and what a team can do instead.

### fx

fx has no managed or administrator settings layer, so there is no team preset to write. Its permission mode and rules live in each person's `~/.fx/settings.json` (globally or per workspace; a project's `.fx.json` cannot define rules), and a command-line flag or `FX_PERMISSION_MODE` overrides the file for one process ([permissions](https://fx.sh/docs/configure-fx/permissions), [configuration](https://fx.sh/docs/configure-fx/configuration), checked 2026-12-17). Nothing an administrator writes keeps a person out of `full-access`.

What a team can do instead:

- Start fx through burgee in ask mode (`burgee -- fx acp --ask`). burgee refuses to start fx with `--full-access` or `--yolo`, and refuses a tool call that switches fx's checks off (`full_access`, tier 3) ([use it with fx](../README.md#use-it-with-fx)).
- Add deny rules for secret files to each person's `~/.fx/settings.json` (`read`, `glob`, `grep`): fx's own read tool never asks, so burgee cannot stop it first ([limits](../README.md#limits-and-threat-model)).

### Pi

Pi has no permission system and no pre-action hook, so there is no setting to put a team preset in and nothing for burgee to answer ([Pi: no host mode](../README.md#pi-no-host-mode), [Pi security doc](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md)). Where Pi runs on its own, the guard is the sandbox or container you run it in ([Pi containerization](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/containerization.md)). burgee guards only the steps another gated agent takes toward Pi: starting Pi at all asks (`ungated_agent`), and turning off its trust question, writing its extensions and settings, or reading its login store is refused or asks ([harness hooks](harness-hooks.md)).

### Agents through ACS, and other agents

`burgee acs` (experimental) answers an OWASP Agent Control Standard adapter as its Guardian ([other agents through ACS](../README.md#other-agents-through-acs-experimental)). The agent behind the adapter is the host, and any managed settings it has are its own, so burgee has no team preset for ACS. Gemini CLI, Cursor, opencode, and other coding agents have no burgee hook or adapter in this repository, so there is no preset for them either. burgee sees them only as steps a gated agent takes toward them: starting Gemini CLI or opencode with its approvals off is refused (`full_access`, tier 3), and writing their settings, rules, or MCP server lists (`.gemini/settings.json`, Cursor rules, `.cursor/mcp.json`) asks, or is refused when the file runs a command on its own ([how an action is scored](../README.md#how-an-action-is-scored)).

## What this does not do

- **It does not deploy anything.** It writes one file on this machine, or prints the preset. Getting the file and burgee onto every machine (device management, the Claude or ChatGPT admin console, an image you build) is yours.
- **It does not fill in your network allowlist** or pick your hosts. Until you add them, sandboxed commands ask (or are refused, by your permission mode) on each new host.
- **It does not stop an administrator.** Anyone with administrator rights on a machine can edit or remove managed settings ([what a developer can change](https://code.claude.com/docs/en/managed-settings)).
- **It does not make the deny rules complete.** A Bash deny rule matches the command as written, so `/usr/bin/curl` or `sh -c 'curl …'` is not matched by `Bash(curl *)` ([permissions.deny](https://code.claude.com/docs/en/settings-reference#permissions-deny)); the sandbox and burgee's hook are the other layers. Read deny rules do not cover a script that opens files itself.
- **It does not add session memory to hook mode.** Taint after a secret read, budgets, and drift counts stay with the ACP gate ([what hook mode does not do](harness-hooks.md#what-hook-mode-does-not-do-claude-code)).
- **It is not a run with a real model.** The hook is tested offline; see [harness hooks](harness-hooks.md) for how each host is tested.
- **It does not loosen anything,** and it does not remove settings you already have, even ones that weaken the result: it names them and leaves the call to you.

Tests: [`packages/proxy/test/hook-install.test.ts`](../packages/proxy/test/hook-install.test.ts) (the preset output is golden in [`packages/proxy/test/fixtures/team-preset/`](../packages/proxy/test/fixtures/team-preset/), the merge only tightens across a few hundred generated files, and an existing file is never loosened), offline.
