/* The agent stops under the gate (newcomer smoke test, 2026-12-17, B1). When the agent was killed or exited non-zero,
   the gate used to print its ledger line and exit 0: the editor's open prompt never got an answer, a tier 2 question
   already shown to the editor stayed open, and a CI run with --no-person read as clean. Now the gate answers each open
   prompt with an error, cancels each open question ($/cancel_request) and settles it as cancelled (never allowed), and
   the command line tool exits with the agent's code, or 128 + the signal number, and says so on one line.
   (a) runGate with in-memory streams; (b) the real command line tool in front of a stand-in agent that asks permission
   for each command and then dies, the same pattern as the smoke test's harness (fake-agent.mjs and drive-acp.mjs). */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runGate, type GateAnswer } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";
import { pipe } from "./helpers.js";

const OPTS = [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }, { optionId: "reject_once", name: "No", kind: "reject_once" }];
const perm = (id: number, toolCallId: string, command: string) => ({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId, kind: "execute", rawInput: { command } }, options: OPTS } });

describe("(a) runGate when the agent's side closes first", () => {
  it("answers the open prompt with an error, cancels the open question, and settles it as cancelled", async () => {
    const editor = pipe(), agent = pipe();
    const answers: GateAnswer[] = [];
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/work", realpath: (p) => p, onAnswer: (a) => answers.push(a) });
    await editor.send({ jsonrpc: "2.0", id: 7, method: "session/prompt", params: { sessionId: "s1", prompt: [{ type: "text", text: "go" }] } } as any);
    await agent.until((m: any) => m.method === "session/prompt");
    await agent.send(perm(500, "t1", "rm -rf build") as any);
    await editor.until((m: any) => m.method === "session/request_permission" && m.id === 500);
    await agent.close();
    const end = await done;
    expect(end).toEqual({ closedBy: "agent", openPrompts: 1, openPermissions: 1 });
    const cancel = editor.out.find((m: any) => m.method === "$/cancel_request") as any;
    expect(cancel.params).toEqual({ requestId: 500 });
    const answer = editor.out.find((m: any) => m.id === 7 && !("method" in m)) as any;
    expect(answer.error.message).toBe("burgee: the agent stopped before it answered this prompt");
    expect(answer.result).toBeUndefined();
    expect(answers.map((a) => [a.tier, a.answer])).toEqual([[2, "cancelled"]]);
    /* The cancel goes out before the prompt's error, so an editor never sees the turn end with a question still open. */
    expect(editor.out.indexOf(cancel)).toBeLessThan(editor.out.indexOf(answer));
  });
  it("a late yes from the editor after the agent closed reaches nobody and changes nothing", async () => {
    const editor = pipe(), agent = pipe();
    const answers: GateAnswer[] = [];
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/work", realpath: (p) => p, onAnswer: (a) => answers.push(a) });
    await agent.send(perm(9, "t1", "rm -rf build") as any);
    await editor.until((m: any) => m.id === 9);
    await agent.close();
    await done;
    await editor.send({ jsonrpc: "2.0", id: 9, result: { outcome: { outcome: "selected", optionId: "allow_once" } } } as any);
    await new Promise((r) => setTimeout(r, 50));
    expect(answers.map((a) => a.answer)).toEqual(["cancelled"]);
    expect(agent.out.some((m: any) => m.id === 9 && "result" in m)).toBe(false);
  });
  it("the editor closing first is the normal end: nothing is counted open", async () => {
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/work", realpath: (p) => p });
    await editor.send({ jsonrpc: "2.0", id: 1, method: "session/prompt", params: { sessionId: "s1", prompt: [] } } as any);
    await agent.until((m: any) => m.method === "session/prompt");
    await editor.close();
    expect(await done).toEqual({ closedBy: "client", openPrompts: 0, openPermissions: 0 });
    expect(editor.out.some((m: any) => m.method === "$/cancel_request")).toBe(false);
  });
});

/* (b) The real command line tool. The stand-in agent asks permission for each command in CMDS (tier 1, then tier 2),
   then ends the way DIE says: "kill" (SIGKILL), "exit3", "exit0" (with the prompt still open), or "clean" (answers the
   prompt, then exits 0). The editor side answers every question it sees with ANSWER. */
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const AGENT = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const cmds = JSON.parse(process.env.CMDS), die = process.env.DIE;
let next = 1000, asked = 0; const waiting = new Map();
const end = () => { if (die === "kill") process.kill(process.pid, "SIGKILL"); if (die === "exit3") process.exit(3); if (die === "exit0") process.exit(0); };
async function run(promptId) {
  for (const [i, c] of cmds.entries()) {
    const id = next++;
    send({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: "t" + i, kind: "execute", rawInput: { command: c } },
      options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }, { optionId: "reject_once", name: "No", kind: "reject_once" }] } });
    if (++asked === cmds.length && die !== "clean") { setTimeout(end, 300); return; }
    await new Promise((r) => waiting.set(id, r));
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } }) + "\\n", () => process.exit(0));
}
rl.on("line", (l) => {
  const m = JSON.parse(l);
  if (m.id !== undefined && !m.method) { const r = waiting.get(m.id); if (r) { waiting.delete(m.id); r(); } return; }
  if (m.method === "session/prompt") run(m.id);
});
`;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type Run = { code: number | null; stderr: string; fromGate: any[] };
function drive(die: string, cmds: string[], extra: string[] = [], answer = "allow_once"): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), "burgee-agent-exit-"));
  dirs.push(dir);
  writeFileSync(join(dir, "agent.cjs"), AGENT);
  writeFileSync(join(dir, "burgee.json"), JSON.stringify({ selfCheck: false }));
  return new Promise((done, fail) => {
    const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: "1", CMDS: JSON.stringify(cmds), DIE: die };
    delete env.BURGEE_QUIET;
    const p = spawn(process.execPath, [CLI, "--config", join(dir, "burgee.json"), ...extra, "--", process.execPath, join(dir, "agent.cjs")], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "", buf = "";
    const fromGate: any[] = [];
    p.stderr.on("data", (d) => { stderr += d; });
    /* The editor keeps its side open until burgee exits, so only the agent's end can stop the run. */
    p.stdout.on("data", (d) => {
      buf += d;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        fromGate.push(m);
        if (m.method === "session/request_permission" && answer !== "none") p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: answer } } }) + "\n");
      }
    });
    p.on("error", fail);
    p.on("close", (code) => done({ code, stderr, fromGate }));
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "S", prompt: [{ type: "text", text: "go" }] } }) + "\n");
  });
}
const T1 = "npm test", T2 = "rm -rf build";
const promptAnswer = (r: Run) => r.fromGate.find((m) => m.id === 3 && !("method" in m));

describe("(b) burgee exits non-zero when its agent dies", { timeout: 60_000 }, () => {
  it("killed (SIGKILL) with a tier 2 question open: exit 137, the question is cancelled, the prompt gets an error", async () => {
    /* --no-person would refuse the tier 2 step itself. Here the person is present but has not answered ("none": the
       editor side never answers), so the agent dies while the tier 2 question is still open. */
    const r = await drive("kill", [T1, T2], [], "none");
    expect(r.code).toBe(137);
    expect(r.stderr).toMatch(/burgee: the agent was stopped by SIGKILL with 1 prompt and 1 permission question still open \(answered with an error and cancelled\); exit 137/);
    const q = r.fromGate.find((m) => m.method === "session/request_permission" && m.params.toolCall.rawInput.command === T2);
    expect(r.fromGate.find((m) => m.method === "$/cancel_request")?.params).toEqual({ requestId: q.id });
    expect(promptAnswer(r).error.message).toBe("burgee: the agent stopped before it answered this prompt");
  });
  it("a non-zero exit is passed through", async () => {
    const r = await drive("exit3", [T1], ["--no-person"]);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("burgee: the agent exited with code 3 with 1 prompt and 0 permission questions still open");
    expect(promptAnswer(r).error).toBeDefined();
  });
  it("an exit 0 with the prompt still open is still a failure (exit 1)", async () => {
    const r = await drive("exit0", [T1], ["--no-person"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("burgee: the agent exited (code 0) with 1 prompt");
  });
  it("prints the line even with --quiet", async () => {
    const r = await drive("exit3", [T1], ["--no-person", "--quiet"]);
    expect(r.code).toBe(3);
    expect(r.stderr.trim().split("\n")).toEqual([expect.stringMatching(/^burgee: the agent exited with code 3/)]);
  });
  it("an agent that answers its prompt and exits 0 ends burgee with 0", async () => {
    const r = await drive("clean", [T1], ["--no-person"]);
    expect(r.code).toBe(0);
    expect(promptAnswer(r).result).toEqual({ stopReason: "end_turn" });
    expect(r.stderr).not.toContain("the agent");
  });
});
