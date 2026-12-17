---
section: Read before you upgrade
---
- **Pi started or set to skip its trust question is refused; its files and installs ask.** `pi -a`, `pi --approve`, `defaultProjectTrust` `always` in `~/.pi/agent/settings.json`, a `true` entry in `~/.pi/agent/trust.json`, reading Pi's `auth.json` or `mcp-auth.json`, and `pi auth print-api-key`/`print-bearer-token` asked (tier 2) or ran with `routineCommands: ["pi"]`; they are now tier 3. A `shellCommandPrefix` in Pi's settings, an MCP server with a command in `.pi/mcp.json`, and a `SYSTEM.md`/`APPEND_SYSTEM.md` that runs a script file are now tier 3. Other writes under `.pi/` (except themes) and `pi install`, `pi mcp add`, and a remote `pi -e` now ask, routine list or not.
