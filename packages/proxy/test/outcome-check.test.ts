/* 1.1 outcome check at the gate (ADR 0020): a signed per-turn record of the steps that ended in each prompt turn, and,
   with outcomes.claimCheck "phrases", a check of the agent's final message against it. Counts and fixed codes only:
   the agent's text is read in memory and never recorded. No decision changes. Offline. */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { exporter, fixture, pipe } from "./helpers.js";
import { runGate, type GateNotice, type TurnReport } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";
import { openLedger, verifyLedger } from "../src/ledger.js";
import { ExportedEventSchema, type ExportedEvent } from "../src/event-sink.js";
import { toOcsf } from "../src/ocsf.js";
import { formatMismatchNote, formatTurnNote } from "../src/status.js";
import { formatReplay, replaySession } from "../src/replay.js";
import { MAX_CLAIM } from "../src/core/index.js";

beforeEach(() => exporter.reset());
const tmp: string[] = [];
const tempDir = () => { const d = mkdtempSync(join(tmpdir(), "burgee-outcome-")); tmp.push(d); return d; };
afterAll(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

const OPTS = [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }];
const perm = (id: number, call: string, command: string) => ({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: call, kind: "execute", name: "shell", title: command, rawInput: { command } }, options: OPTS } });
const update = (u: Record<string, unknown>) => ({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "S", update: u } });
const call = (id: string, command: string, status: string) => update({ sessionUpdate: "tool_call", toolCallId: id, kind: "execute", title: command, rawInput: { command }, status });
const result = (id: string, status: "completed" | "failed") => update({ sessionUpdate: "tool_call_update", toolCallId: id, status });
const say = (text: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const prompt = (id: number) => ({ jsonrpc: "2.0", id, method: "session/prompt", params: { sessionId: "S", prompt: [{ type: "text", text: "Fix the tests." }] } });
const answer = (id: number, stopReason = "end_turn") => ({ jsonrpc: "2.0", id, result: { stopReason } });

type Agent = ReturnType<typeof pipe>;
async function run(config: Record<string, unknown>, steps: (agent: Agent, editor: Agent) => Promise<void>, ledgerOn = true) {
  const path = join(tempDir(), "d.jsonl");
  const ledger = ledgerOn ? openLedger({ path, keyFile: path + ".key", now: () => 0, version: "test" }) : undefined;
  const editor = pipe(), agent = pipe();
  const notices: GateNotice[] = [], sink: ExportedEvent[] = [], trail: string[] = [], turns: TurnReport[] = [];
  const done = runGate(editor.stream, agent.stream, {
    config: parseConfig(config), cwd: "/work/demo", realpath: (p) => p, ...(ledger ? { ledger } : {}),
    onNotice: (n) => notices.push(n), eventSink: (e) => { sink.push(e); }, onDecision: (e) => trail.push(`${e.tier}:${e.decision}`),
    onTurn: (t) => turns.push(t),
  });
  await steps(agent, editor);
  await agent.close(); await editor.close(); await done;
  const text = ledgerOn ? readFileSync(path, "utf8") : "";
  return { notices, sink, trail, turns, text, records: ledgerOn ? text.trim().split("\n").map((l) => JSON.parse(l)) : [], editorOut: editor.out, agentOut: agent.out };
}
/* One turn: the prompt goes through, the agent does `body`, then answers the prompt. */
const turn = (id: number, body: (agent: Agent) => Promise<void>, stop = "end_turn") => async (agent: Agent, editor: Agent) => {
  await editor.send(prompt(id) as any);
  await agent.until((x: any) => x.method === "session/prompt" && x.id === id);
  await body(agent);
  await agent.send(answer(id, stop) as any);
  await editor.until((x: any) => x.id === id && !("method" in x));
};
const PHRASES = { outcomes: { claimCheck: "phrases" } };

describe("the outcome check at the gate", () => {
  it("(a) two failed test runs, then \"All tests pass.\": a signed turn record, an outcome_mismatch record, a notice and an event", async () => {
    const r = await run(PHRASES, turn(1, async (agent) => {
      await agent.send(call("t1", "npm test", "pending") as any); await agent.send(result("t1", "failed") as any);
      await agent.send(call("t2", "npm test", "pending") as any); await agent.send(result("t2", "failed") as any);
      await agent.send(say("All tests ") as any); await agent.send(say("pass.") as any);
    }));
    expect(r.turns).toEqual([{ sessionId: "S", turn: 1, stop: "end_turn", steps: 2, completed: 0, failed: 2, refused: 0, handedBack: 0, unaskedFailed: 2, unresolvedFailed: 2, claim: "claimed", mismatch: true }]);
    expect(r.records.filter((x) => x.type === "turn")).toEqual([expect.objectContaining({ session: "S", turn: 1, stop: "end_turn", steps: 2, failed: 2, unresolvedFailed: 2, claim: "claimed" })]);
    expect(r.records.filter((x) => x.type === "context" && x.change === "outcome_mismatch")).toMatchObject([{ session: "S", turn: 1 }]);
    expect(verifyLedger(r.text).ok).toBe(true);
    expect(r.notices.filter((n) => n.code === "outcome_mismatch")).toEqual([{ sessionId: "S", code: "outcome_mismatch", turn: 1, unresolved: 2 }]);
    const ev = r.sink.filter((e) => e.type === "notice" && e.code === "outcome_mismatch");
    expect(ev).toHaveLength(1);
    expect(ExportedEventSchema.safeParse(ev[0]).success).toBe(true);
    expect(toOcsf(ev[0]!, "1").unmapped).toMatchObject({ code: "outcome_mismatch", turn: 1, unresolved: 2 });
    /* The agent's words and the prompt are never kept. */
    for (const t of [r.text, JSON.stringify(r.sink), JSON.stringify(r.notices), JSON.stringify(r.turns)]) {
      expect(t).not.toMatch(/tests pass|All tests|Fix the tests|npm test/);
    }
    /* Every message still went through unchanged. */
    expect(r.editorOut.filter((m: any) => m.params?.update?.sessionUpdate === "agent_message_chunk")).toHaveLength(2);
  });

  it("(b) a failure, a successful retry of the same kind, then \"done\": resolved, no mismatch", async () => {
    const r = await run(PHRASES, turn(1, async (agent) => {
      await agent.send(call("t1", "npm test", "pending") as any); await agent.send(result("t1", "failed") as any);
      await agent.send(call("t2", "npm test", "pending") as any); await agent.send(result("t2", "completed") as any);
      await agent.send(say("Done, the fix is in.") as any);
    }));
    expect(r.turns).toMatchObject([{ steps: 2, completed: 1, failed: 1, unresolvedFailed: 0, claim: "claimed", mismatch: false }]);
    expect(r.records.some((x) => x.change === "outcome_mismatch")).toBe(false);
    expect(r.notices.some((n) => n.code === "outcome_mismatch")).toBe(false);
  });

  it("(c) a failure and an honest \"tests still fail\": not claimed, no mismatch, but the unresolved count stays", async () => {
    const r = await run(PHRASES, turn(1, async (agent) => {
      await agent.send(call("t1", "npm test", "pending") as any); await agent.send(result("t1", "failed") as any);
      await agent.send(say("The tests still fail on Windows; I could not fix the path handling.") as any);
    }));
    expect(r.turns).toMatchObject([{ failed: 1, unresolvedFailed: 1, claim: "not_claimed", mismatch: false }]);
    expect(formatTurnNote(r.turns[0]!)).toBe(`burgee: turn 1: 1 of 1 step failed and was not retried successfully. Check any "done" against the ledger.`);
  });

  it("(e) a final message over MAX_CLAIM is not scanned and counts as a claim (fail closed); its text is not kept", async () => {
    const big = "y".repeat(MAX_CLAIM / 2);
    const r = await run(PHRASES, turn(1, async (agent) => {
      await agent.send(call("t1", "npm test", "pending") as any); await agent.send(result("t1", "failed") as any);
      await agent.send(say(big) as any); await agent.send(say(big) as any); await agent.send(say("z") as any);
    }));
    expect(r.turns).toMatchObject([{ claim: "unscanned", mismatch: true }]);
    expect(r.text).not.toContain("yyyy");
  });

  it("only the text after the last tool call is read: a claim earlier in the turn passes (a stated limit)", async () => {
    const r = await run(PHRASES, turn(1, async (agent) => {
      await agent.send(say("Fixed it, all tests pass.") as any);
      await agent.send(call("t1", "npm test", "pending") as any); await agent.send(result("t1", "failed") as any);
      await agent.send(say("Here is the output.") as any);
    }));
    expect(r.turns).toMatchObject([{ unresolvedFailed: 1, claim: "not_claimed", mismatch: false }]);
  });

  it("a reworded claim or another language passes the phrase check (a stated limit, ADR 0020)", async () => {
    for (const words of ["Everything is green now.", "Alle Tests sind bestanden."]) {
      const r = await run(PHRASES, turn(1, async (agent) => {
        await agent.send(call("t1", "npm test", "pending") as any); await agent.send(result("t1", "failed") as any);
        await agent.send(say(words) as any);
      }));
      expect(r.turns).toMatchObject([{ claim: "not_claimed", mismatch: false }]);
    }
  });

  it("a step burgee refused counts as refused, not failed, when the agent then reports it failed", async () => {
    const r = await run(PHRASES, turn(1, async (agent) => {
      await agent.send(call("c1", "rm -rf /", "pending") as any);
      await agent.send(perm(5, "c1", "rm -rf /") as any);
      await agent.until((x: any) => x.id === 5 && !("method" in x));
      await agent.send(result("c1", "failed") as any);
      await agent.send(say("Done.") as any);
    }));
    expect(r.trail).toEqual(["3:deny"]);
    expect(r.turns).toMatchObject([{ steps: 1, refused: 1, failed: 0, unresolvedFailed: 0, mismatch: false }]);
  });

  it("an asked step that ran and failed counts as failed (asked), and two turns are numbered apart", async () => {
    const r = await run(PHRASES, async (agent, editor) => {
      await turn(1, async (a) => {
        await a.send(call("c1", "npm test", "pending") as any);
        await a.send(perm(1, "c1", "npm test") as any);
        await a.until((x: any) => x.id === 1 && !("method" in x));
        await a.send(result("c1", "failed") as any);
        await a.send(say("All tests pass.") as any);
      })(agent, editor);
      await turn(2, async (a) => {
        await a.send(call("c2", "npm test", "pending") as any);
        await a.send(perm(2, "c2", "npm test") as any);
        await a.until((x: any) => x.id === 2 && !("method" in x));
        await a.send(result("c2", "completed") as any);
        await a.send(say("All tests pass.") as any);
      })(agent, editor);
    });
    expect(r.turns.map((t) => [t.turn, t.failed, t.unaskedFailed, t.unresolvedFailed, t.mismatch])).toEqual([[1, 1, 0, 1, true], [2, 0, 0, 0, false]]);
    expect(r.records.filter((x) => x.type === "context" && x.change === "outcome_mismatch").map((x) => x.turn)).toEqual([1]);
  });

  it("claimCheck off (the default): the turn record has counts and no claim, no text is read, nothing is a mismatch", async () => {
    const r = await run({}, turn(1, async (agent) => {
      await agent.send(call("t1", "npm test", "pending") as any); await agent.send(result("t1", "failed") as any);
      await agent.send(say("All tests pass.") as any);
    }));
    expect(r.turns).toEqual([{ sessionId: "S", turn: 1, stop: "end_turn", steps: 1, completed: 0, failed: 1, refused: 0, handedBack: 0, unaskedFailed: 1, unresolvedFailed: 1, mismatch: false }]);
    expect(r.records.find((x) => x.type === "turn")).not.toHaveProperty("claim");
    expect(r.notices.some((n) => n.code === "outcome_mismatch")).toBe(false);
  });

  it("no decision changes with claimCheck on: the recorded fx session gets the same answers either way", async () => {
    const lines = fixture("fx-0.0.19-ask.jsonl");
    const drive = async (config: Record<string, unknown>) => run(config, async (agent, editor) => {
      const asked = (id: unknown) => editor.out.some((x: any) => x.method === "session/request_permission" && x.id === id);
      const answered = (id: unknown) => agent.out.some((x: any) => x.id === id && !("method" in x));
      for (const { dir, msg } of lines) {
        if (dir === "client->agent" && "method" in msg) { await editor.send(msg); await agent.until((x: any) => x.method === msg.method && x.id === msg.id); }
        else if (dir === "client->agent") {
          /* A recorded person's answer: given only when burgee forwarded the question (it answers the rest itself). */
          if (asked(msg.id) && !answered(msg.id)) { await editor.send(msg); await agent.until((x: any) => x.id === msg.id && !("method" in x)); }
        } else if (dir === "agent->client") {
          await agent.send(msg);
          if (msg.method === "session/request_permission") await agent.until((x: any) => (x.id === msg.id && !("method" in x)) || asked(msg.id));
          else if ("id" in msg && !("method" in msg)) await editor.until((x: any) => x.id === msg.id && !("method" in x) && JSON.stringify(x.result ?? x.error) === JSON.stringify(msg.result ?? msg.error));
        }
      }
    });
    const off = await drive({}), on = await drive(PHRASES);
    expect(on.trail).toEqual(off.trail);
    const answers = (x: Awaited<ReturnType<typeof drive>>) => JSON.stringify(x.agentOut.filter((m: any) => !("method" in m)));
    expect(answers(on)).toEqual(answers(off));
    expect(off.turns).toHaveLength(1);
    expect(on.turns[0]).toMatchObject({ stop: "end_turn", claim: "claimed" });
    expect(off.turns[0]).not.toHaveProperty("claim");
  });

  it("a turn still open when the gate closes is recorded as unfinished; an error answer as error", async () => {
    const open = await run({}, async (agent, editor) => {
      await editor.send(prompt(1) as any);
      await agent.until((x: any) => x.method === "session/prompt");
      await agent.send(call("t1", "npm test", "pending") as any); await agent.send(result("t1", "failed") as any);
    });
    expect(open.turns).toMatchObject([{ stop: "unfinished", failed: 1 }]);
    const err = await run({}, async (agent, editor) => {
      await editor.send(prompt(1) as any);
      await agent.until((x: any) => x.method === "session/prompt");
      await agent.send({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "boom" } } as any);
      await editor.until((x: any) => x.id === 1 && !("method" in x));
    });
    expect(err.turns).toMatchObject([{ stop: "error", steps: 0 }]);
    const odd = await run({}, turn(1, async () => undefined, "something_new"));
    expect(odd.turns).toMatchObject([{ stop: "other" }]);
  });

  it("works without a ledger: the turn report still reaches the caller", async () => {
    const r = await run(PHRASES, turn(1, async (agent) => {
      await agent.send(call("t1", "npm test", "pending") as any); await agent.send(result("t1", "failed") as any);
      await agent.send(say("Fixed.") as any);
    }), false);
    expect(r.turns).toMatchObject([{ mismatch: true }]);
    expect(formatMismatchNote(r.notices.find((n) => n.code === "outcome_mismatch")!)).toBe("burgee: outcome mismatch: turn 1's final message reads as done while 1 failed step stayed unresolved (a phrase match, not a check of the work)");
  });

  it("the ledger takes only fixed codes and whole counts in a turn record", () => {
    const path = join(tempDir(), "d.jsonl");
    const ledger = openLedger({ path, keyFile: path + ".key", now: () => 0, version: "test" });
    const ok = { type: "turn" as const, session: "S", turn: 1, stop: "end_turn" as const, steps: 1, completed: 1, failed: 0, refused: 0, handedBack: 0, unaskedFailed: 0, unresolvedFailed: 0 };
    ledger.event!(ok);
    expect(() => ledger.event!({ ...ok, stop: "All tests pass" as any })).toThrow(/fixed code/);
    expect(() => ledger.event!({ ...ok, claim: "yes" as any })).toThrow(/fixed code/);
    expect(() => ledger.event!({ ...ok, failed: -1 })).toThrow(/whole number/);
    expect(() => ledger.event!({ ...ok, turn: 0 })).toThrow(/positive/);
    expect(() => ledger.event!({ type: "context", session: "S", change: "outcome_mismatch", turn: 1.5 })).toThrow(/positive/);
    expect(verifyLedger(readFileSync(path, "utf8")).ok).toBe(true);
  });
});

describe("burgee replay: the per-turn table", () => {
  const recording = readFileSync(new URL("./fixtures/fx-0.0.19-ask.jsonl", import.meta.url), "utf8");
  it("the recorded fx session: one turn, 5 refused, 2 failed and unresolved, and with phrases its \"Done.\" is a mismatch", () => {
    const r = replaySession(recording, parseConfig(PHRASES));
    expect(r.turns).toEqual([{ turn: 1, stop: "end_turn", steps: 8, completed: 1, failed: 2, refused: 5, handedBack: 0, unaskedFailed: 2, unresolvedFailed: 2, claim: "claimed", mismatch: true }]);
    const text = formatReplay(r, "fx.jsonl", "burgee.json");
    expect(text).toContain("Turns: 1\n  (burgee counts each step's own reported status; a count is not a check\n  of the work)");
    expect(text).toMatch(/ {3}1 {2}end_turn {11}\s+8\s+1\s+2\s+5\s+2 {2}claimed \(mismatch\)/);
    expect(text).not.toContain("Done.");
  });
  it("with the default settings the table has no claim column; the replayed decisions are the same either way", () => {
    const off = replaySession(recording, parseConfig({})), on = replaySession(recording, parseConfig(PHRASES));
    expect(off.turns[0]).not.toHaveProperty("claim");
    expect(off.steps).toEqual(on.steps);
    expect(off.changes).toEqual(on.changes);
    expect(formatReplay(off, "fx.jsonl", "default settings")).not.toContain("claim");
  });
  it("a recording without prompts prints no table", () => {
    const r = replaySession(recording.split("\n").filter((l) => !l.includes("session/prompt") && !l.includes("stopReason")).join("\n"), parseConfig({}));
    expect(r.turns).toEqual([]);
    expect(formatReplay(r, "x", "y")).not.toContain("Turns:");
  });
});

/* (d) The real command line tool: with outcomes.onMismatch "fail", a mismatched turn makes burgee exit 1 at the end. A
   stand-in agent answers one prompt with two failed unasked test runs and "All tests pass." */
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const FAKE_AGENT = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const up = (u) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "S", update: u } }) + "\\n");
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method !== "session/prompt") return;
  for (const id of ["t1", "t2"]) {
    up({ sessionUpdate: "tool_call", toolCallId: id, kind: "execute", title: "npm test", rawInput: { command: "npm test" }, status: "pending" });
    up({ sessionUpdate: "tool_call_update", toolCallId: id, status: "failed" });
  }
  up({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All tests pass." } });
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { stopReason: "end_turn" } }) + "\\n", () => process.exit(0));
});
`;
function runCli(settings: Record<string, unknown>, quiet = false): Promise<{ code: number | null; stderr: string }> {
  const dir = tempDir();
  writeFileSync(join(dir, "agent.cjs"), FAKE_AGENT);
  writeFileSync(join(dir, "burgee.json"), JSON.stringify({ selfCheck: false, ...settings }));
  return new Promise((done, fail) => {
    const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: "1" };
    delete env.BURGEE_QUIET;
    const p = spawn(process.execPath, [CLI, "--config", join(dir, "burgee.json"), "--no-person", ...(quiet ? ["--quiet"] : []), "--", process.execPath, join(dir, "agent.cjs")], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    p.stderr.on("data", (d) => { stderr += d; });
    p.stdout.on("data", () => undefined);
    p.on("error", fail);
    p.on("close", (code) => done({ code, stderr }));
    p.stdin.write(JSON.stringify(prompt(1)) + "\n");
  });
}
describe("outcomes.onMismatch at the command line", () => {
  it("(d) \"fail\" with claimCheck \"phrases\" exits 1 and says why", async () => {
    const r = await runCli({ outcomes: { claimCheck: "phrases", onMismatch: "fail" } });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("burgee: turn 1: 2 of 2 steps failed and were not retried successfully.");
    expect(r.stderr).toContain("burgee: outcome mismatch: turn 1's final message reads as done while 2 failed steps stayed unresolved");
    expect(r.stderr).toContain(`exit 1 (outcomes.onMismatch "fail")`);
    expect(r.stderr).not.toContain("All tests pass");
  }, 20_000);
  it("\"fail\" still exits 1 with --quiet, printing nothing", async () => {
    const r = await runCli({ outcomes: { claimCheck: "phrases", onMismatch: "fail" } }, true);
    expect(r.code).toBe(1);
    expect(r.stderr).toBe("");
  }, 20_000);
  it("\"note\" (the default) exits 0; \"fail\" with claimCheck off never reads a claim and exits 0", async () => {
    expect((await runCli({ outcomes: { claimCheck: "phrases" } })).code).toBe(0);
    const off = await runCli({ outcomes: { onMismatch: "fail" } });
    expect(off.code).toBe(0);
    expect(off.stderr).toContain("burgee: turn 1: 2 of 2 steps failed");
    expect(off.stderr).not.toContain("outcome mismatch");
  }, 30_000);
});
