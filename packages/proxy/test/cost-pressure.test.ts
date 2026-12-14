/* 1.0 item 15: cost pressure points at the gate: a notice, a span, a ledger record, and a sink event, counts only.
   Labels only: every decision is the same as without them. Offline. */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { exporter, pipe } from "./helpers.js";
import { runGate, type GateNotice } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";
import { openLedger, verifyLedger } from "../src/ledger.js";
import { ExportedEventSchema, type ExportedEvent } from "../src/event-sink.js";

beforeEach(() => exporter.reset());
const OPTS = [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }];
const perm = (id: number, command: string) => ({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: `c${id}`, kind: "execute", name: "shell", title: command, rawInput: { command } }, options: OPTS } });

describe("cost pressure at the gate", () => {
  it("tier 1 steps up to 80% of the cap report cap_80 once, in the notice, span, ledger, and sink", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "burgee-pressure-")), "d.jsonl");
    const ledger = openLedger({ path, keyFile: path + ".key", now: () => 0, version: "test" });
    const editor = pipe(), agent = pipe();
    const notices: GateNotice[] = [], sink: ExportedEvent[] = [], trail: string[] = [];
    const done = runGate(editor.stream, agent.stream, {
      config: parseConfig({ budget: { cap: 10, handBackAt: null } }), cwd: "/work/demo", realpath: (p) => p, ledger,
      onNotice: (n) => notices.push(n), eventSink: (e) => { sink.push(e); }, onDecision: (e) => trail.push(`${e.tier}:${e.decision}`),
    });
    for (let i = 1; i <= 9; i++) {
      await agent.send(perm(i, "ls") as any);
      await agent.until((x: any) => x.id === i && !("method" in x));
    }
    await agent.close(); await editor.close(); await done;
    expect(trail.every((t) => t === "1:allow")).toBe(true);
    const cp = notices.filter((n) => n.code === "cost_pressure");
    expect(cp).toEqual([{ sessionId: "S", code: "cost_pressure", tool: "shell", pressure: "cap_80", spent: 8, cap: 10 }]);
    const spans = exporter.getFinishedSpans().filter((s) => s.name === "burgee cost_pressure");
    expect(spans).toHaveLength(1);
    expect(spans[0]!.attributes["burgee.cost_pressure"]).toBe("cap_80");
    const recs = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(recs.filter((r) => r.type === "cost_pressure")).toMatchObject([{ pressure: "cap_80", spent: 8, cap: 10, session: "S" }]);
    expect(verifyLedger(readFileSync(path, "utf8")).ok).toBe(true);
    const ev = sink.filter((e) => e.type === "notice" && e.code === "cost_pressure");
    expect(ev).toHaveLength(1);
    expect(ExportedEventSchema.safeParse(ev[0]).success).toBe(true);
  });
});
