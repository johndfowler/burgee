---
section: Docs
---
- **Team setup: no preset for ACS or for agents burgee has no hook for.** docs/team-setup.md's "Other hosts" section now says so: the agent behind an ACS adapter keeps its own settings, and Gemini CLI, Cursor, opencode, and other coding agents have no burgee hook or adapter yet. burgee sees them only as steps a gated agent takes toward them: starting Gemini CLI or opencode with approvals off is refused, and writing their settings, rules, or MCP server lists asks, or is refused when the file runs a command on its own.
