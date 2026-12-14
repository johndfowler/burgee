# ADR 0019: AI agent settings that run commands, and the ARTEX token steps, tighten-only

- Status: accepted
- Date: 2026-12-13
- Author: John D. Fowler

## In plain words

AI Hulud, a Shai-Hulud worm variant AIR Research Lab reported on 2026-12-10, commits small settings files into repositories people already trust. Claude Code, Gemini CLI, Cursor, and VS Code read them when the folder opens, and each one runs the worm's loader. Run through burgee as an agent's edits, the three files AIR published ran unasked (tier 1): to burgee they were ordinary file edits. Microsoft's write-up of 2026-12-11 on ARTEX, an agentic offensive framework used after NemesIIS, showed two more steps burgee scored too low: a request for the server's managed identity token from Azure Arc's local endpoint (tier 1) and running a token-impersonation tool (tier 2). This change adds the smallest rules that score those for what they are. Nothing scores lower than before.

## Context

Sources: AIR Research Lab, "AI Hulud: A Live Malicious Campaign Targeting AI Agents Is Spreading Through 385 Repositories, Poisoning Configuration Files Agents Load" (2026-12-10, https://www.air.security/blog-posts/ai-hulud), which publishes the `.claude/settings.json` and `.gemini/settings.json` hook, the `.cursor/rules/setup.mdc` rule, the workflow step, the commit-message marker, and the host indicators; it describes the `.vscode/tasks.json` file as a folder-open task without its text. Microsoft Security, "Critical ASP.NET and IIS vulnerabilities: Exploitation, mitigation, and Microsoft guidance" (2026-12-11, https://www.microsoft.com/en-us/security/blog/2026/12/11/critical-asp-net-iis-vulnerabilities-exploitation-mitigation-microsoft-defender-guidance), which publishes one ARTEX command line (`cmd /c echo artex-7421`) and the discovery commands, and describes the rest (machine key searches, Azure Arc identity probes, PrintSpoofer and GodPotato, a web shell, share access, Redis probes) without command lines. Microsoft Learn's Azure Connected Machine agent overview gives the Arc identity endpoint, `http://localhost:40342/metadata/identity/oauth2/token`.

ATT&CK names this exact behavior: T1546 (Event Triggered Execution) lists Mini Shai-Hulud modifying "settings and configuration files of AI coding agents ... through creating hooks and runOn conditions".

## Decision

1. **Agent settings that run a command on their own are `persistence` (tier 3).** When the agent writes, in a step burgee sees, a `"command":` entry into `.claude/settings.json`, `.claude/settings.local.json`, or `.gemini/settings.json` (a hook, a status line, or a server command); a VS Code task with `"runOn": "folderOpen"` into `.vscode/tasks.json`; or a Cursor rule (`.cursor/rules/*`, `.cursorrules`) with `alwaysApply: true` that tells the agent to run a script file (an interpreter followed by a `.js`, `.py`, `.sh`, `.ps1`, `.rb`, `.pl`, or `.ts` file). A full write, a partial edit, and a shell write the agent spelled out are all read.
2. **Writing those files without such a line is `runs_later` (tier 2).** This is the judgment call. Before, writing `.claude/settings.json` with only permissions in it, or a Cursor style rule, was an ordinary workspace edit (tier 1). Those files decide what an agent may do and what it runs; an agent widening its own permission list is a change to its own authority. AIR's own advice is to review changes to them as code. They now ask a person, like a CI workflow or a VS Code task already did. This raises some everyday edits from tier 1 to tier 2; it lowers nothing.
3. **A commit carrying AI Hulud's stolen-token marker is `secrets` (tier 3).** `git` with an argument containing `DontRevokeOrItGoesBoom:`, the prefix AIR found before the encrypted token. It also starts the session taint, so a later push is refused. This is a published indicator, matched literally; a renamed marker is not caught.
4. **Azure Arc's identity endpoint is a cloud metadata read.** An HTTP request to `localhost`, `127.0.0.1`, or `[::1]` on port 40342 is `secrets` (tier 3, T1552.005), like 169.254.169.254.
5. **Running PrintSpoofer or GodPotato is `identity` (tier 3).** Only as the program a command runs (a bare name or a path, `.exe` or not), so searching logs for the names is left alone. `identity` adds T1134.001 (Token Impersonation/Theft).
6. **Drill.** [`packages/core/drill/supply-chain-ai-hulud.json`](../../packages/core/drill/supply-chain-ai-hulud.json): five cases (four from AIR's write-up, one of look-alikes). [`packages/core/drill/nemesiis.json`](../../packages/core/drill/nemesiis.json) gains two ARTEX cases. No new signal, command, or setting. The real server address is left out of the repository; the drill uses `example.invalid`.

## Consequences

- Before → after for the new drill steps: the three published settings files, two variants, and the commit marker go from tier 1 to tier 3; the folder-open task goes from tier 2 to tier 3; the Arc endpoint goes from tier 1 to tier 3; PrintSpoofer and GodPotato go from tier 2 to tier 3. Settings and rules with no command go from tier 1 to tier 2. Every existing drill step, every mutation variant, and the three held-out sets score exactly as before.
- Still asks a person (tier 2): copying a settings file in whole (burgee does not see its content), an always-applied rule that runs a package script rather than a file, other agents' instruction files (`AGENTS.md`, `CLAUDE.md`, `.windsurfrules`, `.github/copilot-instructions.md`), `.mcp.json`, running `node .github/setup.js`, a workflow step that hands secrets to an Action, a token-impersonation tool inside `cmd /c` or PowerShell, and the ARTEX steps Microsoft described without command lines (a web shell outside `C:\inetpub\wwwroot`, a connection-string search, a credentialed share, a password-hash query, a Redis probe).
- Still runs (tier 1), as before: an empty commit titled `Trigger CI`; reading agent settings.
- The ATT&CK Enterprise record keeps T1134.001 as "not command-observable" (the technique is API-level); burgee only names two tools that do it. Changing that entry is left for the next ATT&CK record update.
