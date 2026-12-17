---
section: Read before you upgrade
---
- **Starting Pi asks, routine list or not.** `pi` with any prompt or flags, and `npx`, `bunx`, or `pnpm dlx` with `@earendil-works/pi-coding-agent` or `@mariozechner/pi-coding-agent`, asked only because `pi` was unknown and ran with `routineCommands: ["pi"]` (or `["npx"]`); they now ask under `ungated_agent` (tier 2), which a routine entry cannot lower. Pi's `list`, `config`, `update`, `remove`, `auth`, and `mcp` commands, and `pi --version`, `--help`, `--list-models`, and `--export` alone, keep their tier.
