---
section: Read before you upgrade
---
- **Writes to other agents' instruction files ask (tier 1 to tier 2).** A plain edit to `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, or Copilot's instruction files ran at tier 1 in 1.1.0; now any write to those files, `AGENTS.override.md`, `CLAUDE.local.md`, and `.claude/rules/*.md` asks a person (`runs_later`), and `routineCommands` and scopes do not lower it. PowerShell and cmd writers pointed at those files, agent settings and rules, or MCP server lists ask as `runs_later` where they asked as an unrecognized command. Reads and look-alikes are unchanged. An agent that edits its own instruction file as part of its work now asks once per write. See [docs/UPGRADING.md](docs/UPGRADING.md).
