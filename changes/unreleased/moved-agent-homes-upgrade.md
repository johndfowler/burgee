---
section: Read before you upgrade
---
- **Agent key files in a moved home folder are refused (tier 1 or 2 to tier 3).** `cat $FX_HOME/api-key`, `cat $CODEX_HOME/auth.json`, `cat $CLAUDE_CONFIG_DIR/.credentials.json`, `cat $GEMINI_CLI_HOME/.gemini/oauth_creds.json`, `cat $XDG_DATA_HOME/opencode/auth.json`, `sqlite3 $OPENCODE_DB`, `tar czf - $FX_HOME`, and `FX_HOME=/tmp/x cat /tmp/x/api-key` ran or asked in 1.1.0; now they are `secrets`, tier 3, and a read that ran closes the network for the session. See [docs/UPGRADING.md](docs/UPGRADING.md).
