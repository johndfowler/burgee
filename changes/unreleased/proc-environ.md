---
section: Tightened
---
- **Another process's environment is `secrets`.** A read of `/proc/<pid>/environ` (a number, `self`, `thread-self`, `$PPID`, `$$`, any variable, a glob, or a thread under `task/`), by any reader, a redirect, a read tool (doubled slashes and `..` detours included), or a path inside a script argument, is refused (tier 3) and starts the secret taint; the rotate list names the process environment. CI wrappers strip tokens from the agent's own environment, but the agent runs as the same user and can read its parent's. From [Boston Identity's briefing on the Black Hat USA 2026 talk](https://insights.bostonidentity.com/research/black-hat-usa-2026-11-22-black-hat-usa-2026) (2026-11-22, updated 2026-12-14).
