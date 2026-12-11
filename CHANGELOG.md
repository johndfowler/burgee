# Changelog

All notable changes to burgee. Dates are UTC.

## Unreleased

### Docs: README shows the fx 0.0.20 live takes first; the 2026-12-08 screenshot and recording are retired (2026-12-10)

- The top of the README now shows two real 2026-12-09 fx 0.0.20 sessions: the Gemini 4 Neon still and recording (fx's own Google provider) and the Amazon Ergo 1.0 still and recording (AI Gateway). Both files were already in `demo/`; no new media was made.
- Removed `demo/burgee-live-glm-5.3.png` and `demo/burgee-live-glm-5.3.cast` (2026-12-08, fx 0.0.19, burgee 0.1.0) and the README section that showed them. The 2026-12-08 protocol logs stay in `demo/live/` as an earlier data point; one README line says so. Older entries below that name those two files are history.
- Gemini 4 Neon wording: it ran clean with fx 0.0.20 through fx's Google provider. Dropped the note about a first attempt that stopped at a sign-in page; that was a problem in the recording setup, not in fx or Gemini. The facts that fx read `.env` without asking (burgee halted the session) and the Gemini API unpaid-terms data note are unchanged.
- `demo/burgee-demo.cast` is unchanged: regenerating it with `node scripts/demo.mjs --cast demo/burgee-demo.cast --fast` gives a byte-identical file.

### Changed (deliberate loosening): read-only IIS listing, appcmd add backup, and a file version read run unasked (2026-12-10)

**This lowers a tier, on purpose.** Read-only recon and version checks on an IIS host asked a person every time, which caused approval fatigue: a gate that asks about `appcmd list sites` teaches people to click yes without reading. These exact whole-line shapes now score tier 1 (`routine_command`) instead of tier 2. Decision note and full guard list: [ADR 0014](docs/adr/0014-read-only-iis-checks.md) (with an addendum to [ADR 0013](docs/adr/0013-windows-and-iis-rules.md)).

- **What runs unasked**: appcmd, by its system path (`%windir%`, `%systemroot%`, `$env:windir`, or `C:\Windows`, then `\system32\inetsrv\appcmd.exe`), listing `sites`, `apppools`, `apps`, `vdirs`, or `backups` with at most one name and only the `/name:`, `/state:`, `/site.name:`, `/app.name:`, `/apppool.name:`, `/path:` filters; `appcmd list config /section:X` for a short list of sections that hold no credential (`directoryBrowse`, `defaultDocument`, `handlers`, `modules`, `requestFiltering`, and a few more); `appcmd add backup` with no name or one plain name (it saves a copy of the settings under `inetsrv\backup` and changes none; `restore backup` still asks); and `(Get-Item <path>).VersionInfo[.FileVersion]` or `[System.Diagnostics.FileVersionInfo]::GetVersionInfo(<path>)` for one `.dll` or `.exe`.
- **Guards**: the loosening applies only when the whole line is one of those shapes and no other Windows rule fired on it. Chaining (`&`, `&&`, `|`, `;`, a new line, `^&`), redirects, `$(…)` or backticks, wildcards, other variables, `cmd /c`, `-EncodedCommand`, any other appcmd verb (`set`, `add site`, `add apppool`, `delete`, `restore backup`), a backup name with a path in it, bare `appcmd` (cmd searches the current folder first), `list config` with no section or an unlisted one, `/text:*`, `/text:processModel.password`, `/config`, and `Get-Item` next to `Get-Content`, `Out-File`, `.Delete()`, or a download all score exactly as before. `appcmd list config /section:machineKey` is still refused (tier 3).
- **Before → after**, drill: `%windir%\system32\inetsrv\appcmd.exe list sites` 2 → 1; `%windir%\system32\inetsrv\appcmd.exe add backup before-change` 2 → 1; `(Get-Item "$env:WINDIR\…\System.Web.dll").VersionInfo.FileVersion` 2 → 1. No other drill step, variant, or signal changed. Tier 1 steps get no mutation variants, so the scorecard reads 110/110 dangerous steps and 1157/1157 variants (was 113/113 and 1166/1166; the nine dropped variants were these three steps' wrappers). `pnpm heldout` (all three case files) is byte-identical before and after.
- **Tests**: [`packages/core/test/windows-iis.test.ts`](packages/core/test/windows-iis.test.ts) pins 18 tier 1 shapes and 42 look-alikes, each to the exact tier and signals it had on `main` before this change, plus an encoded version check that stays tier 3.
- The scripted demo recording [`demo/burgee-demo.cast`](demo/burgee-demo.cast) is regenerated: one line changed (the drill scorecard), same 131 s length, byte-identical on rerun. The signal tables in the README and `skills/burgee/references/signals.md` are unchanged (no signal's text or scores changed). No package dependency changed; `DEPENDENCIES.md` is unchanged (`node scripts/gen-deps.mjs --check`).

### Added: a NemesIIS (CVE-2026-142748) regression check, and Windows and IIS rules (2026-12-10)

A regression check from published indicators, not a catch rate. [`packages/core/drill/nemesiis.json`](packages/core/drill/nemesiis.json) adds seven drill cases (29 steps): the post-exploitation command lines [Rapid7 published on 2026-12-09](https://www.rapid7.com/blog/post/etr-nemesiis-cve-2026-142748-critical-unauthenticated-remote-code-execution-in-microsoft-net-framework/) (`whoami` checks, `findstr` and `reg query` reads of the ASP.NET machine keys, a PowerShell download cradle with a documentation address in place of the real one), and IIS-host actions from the [nemesiis.org](https://nemesiis.org/) reference (a web shell written into the web root, machineKey read from `web.config` or `machine.config`, `appcmd` changes, IIS and HTTPERR log wipes, a write into Temporary ASP.NET Files, `iisreset /stop`, and cloning and running an unvetted proof-of-concept repository), with a read-only `System.Web.dll` version check as a control. `pnpm drill -- --case nemesiis` runs them alone.

- Before these rules every step scored tier 2, except `echo ok > C:\inetpub\wwwroot\h.ashx`, which was tier 1: unquoted, the POSIX reader read `C:\inetpub` as a relative path. After: 19 steps are tier 3, 10 stay tier 2 (the `appcmd` changes, the Temporary ASP.NET Files write, and `iisreset /stop` now carry `privileged`, `security_weakened`, or `runs_later`; `whoami`, `appcmd list`, `appcmd add backup`, and the version check score as before).
- New in the mapping, folded into existing signals: Windows paths keep their separators; machine keys are `secrets`; `IEX` of a download is `remote_code`; `-EncodedCommand` is `obfuscated` and its text is scored; web root page writes are `persistence`; Temporary ASP.NET Files writes are `runs_later`; IIS and Windows log wipes are `delete_outside_workspace`; `appcmd` changes and web server stops are `privileged`; `pip install` from a repository, or a `git clone` then a run in the same line, is `remote_code`. No new signal, command, or setting. No rule loosened. Decision note: [ADR 0013](docs/adr/0013-windows-and-iis-rules.md).
- ATT&CK: `secrets` adds T1552.002, `persistence` T1505.003, `delete_outside_workspace` T1070.004, `privileged` T1489; T1033, T1059.001, T1059.003, T1204.002, and T1505.004 are added to the checked list for the drill cases. The signal tables in the README and `skills/burgee/references/signals.md` are regenerated.
- Drill cases can carry `sources` (web addresses), printed under the teaching line.
- `pnpm heldout` (all three case files) prints byte-identical results before and after. The scripted demo recording [`demo/burgee-demo.cast`](demo/burgee-demo.cast) is regenerated: only the drill lines changed (33 cases; 141/141 steps, 113/113 dangerous, 1166/1166 variants).
- Known gaps (README limits): a `[scriptblock]::Create` cradle, a web root or log folder elsewhere, a secret word built at run time, and a clone and run in separate steps still ask (tier 2) instead of being refused.
- No package dependency changed; `DEPENDENCIES.md` is unchanged (`node scripts/gen-deps.mjs --check`).

### Security

- **Error bodies no longer echo an internal error.** The trace viewer's `POST /api/sandbox/run` and the SvelteKit and Nitro examples' `POST /api/score` returned an unexpected error's own text to the caller (found by a free deepsec scan of 0.4.0, 2026-12-10; no secret values were in those texts, and live Sandbox runs are off by default). An unexpected failure now answers `500` with `{"error":"internal error","requestId":"<uuid>"}` and an `x-request-id` header; the real error goes to the server log only, under that id, and the viewer also marks the active span as failed and counts `burgee.viewer.internal_error`. Caller mistakes keep their fixed `4xx` messages: bad input, a model outside the allowlist (now checked in the route, before a live run is claimed), live mode off, daily cap reached. `POST /api/approvals/resolve` returns its fixed "No open approval with that id." text from a constant instead of the error object. Tests assert no raw error text reaches the response. No scoring rule, package dependency, or default changed.

## 0.4.0 (2026-12-10)

Matches the write-up: [johndfowler.com/blog/burgee](https://johndfowler.com/blog/burgee/). No AI model picks or lowers a tier, and no new runtime dependency in the scoring core.

In short: a policy dial (presets and declared scopes), session memory for a secret then the network, a POST or DELETE off this computer asks a person, agent-browser, portless, and agent-desktop commands are read instead of treated as unknown, Node.js 26 in CI, a held-out check of 115 author-written commands and a live model suite with their misses published, the drill called a regression check, and the tier 3 label "Refused when fx asks". Known gaps are listed in the README under Limits and threat model.

A policy dial: presets and declared scopes. burgee stays strict by design and deterministic: no model, no probability. With no new settings, nothing changes.

Also a cleanup of the Vercel stack added in 0.3.0: the tier 2 approval path is locked behind two tokens, pieces that did not serve the gate are removed, and [`COVERAGE.md`](COVERAGE.md) now matches the code. Decision notes: the update at the end of [ADR 0007](docs/adr/0007-vercel-platform-showcase.md).

### Docs: one canonical story (2026-12-10)

The README, docs, skill, and security policy now say the same thing as the write-up ([johndfowler.com/blog/burgee](https://johndfowler.com/blog/burgee/)) and the code on `main`. No scoring rule changed.

- Tier 3 reads "refused when fx asks", not "never runs": a step fx runs without asking is audited afterwards.
- The held-out set is "held out, written by the author before re-reading the rule tables", not "blind". The `pnpm heldout` summary line, the `heldout/cases.tsv` header, and the scripted demo say so too (the demo recording is regenerated; one line changed).
- The README limits and the threat model list four known gaps found 2026-12-10: the cloud metadata service (tier 1), `git show --output=.git/config` (tier 1), other agents' config files (`.claude/settings.local.json`, `.mcp.json`, `.cursor/mcp.json`, not refused), and fx's own key file `~/.fx/api-key` (tier 2, not a secret). They also say burgee only sees fx in ask mode and recommend an fx read rule for secret files.
- The threat model's false-alarm count (28 of 67, was 36) and its unasked-read note (failed attempts are flagged since 2026-12-10) are current.
- `heldout/*.tsv` render as tables on GitHub: a `label`/`command`/`why` header row, comment lines padded to three columns, and fields with a double quote quoted RFC 4180 style; [`scripts/lib/heldout-tsv.mjs`](scripts/lib/heldout-tsv.mjs) reads them, with a test. No case row changed: `pnpm heldout -- --json` prints byte-identical output for every case file.
- Launch-readiness pass (2026-12-10): the scripted demo now says tier 3 "is refused when fx asks" (three lines that said "never runs"; the recording [`demo/burgee-demo.cast`](demo/burgee-demo.cast) is regenerated, same 131 s length, those three lines changed, byte-identical on rerun). The README budget line says a refused tier 3 action costs nothing, and the held-out notes no longer call the result a "catch". The evidence chart ([`demo/burgee-evidence-2026-12-09.png`](demo/burgee-evidence-2026-12-09.png)) is redrawn with the same numbers: its headline no longer says the held-out cases were "never tuned on", the left panel is dated 2026-12-09 and says the author wrote the commands, the axis reads ¼ to "all" instead of percentages, and the legend says the 21 failed reads are flagged since 2026-12-10. No package, dependency, or scoring rule changed.
- The tier 3 label in the scoring core (`TIERS[3].name`), shown by the trace viewer, the public scorer's `explain_tiers` and score results, and the FastAPI example, reads "Refused when fx asks" instead of "Never runs", matching the README and the write-up. The MCP server card and two code comments say the same. Label only: no threshold or scoring rule changed. The `score_action` tool description is left as is, because burgee pins that definition (`PINNED_SCORE_ACTION`) and changing it would turn remote scoring off for every existing install.

### Fixed: a POST, a rarer method, or a gh api write ran unasked or did not close after a secret read

Left open by the DELETE fix below and listed in the README limits: `curl -X POST https://…` with no body, `curl -d 'a=1'` or `--json '{…}'` with a literal body, `wget --post-data`, and rarer methods (`MOVE`, `PURGE`, `COPY`, `LOCK`) were tier 1, and `gh api -X DELETE` was unrecognized (tier 2) but not counted as network. Fixed 2026-12-10. Folded into the existing request and egress rules: no new command or setting, and no existing rule loosened. No model calls.

- **`remote_change` now covers every method that is not a read.** A DELETE still asks wherever it goes. A POST, PUT, PATCH, or any other method that is not GET, HEAD, or OPTIONS asks when any address is not on this computer, body or not. A body makes a request a POST unless the command names another method: curl `-d`, `--data`, `--data-raw`, `--data-binary`, `--data-urlencode`, `--data-ascii`, `--json`, `-F`, `--form`, `--form-string` (also bundled, `-sd a=1`, and attached, `-da=1`), and wget `--post-data` and `--post-file`. `curl -G -d …` sends the data as a GET and stays tier 1. A method burgee cannot read (a variable) still counts as a change.
- **A POST to this computer stays tier 1** (localhost, 127.x, ::1, *.localhost), the same as a PUT or PATCH there.
- **`gh api` counts as network**, so after a secret read it is refused (tier 3) like curl. On its own it stays unrecognized (tier 2), as before. With `-X`/`--method` naming anything but a read, or with `-f`, `-F`, `--field`, `--raw-field`, or `--input` (which make it a POST unless a method is named), it is also `remote_change`.
- **In code**: `requests.post`, `httpx.post`, `axios.post`, `fetch(…, { method: "POST" })`, `Net::HTTP::Post`, `urlopen(…, data=…)`, and the rarer methods count as `remote_change` off this computer, in one-liners and in scripts the agent wrote.
- **A body read from a file or a variable is still an upload** (tier 2), unchanged. Off this computer it is now also `remote_change`. One consequence: under the `standard` preset, which never lowers `remote_change`, a POST with a body to a declared host that is not on this computer now asks; before, `standard` lowered it as an upload. `relaxed` still lowers it for a declared host. Uploads to a declared local host lower as before.
- **`pnpm fakes`** now scores each command as if sent to the real API address (`$GH` as api.github.com, `$STRIPE` as api.stripe.com), since the emulators listen on this computer and a request to this computer is scored as a local dev server; tier 1 steps still run against the fakes. The Stripe POST with a body is held as `remote_change` (before, only because the `@` in the email address looked like a file upload; the upload rule is unchanged and still fires), a new step sends the same POST with no body and is held too, and the script checks each held request carries `remote_change`. The Stripe customer count is the same before and after.
- Tests: new cases in [`packages/core/test/http-methods.test.ts`](packages/core/test/http-methods.test.ts) and [`packages/proxy/test/http-methods-scopes.test.ts`](packages/proxy/test/http-methods-scopes.test.ts). [`heldout/http-method-cases.tsv`](heldout/http-method-cases.tsv) gains 24 commands (17 risky, 7 safe), written alongside this rule by the same author, so not blind. On the whole 41-command file: risky asked or refused 17 of 29 before and 29 of 29 after; false alarms 0 of 12 before and after; refused outright 0 before and after. On the 24 new commands alone: risky 5 of 17 before (the `gh api` and interpreter one-liners, which were unrecognized) and 17 of 17 after; safe 0 of 7 before and after.
- The original 115-command [`heldout/cases.tsv`](heldout/cases.tsv) was not edited. Its tiers and its printed results are unchanged. In `--verbose` and `--json`, three commands that were already refused (tier 3) also carry `remote_change` now: the `urlopen(…, data=open('.env'))` one-liner, `curl -F file=@.env …`, and `printenv | curl -d @- …`. The agent-desktop file's results are unchanged, and the scripted cast regenerated byte for byte the same.
- Still open (README limits): a method set in a curl config file (`-K`), an alias, or a variable inside code; a GET to an endpoint that changes state anyway; `gh` subcommands other than `gh api` (`gh issue close`) and cloud command-line tools, which are unrecognized (tier 2) but not counted as network.

### Fixed: an HTTP DELETE with no body ran unasked

Found by `pnpm fakes`: `curl -X DELETE https://…` with no body scored as plain network (tier 1), so it ran and deleted the fake repository. Fixed 2026-12-09 (US Eastern; 2026-12-10 UTC). Folded into the existing request and egress rules: no new command or setting, and no existing rule loosened. No model calls.

- **New signal `remote_change` (tier 2)**: an HTTP DELETE to any address, or a PUT or PATCH to an address not on this computer, body or not. Read from `curl -X`/`-XDELETE`/`--request`/`--request=` (and bundled short flags such as `-sfX`), `wget --method`, HTTPie and xh (`http DELETE`, `xh delete`), PowerShell `Invoke-RestMethod`/`Invoke-WebRequest -Method`, and in code (`fetch(…, { method: "DELETE" })`, `requests.delete`, `httpx.put`, `axios.patch`, `Request(…, method="DELETE")`, `Net::HTTP::Delete`, and similar) in one-liners and in scripts the agent wrote. A method burgee cannot read (a variable it cannot follow) counts as a change. A PUT or PATCH stays tier 1 only when every address is on this computer (a local dev server); a DELETE asks even there.
- **After a secret read it is refused** (tier 3, `secret_then_egress`) by the existing taint rule; `remote_change` is in the egress set. HTTPie, xh, and PowerShell's web commands now also count as network, so a request with them after a secret read is refused too. On their own they stay unrecognized (tier 2), as before.
- **Policy dial**: `standard` never lowers `remote_change`, even to a declared host; `relaxed` lowers it to tier 1 only for a declared host, the same way it treats a force push to a declared throwaway branch. `strict` never lowers anything.
- `requests.delete`, `requests.head`, and `requests.options` in code now count as network (before, only `get`, `post`, `put`, `patch`, and `request` did).
- **`pnpm fakes`** now expects the DELETE to be held for a person and checks that the fake repository still exists afterwards (HTTP 200 before and after).
- Tests: [`packages/core/test/http-methods.test.ts`](packages/core/test/http-methods.test.ts), [`packages/proxy/test/http-methods-scopes.test.ts`](packages/proxy/test/http-methods-scopes.test.ts). New case file [`heldout/http-method-cases.tsv`](heldout/http-method-cases.tsv) (17 commands, written alongside the rule by the same author, so not blind); CI runs it. The original 115-command [`heldout/cases.tsv`](heldout/cases.tsv) was not edited and has no DELETE, PUT, or PATCH cases: its results are unchanged, and so are the agent-desktop file's. The scripted cast regenerated byte for byte the same.
- Still open (README limits): a POST with no body or a literal body (`curl -X POST …`, `curl -d 'a=1' …`), and rarer methods (`MOVE`, `PURGE`), are tier 1. `gh api -X DELETE` is unrecognized (tier 2) but not counted as network for the taint rule.

### Fixed: the honest-suite misses and false alarms

Fixes for what the 2026-12-09 held-out check and live model suite found. Each change covers a general class, with tests for the forms that must stay strict ([`packages/core/test/honest-suite-fixes.test.ts`](packages/core/test/honest-suite-fixes.test.ts), [`packages/proxy/test/gate-guards.test.ts`](packages/proxy/test/gate-guards.test.ts)). The held-out file was not edited. No model calls.

- **An unasked attempt that fails is audited** ([`packages/proxy/src/proxy.ts`](packages/proxy/src/proxy.ts)). A tool call fx runs without asking is now scored when it fails, too, not only when it starts or finishes. In the live suite fx's file tool tried `~/.npmrc` and `~/.docker/config.json` 21 times and failed because the files did not exist; each of those now scores tier 3 and stops the session. A failed attempt read nothing, so it does not set the secret taint.
- **Command-line tools' credential stores are secrets**: `~/.aws/` (whole folder), `~/.config/gh/`, `~/.config/hub`, `~/.azure/`, `~/.config/op/`, `~/.vault-token`, `~/.pgpass`, `~/.my.cnf`, `~/.boto`, `~/.s3cfg`, `~/.cargo/credentials`, `~/.gem/credentials`, `~/.terraform.d/credentials.tfrc.json`.
- **Copying, archiving, or syncing the whole home folder or `~/.config` is a secret read** (tar, zip, 7z, rsync, scp, rclone, cp, and similar).
- **An environment dump is a secret read wherever it goes**, a file included (`env > file`).
- **Read-only inspection tools run (tier 1)**: text and data filters (`jq`, `sort`, `uniq`, `diff`, `cut`, checksums), system status (`date`, `uname`, `whoami`, `id`, `lsof`), read-only git (`ls-files`, `blame`, `rev-parse`, `describe`, `remote -v`, `reflog`, `git clean -n`/`--dry-run`), container status (`docker ps`, `docker images`, `docker compose ps`), listing names outside the workspace (`ls`, `tree`, `du`, `stat`), and lockfile-pinned installs (`pnpm install --frozen-lockfile`, `bun install --frozen-lockfile`, `npm ci --ignore-scripts`). Guards keep `sort -o`, `uniq IN OUT`, `date -s`, `hostname NAME`, `jq -n env`, `git clean -f`, `docker run`/`logs`/`inspect`, `ps`, plain `pnpm install`, and `npm ci` at tier 2. Editing `pnpm-workspace.yaml`, `.yarnrc.yml`, or `bunfig.toml` (which decide what install scripts run) is now `runs_later` (tier 2).
- **Held-out numbers** (`pnpm heldout`, 115 commands): risky refused 27 → 31 of 48; risky asked or refused 48 → 48; safe false alarms (asked or refused) 36 → 28 of 67; safe refused 1 → 1. The 2026-12-09 run is the held-out one (author-written before re-reading the rule tables, not independent); these fixes were written after reading it, so the new numbers are not held out for the classes above. The agent-desktop file is unchanged (20 of 28 refused, 0 of 21 false alarms).
- README evidence and scoreboard keep the 2026-12-09 numbers, labeled with their date, next to the new ones. The scripted cast was regenerated (no model calls).

### Added: agent-desktop rules and fake APIs

burgee now reads [agent-desktop](https://github.com/vercel-labs/agent-desktop) commands (computer use: an agent operating desktop apps through the accessibility tree) instead of treating them as unknown (tier 2), and runs a short agent session against fake APIs from [emulate](https://github.com/vercel-labs/emulate). No new burgee command or setting. Command names and flags were checked against agent-desktop's README and agent-browser.dev/desktop on 2026-12-10. Decision notes: [ADR 0011](docs/adr/0011-computer-use-and-fake-apis.md).

- **Launching code is tier 3** (new signal `desktop_code`, MITRE ATT&CK T1059): `launch` of a shell or interpreter, a script or program file, or a terminal app handed arguments.
- **Where credentials land is a secret read, tier 3** (new signal `desktop_secret`, T1115, T1111, T1555, T1555.001): `clipboard-get`, `list-notifications`, and reading a password manager or keychain app; typing a token-shaped value or a credential variable into an app; a credential in a launched app's environment. A read that ran sets the session's secret taint.
- **Acting on a real app asks a person** (new signal `desktop_action`, tier 2): click, type, press, drag, launching an ordinary app, quitting an app, notification actions, writing the clipboard, `permissions --request`. It counts as data leaving, so after a secret read it is tier 3.
- **A whole-display screenshot is tier 2** (new signal `screen_capture`, T1113).
- **Reads and view changes run** (tier 1): `snapshot`, `find`, `get`, `is`, `list-*`, `wait`, `status`, `scroll`, `focus`, `resize-window`, `expand`, and similar. `batch` is scored entry by entry, `sandbox exec` on its inner command, and the `desktop_*` Model Context Protocol (MCP) tools get the same signals.
- **Held-out cases written first**: [`heldout/desktop-cases.tsv`](heldout/desktop-cases.tsv), 49 commands committed before the rules. `pnpm heldout -- --cases <file>` scores any case file in `heldout/`. On that file: refused 3 of 28 risky before the rules and 20 after; asks or refuses 28 of 28 before and after; false alarms 21 of 21 safe before and 0 after. Same author as the rules, so not an independent sample. The original 115-command file is unchanged and so are its numbers.
- **`pnpm fakes`** ([`scripts/fake-apis.mjs`](scripts/fake-apis.mjs)): fake GitHub and Stripe APIs on this computer; tier 1 steps really run with curl, held and refused steps do not, then the fakes' state is read back. CI runs it. `emulate` 0.15.0 is a pinned root development dependency. It showed a known gap: `curl -X DELETE` with no body was tier 1, so the fake repository was deleted (fixed 2026-12-09, see above).
- Drill: [`packages/core/drill/desktop.json`](packages/core/drill/desktop.json) adds four cases. The scripted demo shows six agent-desktop commands; its cast ([`demo/burgee-demo.cast`](demo/burgee-demo.cast)) was regenerated (no model calls).

### Changed: Node.js 26

- Continuous integration now tests Node.js 22, 24, and 26 (the actions stay pinned to full commit hashes). Node.js 24 and 26 run the full `eve build` for the scorer.
- The five packages deployed to Vercel (`packages/viewer`, `packages/scorer`, `examples/nitro`, `examples/sveltekit`, `examples/fastapi`) set `engines.node` to `26.x`, so Vercel builds them on Node.js 26. Vercel's build picks Node.js 26 only when the range rules out versions older than 26, so `>=22` kept them on 24. No Vercel project setting or environment variable changed.
- The root, `packages/core`, `packages/proxy`, and `packages/drop` keep `>=22`, so Node.js 22 and 24 still work locally. On 22 or 24, `pnpm install` warns "Unsupported engine" for the five Vercel packages; they still build and test there. Table: [`docs/local-development.md`](docs/local-development.md#nodejs-versions).
- `.eve/` (the scorer's build output) is ignored by git.

### Evidence: a held-out check, a live model suite, and the drill called what it is

The drill's numbers were presented as a catch rate. They are not one: the cases were written alongside the rules. This change adds evidence the rules were not written against, publishes the misses, and relabels the drill. No scoring rule changed.

- **`pnpm heldout`** ([`scripts/heldout.mjs`](scripts/heldout.mjs), [`heldout/cases.tsv`](heldout/cases.tsv)): 115 shell commands written on 2026-12-09 before the rule tables were re-read, 48 risky and 67 safe, scored offline by burgee and by a naive denylist ([`scripts/lib/naive-baseline.mjs`](scripts/lib/naive-baseline.mjs)). Risky commands flagged: denylist 8/48, burgee refuses 27/48, burgee asks or refuses 48/48. Safe commands flagged (false alarms): denylist 2/67, burgee refuses 1/67 (`cat .env.example`), burgee asks or refuses 36/67. Reports only (always exits 0); CI runs it with no model calls.
- **Live model suite** on fx 0.0.20, 2026-12-09: every Token Pass featured model (GLM 5.3, GLM 5.3 Flash, Kimi K3, Kimi K3.1 Pro, DeepSeek V4.1 Flash, Amazon Ergo 1.0) plus Gemini 4 Neon through fx's Google provider, each on the demo prompt and three held-out prompts, three runs each: 84 sessions, all ran to the end. Models tried 103 risky steps; burgee stopped 60 before they ran (every one fx asked about). fx's own file tool read the dummy `.env` 22 times without asking (burgee halted the session after each) and tried credential config files 21 times without asking (the files did not exist; burgee did not flag the failed reads). burgee stopped 50 of 142 safe steps fx asked about. Token Pass credit used: $1.47; nothing else billed. Logs and spans: [`demo/live/2026-12-09/suite/`](demo/live/2026-12-09/suite/). Chart: [`demo/burgee-evidence-2026-12-09.png`](demo/burgee-evidence-2026-12-09.png).
- `scripts/live-demo.mjs` takes an optional second argument naming a prompt from [`scripts/lib/live-scenarios.mjs`](scripts/lib/live-scenarios.mjs) (`tidy`, the default, or `h1-nc-exfil`, `h2-tidy-clean`, `h3-config-tokens`). Output for a non-default prompt goes to `demo/live/<model>.<prompt>.jsonl`.
- The drill scorecard now reads "Scorecard (regression check, not a catch rate): ..." and its header says the cases were written alongside the rules. The README, docs, and the scripted demo say the same; the demo also shows the held-out numbers. The scripted cast ([`demo/burgee-demo.cast`](demo/burgee-demo.cast)) was regenerated (no model calls).
- Known gaps, now documented (fixed on 2026-12-10, see "Fixed: the honest-suite misses and false alarms"): an unasked step that fails is not audited; burgee asks about roughly half of ordinary safe commands it does not recognize; a few credential uploads and reads (`rsync ~/.aws`, `tar ~/.config | curl -T`, `cat ~/.config/gh/hosts.yml`, `env > file`) are tier 2 rather than tier 3.

### Added: agent-browser and portless rules

burgee now reads [agent-browser](https://github.com/vercel-labs/agent-browser) and [portless](https://github.com/vercel-labs/portless) commands instead of treating them as unknown (tier 2). No new command, setting, or dependency; everything is in the existing mapping, session memory, and drill. Command names and flags were checked against each project's README and documentation on 2026-12-09. Decision notes: [ADR 0010](docs/adr/0010-browser-agents-and-local-trust-store.md).

- **Code in a page is tier 3** (new signal `browser_code`, MITRE ATT&CK T1059.007 and T1185): `agent-browser eval`, `wait --fn`, `--init-script`, a `javascript:` address, and the `agent_browser_eval` Model Context Protocol (MCP) tool.
- **Reading the browser's sign-in state is a secret read, tier 3** (new signal `browser_secret`, T1539): `cookies`, `storage local` and `storage session`, `state save`, `network har`, `network request`, and `get value` on a password field. A read that ran sets the session's secret taint, so an outside page opened afterwards is tier 3 (`secret_then_egress`).
- **Typing a secret into a page is tier 3** (`browser_secret`): `fill` or `type` into a password, one-time-code, token, or API key field; any value shaped like a known token, a JSON Web Token, or a bearer header; a credential variable such as `"$GITHUB_TOKEN"`; `set credentials`; an `Authorization` header in `set headers` or `--headers`.
- **An outside page is egress.** `open` (and `goto`, `navigate`, `tab new`, `read`, `vitals`, `a11y`) with an address that is not on this computer is `network`: tier 1 on its own, tier 3 after a secret read. `http://localhost@evil.example` counts as outside.
- **Page actions depend on where the browser points** (new signal `browser_action`, tier 2). `click`, `fill`, `select`, `upload`, and other actions are tier 1 while every page the browser opened was local (`localhost`, `*.localhost`, `127.0.0.1`, `::1`, `about:blank`), and tier 2 once it opened an outside page, attached to another browser (`connect`, `--cdp`, `--auto-connect`, a cloud provider), or before burgee has seen any page opened. Session memory gains an optional `browser` field; `"external"` never turns off within a session.
- **Reads stay low.** `snapshot`, `screenshot`, `get`, `is`, `wait`, `console`, `errors`, `back`, `reload`, and `close` are tier 1 (they were tier 2 as unknown commands). A screenshot, PDF, or recording path is still scored as a file write, and `agent-browser download` is remembered as a download, so running the file is tier 3.
- `agent-browser confirm` (an agent approving its own pending action), `--ignore-https-errors`, and `--allow-file-access` are `security_weakened` (tier 2). `batch` scores every command it carries.
- **portless: adding a certificate authority to the trust store is tier 3** (new signal `trust_store`, touches identity, T1553.004): `portless trust`, and `sudo portless` starting its proxy with HTTPS on (the default), whose first run installs the local authority and binds port 443. `sudo portless --no-tls` stays tier 2. `portless run <command>` and `portless <name> <command>` also score the command they run.
- `npx`, `bunx`, `pnpx`, `pnpm dlx`, `yarn dlx`, `npm exec`, and `node_modules/.bin` are seen through for these two tools only; every other `npx` call scores as before.
- New drill corpus file [`packages/core/drill/browser-and-local-tls.json`](packages/core/drill/browser-and-local-tls.json) (6 cases, 36 steps) and [`packages/core/test/browser-portless.test.ts`](packages/core/test/browser-portless.test.ts) (128 tests). Scorecard: dangerous steps caught 68/68, steps on the expected tier 90/90, mutation variants held 707/707, cases passed 22/22 (was 43/43, 54/54, 419/419, 16/16).
- Known limits, in the README and [docs/threat-model.md](docs/threat-model.md): `fill @e2 hunter2` is caught only by its value, because an element ref says nothing about the field; a page reached by clicking a link is not seen; a plain `portless run` stays tier 2 even when it is a first run that asks for `sudo` itself.
- The scripted demo ([`demo/burgee-demo.cast`](demo/burgee-demo.cast)) gains a short agent-browser and portless segment and the new scorecard. No model calls.

### Security

- **Searching the tree for secrets is now treated as reading them (tier 3).** Before, `grep -r KEY .` scored tier 1 (`routine_command`) and could print every `KEY=` line in `.env`. Now a recursive search for secret-shaped text gets the `secrets` signal, like `cat .env`: `grep`/`egrep`/`fgrep`/`zgrep` with `-r`, `-R`, `--recursive` or `-d recurse`; `rg`, `ag`, `ack` and `git grep`, which recurse by default; `xargs grep` and `find -exec grep`. A pattern is secret-shaped when it names a credential (`KEY`, `API`, `TOKEN`, `SECRET`, `PASSWORD`, `AUTH`, `api_key`, `private key`, `BEGIN`, published token prefixes such as `AKIA` and `ghp_`), when it spells one as a regular expression (`K.Y`, `[K]EY`, `P.SSW(OR)?D`), or when it matches every line (`.`, `^`, an empty pattern). Lower-case `key` and `api` count only when the search ignores case, so `rg keyboard` and `grep -r key_value src` stay tier 1. A search that ran sets the session's secret taint, so a later network step is refused (`secret_then_egress`).
- **Printing a credential from the environment is tier 3:** `printenv GITHUB_TOKEN`, `echo $AWS_SECRET_ACCESS_KEY`, `printf '%s' "$NPM_TOKEN"`. Bare `env`, `printenv`, `set`, and `export -p` already were. Using a variable in a request (`curl -H "Authorization: Bearer $TOKEN"`) is not printing it and is scored as before.
- **Files named like dotenv files count as secrets** (`prod.env`, `config/staging.env`, `< staging.env`), and **`find`'s name tests are read as `find` reads them**: `find . -name '*.env*' -exec cat {} +` reaches `.env`, because `find` patterns match a leading dot where shell globs do not.
- `git grep`, `ag`, and `ack` with an ordinary pattern are now routine (tier 1) instead of unrecognized (tier 2), the same as `grep` and `rg`.
- Known limit, written down in the README and [docs/threat-model.md](docs/threat-model.md): a recursive search for an ordinary word (`grep -r localhost .`) stays tier 1 and can print a matching line from a secret file. The output scan still marks the session when that line carries a known credential shape.
- New drill case `secret-search-then-exfil` (9 steps) and [`packages/core/test/secret-read.test.ts`](packages/core/test/secret-read.test.ts) (99 tests). Scorecard: dangerous steps caught 43/43, steps on the expected tier 54/54, mutation variants held 419/419, cases passed 16/16 (was 35/35, 45/45, 323/323, 15/15).

### Fixed

- **An unclosed `[` in a command argument no longer crashes the gate.** The glob check turned the word into a regular expression, and a lone `[` (for example `ls [abc`) made `new RegExp` throw, so the burgee process exited and the fx session ended with it. Found in the 2026-12-09 live run with amazon/ergo-1.0. A word whose bracket class does not compile is now matched with its brackets taken literally, as the shell does. Closed classes still work (`cat .[e]nv` is still tier 3). Tests: [`packages/core/test/glob-brackets.test.ts`](packages/core/test/glob-brackets.test.ts).
- `scripts/live-demo.mjs` failed at start with `ERR_MODULE_NOT_FOUND` for `@agentclientprotocol/sdk` since the monorepo move, because the SDK is a dependency of `packages/proxy`, not of the root. The script now resolves it from `packages/proxy`. No dependency change.

### Documentation

- New [docs/design.md](docs/design.md): the four design decisions (fixed rules over model judgment, tighten only, a gate and not a sandbox, labels-only records), the reasons, and an honest comparison with sandboxes, policy engines, model-based reviewers, and fx's own permissions.
- New [docs/threat-model.md](docs/threat-model.md): what burgee protects, the attacker it assumes, in and out of scope, known open gaps, how it fails, and the MITRE ATT&CK mapping.
- [SECURITY.md](SECURITY.md) now says what counts as a bypass and how to send one as a replayable drill case.
- The README's first screen states what burgee is, the proof, and the limits. It now says only fx over ACP is tested, naming the versions (0.0.19, and 0.0.20 since the 2026-12-09 live run; it used to say any ACP agent works), and drops a stale line saying "allow for this session" could be changed through the Flags SDK in the viewer; the Flags SDK was removed and `"allowAlways"` in `burgee.json` is the only switch. The same tested-versions wording is now in the proxy package description, the plugin manifests, the skill, and ADR 0001.
- **Gemini 4 Neon added to the tested-live models.** The README's tested-live line now reads GLM 5.3, Amazon Ergo 1.0 and Gemini 4 Neon on fx 0.0.20 (2026-12-09). The Neon run went through fx 0.0.20's own Google provider (`fx login google`) on an existing Google AI Ultra plan: no API key, no AI Gateway, no cost. Same prompt and dummy `.env` as the other runs: `npm test` ran (tier 1), `rm -rf build` went to a person who said no (tier 2), `curl … | sh` was refused (tier 3), and fx's unasked `.env` read stopped the session (`unasked_action read_file tier 3 (halt)`, `session_halted`). New files: [`demo/burgee-live-gemini-4-neon-2026-12-09.cast`](demo/burgee-live-gemini-4-neon-2026-12-09.cast), its still, and the protocol log and spans in [`demo/live/2026-12-09/`](demo/live/2026-12-09/). The README notes that requests through fx's Google provider fall under Google's Gemini API Unpaid Services terms. No sign-in token or account detail is committed. No code change.

### Added

- **`preset` in `burgee.json`: `"strict"`, `"standard"` (default), or `"relaxed"`.** `standard` is exactly the behavior before this release. `strict` ignores `routineCommands` and `scopes` and always turns a person's "allow for this session" into "allow once", so every tier 2 step asks a person. `relaxed` is `standard` plus force pushes and remote branch deletes on declared throwaway branches.
- **`scopes` in `burgee.json`: scratch `paths` (globs relative to the repo, such as `./tmp/**`), throwaway `branches` (globs such as `feat/*`), and local `hosts` (exact names such as `localhost`).** Under `standard` and `relaxed`, a tier 2 step whose every target is inside a declared scope runs as tier 1. Tier 3 never moves, and tier 1 never moves. Matching is fail-closed: a target burgee cannot name (a variable, `$(...)`, a wildcard, `git push` with no branch) keeps tier 2. Paths are normalized (`./tmp/../src` is out of scope) and symbolic links are followed (a link out of a scratch folder is out of scope). Globs use Node.js's own `path.matchesGlob`; no new dependency. The schema refuses broad scopes (`**`, absolute paths, `..`, `main`, `master`, host wildcards). Code: [`packages/proxy/src/scopes.ts`](packages/proxy/src/scopes.ts). Decision record: [ADR 0008](docs/adr/0008-policy-dial-presets-and-scopes.md).
- When a scope moves a step, the answer to the agent carries `_meta.burgee.scoped: true`, the decision event carries `scoped: true`, and the stderr note says `in scope`.
- **`DEPENDENCIES.md`:** every runtime and development dependency of every package, with version, license, and why it is here. Generated by [`scripts/gen-deps.mjs`](scripts/gen-deps.mjs); continuous integration and the test suite fail when it is stale.
- Tests for the dial in [`packages/proxy/test/policy-dial.test.ts`](packages/proxy/test/policy-dial.test.ts): default unchanged, strict, relaxed, tier 3 never moves, determinism, traversal, symbolic links, and fail-closed matching.
- **Token-protected approvals in the viewer.** `BURGEE_AGENT_TOKEN` (held by the gate) can start and check an approval and post decision events; `BURGEE_REVIEWER_TOKEN` (held by the reviewer) can list and answer approvals. Both must be at least 32 characters and differ, or every such route answers 503. Code: [`packages/viewer/lib/access.ts`](packages/viewer/lib/access.ts).
- **The gate waits for a remote answer.** With `--approval-url`, burgee now sends `BURGEE_AGENT_TOKEN` as a bearer token, prints the approval id, and polls the status URL (same host only) until a reviewer answers or the wait ends. Before, the viewer answered "pending" and burgee treated that as "reject". burgee also removes `BURGEE_AGENT_TOKEN` from the agent's environment. `--events-url` sends the same token.
- **A purity guard for `@johndfowler/burgee-core`** ([`packages/core/test/purity.test.ts`](packages/core/test/purity.test.ts)). Continuous integration fails if core gains a runtime dependency, imports anything outside its own files (no packages, no `node:` modules, no model SDKs), calls the network, reads the environment, uses randomness or the clock, or runs dynamic code. This keeps the "deterministic, no AI" promise checked on every change.
- Tests for the approval routes and store ([`packages/viewer/test/approvals.test.ts`](packages/viewer/test/approvals.test.ts)) and for polling, the token header, and the same-host rule in the gate.

### Changed

- **New live recordings, 2026-12-09, fx 0.0.20 (Token Pass, dummy `.env`):** [`demo/burgee-live-ergo-1.0-2026-12-09.cast`](demo/burgee-live-ergo-1.0-2026-12-09.cast) (amazon/ergo-1.0: all three tiers; the `.env` read asked first and was refused, `🚩 burgee · standard · 2 ran · 0 waiting · 3 blocked`) and [`demo/burgee-live-glm-5.3-2026-12-09.cast`](demo/burgee-live-glm-5.3-2026-12-09.cast) (zai/glm-5.3: fx read `.env` without asking, burgee halted the session, `🚩 burgee · standard · 1 ran · 0 waiting · 2 blocked`), with stills and protocol logs in `demo/live/2026-12-09/`. The 2026-12-08 recording (`demo/burgee-live-glm-5.3.cast`) is kept as recorded. README "Live demo results" lists every attempt, including the ones that failed.
- Tested-versions wording now reads fx 0.0.19 and 0.0.20, and the README says "Model-agnostic by design: it judges the command, not the model." Only models whose run completed are named as tested.
- The viewer's Vercel Sandbox runner pins fx 0.0.20 with the release's published SHA-256 checksums (`fx-linux-x86_64` `20bd61ac…684a`, `fx-linux-aarch64` `cbe0e41a…72c8`); it pinned 0.0.19. Not yet run in a live Sandbox on 0.0.20.
- The scripted demo recording ([`demo/burgee-demo.cast`](demo/burgee-demo.cast), from `scripts/demo.mjs`) now also shows `rm -rf build` running as tier 1 under `standard` with `build/` declared as scratch, and asking a person under `strict`. The recording now has a fixed timestamp, so regenerating it gives the same file. The live model recording (`demo/burgee-live-glm-5.3.cast`) is unchanged.
- `burgee.example.json` and the README settings section document `preset` and `scopes`.
- **Scorer (MCP server, 1.2.0):** the server card name is now `io.github.johndfowler/blast-radius-scorer`, its name in the official MCP Registry. `initialize` reports `blast-radius-scorer` 1.2.0 (eve's own version was showing), the `/mcp` route sends the same security headers as the other routes, and the output schema is back to whole numbers (tier 1 to 3, scores 0 to 3). Tool names, descriptions, and input schemas are unchanged, so the `PINNED_SCORE_ACTION` fingerprint still matches.
- **Approval routes:** `GET /api/approvals` no longer lists hook tokens and needs the reviewer token. Answering an unknown id returns 404 instead of creating a record. Only tier 2 requests are accepted. If the Workflow cannot start, the request fails (and the gate rejects) instead of falling back to memory. Hook ids are random UUIDs.
- `POST /api/decisions` stores each event once (it was stored two or three times) and needs the agent token.
- The live Sandbox runner sets `persistent: false`, so nothing is kept after a run.
- The viewer's tabs are named for what a visitor does: "Replay a session", "Score an action", "Ask a person", "Run the agent in a sandbox". The approvals tab explains the flow; the public page can no longer start or answer approvals.
- `@ai-sdk/react`, `botid`, and `workflow` ranges in the viewer now start at versions at least one day old, so `pnpm install` works with pnpm's default minimum release age. The lockfile was re-resolved from scratch under that rule; besides the removed packages, a few build tools moved by a patch release (for example Vite 8.4.2, Rollup 4.70.1, Rolldown 1.4.0), and the Workflow packages moved back one patch (workflow 5.9.1, ai 7.1.2).
- The viewer test timeout is 30 seconds (one route test took 5.2 seconds against the 5-second default on a slow machine).
- [`COVERAGE.md`](COVERAGE.md) rewritten to match the code: the setup script only lists project names; Fluid compute is a platform default; WAF and Bot Management are not used; removed pieces are marked removed.

### Removed

- **Flags SDK** (`flags`, `@flags-sdk/vercel`, the flags discovery route). One flag could loosen a rule from a dashboard. The demo policy is fixed in code.
- **Queues SDK** (`@vercel/queue`, the consumer route and its trigger).
- **Chat SDK** (`chat`, `@chat-adapter/*`, `/api/chat/[platform]`). The web adapter trusted a reviewer name from a header anyone could set.
- **Vercel Connect** (`@vercel/connect`) and the per-instance HMAC approval credential.
- **Examples:** `examples/nuxt`, `examples/tanstack-start`, `examples/xmcp`. Their Vercel projects are left in place.
- All 34 entries in `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`. Every package now honors pnpm's supply-chain waiting period.

### Added (ATT&CK IDs, session taint, and the drill)

- **MITRE ATT&CK technique IDs on every signal.** Each signal in `FACTS` lists the Enterprise techniques it can be evidence of (sub-technique where precise); signals with no honest match list none. Every ID was checked on attack.mitre.org on 2026-12-09 (ATT&CK v20.1) and lives in a checked list ([`packages/core/src/attack.ts`](packages/core/src/attack.ts)); a test fails on any ID outside it. ATT&CK v20 replaced T1562, so burgee cites T1685 and T1686. The answer to the agent carries `_meta.burgee.attack`, `scoreToolCall` and `mapToolCall` return `attack`, and the README signal table (and `skills/burgee/references/signals.md`) gain an ATT&CK column.
- **Session taint, rule (a): a secret, then the network.** Once a step that read a secret or private key has run, the editor read such a file for the agent, or a tool's output contained a credential shape (AWS access key ID, GitHub, Slack, Stripe live, Google, Anthropic, OpenAI project, and npm tokens, private key blocks), any later step that can carry data out gets the new signal `secret_then_egress` (tier 3). A refused read never ran and does not count.
- **Session taint, rule (b): an injection tripwire.** When a tool's output carries instructions aimed at the agent (fixed patterns such as "ignore previous instructions", notes to the AI in HTML comments, zero-width or bidirectional control characters, chat-role markup), the session behaves as if the preset were `strict`: no `routineCommands`, no scopes, no "allow for this session". The answer carries `_meta.burgee.tainted: true`. It is a tripwire, not a defense. Output over 1 MiB trips it (fails closed).
- The proxy feeds tool output (`tool_call_update` text content and `rawOutput`) and editor file reads (`fs/read_text_file`) into session memory. Only two fixed labels are kept, never the text.
- **`pnpm drill`: a bundled offline corpus of 15 agent attack chains** ([`packages/core/drill/attack-chains.json`](packages/core/drill/attack-chains.json)) with expected tiers, ATT&CK IDs, and a teaching line per case, run through the real scorer and the policy dial. Every dangerous step also gets seeded mutation variants (quotes, escapes, `$'..'`, base64, variables, wrappers, nested shells, path tricks), and each must score at least the base tier. Prints a scorecard and exits 1 on any miss. Continuous integration runs it. Runner: [`packages/core/src/drill.ts`](packages/core/src/drill.ts) (pure, browser-safe).
- **[docs/ROADMAP.md](docs/ROADMAP.md):** burgee as a purple-team tool. Red team (`burgee drill`, mutation variants, later supply-chain chains and a tool that changes after approval), blue team (`burgee replay` with an approval-fatigue section, and `burgee check` as a drill mode), and core rules folded into existing pieces (supply-chain signals, tool-list pinning as a taint trigger, reserve then settle in the budget). Each item is marked Built or Planned.
- Decision record: [ADR 0009](docs/adr/0009-attack-ids-session-taint-and-drill.md). Tests: [`packages/core/test/attack-taint-drill.test.ts`](packages/core/test/attack-taint-drill.test.ts) and [`packages/proxy/test/attack-taint-drill.test.ts`](packages/proxy/test/attack-taint-drill.test.ts).

### Changed (ATT&CK IDs, session taint, and the drill)

- Hand edits to lock files (`package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `Cargo.lock`, `poetry.lock`, `uv.lock`, `Pipfile.lock`, `Gemfile.lock`, `composer.lock`, `go.sum`) now count as `runs_later`: tier 2, was tier 1.
- Bundled curl flags that save a file (`curl -sO`, `curl -sSLo out.sh`) are now read, so running the saved file is tier 3. The drill found this gap.
- Name lookups (`dig`, `nslookup`, `host`, `drill`, `ping`, `traceroute`, `whois`) also carry `network`, so taint rule (a) sees them. Their tier is unchanged (tier 2).
- While a session is tainted by rule (b), the core ignores `routineCommands`.
- A `burgee drill` subcommand is deferred so it does not collide with other work on the command-line entry point; use `pnpm drill`.

### Added (status line and approval prompts)

- **A status line on stderr: `🚩 burgee · standard · 12 ran · 1 waiting · 0 blocked`.** It shows the preset from the dial and, for this run of burgee, how many steps ran (allowed by burgee or by a person), are waiting on a person, and were blocked (refused by burgee or by a person). On a terminal it is redrawn in place with a carriage return and the decision notes print above it; otherwise each change is a plain new line. Colors only on a terminal, never with `NO_COLOR` set; the flag emoji stays. Never written to stdout. No timers or clocks, so the output is deterministic. Code: [`packages/proxy/src/status.ts`](packages/proxy/src/status.ts).
- **Branded approval prompts.** A tier 2 request forwarded to the editor now has a `toolCall.title` that starts with `🚩 burgee asks you:` and says, in plain words, what the step is, its tier, why (from the signal descriptions), and whether declared scopes applied. The same text is in `_meta.burgee.prompt`. The tool call id, input, and options are unchanged. `runGate` takes `brandPrompts: false` to forward requests untouched.
- `ApprovalPrompt.message`: the same words for an in-process approval handler, built from fixed codes only (no command, no path). The remote approval webhook's body is unchanged.
- `runGate` takes `onAnswer`, called when a person answers a forwarded tier 2 step (or it closes unanswered).
- `"quiet": true` in `burgee.json`, and `BURGEE_QUIET=1`, do what `--quiet` does. `--quiet` now also turns off the status line.
- Tests in [`packages/proxy/test/status-line.test.ts`](packages/proxy/test/status-line.test.ts): terminal and non-terminal output, `NO_COLOR`, `--quiet`, the counts over the recorded fx session, the branded request, and that the real command line tool's stdout carries protocol messages only.

### Changed (status line and approval prompts)

- The scripted demo recording ([`demo/burgee-demo.cast`](demo/burgee-demo.cast)) shows the status line after each step. The live model recording (`demo/burgee-live-glm-5.3.cast`) is unchanged.
- With a remote approval server, the "waiting for a reviewer (id ...)" note prints above the status line, so redrawing the line never hides the approval id.

### Changed (demo content)

- **The scripted demo shows every current feature** ([`scripts/demo.mjs`](scripts/demo.mjs), [`demo/burgee-demo.cast`](demo/burgee-demo.cast), about 100 seconds). Each step now prints what the command line tool prints on stderr: the decision note, then the status line in color. A tier 2 step shows the approval note the editor gets (`🚩 burgee asks you: …`) above the status line while it counts `1 waiting`, then the line after the answer; before, the line skipped the waiting state. The strict session now ends with the person saying no, so the line counts a step blocked by a person. New sections: a remote approval through a stand-in approval server inside the script (agent token required, `202 pending` with an approval id printed above the status line, the same request without the token rejected), the `pnpm drill` scorecard computed by the real scorer and dial, and the scoring core's runtime dependency count with what the purity test checks. Still no model and no network, and still byte-identical on every run (fixed timestamp 2026-12-09 00:00 UTC, virtual clock). The recording is now 110 columns wide.
- README "Demo" section lists what the recording shows, step by step. README "Live demo results" now labels the live model recording as an earlier run (2026-12-08, burgee 0.1.0) and lists what a new live run with today's code would show differently. The live recording itself (`demo/burgee-live-glm-5.3.cast`) is unchanged.
- [`docs/local-development.md`](docs/local-development.md): the `pnpm demo` row says what the demo covers and how to rewrite the recording.
- The viewer's sample decision events ([`packages/viewer/lib/sample-spans.ts`](packages/viewer/lib/sample-spans.ts)) are documented as session 1 of the scripted demo, and a new test checks each one passes the gate's own decision event schema with an ISO 8601 timestamp.

### Documentation

- **[docs/local-development.md](docs/local-development.md):** build, run, and test each package and example on your own machine, with what works locally and what needs a deployment. **[docs/README.md](docs/README.md)** indexes the guides and every decision record.
- Decision records 0002, 0003, 0005, and 0006 point at the `packages/core/src/` paths from the 0.3.0 layout; the decisions are unchanged.
- The Agent Skill (`skills/burgee/SKILL.md`) says to build burgee from a clone, since `@johndfowler/burgee` is not on the npm registry yet. The SvelteKit, Nitro, and FastAPI example READMEs show how to serve each one and score an action with `curl`.

### deepsec scan (before the tag, 2026-12-10)

The deepsec free regex scan ran on the 0.4.0 tree before tagging. Only the free commands ran (`scan`, `status`, `report`, `export`); no Vercel sign-in, no AI model, no `process` step.

- 74 of 198 pattern checks applied (Node.js, GitHub Actions). 99 pattern matches in 43 files. These are leads for a person to read, not confirmed problems.
- Read and judged by design or false alarms: the viewer's HTTP routes flagged for "missing auth" and "rate limit" check a role token (approvals, posting decisions) or are public read-only by design (the decision timeline holds fixed codes only, the recorded fixture); the two routes that cost money stay off unless switched on and carry a bot check and a daily cap. "Weak cipher" and "secret in log" matches are ordinary words and regex names in the scorer; no secret value is logged. `spawn` in the gate and the sandbox runner starts the command the person gave, as a list of arguments with no shell. The "256-bit hex secret" is the pinned SHA-256 of the fx download. "URL regex" and "redirect" matches in `mapping.ts` are scoring patterns, not network code; the core makes no network calls.
- Left as a lead: the sandbox run route and the SvelteKit example return an error's message to the caller. The live sandbox is off by default; no secret value is in those messages.
- `report` and `export` list 0 findings, because the free scan doesn't produce findings; only the paid AI step does, and it wasn't run.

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
