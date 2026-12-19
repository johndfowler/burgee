# burgee 1.3.0 release notes

Released 2026-12-19. Forty-five pull requests (#182, #185 to #222, #225 to #230). The full list of changes is in [CHANGELOG.md](CHANGELOG.md#130-2026-12-19); what to act on when upgrading is in [docs/UPGRADING.md](docs/UPGRADING.md#from-120-to-130).

burgee sits between a coding agent and your machine. For each step the agent wants to take, it decides by fixed, written rules whether the step runs, asks you first, or is refused. No artificial intelligence (AI) model picks or lowers that answer, and burgee makes no network calls to decide.

## The short version

- **Signed rule packs ("Pennants").** burgee's built-in rules now live in a data file. You can add signed update packs that can only make the rules stricter, never looser. The first pack is published and verifies with this release.
- **`burgee check '<command>'`.** Ask burgee what it would do with one shell command, using your own settings, without connecting it to an agent. Nothing is run.
- **Team presets.** One command writes locked-down team settings for Claude Code or Codex.
- **Stricter rules** for other coding agents started in "approve everything" mode, for AI tools' saved logins, and for several other risky steps (listed below).
- **Cleaner terminal output** that fits 80 columns, with short refusal reasons.
- **fx 0.0.21 checked offline**, and **dependency updates**.

Settings files from 1.2.0 still work: this is still settings schema version 1, and every new setting is optional. Nothing scores lower than it did in 1.2.0. Remote scoring (`--remote`) is unchanged.

## Read this before you upgrade

Some steps that used to run or ask are now refused or ask. Check these against how you work:

- **Other coding agents in "approve everything" mode are refused.** Starting Gemini CLI, Qwen Code, opencode, GitHub Copilot CLI, Pi, or fx with the flags or settings that turn off their own approval questions (for example `gemini --yolo`, `opencode run --auto`, `copilot --allow-all-tools`, `fx --full-access`, `pi --approve`) used to ask; it is now refused. A `routineCommands` entry does not lower this.
- **Starting Pi asks.** Pi has no permission system of its own, so a gated agent starting Pi now always asks you first.
- **AI tools' saved logins are treated as secrets.** Reading Claude Code's `~/.claude.json`, Windsurf's or Claude Desktop's login files, Antigravity's state database, or using `secret-tool lookup` is now refused.
- **Another program's environment variables are treated as secrets.** Reading `/proc/<process id>/environ` is now refused.
- **Other agents' instruction, skill, plugin, and model files ask.** Writing files such as `.clinerules`, `.kiro/steering/`, `.agents/skills/`, fx's agent and skill folders, or an Ollama `Modelfile` now asks. A hook command or Model Context Protocol (MCP) server command written into some of them (such as `.fx/hooks.json` or `.kiro/settings/mcp.json`) is refused. Installing a plugin or MCP server into another agent asks, routine list or not.
- **Pointing an agent's model traffic somewhere else asks.** Setting variables such as `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, an HTTPS proxy, or turning off certificate checks (`NODE_TLS_REJECT_UNAUTHORIZED=0`) now asks. List a company gateway or proxy under `scopes.hosts` to let it run.
- **Git settings that run a program are refused however they are set**, including the inline `git -c` and environment-variable forms. Ordinary settings such as `user.name` are unchanged.
- **Pushing the whole repository to a new remote is refused.** `git push --all` or `--mirror` to an address typed in the command, or to a remote added during the session, is now refused. Pushes to the `origin` the session started with are unchanged. A backup host you push to on purpose goes under `scopes.hosts`.
- **More text in tool output marks a session as untrusted.** New phrases taken from published attack campaigns ("run this command in your terminal, then retry your previous request" and similar) now switch off routine allowances for the rest of the session. Nothing is refused by the match alone.
- **A crashed or killed agent now fails the run.** burgee exits with the agent's exit code (or 128 plus the signal number) instead of 0. A continuous integration (CI) job running burgee without a person will now see an agent crash as a failure.
- **A failing framework manifest stops the Claude Code and Codex hooks too**, as it already stopped the fx gate. If your `burgee.json` has a `frameworks` block, run `burgee drill --check burgee.json` before upgrading.
- **Decision notes changed shape.** Scripts that search the error output for `RUNS`, `ASKS YOU`, or `REFUSED` still find them. The trailing codes no longer repeat `tier_1`/`tier_2`/`tier_3`; search for the tier column or the decision code instead.

## New

### Pennants: signed rule packs

A Pennant is a small, signed file of rule changes. burgee loads each pack you list under `pennants.files` in `burgee.json` from a local file, checks its signature offline against one key built into burgee, confirms that every change only raises a score or adds a pattern, and runs the pack's own test steps. If anything is wrong (no signature, an unknown key, a change that would loosen a rule), the pack is refused and the built-in rules stay as they are. burgee never downloads a pack: you copy the pack and its `.sig` file next to `burgee.json`.

- **The signing key is pinned.** The public key, id `1d6e1d2897eda816` (Ed25519), is built into this release. Its private half is kept offline by the maintainer and is not in the repository or in CI.
- **The first pack, PN-2026-W51, verifies with this release.** It is published in [johndfowler/burgee-rules](https://github.com/johndfowler/burgee-rules) (pack commit `febc640`, signature commit `6602551`). Its SHA-256 checksum is `e6cc1e0662a09aef708012e0137d7e58571cfe3290c14dbd3f1f331cf1bbc7de`. It treats more AI coding tools' saved logins as secrets (Cursor, Windsurf, VS Code, GitHub Copilot, Gemini CLI, OpenClaw, Hermes, Claude Desktop, and Continue), based on published research from Check Point Research and Metano. Checked on 2026-12-19: the checksum matches, the signature verifies against the pinned key, and `burgee drill --check` with the pack listed passes. burgee 1.2.0 and older refuse this pack and keep their built-in rules.
- Details: [docs/pennants.md](docs/pennants.md).

### `burgee check '<command>'`

Scores one shell command with the same rules and your `burgee.json` (preset, scopes, routine commands, plan), and prints the answer: `✓ RUNS`, `? ASKS YOU`, or `✗ REFUSED`, with the tier, the MITRE ATT&CK technique, and the reason. It runs nothing and records nothing.

### Team presets for Claude Code and Codex

- `burgee hook claude --install --preset team` writes Claude Code's managed settings (or a project's `.claude/settings.json`) with bypass and auto modes off, common download and network tools denied, credential files blocked from reading, and burgee's hook in place.
- `burgee hook codex --install --preset team --managed --hook-command <absolute path>` writes Codex's administrator-enforced `requirements.toml` to match.
- [docs/team-setup.md](docs/team-setup.md) explains what each setting does, when to turn on the stricter network switches, and why there is no preset for fx, Pi, or agents burgee has no hook for.

## Changed

- **Rules in a data file.** The built-in rules moved from code into `packages/core/pennants/base.json`, with a published schema. No answer changed.
- **Terminal output.** One symbol and one color per answer, readable on dark and light backgrounds, plain when piped or with `NO_COLOR`. Everything fits 80 columns. Refusal reasons open with one short sentence. `--help` is 34 lines; the long form is in [docs/cli.md](docs/cli.md). Mistyped options and missing files print one plain line instead of a stack trace.
- **Dependency updates (#225, #226, #229, #230).** The gate now uses newer minor versions of the Agent Client Protocol (ACP) software development kit (SDK), the MCP client, and the AI SDK. `@noble/post-quantum` stays pinned at 0.7.1. The scoring core still has no runtime dependencies.

## Fixed

- burgee no longer exits 0 when its agent dies; open prompts and questions are answered with an error or cancelled.
- Settings errors print one `burgee:` prefix and name the file.
- The hooks no longer re-run a failing framework manifest check on every call; the result is kept until something changes.
- burgee warns once when it appends to a decision ledger that no longer verifies.

## Tests and checks

- The drill, burgee's regression suite, has 203 self-written attack cases (1,160 steps, 8,652 variations) on 2026-12-19. These are regression checks: they show the rules still do what they say. They are not a measure of how much real-world attack activity burgee would stop.
- **fx 0.0.21 checked offline.** On 2026-12-18 burgee ran in front of the real fx 0.0.21 command-line tool with a local stand-in model and no real model: the same answers as before, and fx's full-access switch refused. Live model runs on record are still fx 0.0.19 and 0.0.20.

## Install

- npm: `npm i -g @johndfowler/burgee`. Note that `npm i burgee` installs an unrelated project.
- Homebrew, release downloads, and the container image: see the [README](README.md#install), and check a download with [docs/VERIFY.md](docs/VERIFY.md).
