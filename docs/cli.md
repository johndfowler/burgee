---
title: Command line
---
# Command line

`burgee --help` prints the short form. This page keeps the long one: every command and option, the self-check, declared plans, and how the decision notes and colors work.

```text
burgee <version>: a host-agnostic blast-radius gate for coding agents.

Before your coding agent does something, burgee checks how much damage it could do,
and stops it past a limit you set.

Usage:
  burgee [options] -- <agent command> [args...]
  burgee -- fx acp --ask
  burgee drill [--framework <id>] [--case <prefix>] [--verbose]
                         Run the bundled attack-chain drill, or a framework record (aarm, acsc-agentic,
                         attack-enterprise, csa-aicm, csa-maestro, csa-redteam), offline. Exit 1 on a miss.
  burgee drill --check [burgee.json]
                         Check the "frameworks" manifest in burgee.json, and that no preset, scope, routine
                         command, or plan in it lowers a tier 3 step. Exit 1 on a failure. For CI.
  burgee hook claude|codex [--config burgee.json] [--no-person]
                         A pre-action hook for Claude Code (PreToolUse) or Codex CLI (PreToolUse, PermissionRequest):
                         reads one hook event as JSON on stdin and answers in the harness's own words (tier 1 no
                         answer, tier 2 ask, tier 3 deny; Codex cannot ask from PreToolUse, so tier 2 is refused
                         there). Fails closed. Setup: docs/harness-hooks.md.
  burgee hook claude --install --preset team (--managed | --project [dir] | --file <path>) [--dry-run]
                         Team setup in one command: Claude Code's own settings (bypass and auto mode off, network
                         tools and credential reads denied, managed hooks only, sandbox on) plus burgee as the hook.
                         Only tightens; shows each change and backs up the old file. docs/team-setup.md.
  burgee hook codex --install --preset team [--managed | --file <path>] [--dry-run] [--hook-command <absolute path>]
                         The same for Codex's requirements.toml (approval, sandbox, and profile allowlists without
                         full access, credential reads and network tools denied, managed network proxy with an
                         empty allowlist, managed hooks only, burgee as the hook). Writing needs an absolute
                         --hook-command; with no target it prints the preset. docs/team-setup.md.
  burgee check [--config burgee.json] [--json] '<command>'
                         Score one shell command with the same rules, burgee.json, and dial as the gate, and print
                         what burgee would do: RUNS, ASKS YOU, or REFUSED, with the ATT&CK row, why, and signals.
                         Runs nothing. Exit 0 runs, 1 asks, 3 refused, 2 usage error. Quote pipes and redirects.
  burgee replay <session.jsonl> [--config burgee.json]
                         Re-score a recorded ACP session through today's rules and settings, offline: what
                         would change, the questions you were asked and which your settings would cover.
  burgee acs --secret-file <file> --key-id <label> [--config burgee.json] [--port 8787]
                         Experimental: answer an OWASP Agent Control Standard (ACS) adapter as its Guardian, over
                         HTTP on loopback. burgee acs --help for the options. Not a conformance claim.

Options:
  --config <file>        Settings file (default: ./burgee.json when it exists)
  --remote               Also ask the scorer server (mcp.johndfowler.com) for a second opinion.
                         It can raise a tier, never lower it. Sends only eight numbers and yes/no answers.
  --no-person            Nobody can answer prompts (for example in CI). Tier 2 is refused.
  --trace-file <file>    Write one OpenTelemetry span per decision to a local JSON Lines file
                         (also turns the decision ledger on beside it: spans.jsonl -> spans.ledger.jsonl)
  --ledger <file>        Keep a signed, hash-chained decision ledger (JSON Lines). Key: <file>.key (mode 0600)
  --verify-ledger <file> Check a ledger by replaying its chain, then exit: 0 when intact, 1 at the first broken record
                         A rotated ledger's closed files beside it are checked too
  --ledger-key <file>    With --verify-ledger: the Ed25519 public key to pin (<ledger>.key.pub)
  --ledger-pq-key <file> With --verify-ledger: the ML-DSA-65 public key to pin (<ledger>.key.mldsa.pub); also
                         requires the ledger to be hybrid (Ed25519+ML-DSA-65), so a downgraded rewrite fails
  --anchor <file>        With --verify-ledger: check every head saved in <file> is still in the ledger, then add the
                         current head. Keep the file where the agent cannot write it
                         On exit, burgee prints the ledger's head hash; copy it off the machine.
  --approval-url <url>   Delegate Tier-2 approvals to a remote HTTPS webhook (or localhost)
  --events-url <url>     Ship closed-set decision and notice events off the hot path
  --quiet                No status line and no decision notes on stderr
                         (same as "quiet": true in burgee.json, or BURGEE_QUIET=1)
  --no-color             No colors (same as NO_COLOR=1)
  -h, --help             Show this help
  -v, --version          Show the version

Self-check (on by default; "selfCheck": false in burgee.json turns it off): burgee pins the SHA-256 of its settings
file and its own program files at start and checks them before each decision. If one changed, it refuses every action
until it is restarted, and records the change in the ledger. It detects changes to itself and fails closed; it is
tamper-resistant only when its files belong to another operating-system user (docs/separate-user.md).

Declared plan (optional, in burgee.json "plan"): a short list of allowed actions for one task, with an
optional expiry, or a signed intent token (intent+jwt) that carries it, verified offline against local public keys.
A token can only narrow what burgee.json allows; an invalid or expired one is ignored and its reason recorded.
A call outside the plan is handed back to you with a plain summary (planned versus actual); after
plan.returnToUser.maxDrift such calls (default 3) the session is stopped. A drift summary is printed at the end.

Decision notes and status line (stderr only; stdout carries the protocol):
  burgee: ✗ REFUSED   tier 3  run a shell command       deny · budget 2/100
                      ATT&CK  T1105 Ingress Tool Transfer →
                              T1059 Command and Scripting Interpreter
                      why     Downloads code and runs it.
  🚩 burgee · standard · 12 ran · 1 waiting · 0 blocked
  Redrawn in place on a terminal, one plain line per change otherwise. The words carry the meaning without colors.
  Colors on a terminal only, or with FORCE_COLOR; NO_COLOR or --no-color turns them off. Basic ANSI colors only,
  picked for 4.5:1 contrast on the background: set BURGEE_THEME=dark or light (or let the terminal's COLORFGBG say).
  Without either, burgee uses bold only, no hue.
```

## Exit codes

| Command | 0 | 1 | 2 |
|---|---|---|---|
| `burgee drill` | every step and variant held | a miss | a usage error (unknown option, missing corpus) |
| `burgee drill --check` | the manifest, the tier 3 check, and every listed [Pennant](pennants.md) passed | a check failed, or a Pennant was refused or missed one of its drill steps | the settings file could not be read |
| `burgee hook` | tier 1, or tier 2 asked | | refused (tier 3, or fail closed) |
| `burgee replay` | replayed | | a usage error or an unreadable file |
| `burgee --verify-ledger` | intact (a clock that went back is only a note) | broken at a record, or between two files | the file could not be read |
| `burgee ledger export` | written, and the ledger verifies | written as found, but the ledger does not verify | a usage error, an unreadable file, or a folder that already exists |
| `burgee ledger verify` | intact | a file, link, signature, or anchor does not match | a usage error or an unreadable file |

A mistyped option or a missing file prints one plain line on stderr and exits 2. It never prints a stack trace.

## On a terminal

- One glyph and one color per verb, in every output: `✓ RUNS`, `? ASKS YOU`, `✗ REFUSED`. The glyph and the word carry the meaning when colors are off.
- `burgee drill` on a terminal prints one line per case and a one-line summary. Piped to a file or another program, or with `NO_COLOR`, it prints the full record, byte for byte the same as `pnpm drill` in a clone. `--verbose` prints every step and variant either way.
- Every decision note row fits 80 columns: the ATT&CK and "why" rows wrap under their label.
