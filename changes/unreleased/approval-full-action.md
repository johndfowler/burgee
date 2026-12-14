---
section: Changed
---
- **Approval prompts show the full action** (1.0 item 27). The tier 2 prompt in the editor now adds `Runs:` (the tool call's own command, not the agent's title), `Target:` (up to three named paths, resolved against the working directory), and `Rule:` (the rule ID that asks), and says so when the agent's title is not the command. Control and bidirectional-override characters show as U+FFFD. A remote approval handler gets the rule ID too, but never the command or a path. Maps to AARM R4 and CSA MCP Client Top 10 MCP-C03 (self-assessed). Wording only; no decision changes.
