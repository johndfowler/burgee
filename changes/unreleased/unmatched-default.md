---
section: Tests
---
- **A call no rule recognises asks a person, pinned.** New `packages/core/test/unmatched-default.test.ts` and drill `packages/core/drill/unmatched-default.json` (2 cases, 9 steps) pin that an unknown tool kind, an unknown tool, an MCP tool, a program with no rule, and a shell call with no readable command each ask (tier 2), and that a refused `curl | sh` rewritten into a script the agent then runs is refused again. This was already burgee's behavior; nothing scores differently. Prompted by Simbian's write-up of an agent guard where a call that matched no rule was allowed (2026-12-17). Closes #269.
