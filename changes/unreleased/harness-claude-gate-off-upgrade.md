---
section: Read before you upgrade
---
- **Claude Code launches and settings that turn its gate off are refused.** `claude --dangerously-skip-permissions …`, `claude --permission-mode bypassPermissions`, `claude --bare`, `CLAUDE_CODE_SIMPLE=1 claude …`, and `claude --settings '{"disableAllHooks": true}'` asked as an unrecognized command and are now `full_access`, tier 3, even with `claude` on the routine list. A write that sets `"disableAllHooks": true` or `"defaultMode": "bypassPermissions"` in a Claude Code settings file asked and is now tier 3. A write under `.claude/hooks/`, `.claude/agents/`, `.claude/commands/`, or `.claude/skills/` ran at tier 1 and now asks (`runs_later`).
