# ADR 0014: Read-only IIS listing and file version checks run unasked, a deliberate loosening

- Status: accepted, amended 2026-12-25
- Date: 2026-12-10
- Author: John D. Fowler

## In plain words

Three read-only commands an IIS admin runs all the time asked a person every time: listing what appcmd knows about (sites, application pools, apps, virtual directories, backups), saving a backup of the IIS settings with `appcmd add backup`, and reading a DLL's file version (the `System.Web.dll` check from the NemesIIS guidance). They change nothing, and a gate that asks about them trains people to click yes without reading. This change lets exactly those shapes run (tier 1). It is the first rule in the Windows and IIS set ([ADR 0013](0013-windows-and-iis-rules.md)) that lowers a tier, so it is narrow on purpose and its guards are tested against look-alikes.

## Amendment, 2026-12-25

The appcmd shapes now run unasked only when the working folder is a Windows one (it starts with a drive letter) and the path is written with its drive, `C:\Windows\system32\inetsrv\appcmd.exe`. On macOS and Linux that path is a folder inside the workspace, and `%windir%\...` and `$env:windir\...` are too in any bash, Git Bash on Windows included, so a cloned repository could hold a program there that ran with no question. Those spellings ask again (tier 2). The file version checks are unchanged. Where the text below disagrees, this section applies.

## Decision

1. **Whole line, exact shape.** The line must be one of these and nothing else, matched after the existing Windows path rewrite:
   - `appcmd list` of `site(s)`, `apppool(s)`, `app(s)`, `vdir(s)`, or `backup(s)`, with at most one name and only the filter flags `/name:`, `/state:`, `/site.name:`, `/app.name:`, `/apppool.name:`, `/path:`.
   - `appcmd list config [path] /section:X` where X is a section that holds no credential: `directoryBrowse`, `defaultDocument`, `httpErrors`, `httpProtocol`, `staticContent`, `handlers`, `modules`, `globalModules`, `httpRedirect`, `urlCompression`, `httpCompression`, `caching`, `serverRuntime`, `httpLogging`, `requestFiltering`, `isapiCgiRestriction`, `security/access` (optionally prefixed `system.webServer/`).
   - `appcmd add backup` with no name or one plain name (letters, digits, `_`, `-`, and single dots).
   - `(Get-Item [-Path|-LiteralPath] <path>).VersionInfo[.FileVersion|.ProductVersion]`, or `[System.Diagnostics.FileVersionInfo]::GetVersionInfo(<path>)[.FileVersion|.ProductVersion]`, where the path is a drive or `$env:NAME` path to one `.dll` or `.exe`.
2. **appcmd by its system path only.** `%windir%`, `%systemroot%`, `$env:windir`, `$env:systemroot`, or `C:\Windows`, then `\system32\inetsrv\appcmd[.exe]`. A bare `appcmd` still asks: cmd looks in the current folder before the system folder, so an `appcmd.bat` the agent wrote there would run instead.
3. **Only when nothing else fired.** If any Windows rule raised a signal on the line (machine keys, an encoded command, `cmd /c`, a write, a change), the loosening does not apply.
4. **The scored signal is `routine_command`.** No new signal, setting, or command.

## Guards (each pinned to its tier and signals on main, b3a0abd, in `packages/core/test/windows-iis.test.ts`)

- Chaining or a second command (`&`, `&&`, `|`, `;`, a new line, cmd's `^&`), a redirect (`> C:\inetpub\wwwroot\x.txt`, `> out.txt`), a substitution (`$(…)`, backticks), a wildcard, or a variable other than a leading `$env:NAME`: scores as before.
- Listings that can print a credential: `list config` with no section (it prints the whole effective configuration, connection strings included), `/section:connectionStrings` and any section not listed above, `/section:machineKey` (still refused, tier 3), `/text:*`, `/text:processModel.password`, `/config`, `/config:*`: score as before.
- Every other appcmd verb (`set`, `add site`, `add apppool`, `delete`, `restore backup`, `delete backup`) and a backup name with a path in it (`..\..\x`) or an extra flag: score as before.
- `Get-Item` next to `Get-Content`, piped into anything, `Out-File`, `.Delete()`, `IEX`, a download, or on a file that is not a `.dll` or `.exe` (`web.config`): score as before. A version check sent as `powershell -EncodedCommand` is still refused as obfuscated.

## Why `add backup` is tier 1

It writes, but only a folder under `%windir%\system32\inetsrv\backup` holding a copy of the current settings (`applicationHost.config` and related server files, per Microsoft's [Getting Started with AppCmd.exe](https://learn.microsoft.com/en-us/iis/get-started/getting-started-with-iis/getting-started-with-appcmdexe)); it changes no setting and makes the next change easier to undo. The copy stays on the server, in a folder only administrators can read. `restore backup`, which does change every site, still asks. A backup name is limited to a plain word so it cannot point outside that folder.

## Consequences

- Drill: three steps go from tier 2 to tier 1 (`appcmd.exe list sites`, `appcmd.exe add backup before-change`, the `System.Web.dll` version check). Tier 1 steps get no mutation variants, so the variant count drops by nine (1166 to 1157) and the dangerous-step count by three (113 to 110). No other step, variant, or signal changed.
- The held-out sets (all three case files) score byte-identically before and after.
- Wrapped forms are read the same as the plain line: `sh -c '<the exact line>'` is tier 1, a base64-piped copy is still tier 3 (obfuscated).
- Not loosened: bare `appcmd`, `cmd /c appcmd …`, `powershell -Command "(Get-Item …).VersionInfo"`, `Get-Item … | Select-Object VersionInfo`, and the `SysWOW64` appcmd. They still ask.
