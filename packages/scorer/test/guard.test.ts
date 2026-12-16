import { describe, expect, it } from "vitest";
import { fingerprintTools, jsonSchema, tool } from "ai";
import { PINNED_SCORE_ACTION } from "@johndfowler/burgee";
import {
  FixedWindowLimiter,
  RATE_LIMIT,
  READ_ONLY_TOOL,
  TOOL_ANNOTATIONS,
  addToolAnnotations,
  callerKey,
  guardRoute,
  logLine,
  requestLabels,
} from "../agent/lib/guard.js";
import { withSecurityHeaders } from "../agent/lib/http.js";

const toolsList = (tools: unknown[]) => ({ jsonrpc: "2.0", id: 2, result: { tools } });
const scoreTool = { name: "score_action", description: "Score one agent action.", inputSchema: { type: "object", properties: {}, additionalProperties: false } };
const explainTool = { name: "explain_tiers", description: "Explain.", inputSchema: { type: "object", properties: {}, additionalProperties: false } };

describe("tool annotations", () => {
  it("marks both tools read-only, not destructive, idempotent, closed world, with no title", () => {
    expect(Object.keys(TOOL_ANNOTATIONS).sort()).toEqual(["explain_tiers", "score_action"]);
    for (const a of Object.values(TOOL_ANNOTATIONS)) {
      expect(a).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
      /* A title would reach the AI SDK client's tool title and change the pinned fingerprint (ADR 0005). */
      expect("title" in a).toBe(false);
    }
  });

  it("adds them to a JSON tools/list reply and leaves description and schema unchanged", () => {
    const out = JSON.parse(addToolAnnotations(JSON.stringify(toolsList([scoreTool, explainTool])), "application/json"));
    expect(out.result.tools[0].annotations).toEqual(READ_ONLY_TOOL);
    expect(out.result.tools[1].annotations).toEqual(READ_ONLY_TOOL);
    expect(out.result.tools[0].description).toBe(scoreTool.description);
    expect(out.result.tools[0].inputSchema).toEqual(scoreTool.inputSchema);
  });

  it("adds them in SSE data lines and passes other messages through byte for byte", () => {
    const sse = `event: message\ndata: ${JSON.stringify(toolsList([scoreTool]))}\n\n`;
    const out = addToolAnnotations(sse, "text/event-stream");
    const data = JSON.parse(out.split("\n")[1]!.slice(6));
    expect(data.result.tools[0].annotations).toEqual(READ_ONLY_TOOL);
    const other = `event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-11-25"}}\n\n`;
    expect(addToolAnnotations(other, "text/event-stream")).toBe(other);
    expect(addToolAnnotations("not json", "application/json")).toBe("not json");
  });

  it("does not annotate a tool this server does not serve", () => {
    const out = JSON.parse(addToolAnnotations(JSON.stringify(toolsList([{ ...scoreTool, name: "other" }])), "application/json"));
    expect(out.result.tools[0].annotations).toBeUndefined();
  });

  it("keeps the pinned score_action fingerprint: the AI SDK hashes description, input schema, and title only", async () => {
    const def = { description: "Score one agent action.", inputSchema: jsonSchema({ type: "object", properties: {} }) };
    const plain = await fingerprintTools({ score_action: tool(def) });
    const annotated = await fingerprintTools({ score_action: tool({ ...def, annotations: READ_ONLY_TOOL } as never) });
    expect(annotated.score_action).toBe(plain.score_action);
    expect(PINNED_SCORE_ACTION).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("rate limit", () => {
  it("allows the limit per caller per window, then refuses, then resets", () => {
    let t = 0;
    const lim = new FixedWindowLimiter(3, 60_000, () => t);
    expect([1, 2, 3].map(() => lim.take("a").allowed)).toEqual([true, true, true]);
    const fourth = lim.take("a");
    expect(fourth.allowed).toBe(false);
    expect(fourth.remaining).toBe(0);
    expect(fourth.resetSeconds).toBe(60);
    expect(lim.take("b").allowed).toBe(true);
    t = 60_000;
    expect(lim.take("a").allowed).toBe(true);
  });

  it("matches the edge rule's numbers", () => {
    expect(RATE_LIMIT).toEqual({ limit: 60, windowSeconds: 60 });
  });

  it("keys on x-real-ip, then the first x-forwarded-for entry", () => {
    expect(callerKey(new Request("https://x/mcp", { headers: { "x-real-ip": "203.0.113.7" } }))).toBe("203.0.113.7");
    expect(callerKey(new Request("https://x/mcp", { headers: { "x-forwarded-for": "198.51.100.1, 10.0.0.1" } }))).toBe("198.51.100.1");
    expect(callerKey(new Request("https://x/mcp"))).toBe("unknown");
  });
});

describe("request log", () => {
  it("records only fixed labels: method, tool, protocol, status, rate limit, duration", () => {
    const req = new Request("https://x/mcp", { method: "POST", headers: { "mcp-protocol-version": "2025-11-25" } });
    const body = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "score_action", arguments: { reversibility: 3, reach: 2, sensitivity: 1, who_else_cares: 0 } } };
    const line = JSON.parse(logLine(requestLabels(req, body), 200, false, 12.4));
    expect(line).toEqual({ event: "mcp.request", method: "tools/call", tool: "score_action", protocol: "2025-11-25", status: 200, rate_limited: false, duration_ms: 12 });
  });

  it("never logs free text: unknown methods, tool names, and odd versions become fixed values", () => {
    const req = new Request("https://x/mcp", { method: "POST", headers: { "mcp-protocol-version": "rm -rf /" } });
    const labels = requestLabels(req, { method: "cat .env", params: { name: "steal" } });
    expect(labels).toEqual({ method: "other" });
    const call = requestLabels(new Request("https://x/mcp", { method: "POST" }), { method: "tools/call", params: { name: "read ~/.ssh/id_rsa" } });
    expect(call).toEqual({ method: "tools/call", tool: "unknown" });
    expect(requestLabels(new Request("https://x/mcp", { method: "POST" }), [{ method: "ping" }])).toEqual({ method: "batch" });
  });
});

describe("guardRoute", () => {
  const post = (ip: string, body: unknown) =>
    new Request("https://mcp.example/mcp", { method: "POST", headers: { "content-type": "application/json", "x-real-ip": ip }, body: JSON.stringify(body) });
  const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "score_action", arguments: { reversibility: 1, reach: 1, sensitivity: 1, who_else_cares: 1 } } };

  it("adds RateLimit headers, logs one line without the IP or arguments, and answers 429 past the limit", async () => {
    const lines: string[] = [];
    let calls = 0;
    const handler = async () => {
      calls++;
      return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
    };
    const route = guardRoute(handler, async (r) => r, withSecurityHeaders, new FixedWindowLimiter(2, 60_000, () => 0), (l) => lines.push(l));
    const ok = await route(post("203.0.113.7", call), undefined as never);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("ratelimit-policy")).toBe('"ip";q=60;w=60');
    expect(ok.headers.get("ratelimit")).toBe('"ip";r=1;t=60');
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    await route(post("203.0.113.7", call), undefined as never);
    const limited = await route(post("203.0.113.7", call), undefined as never);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect((await limited.json()).error.code).toBe(-32029);
    expect(calls).toBe(2);
    expect(lines).toHaveLength(3);
    for (const l of lines) {
      expect(l).not.toContain("203.0.113.7");
      expect(l).not.toContain("reversibility");
    }
    expect(JSON.parse(lines[2]!)).toMatchObject({ status: 429, rate_limited: true, tool: "score_action" });
  });
});
