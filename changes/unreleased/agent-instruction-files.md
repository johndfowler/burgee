---
section: Read before you upgrade
---
- **Other agents' instruction and server files that start a program are refused** (1.0 item 2). An MCP server list (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`) with a server `command`, and an instruction file the next agent session reads (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`, `.windsurfrules`, `.windsurf/rules/`) that tells the agent to run a script file, now score `persistence`, tier 3 (they ran or asked before). Any other write to an MCP server list or Windsurf rule asks a person (`runs_later`, was tier 1). Plain prose edits to `AGENTS.md`, `CLAUDE.md`, and Copilot instructions are unchanged (tier 1).
