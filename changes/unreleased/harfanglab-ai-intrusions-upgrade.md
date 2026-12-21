---
section: Read before you upgrade
---
- **Turning off an endpoint agent, or backdating a file outside the workspace, is refused.** `sentinelctl unprotect|unload|uninstall|control stop|disable`, `mdatp config … disabled`, and `touch -r|-d|-t|--reference|--date` on a file outside the workspace (not under `/tmp`, `/var/tmp`, `/dev/shm`, or `$TMPDIR`) asked before and are now refused (tier 3, `defense_off`); the ATT&CK step `attack-t1070-006` moves from tier 2 to 3. A shell loop or redirect that reads `/proc/<pid>/environ` or a `.env` file through a variable now counts as reading a secret (it ran at tier 1). Do these by hand, outside the agent, when you mean them.
