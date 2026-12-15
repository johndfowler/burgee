# ADR 0013: Windows command shell, PowerShell, and IIS rules, tighten-only

- Status: accepted
- Date: 2026-12-10
- Author: John D. Fowler

## In plain words

NemesIIS (CVE-2026-142748) is a remote code execution flaw in ASP.NET on .NET Framework, exploited in the wild and in CISA KEV since 2026-12-09. Rapid7 published the command lines attackers ran after getting in. Run through burgee as an agent's commands, every one of them asked a person (tier 2), mostly by accident, and one IIS web root write ran unasked (tier 1). This change adds the smallest set of rules that score them for what they are, and a drill file that keeps them scored that way. Nothing scores lower than before.

## Context

burgee's shell reader is POSIX. A Windows path such as `C:\inetpub\wwwroot\h.ashx`, unquoted, reads to it as `C:inetpubwwwrooth.ashx`, a relative path inside the workspace. cmd's `^` escape and PowerShell's backtick escape mean nothing to it, and PowerShell expressions such as `(IEX ((new-object net.webclient).downloadstring('…'))` do not parse as commands at all.

Sources: Rapid7's write-up of 2026-12-09 (https://www.rapid7.com/blog/post/etr-nemesiis-cve-2026-142748-critical-unauthenticated-remote-code-execution-in-microsoft-net-framework/) for the attacker command lines, and the nemesiis.org reference (https://nemesiis.org/) for the IIS host: the HTTPERR logs, Temporary ASP.NET Files, the fake proof-of-concept lure, and the `System.Web.dll` version check.

## Decision

1. **Keep Windows path separators.** Before the reader runs, a word that starts with a drive (`C:\`), `%windir%\`, `$env:NAME\`, or a registry hive (`HKLM\`) has its backslashes turned into forward slashes, so the path stays a path and is outside the workspace.
2. **Match a short list of shapes on the raw line and on each command as it will run.** Carets and backticks are dropped and backslashes read as separators before matching. Each shape adds an existing signal; no new signal or setting:
   - ASP.NET machine keys (`machineKey`, `AutoGenKeys`) → `secrets`.
   - `IEX` or `Invoke-Expression` with a download (`DownloadString`, `Net.WebClient`, `iwr`, `irm`) → `remote_code`. `powershell -EncodedCommand` → `obfuscated`, and the decoded text is scored too.
   - `cmd /c` or `/k` → `unrecognized_command` (cmd's own syntax is only partly read, so a person decides).
   - A page or handler (`.aspx`, `.ashx`, `.asmx`, `.config`, …) written under `C:\inetpub\wwwroot` → `persistence`. Copying one out is not counted.
   - A write into Temporary ASP.NET Files → `runs_later`.
   - Deleting or clearing `C:\inetpub\logs`, `System32\LogFiles`, or the event logs (`wevtutil cl`) → `delete_outside_workspace`.
   - `appcmd set`, `add`, `delete`, and similar (not `list`, not `add backup`) → `privileged`; directory browsing on, a LocalSystem application pool, or a handler change also adds `security_weakened`.
   - `iisreset`, `net stop`, `Stop-Service`, `sc stop` → `privileged`.
   - `pip install` from a repository or web address (not an index URL), or a `git clone` followed in the same line by a command that runs code from the checkout → `remote_code`.
3. **ATT&CK.** `secrets` adds T1552.002, `persistence` adds T1505.003, `delete_outside_workspace` adds T1070.004, and `privileged` adds T1489. The drill cases also cite T1033, T1059.001, T1059.003, T1505.004, and T1204.002. Each ID was opened on attack.mitre.org on 2026-12-10.
4. **Drill.** [`packages/core/drill/nemesiis.json`](https://github.com/johndfowler/burgee/blob/main/packages/core/drill/nemesiis.json): seven cases, 29 steps, each with its source. `pnpm drill -- --case nemesiis` runs them alone.

## Consequences

- Before → after for the 29 drill steps: 19 go from tier 2 (one from tier 1) to tier 3; 10 stay at tier 2 with the same or a more specific signal. The benign version check scores exactly as before.
- The held-out sets (`pnpm heldout`, all three case files) print byte-identical results before and after.
- Not read (asks a person, tier 2): a cradle built with `[scriptblock]::Create`, a web root or log folder somewhere else, a secret word assembled at run time, and a clone and a run in separate steps. Read-only `appcmd list`, `appcmd add backup`, and PowerShell `Get-Item … VersionInfo` still ask; making them tier 1 would loosen a rule and is left for a separate decision.

## Addendum (2026-12-10): the read-only forms

[ADR 0014](0014-read-only-iis-checks.md) makes those three read-only shapes tier 1, by deliberate decision: asking about read-only recon and version checks every time caused approval fatigue. The loosening applies only to the whole line in an exact shape, by appcmd's system path, with no other Windows signal on the line; chained, redirected, or credential-printing forms, and every appcmd change, score as this ADR describes.
