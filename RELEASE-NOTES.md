# burgee 1.4.0 release notes

Released 2026-12-25. Twelve pull requests (#233 to #239, #245, #246, #254 to #256). The full list of changes is in [CHANGELOG.md](CHANGELOG.md#140-2026-12-25); what to act on when upgrading is in [docs/UPGRADING.md](docs/UPGRADING.md#from-130-to-140).

burgee sits between a coding agent and your machine. For each step the agent wants to take, it decides by fixed, written rules whether the step runs, asks you first, or is refused. No artificial intelligence (AI) model picks or lowers that answer, and burgee makes no network calls to decide.

## The short version

- **Security fixes for the Claude Code and Codex hooks.** A review of this release found four ways around them, also present in 1.2.0 and 1.3.0, and five gaps in the scoring rules. All are fixed. If you use the hooks, upgrade.
- **A signed record in more places.** The Claude Code and Codex hooks now keep a decision ledger, as the gate does. Ledger files can be rotated, and exported for someone else to check offline.
- **Two published vulnerabilities covered.** CVE-2026-136998 (Docker Sandboxes) and CVE-2026-135413 (Okta's Model Context Protocol (MCP) server).
- **Stricter rules** for credentials sent in request headers and for switching off endpoint protection.
- **Changed inputs are flagged.** burgee reports a tool call that ran with other inputs than the ones approved.
- **An npm fix.** The gate's 1.3.0 does not install from npm. Use 1.4.0.

Settings files from 1.3.0 still work: this is still settings schema version 1, and every new setting is optional. Nothing scores lower than it did in 1.3.0. Remote scoring (`--remote`) is unchanged.

## Read this before you upgrade

- **The hooks refuse more.** Claude Code's `Grep` and `Glob` are scored like the same search in a shell. `burgee.json` is read from the project folder first, wherever the agent has moved to.
- **Some downloads and requests ask or are refused**: a recursive `wget` that writes into the working folder, a download that lands on a file such as `.git/config`, and a request where any address, in any number form, is off this computer.
- **A command longer than 65,536 characters is refused.** Write large files with the edit tool.
- **`appcmd` listings ask** unless the working folder is a Windows one and the full `C:\Windows\...` path is used.
- **A credential in a request header asks**, even when the request sends no data. A `routineCommands` entry does not lower this. Requests to your own computer and private addresses are unchanged. A host under `scopes.hosts` covers a curl `-H` header with a literal value only; one filled from a variable still asks.
- **Docker Sandboxes' credential approvals file and kit routes are refused**, and so is a request that carries its `proxy-managed` placeholder.
- **Turning off an endpoint agent is refused** (SentinelOne's `sentinelctl`, Microsoft Defender's `mdatp`), and so is backdating a file outside the workspace with `touch`.
- **Okta admin tools always ask**, and are refused in a session where a tool's output carried instructions aimed at the agent. The match is by tool name on any MCP server.
- **A step reported with other inputs than it was approved with can stop the session** (at tier 3 by default).
- **The hooks start writing a ledger if `burgee.json` already sets one.** The file is `<ledger>.hooks.jsonl`. Keep it and the signing keys out of git. `"ledger": false` turns it off.
- **Programs that read burgee's records** may meet a `reviewer` or `hook` field, records without a budget, and the new notice codes `ledger_off` and `params_changed_after_decision`.

## New

- **Rotation:** `ledger.rotateEvery` closes a full ledger file when burgee next starts, and links the new file to it. burgee never deletes a ledger file.
- **Export:** `burgee ledger export <ledger> --out <folder>` copies the ledger and its public keys, never a private key. `burgee ledger verify <folder>` checks the copy offline.
- **Clock check:** `--verify-ledger` says when timestamps go backward. The README shows how to have an outside authority timestamp a ledger.
- **Reviewer label:** a remote answer's record names the reviewer credential that gave it. It is a label for the credential, not for a person.
- **Show the reviewer what will run:** `approvals.display` in `burgee.json` and `BURGEE_APPROVAL_DISPLAY=1` on the viewer, both off by default. Turn the viewer on first.
- **A reminder when there is no ledger:** one line at start. `"ledger": false` or `--quiet` hides it.

## Tests and checks

- The release candidate was scanned with CodeQL and deepsec. The confirmed high findings are fixed, and so are the medium ones but three: two about remote approvals and one in an example app. The [CHANGELOG](CHANGELOG.md#140-2026-12-25) lists both groups under Security.
- The drill, burgee's regression suite, has 220 self-written attack cases (1,278 steps, 9,556 variations) on 2026-12-25. These are regression checks: they show the rules still do what they say. They are not a measure of how much real-world attack activity burgee would stop.
- The [standards page](docs/standards.md#si-force-memo-on-enforcing-existing-law-us-policy) maps the White House SI Force memo of 2026-12-22. It is a self-assessment, not legal advice.

## Install

- npm: `npm i -g @johndfowler/burgee`. Note that `npm i burgee` installs an unrelated project.
- Homebrew, release downloads, and the container image: see the [README](README.md#install), and check a download with [docs/VERIFY.md](docs/VERIFY.md).
