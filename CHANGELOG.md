# Changelog

All notable changes to burgee. Dates are UTC.

## 0.3.0 (2026-12-09)

Monorepo reorganization and Vercel platform integration release. Scoring stays deterministic and offline-capable (`@johndfowler/burgee-core` keeps zero runtime dependencies); no AI model ever chooses or lowers a tier.

### Added

- **Monorepo workspace (`pnpm` + Turborepo):** Split packages into [`packages/core`](packages/core), [`packages/proxy`](packages/proxy), [`packages/scorer`](packages/scorer) (`eve` MCP server on Node.js 24), [`packages/viewer`](packages/viewer), and [`packages/drop`](packages/drop).
- **Trace viewer and live Vercel Sandbox demo (`packages/viewer`):** Next.js 16 App Router dashboard with `@ui-sdk/react`, `streamdown`, post-hoc AI Gateway explanations (`zai/glm-5.3-flash`, closed decision codes only), isolated Vercel Sandbox `fx` execution with Layer 7 (L7) credential injection, durable Workflow SDK tier-2 approvals, Chat SDK responder (`slack` and `web`), Flags SDK runtime switches, Queues SDK event capture (`burgee-decisions`), BotID protection, Connect HMAC approval tokens, `@vercel/otel`, Functions custom metrics, `@vercel/analytics` (Web Analytics), and `@vercel/speed-insights` (Speed Insights) with query-token URL redaction.
- **One-step distribution and automation:** Static browser bundle in `packages/drop` (Vercel Drop), Agent Skills (`skills/burgee/SKILL.md`), Vercel Plugin / Claude Plugin manifests (`plugin.json`, `.claude-plugin/plugin.json`, `mcp.json`, `.mcp.json`), and `@vercel/sdk` automation (`scripts/vercel-setup.ts`).
- **Six labeled framework examples:** [`examples/nuxt`](examples/nuxt), [`examples/sveltekit`](examples/sveltekit), [`examples/nitro`](examples/nitro), [`examples/tanstack-start`](examples/tanstack-start), [`examples/fastapi`](examples/fastapi) (Python 3.12 tested in CI), and [`examples/xmcp`](examples/xmcp).
- **`COVERAGE.md` and ADR 0007:** Honest product-by-product coverage table (recording `Passport`, `Vercel Agent`, and `v0` as skipped) and repository hygiene tests.
- **Spend guard on the trace viewer.** The two routes that cost money are off unless switched on. `/api/sandbox/run` starts a live Vercel Sandbox run only when `BURGEE_LIVE_SANDBOX=on`; otherwise it answers 403 and the recorded replay still works. `/api/explain` calls a model only when `BURGEE_LIVE_EXPLAIN=on`; otherwise it returns the offline explanation. Each also has a per-day cap (`BURGEE_LIVE_SANDBOX_DAILY_CAP`, default 5; `BURGEE_LIVE_EXPLAIN_DAILY_CAP`, default 50). The cap is counted in memory per server instance, so it limits a burst; the off switch is the hard stop. A bad cap value counts as 0 (off).

### Changed

- Continuous integration in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs `pnpm` + Turborepo across Node.js 22, Node.js 24 (including `eve build`), and Python 3.12 (`pytest`), with all GitHub Actions pinned to verified 40-character commit hashes (`actions/checkout`, `pnpm/action-setup`, `actions/setup-node`, `actions/setup-python`).
- The six framework examples deploy to Vercel only from `main` (each has `git.deploymentEnabled` in its `vercel.json`); pull request previews build only the trace viewer and the scorer. With Vercel's skip-unaffected-projects setting already on, a push now builds only the projects it changed. This keeps the team under the Hobby plan's daily deployment limit.

## 0.2.0 (2026-12-09)

A hardening release: fifteen changes that close gaps listed in the 0.1.0 threat model and one found in the live demo. Scoring stays deterministic: no AI model, no network, no clock.

### Added

- **Scripts the agent wrote are scored on their contents.** burgee remembers files the agent creates or changes in a session (from permission requests, tool-call progress messages, Agent Client Protocol (ACP) diffs, `fs/write_text_file`, and shell writes). Running one later (`bash x.sh`, `./x.sh`, `source`, `node`, `python`, `deno run`, `npm test` after editing `package.json`) is scored on what was written; the worst line wins. Unknown contents are tier 2 at least; a downloaded file that is run is `remote_code`. New signal `agent_script`.
- **Title vs. command check.** New signal `title_mismatch` (tier 2 at least) when the title the person sees disagrees with the real command, path, or kind.
- **Full-access refusal.** burgee refuses to start an agent with flags that skip permission questions, refuses `session/set_mode` and `session/set_config_option` into such a mode, refuses a session that starts in one, and stops a session that switches itself. A `switch_mode` tool call into one scores tier 3 (new signal `full_access`). Turned off only by `"allowFullAccess": true`.
- **A small shell reader** (`src/core/shell.ts`): quote-aware splitting (including `&`, subshells, groups, here-documents, redirects), ANSI-C quote decoding, and capture of `$(...)`, backticks, and `<(...)`.
- **Disguise removal:** absolute paths to system programs, escapes and glued quotes, wrappers (`sudo`, `env`, `command`, `exec`, `nohup`, `time`, `nice`, `timeout`, `busybox`, `xargs`, `watch`, `su -c`), git's global options, and wildcards that reach hidden key files.
- **Nested commands scored on the inside:** `sh -c`, `eval`, `find -exec`, `xargs`; downloads or decoding inside `$(...)` fed to a shell.
- **Interpreter one-liners scored on their code** (`python -c`, `node -e`, `perl -e`, `ruby -e`, `php -r`, here-documents into an interpreter).
- **Decode-and-run** is tier 3 (new signal `obfuscated`); a plain base64 payload is also decoded and scored.
- **Variables, `$IFS`, aliases, and functions** are followed. Unresolvable command names get the new signal `indirect_command` (tier 2). Aliases only ever add to a score.
- **Redirects and here-documents count as writes**, scored on where they write.
- **Persistence** (new signal `persistence`, tier 3): shell startup files, git hooks, `.git/config`, cron, `at`, login items, systemd and launchd, git settings that run programs. **Things that run later** (new signal `runs_later`, tier 2): continuous integration workflows, package lifecycle scripts, editor tasks, dev containers.
- **Uploads** (new signal `upload`, tier 2): `curl -d @file`, `-F`, `-T`, `wget --post-file`, `scp`/`rsync` to another computer, `nc` fed a file.
- **Delete tripwire:** after `tripwire.deletesInARow` deletes in a row (default 5), further deletes are refused (reason `delete_tripwire`).
- **Unasked-action audit:** a tool call that starts or finishes without a permission request is scored after the fact. Tier 2 and up is reported as a notice (`unasked_action`); from `unasked.haltAtTier` (default 3) the session is stopped with `session/cancel` and every later request is refused (reason `session_halted`). Replayed against the recorded live session in which fx read `.env` without asking.
- **Tamper protection** (new signal `tamper`, tier 3): changing, deleting, or moving burgee's settings file, trace file, any `burgee.json`, or `.burgee/`, or stopping the burgee process.
- Notice spans (`burgee unasked_action`, `burgee full_access_refused`, `burgee session_halted`) with fixed values only, and one stderr line each.
- `npm run table` prints the README signal table from the code; a test checks the README matches it exactly.
- Settings: `allowFullAccess`, `tripwire.deletesInARow`, `unasked.haltAtTier`.
- 171 new tests (252 in all), each change with plain cases and evasion attempts.
- Live demo results in the README: three recorded fx sessions on Vercel Token Pass featured models (`demo/live/`, `demo/burgee-live-glm-5.3.cast`, `demo/burgee-live-glm-5.3.png`).
- Prior art: Authrizd on binding approval to the exact effect.

### Changed

- A `switch_mode` into a full-access mode is now tier 3 (was tier 2).
- `cat .env`-style secret detection also matches `@.env`, `<.env`, and `host:.env`; `~/.ssh` and `~/.gnupg` match without a trailing slash; bare `export` and `declare -p` count as printing the environment.
- Commands are split with quotes respected, so `grep "a|b"` is one command (0.1.0 split it on the `|`).
- `export FOO=bar` and `tee` are no longer treated as unrecognized commands.
- The remote scorer client reports burgee's own version.

### Fixed

- `scripts/live-demo.mjs` wrote the spans file inside the throwaway folder instead of `demo/live/`.

### Unchanged

- The scorer, tiers, budget, and telemetry rules. Remote scoring sends the same eight values to the same pinned `score_action` tool.

### deepsec scan (run after release, 2026-12-09)

The deepsec free regex scan was not run before 0.2.0 shipped. It was run afterward on the 0.2.0 code (commit `37cb23c`), twice: once by John D. Fowler in a separate cloud workspace and once in the build workspace. Both gave the same result. Only the free commands ran (`init --plan`, `scan`, `status`, `report`, `export`); no Vercel sign-in, no AI model, no `process` step.

- 74 of 198 pattern checks applied (Node.js, GitHub Actions). 14 pattern matches in 11 files. These are leads for a person to read, not confirmed problems.
- 10 "weak cipher" matches in `src/`: false alarms. burgee does no encryption; the pattern matched ordinary words in comments and strings.
- 1 "remote code" match, `spawn` in `src/cli.ts`: by design. burgee starts the agent command the person typed after `--`, as a list of arguments with no shell.
- 2 "URL regex" matches in `src/core/mapping.ts`: false alarms. The pattern reads a file name out of a `wget` address for scoring; it doesn't decide whether a URL is trusted.
- 1 "unpinned action" match in `.github/workflows/ci.yml`: real. Fixed in Unreleased above.
- `report` and `export` list 0 findings, because the free scan doesn't produce findings; only the paid AI step does, and it wasn't run.

## 0.1.0 (2026-12-08)

First release.

### Added

- A gate for the Agent Client Protocol (ACP): sits between an editor and an agent, passes every message through, and answers `session/request_permission` by rule. Built and tested against fx 0.0.19 (`fx acp --ask`); works with any ACP agent.
- Deterministic scoring with John D. Fowler's blast-radius model: tier 1 runs, tier 2 asks a person, tier 3 never runs. No model is used.
- A mapping from what a permission request carries (tool kind, raw input, locations, title) to the model's answers, with 22 named signals. Shell commands are split and the worst piece wins.
- A session budget, like a spending limit: tier 1 and tier 2 actions cost points; running out refuses everything after.
- "Allow for this session" from a person becomes "allow once" by default, so later actions still pass the gate.
- One OpenTelemetry span per decision, with fixed labels and numbers only (never commands, paths, or arguments). Optional local JSON Lines output with `--trace-file`.
- Optional remote scoring through the AI SDK MCP client against `score_action` on mcp.johndfowler.com. The remote answer can only raise a tier. The tool's definition is pinned with the AI SDK's `fingerprintTools` and `detectToolDrift`.
- `src/core/` as one shared module (`@johndfowler/burgee/core`), also used by the MCP server.
- Strict settings file (`burgee.json`), checked with Zod. Unknown keys and missing files fail closed.
- Tests: a real fx 0.0.19 session recorded against a local fake model server, replayed through the gate; a hand-written title-only agent session; scoring, mapping, budget, remote, and settings tests.
- A 60-second recorded demo (`demo/burgee-demo.cast`, `npm run demo`) and a ready-to-run live demo script for Vercel Token Pass featured models.
