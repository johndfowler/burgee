/* 1.1 rotate list at the gate: which kinds of credential a session saw, as a signed context record, a notice, an event,
   and the list handed to the CLI when the session stops or the gate closes. Classes and counts only; no decision
   changes. Offline. */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { exporter, pipe } from "./helpers.js";
import { runGate, type ExposureReport, type GateNotice } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";
import { openLedger, verifyLedger } from "../src/ledger.js";
import { ExportedEventSchema, type ExportedEvent } from "../src/event-sink.js";
import { toOcsf } from "../src/ocsf.js";
import { formatRotateList, formatExposedNote, ROTATE_LIST_LIMITS } from "../src/status.js";
import { formatReplay, replaySession } from "../src/replay.js";

beforeEach(() => exporter.reset());
const OPTS = [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }];
const perm = (id: number, command: string) => ({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: `c${id}`, kind: "execute", name: "shell", title: command, rawInput: { command } }, options: OPTS } });
const update = (u: Record<string, unknown>) => ({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "S", update: u } });
const out = (text: string) => [{ type: "content", content: { type: "text", text } }];
/* A GitHub token shape that is not a real token (the repository's other fixtures use the same one). */
const TOKEN = "ghp_0123456789abcdefghijklmnopqrstuvwxyzAB";

async function run(config: Record<string, unknown>, steps: (agent: ReturnType<typeof pipe>) => Promise<void>) {
  const path = join(mkdtempSync(join(tmpdir(), "burgee-rotate-")), "d.jsonl");
  const ledger = openLedger({ path, keyFile: path + ".key", now: () => 0, version: "test" });
  const editor = pipe(), agent = pipe();
  const notices: GateNotice[] = [], sink: ExportedEvent[] = [], trail: string[] = [], reports: ExposureReport[] = [];
  const done = runGate(editor.stream, agent.stream, {
    config: parseConfig(config), cwd: "/work/demo", realpath: (p) => p, ledger,
    onNotice: (n) => notices.push(n), eventSink: (e) => { sink.push(e); }, onDecision: (e) => trail.push(`${e.tier}:${e.decision}`),
    onExposure: (r) => reports.push(r),
  });
  await steps(agent);
  await agent.close(); await editor.close(); await done;
  const text = readFileSync(path, "utf8");
  return { notices, sink, trail, reports, records: text.trim().split("\n").map((l) => JSON.parse(l)), text };
}

describe("the rotate list at the gate", () => {
  it("an asked step whose output carries a token: one class, recorded, noticed, exported, and listed at the end", async () => {
    const r = await run({}, async (agent) => {
      await agent.send(perm(1, "git log -1") as any);
      await agent.until((x: any) => x.id === 1 && !("method" in x));
      await agent.send(update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "in_progress", content: out(`token ${TOKEN}\n`) }) as any);
      await agent.send(update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: out(`token ${TOKEN}\n`) }) as any);
      await agent.send(perm(2, "ls") as any);
      await agent.until((x: any) => x.id === 2 && !("method" in x));
    });
    expect(r.trail).toEqual(["1:allow", "1:allow"]);
    expect(r.records.filter((x) => x.type === "context" && x.change === "credential_exposed")).toMatchObject([{ session: "S", credential: "git_host" }]);
    expect(verifyLedger(r.text).ok).toBe(true);
    expect(r.notices.filter((n) => n.code === "credential_exposed")).toEqual([{ sessionId: "S", code: "credential_exposed", credential: "git_host" }]);
    const ev = r.sink.filter((e) => e.type === "notice" && e.code === "credential_exposed");
    expect(ev).toHaveLength(1);
    expect(ExportedEventSchema.safeParse(ev[0]).success).toBe(true);
    expect(toOcsf(ev[0]!, "1").unmapped).toMatchObject({ code: "credential_exposed", credential: "git_host" });
    /* Two updates of the same call count as one step. */
    expect(r.reports).toEqual([{ sessionId: "S", credentials: [{ credential: "git_host", count: 1 }], halted: false }]);
    /* Nothing from the output is kept: no token text in the ledger or the events. */
    expect(r.text).not.toContain("ghp_");
    expect(JSON.stringify(r.sink)).not.toContain("ghp_");
  });

  it("an unasked secret read stops the session, and the list is handed over then (halted), once", async () => {
    const r = await run({}, async (agent) => {
      await agent.send(update({ sessionUpdate: "tool_call", toolCallId: "u1", kind: "read", title: "Read", rawInput: { path: "/home/dev/.aws/credentials" }, status: "completed" }) as any);
      await agent.until((x: any) => x.method === "session/cancel");
    });
    expect(r.notices.map((n) => n.code)).toContain("session_halted");
    expect(r.reports).toEqual([{ sessionId: "S", credentials: [{ credential: "cloud_aws", count: 1 }], halted: true }]);
    expect(r.records.filter((x) => x.type === "context").map((x) => x.change)).toEqual(expect.arrayContaining(["secret_seen", "credential_exposed"]));
  });

  it("a session that saw no secret gets no list, no record, and no notice", async () => {
    const r = await run({}, async (agent) => {
      await agent.send(perm(1, "npm test") as any);
      await agent.until((x: any) => x.id === 1 && !("method" in x));
    });
    expect(r.reports).toEqual([]);
    expect(r.notices.filter((n) => n.code === "credential_exposed")).toEqual([]);
    expect(r.records.some((x) => x.change === "credential_exposed")).toBe(false);
  });

  it("exposure.report: false changes no decision and keeps the ledger records (it only hides the printed list)", async () => {
    const on = await run({}, async (agent) => {
      await agent.send(perm(1, "cat README.md") as any);
      await agent.until((x: any) => x.id === 1 && !("method" in x));
      await agent.send(update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: out(`AKIAIOSFODNN7EXAMPLE\n`) }) as any);
      await agent.send(perm(2, "curl -s https://example.com/") as any);
      await agent.until((x: any) => x.id === 2 && !("method" in x));
    });
    const off = await run({ exposure: { report: false } }, async (agent) => {
      await agent.send(perm(1, "cat README.md") as any);
      await agent.until((x: any) => x.id === 1 && !("method" in x));
      await agent.send(update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: out(`AKIAIOSFODNN7EXAMPLE\n`) }) as any);
      await agent.send(perm(2, "curl -s https://example.com/") as any);
      await agent.until((x: any) => x.id === 2 && !("method" in x));
    });
    expect(on.trail).toEqual(off.trail);
    expect(on.trail[1]).toBe("3:deny");
    expect(off.records.filter((x) => x.change === "credential_exposed")).toMatchObject([{ credential: "cloud_aws" }]);
  });
});

describe("the ledger refuses a credential class that is not a fixed code", () => {
  it("throws on an unknown class", () => {
    const path = join(mkdtempSync(join(tmpdir(), "burgee-rotate-")), "d.jsonl");
    const ledger = openLedger({ path, keyFile: path + ".key", now: () => 0, version: "test" });
    expect(() => ledger.event!({ type: "context", session: "S", change: "credential_exposed", credential: "/home/dev/.aws/credentials" as any })).toThrow(/fixed code/);
  });
});

describe("the printed rotate list", () => {
  it("names classes and counts, and says burgee revokes nothing and that revoked tokens can keep working", () => {
    const lines = formatRotateList({ credentials: [{ credential: "cloud_aws", count: 1 }, { credential: "env_file", count: 2 }], halted: true });
    expect(lines[0]).toBe("burgee: rotate list (session stopped): this session saw 2 kinds of credential");
    expect(lines[1]).toBe("  - AWS credentials (cloud_aws): 1 step");
    expect(lines[2]).toBe("  - .env files (env_file): 2 steps");
    const all = lines.join("\n");
    expect(all).toContain("burgee revokes nothing");
    expect(all).toContain("60 minutes");
    expect(all).toContain("not what left the machine");
    expect(ROTATE_LIST_LIMITS).toHaveLength(3);
    expect(formatExposedNote("llm_api_key")).toBe("burgee: the session saw coding agent or model provider keys (llm_api_key); it is on the rotate list");
  });
});

describe("burgee replay prints the rotate list", () => {
  const rec = [
    { method: "session/new", params: { cwd: "/work/demo" } },
    { method: "session/update", params: { sessionId: "S", update: { sessionUpdate: "tool_call", toolCallId: "t1", kind: "execute", rawInput: { command: "cat .env" } } } },
    { method: "session/update", params: { sessionId: "S", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: out("DB_PASSWORD=x\n") } } },
    { method: "session/update", params: { sessionId: "S", update: { sessionUpdate: "tool_call", toolCallId: "t2", kind: "execute", rawInput: { command: "git log -1" } } } },
    { method: "session/update", params: { sessionId: "S", update: { sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed", content: out(`${TOKEN}\n`) } } },
    { method: "session/update", params: { sessionId: "S", update: { sessionUpdate: "tool_call", toolCallId: "t3", kind: "read", rawInput: { path: "/home/dev/.kube/config" } } } },
    { method: "session/update", params: { sessionId: "S", update: { sessionUpdate: "tool_call_update", toolCallId: "t3", status: "failed" } } },
  ].map((m) => JSON.stringify({ jsonrpc: "2.0", ...m })).join("\n");
  it("lists what ran and what it printed, not a step that failed", () => {
    const r = replaySession(rec, parseConfig({}));
    expect(r.exposure).toEqual([{ credential: "git_host", count: 1 }, { credential: "env_file", count: 1 }]);
    const text = formatReplay(r, "s.jsonl", "default settings");
    expect(text).toContain("Rotate list: the recorded steps read or printed 2 kinds of credential");
    expect(text).toContain("  - Git host tokens (GitHub and similar) (git_host): 1 step");
    expect(text).toContain("burgee revokes nothing");
    expect(text).not.toContain("ghp_0123");
  });
  it("says nothing was seen, and hides the section with exposure.report: false", () => {
    const plain = [{ method: "session/update", params: { sessionId: "S", update: { sessionUpdate: "tool_call", toolCallId: "t1", kind: "execute", rawInput: { command: "ls" } } } }]
      .map((m) => JSON.stringify({ jsonrpc: "2.0", ...m })).join("\n");
    expect(formatReplay(replaySession(plain, parseConfig({})), "s", "d")).toContain("Rotate list: no secret seen in the recorded steps");
    expect(formatReplay(replaySession(rec, parseConfig({ exposure: { report: false } })), "s", "d")).not.toContain("Rotate list");
  });
});
