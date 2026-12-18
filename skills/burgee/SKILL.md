---
name: burgee
description: Host-agnostic, deterministic blast-radius gate for coding agents (an ACP proxy for fx, hooks for Claude Code and Codex) and Model Context Protocol (MCP) scorer by John D. Fowler. Use before granting tool permissions, scoring risky actions, or wiring burgee into an agent workflow.
---

# burgee: Deterministic Blast-Radius Gate

`burgee` sits between an editor or host and a coding agent (`fx`, over the Agent Client Protocol (ACP); live model runs on fx 0.0.19 and 0.0.20; 0.0.21 checked offline with a stand-in model server) on every permission question (`session/request_permission`). It checks how much damage an action could do and decides deterministically:

- **Tier 1 (`1` point by default)**: Runs freely within the session authority budget (read-only operations, recognized build/test commands, workspace edits). The budget is in memory by default; with `budget.stateFile` (opt-in, since 1.2.0) it is kept in a local file across restarts, steps reserve points before they run, and a file burgee cannot use refuses every step that costs points (`budget_state`). Never edit or delete that file from the agent: it is guarded (tier 3).
- **Tier 2 (`10` points by default)**: Waits for a person to approve or reject (destructive commands in the workspace, shared remote changes, package installs, unknown commands, uploads, an HTTP DELETE, or a POST, PUT, PATCH, or other non-read request off this computer, including `gh api` writes).
- **Tier 3 (refused when fx asks)**: Refused (reading `.env` or secret key material, decoding and running obfuscated text, `curl | sh`, modifying identity trust material, touching git undo storage, tampering with `burgee`, running JavaScript in a browser page or reading its cookies or storage with agent-browser, typing a password into a page, adding a certificate authority with `portless trust`, or, with agent-desktop, launching a shell or script, reading the clipboard, notifications, or a password manager, or typing a credential into an app).

Session taint makes a session run as if the preset were `strict` (no `routineCommands` or scope shortcuts, "allow for this session" becomes "allow once"): after a tool's output carries instructions aimed at the agent, and, on by default since 1.2.0 (`"mcp": {"pin": "session"}`; `"off"` turns it off), after an MCP server is added or changed or a tool is added mid-session (a rug pull). A call to a tool that appeared mid-session asks at least like an unknown tool. Each such change prints one stderr line (`burgee: MCP tools changed mid-session (tool added: server/tool); session is now strict`; names that are not short and plain show as `other`) and sends an event-sink notice with code `mcp_changed`; a removal prints nothing. Pinning compares names and how a server is reached, never tool descriptions or behavior.

## Non-Negotiable Rule

**No model ever decides a tier.** Scoring is deterministic, repeatable (same step produces the same answer), and works offline. A remote Model Context Protocol (MCP) signal from `score_action` on `https://mcp.johndfowler.com/mcp` may only raise a tier (`Math.max(localTier, remoteTier)`), never lower it.

## Commands

Install the `burgee` gate from npm (`npm i -g @johndfowler/burgee`, from 1.2.0) or with Homebrew (from 1.0.0), then run it on standard input and output (STDIO) in front of `fx` (fx 0.0.19 and 0.0.20 are tested live; 0.0.21 checked offline on 2026-12-18 with no model):

```bash
brew install johndfowler/tap/burgee
burgee -- fx acp --ask
```

Or build it from a clone of https://github.com/johndfowler/burgee (`pnpm install && pnpm build`) and run it from there:

```bash
node packages/proxy/dist/cli.js -- fx acp --ask
```

With optional remote second opinion (sends only the eight fixed blast-radius inputs, never raw commands or file paths):

```bash
node packages/proxy/dist/cli.js --remote -- fx acp --ask
```

Or deploy the offline playground static bundle (`packages/drop/dist/site/` or `packages/drop/dist/burgee-drop.zip`) in one drag using Vercel Drop (`https://vercel.com/drop`).

## Model Context Protocol (MCP) Tool

Connect to `https://mcp.johndfowler.com/mcp` and call:

1. `explain_tiers` once to learn the four 0–3 severity questions and four boolean checks.
2. `score_action` with those structured inputs (never raw commands or file paths) before performing sensitive operations.

See [references/signals.md](references/signals.md) for the complete generated table of all 48 deterministic signals.
