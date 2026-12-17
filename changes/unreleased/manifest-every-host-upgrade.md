---
section: Read before you upgrade
---
- **A failing framework manifest now stops the Claude Code and Codex hooks too.** If your `burgee.json` lists `frameworks` and `burgee drill --check` fails on it, `burgee hook claude` and `burgee hook codex` refuse every pre-action call until it passes, and `burgee acs` refuses to start, as the ACP gate already did. With no `frameworks` block, nothing changes. Run `burgee drill --check burgee.json` before you upgrade a hook install.
