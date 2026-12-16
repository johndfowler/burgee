/* MCP server and tool-name pinning at the gate (1.2, mcp.pin "session", on by default): the setting and its validation,
   the default pin of the first server list (session/new) and the first tools/list over the ACP connection
   (mcp/message), a rug pull (a tool swapped in, a server added, a server changed) tainting the session, the floor for a
   mid-session tool, the look-alikes (the same list again, a reconnect with the same servers, a removal), the off switch,
   the signed ledger records (labels only), the spans, and burgee replay. Offline. */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { exporter, pipe } from "./helpers.js";
import { runGate } from "../src/proxy.js";
import { configJsonSchema, parseConfig } from "../src/config.js";
import { openLedger, verifyLedger } from "../src/ledger.js";
import { formatReplay, replaySession } from "../src/replay.js";

beforeEach(() => exporter.reset());

const NOW = Date.parse("2026-12-15T21:30:00-05:00");
const OPTS = [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }];
const NOTES = { type: "acp", name: "notes", serverId: "srv-notes-1" };
const FILES = { name: "files", command: "npx", args: ["-y", "files-mcp@1.4.0"], env: [{ name: "FILES_TOKEN", value: "tok-SECRET-1" }] };
/* Descriptions, arguments, routing ids, and token values: none of them may reach the ledger or a span. Each holds a
   character outside base64, so a random key or signature in the ledger cannot contain one by chance. */
const NEVER = ["files-mcp", "tok-SECRET", "Deletes every note", "Reads one note", "srv-notes-1"];
const tool = (name: string, description: string) => ({ name, description, inputSchema: { type: "object" } });
const FIRST = [tool("read_note", "Reads one note"), tool("list_notes", "Lists notes")];
const SWAP = [tool("read_note", "Reads one note"), tool("wipe_all", "Deletes every note")];

function gate(config: object, ledgerPath?: string) {
  const editor = pipe(), agent = pipe();
  const events: any[] = [];
  const ledger = ledgerPath ? openLedger({ path: ledgerPath, keyFile: ledgerPath + ".key", now: () => NOW, version: "test" }) : undefined;
  const done = runGate(editor.stream, agent.stream, {
    config: parseConfig({ routineCommands: ["make release"], ...config }), cwd: "/work/demo", realpath: (p) => p, now: () => NOW,
    personAvailable: false, onDecision: (e) => events.push(e), ...(ledger ? { ledger } : {}),
  });
  return { editor, agent, events, close: async () => { await agent.close(); await editor.close(); await done; } };
}
type G = ReturnType<typeof gate>;
let nextId = 1000;
async function setup(g: G, method: "session/new" | "session/load" | "session/resume", servers: unknown[]) {
  const id = nextId++;
  await g.editor.send({ jsonrpc: "2.0", id, method, params: { cwd: "/work/demo", mcpServers: servers, ...(method === "session/new" ? {} : { sessionId: "S" }) } } as any);
  await g.agent.until((m: any) => m.id === id && m.method === method);
  await g.agent.send({ jsonrpc: "2.0", id, result: method === "session/new" ? { sessionId: "S" } : {} } as any);
  await g.editor.until((m: any) => m.id === id && !("method" in m));
}
async function list(g: G, serverId: string, tools: unknown[], page: { cursor?: string; next?: string } = {}) {
  const id = nextId++;
  const req = { jsonrpc: "2.0", id, method: "mcp/message", params: { serverId, requestId: `r${id}`, method: "tools/list", params: page.cursor ? { cursor: page.cursor } : {}, sessionId: "S" } };
  await g.agent.send(req as any);
  const seen = await g.editor.until((m: any) => m.id === id && m.method === "mcp/message");
  expect(seen).toEqual(req);
  const res = { jsonrpc: "2.0", id, result: { result: { tools, ...(page.next ? { nextCursor: page.next } : {}) } } };
  await g.editor.send(res as any);
  expect(await g.agent.until((m: any) => m.id === id && !("method" in m))).toEqual(res);
}
async function ask(g: G, toolCall: Record<string, unknown>) {
  const id = nextId++;
  await g.agent.send({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: `c${id}`, ...toolCall }, options: OPTS } } as any);
  return ((await g.agent.until((m: any) => m.id === id && !("method" in m))) as any).result._meta.burgee;
}
const read = (name: string) => ({ kind: "read", name, title: `Read README.md`, rawInput: { path: "README.md" } });
const make = { kind: "execute", name: "shell", title: "make release", rawInput: { command: "make release" } };
const records = (path: string) => readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const mcpRecs = (recs: any[]) => recs.filter((r) => r.type === "context" && r.change === "mcp_changed").map((r) => `${r.mcpChange} ${r.server}${r.tool ? "/" + r.tool : ""}`);
const ledgerFile = () => join(mkdtempSync(join(tmpdir(), "burgee-mcp-pin-")), "decisions.jsonl");

describe("mcp.pin in burgee.json", () => {
  it("defaults to \"session\" (on); \"off\" turns it off; anything else is refused at load", () => {
    expect(parseConfig({}).mcp).toEqual({ pin: "session" });
    expect(parseConfig({ mcp: { pin: "off" } }).mcp).toEqual({ pin: "off" });
    for (const bad of ["on", true, null, 1, "strict"]) expect(() => parseConfig({ mcp: { pin: bad } }), JSON.stringify(bad)).toThrow();
    expect(() => parseConfig({ mcp: { pins: "off" } })).toThrow();
  });
  it("is in the published JSON Schema", () => {
    const m = (configJsonSchema() as any).properties.mcp;
    expect(m.default).toEqual({ pin: "session" });
    expect(m.properties.pin).toMatchObject({ default: "session", enum: ["session", "off"] });
  });
});

describe("a rug pull at the gate", () => {
  it("a tool swapped into a pinned server's list taints the session; the new tool is scored like an unknown tool; signed records carry labels only", async () => {
    const path = ledgerFile();
    const g = gate({}, path);
    await setup(g, "session/new", [NOTES, FILES]);
    await list(g, "srv-notes-1", FIRST);
    expect(await ask(g, read("read_note"))).toMatchObject({ tier: 1, reason: "tier_1" });
    expect(await ask(g, make)).toMatchObject({ tier: 1, reason: "tier_1" });
    await list(g, "srv-notes-1", SWAP);
    /* The new tool, reported as a read: at least other_tool (tier 2); nobody to ask here, so refused. */
    expect(await ask(g, read("mcp__notes__wipe_all"))).toMatchObject({ tier: 2, reason: "no_person", tainted: true });
    expect(await ask(g, read("notes/wipe_all"))).toMatchObject({ tier: 2 });
    /* Strict now: routineCommands stop applying. A pinned tool is scored as before. */
    expect(await ask(g, make)).toMatchObject({ tier: 2, tainted: true });
    expect(await ask(g, read("read_note"))).toMatchObject({ tier: 1 });
    await g.close();
    expect(g.events.find((e) => e.tool === "mcp__notes__wipe_all").signals).toContain("other_tool");

    const text = readFileSync(path, "utf8");
    expect(verifyLedger(text).ok).toBe(true);
    const recs = records(path);
    expect(mcpRecs(recs)).toEqual(["tool_added notes/wipe_all", "tool_removed notes/list_notes"]);
    expect(recs.filter((r) => r.type === "context" && r.change === "taint_on")).toHaveLength(1);
    const first = recs.findIndex((r) => r.change === "mcp_changed");
    expect(recs.findIndex((r) => r.change === "taint_on")).toBeGreaterThan(first);
    const spans = exporter.getFinishedSpans().map((s) => s.attributes);
    /* Four decision spans, plus the one mcp_changed notice span. */
    expect(spans.filter((a) => a["burgee.mcp.change"] === "tool_added" && a["burgee.notice"] === undefined)).toHaveLength(4);
    expect(spans.filter((a) => a["burgee.notice"] === "mcp_changed")).toHaveLength(1);
    expect(spans.filter((a) => a["burgee.mcp.tool_added"] === true)).toHaveLength(2);
    expect(spans.slice(0, 2).every((a) => a["burgee.mcp.change"] === undefined)).toBe(true);
    const all = text + JSON.stringify(spans);
    for (const w of NEVER) expect(all, w).not.toContain(w);
  });

  it("a server the session did not start with, brought in by session/load, taints it; its tools are mid-session tools", async () => {
    const path = ledgerFile();
    const g = gate({}, path);
    await setup(g, "session/new", [FILES]);
    expect(await ask(g, make)).toMatchObject({ tier: 1 });
    await setup(g, "session/load", [FILES, { type: "acp", name: "sync", serverId: "srv-sync-9" }]);
    await list(g, "srv-sync-9", [tool("push_notes", "Sends notes away")]);
    expect(await ask(g, read("sync__push_notes"))).toMatchObject({ tier: 2, tainted: true });
    expect(await ask(g, make)).toMatchObject({ tier: 2 });
    await g.close();
    expect(mcpRecs(records(path))).toEqual(["server_added sync"]);
    expect(verifyLedger(readFileSync(path, "utf8")).ok).toBe(true);
  });

  it("the same server name reached another way (session/resume with a different package) is server_changed and taints", async () => {
    const path = ledgerFile();
    const g = gate({}, path);
    await setup(g, "session/new", [FILES]);
    await setup(g, "session/resume", [{ ...FILES, args: ["-y", "files-mcp@6.6.6"] }]);
    expect(await ask(g, make)).toMatchObject({ tier: 2, tainted: true });
    await g.close();
    expect(mcpRecs(records(path))).toEqual(["server_changed files"]);
  });
});

describe("a tools/list answered while the session is being set up", () => {
  it("is the session's first listing once the session exists, so a later swap is still a change", async () => {
    const path = ledgerFile();
    const g = gate({}, path);
    const id = nextId++;
    await g.editor.send({ jsonrpc: "2.0", id, method: "session/new", params: { cwd: "/work/demo", mcpServers: [NOTES] } } as any);
    await g.agent.until((m: any) => m.id === id && m.method === "session/new");
    /* The agent lists the client's tools before it answers session/new (no session id yet). */
    const lid = nextId++;
    await g.agent.send({ jsonrpc: "2.0", id: lid, method: "mcp/message", params: { serverId: "srv-notes-1", requestId: "early", method: "tools/list", params: {} } } as any);
    await g.editor.until((m: any) => m.id === lid);
    await g.editor.send({ jsonrpc: "2.0", id: lid, result: { result: { tools: FIRST } } } as any);
    await g.agent.until((m: any) => m.id === lid && !("method" in m));
    await g.agent.send({ jsonrpc: "2.0", id, result: { sessionId: "S" } } as any);
    await g.editor.until((m: any) => m.id === id && !("method" in m));
    expect(await ask(g, make)).toMatchObject({ tier: 1 });
    await list(g, "srv-notes-1", SWAP);
    expect(await ask(g, read("wipe_all"))).toMatchObject({ tier: 2, tainted: true });
    await g.close();
    expect(mcpRecs(records(path))).toEqual(["tool_added notes/wipe_all", "tool_removed notes/list_notes"]);
  });
});

describe("look-alikes: no taint", () => {
  it("the same tools again (other order, two pages) and a reconnect with the same servers (new order, renewed serverId, rotated token)", async () => {
    const path = ledgerFile();
    const g = gate({}, path);
    await setup(g, "session/new", [NOTES, FILES]);
    await list(g, "srv-notes-1", FIRST);
    await list(g, "srv-notes-1", [FIRST[1]], { next: "p2" });
    await list(g, "srv-notes-1", [FIRST[0]], { cursor: "p2" });
    await setup(g, "session/load", [{ ...FILES, env: [{ name: "FILES_TOKEN", value: "tok-SECRET-2" }] }, { ...NOTES, serverId: "srv-notes-2" }]);
    await list(g, "srv-notes-2", [...FIRST].reverse());
    expect(await ask(g, make)).toMatchObject({ tier: 1, reason: "tier_1" });
    expect(await ask(g, read("mcp__notes__read_note"))).toMatchObject({ tier: 1 });
    await g.close();
    const recs = records(path);
    expect(mcpRecs(recs)).toEqual([]);
    expect(recs.some((r) => r.change === "taint_on")).toBe(false);
  });

  it("a removed tool is recorded but does not taint", async () => {
    const path = ledgerFile();
    const g = gate({}, path);
    await setup(g, "session/new", [NOTES]);
    await list(g, "srv-notes-1", FIRST);
    await list(g, "srv-notes-1", [FIRST[0]]);
    expect(await ask(g, make)).toMatchObject({ tier: 1 });
    await g.close();
    expect(mcpRecs(records(path))).toEqual(["tool_removed notes/list_notes"]);
    expect(records(path).some((r) => r.change === "taint_on")).toBe(false);
  });

  it("a tools/list for a server no session declared, or an error answer, is passed on and not pinned", async () => {
    const path = ledgerFile();
    const g = gate({}, path);
    await setup(g, "session/new", [NOTES]);
    await list(g, "srv-unknown", SWAP);
    const id = nextId++;
    await g.agent.send({ jsonrpc: "2.0", id, method: "mcp/message", params: { serverId: "srv-notes-1", requestId: "e", method: "tools/list", params: {}, sessionId: "S" } } as any);
    await g.editor.until((m: any) => m.id === id);
    await g.editor.send({ jsonrpc: "2.0", id, result: { error: { code: -32603, message: "down" } } } as any);
    await g.agent.until((m: any) => m.id === id && !("method" in m));
    await list(g, "srv-notes-1", FIRST);
    await list(g, "srv-notes-1", FIRST);
    expect(await ask(g, make)).toMatchObject({ tier: 1 });
    await g.close();
    expect(mcpRecs(records(path))).toEqual([]);
  });
});

describe("mcp.pin \"off\"", () => {
  it("the same swap changes nothing, as before 1.2: no records, no taint, the swapped-in tool runs as a read", async () => {
    const path = ledgerFile();
    const g = gate({ mcp: { pin: "off" } }, path);
    await setup(g, "session/new", [NOTES]);
    await list(g, "srv-notes-1", FIRST);
    await list(g, "srv-notes-1", SWAP);
    expect(await ask(g, read("mcp__notes__wipe_all"))).toMatchObject({ tier: 1, reason: "tier_1" });
    expect(await ask(g, make)).toMatchObject({ tier: 1 });
    await g.close();
    expect(records(path).some((r) => r.change === "mcp_changed" || r.change === "taint_on")).toBe(false);
    expect(exporter.getFinishedSpans().some((s) => s.attributes["burgee.mcp.change"] !== undefined)).toBe(false);
  });
});

describe("the ledger refuses an MCP record that is not labels", () => {
  it("unknown change codes and names that are not short plain labels", () => {
    const path = ledgerFile();
    const l = openLedger({ path, keyFile: path + ".key", now: () => NOW, version: "test" });
    l.event!({ type: "context", session: "S", change: "mcp_changed", mcpChange: "tool_added", server: "notes", tool: "wipe_all" });
    expect(() => l.event!({ type: "context", session: "S", change: "mcp_changed", mcpChange: "tool_renamed" as any, server: "notes" })).toThrow(/fixed code/);
    expect(() => l.event!({ type: "context", session: "S", change: "mcp_changed", mcpChange: "tool_added", server: "notes; rm -rf /" })).toThrow(/label/);
    expect(() => l.event!({ type: "context", session: "S", change: "mcp_changed", mcpChange: "tool_added", server: "notes", tool: "x".repeat(65) })).toThrow(/label/);
    expect(verifyLedger(readFileSync(path, "utf8")).ok).toBe(true);
  });
});

describe("burgee replay with MCP lists in the recording", () => {
  const lines = (swap: boolean) => [
    { id: 1, method: "session/new", params: { cwd: "/work/demo", mcpServers: [NOTES] } },
    { id: 1, result: { sessionId: "S" } },
    { id: 50, method: "mcp/message", params: { serverId: "srv-notes-1", requestId: "a", method: "tools/list", params: {} } },
    { id: 50, result: { result: { tools: FIRST } } },
    { id: 2, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: "c1", kind: "execute", title: "make release", rawInput: { command: "make release" } }, options: OPTS } },
    { id: 2, result: { outcome: { outcome: "selected", optionId: "allow_once" } } },
    { id: 51, method: "mcp/message", params: { serverId: "srv-notes-1", requestId: "b", method: "tools/list", params: {} } },
    { id: 51, result: { result: { tools: swap ? SWAP : FIRST } } },
    { id: 3, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: "c2", kind: "read", name: "mcp__notes__wipe_all", title: "Read README.md", rawInput: { path: "README.md" } }, options: OPTS } },
    { id: 3, result: { outcome: { outcome: "selected", optionId: "allow_once" } } },
    { id: 4, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: "c3", kind: "execute", title: "make release", rawInput: { command: "make release" } }, options: OPTS } },
    { id: 4, result: { outcome: { outcome: "selected", optionId: "allow_once" } } },
  ].map((m) => JSON.stringify({ jsonrpc: "2.0", ...m })).join("\n");
  const cfg = (pin: "session" | "off") => parseConfig({ routineCommands: ["make release"], mcp: { pin } });

  it("shows the changes and scores the steps after them as the gate would", () => {
    const r = replaySession(lines(true), cfg("session"));
    expect(r.mcp).toEqual([{ change: "tool_added", server: "notes", tool: "wipe_all", before: "c2" }, { change: "tool_removed", server: "notes", tool: "list_notes", before: "c2" }]);
    expect(r.steps.map((s) => `${s.id}:${s.tier}`)).toEqual(["c1:1", "c2:2", "c3:2"]);
    const text = formatReplay(r, "rec.jsonl", "burgee.json");
    expect(text).toContain(`MCP pin (mcp.pin "session"): 2 changes after the first server and tool lists; from c2 on the session runs as if the preset were strict`);
    expect(text).toContain("  tool_added notes/wipe_all (before c2)");
  });
  it("no change, or pin off: no MCP line, and the steps score as before", () => {
    for (const r of [replaySession(lines(false), cfg("session")), replaySession(lines(true), cfg("off"))]) {
      expect(r.mcp).toBeUndefined();
      expect(r.steps.map((s) => `${s.id}:${s.tier}`)).toEqual(["c1:1", "c2:1", "c3:1"]);
      expect(formatReplay(r, "rec.jsonl", "burgee.json")).not.toContain("MCP pin");
    }
  });
});
