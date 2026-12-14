/* Optional remote scoring through the AI SDK MCP client (@ai-sdk/mcp createMCPClient, Streamable HTTP)
   against the score_action tool on the blast-radius MCP server (default https://mcp.johndfowler.com/mcp,
   an eve MCP channel on Vercel). Only the eight scorer answers are sent: four small integers and four
   booleans. No title, command, path, or session data leaves the machine.
   The remote tier can raise the local tier, never lower it ("a model may advise; code decides" applies
   to any second opinion). On any error or timeout the local tier stands.
   Before the first call, the tool's definition (description, input schema, title) is fingerprinted with the
   AI SDK's fingerprintTools and compared with a pinned digest using detectToolDrift. If the server ever
   serves a different score_action definition, remote scoring turns off for the rest of the process.
   The AI SDK and its MCP client load on the first remote call, not when burgee starts: most runs never score remotely. */
import { context, trace, SpanStatusCode } from "@opentelemetry/api";
import type { createMCPClient, MCPClient } from "@ai-sdk/mcp";
import type { ToolSet } from "ai";
import type { Answers } from "./core/index.js";
import { startRemoteSpan, VERSION } from "./telemetry.js";

export type RemoteScorer = { score(answers: Answers): Promise<1 | 2 | 3 | undefined>; close(): Promise<void> };

/* fingerprintTools digest of score_action on https://mcp.johndfowler.com/mcp, taken 2026-12-14 from packages/scorer (the
   description says tier 3 is "refused when fx asks"). Before that, from 2026-12-08: QAwz8GLmxGoYkGvhTB8gnwk6ngLAKHwG5HY1yySv4Sw. */
export const PINNED_SCORE_ACTION = "LG2EBh4rDIj-wKGaMRcmTeQ1JH_TN-Pe8GkDhEll-Bs";

export function remoteScorer(url: string, timeoutMs: number, connect?: typeof createMCPClient, pin: string | null = PINNED_SCORE_ACTION, onDrift?: () => void): RemoteScorer {
  let client: Promise<MCPClient> | undefined;
  let checked = pin === null;
  let drifted = false;
  const host = new URL(url).hostname;
  const open = async (): Promise<MCPClient> => {
    const create = connect ?? (await import("@ai-sdk/mcp")).createMCPClient;
    return create({ transport: { type: "http", url, redirect: "error" }, clientName: "burgee", version: VERSION, initializationOptions: { timeout: timeoutMs } });
  };
  const get = () => (client ??= open());
  return {
    async score(answers) {
      if (drifted) return undefined;
      const span = startRemoteSpan(host);
      try {
        const c = await get();
        if (!checked) {
          const { fingerprintTools, detectToolDrift } = await import("ai");
          const tools = (await c.tools()) as ToolSet;
          const current = tools.score_action ? await fingerprintTools({ score_action: tools.score_action }) : {};
          const drift = detectToolDrift(current, { score_action: pin! });
          checked = true;
          if (drift.added.length || drift.removed.length || drift.changed.length) {
            drifted = true;
            onDrift?.();
            throw new Error("tool_drift");
          }
        }
        const r = await context.with(trace.setSpan(context.active(), span), () =>
          c.callTool({ name: "score_action", arguments: { ...answers }, options: { timeout: timeoutMs } }),
        );
        const tier = (r.structuredContent as { tier?: unknown } | undefined)?.tier;
        if (r.isError || (tier !== 1 && tier !== 2 && tier !== 3)) throw new Error("bad_result");
        span.setAttribute("burgee.tier", tier);
        return tier;
      } catch (e) {
        client = undefined;
        const m = e instanceof Error ? e.message : "";
        span.setAttribute("error.type", m === "bad_result" || m === "tool_drift" ? m : "unavailable");
        span.setStatus({ code: SpanStatusCode.ERROR });
        return undefined;
      } finally {
        span.end();
      }
    },
    async close() {
      if (client) await (await client.catch(() => undefined))?.close();
    },
  };
}
