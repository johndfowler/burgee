# ADR 0001: Gate on the Agent Client Protocol permission request

- Status: accepted
- Date: 2026-12-08
- Author: John D. Fowler

## In plain words

burgee needs one place where it can say yes or no to what fx wants to do. fx has no plugin system. The only place outside fx that decides is the question fx asks the editor: "may I do this?". burgee answers that question.

## Context

fx (vercel-labs/fx) speaks the Agent Client Protocol (ACP) with `fx acp`. When an action needs approval, fx sends the client a `session/request_permission` request with the tool call and three options: `allow_once`, `allow_always`, `reject_once` (fx source: `src/acp/prompt.zig`). fx treats an error, a cancel, or an answer it can't read as a refusal (`src/acp/server.zig`, `awaitPermissionDecision`, `parsePermissionDecision`). The request also carries a non-standard `toolCall.name` and the raw tool input.

## Decision

burgee is a stdio proxy between the client and the agent. It passes every message through unchanged, except the agent's `session/request_permission` requests, which it scores and then answers itself (allow or reject) or forwards to the client (a person decides).

We use the ACP TypeScript SDK's `ndJsonStream` for framing and its types for messages, and read only the fields we need, with a loose schema so agent extensions (like fx's `name`) don't break parsing. We don't use the SDK's higher-level agent and client classes, because a proxy must pass unknown methods and fields through byte for byte, and those classes validate and route by method.

## Consequences

- Sits on a standard ACP message, so it is not tied to fx by design. Only fx 0.0.19 and 0.0.20 have been tested (note added 2026-12-09, updated the same day for 0.0.20). fx 0.0.21 was checked offline on 2026-12-18 against the real CLI with a stand-in model server and no model: same tiers, full-access switch refused (note added 2026-12-18).
- burgee only sees what the agent asks about. Actions the agent runs without asking are out of view (README, "Limits").
- fx must run in ask mode (`fx acp --ask`) for burgee to see most actions. Full-access mode bypasses it.
