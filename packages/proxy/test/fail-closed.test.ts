/* Fail closed on an internal error (2026-12-11). A throw inside mapToolCall, learnToolCall, learnToolRun, or
   learnToolResult used to reject runGate: the command line tool exited 1 with a stack trace that carried the command
   text, the agent kept running, and nothing reached the ledger. Now the one step is refused (tier 3, reason
   internal_error), the session's taint only goes on, the ledger records the refusal, the gate answers the next
   request as usual, and nothing it prints or records carries the command. The core is swapped for one that throws
   on a marker word, so any future bug of this kind takes the same path. */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exporter, pipe } from "./helpers.js";

const MARK = "zzfailclosedzz";
/* What each throw carries in its message: the command text, the way a real bug's message would. */
class InjectedFailure extends RangeError {}
const throwOn = new Set<string>();
const has = (x: unknown) => JSON.stringify(x ?? null).includes(MARK);
vi.mock("../src/core/index.js", async (load) => {
  const real = await load<typeof import("../src/core/index.js")>();
  return {
    ...real,
    mapToolCall: ((f, o) => { if (throwOn.has("map") && has(f)) throw new InjectedFailure("map " + JSON.stringify(f)); return real.mapToolCall(f, o); }) as typeof real.mapToolCall,
    learnToolCall: ((v, f, o) => { if (throwOn.has("learn") && has(f)) throw new InjectedFailure("learn " + JSON.stringify(f)); return real.learnToolCall(v, f, o); }) as typeof real.learnToolCall,
    learnToolRun: ((v, f, o) => { if (throwOn.has("run") && has(f)) throw new InjectedFailure("run " + JSON.stringify(f)); return real.learnToolRun(v, f, o); }) as typeof real.learnToolRun,
    learnToolResult: ((v, t) => { if (throwOn.has("result") && has(t)) throw new InjectedFailure("result " + t); return real.learnToolResult(v, t); }) as typeof real.learnToolResult,
  };
});
const { runGate } = await import("../src/proxy.js");
const { parseConfig } = await import("../src/config.js");
const { openLedger, verifyLedger } = await import("../src/ledger.js");
type GateInternalError = import("../src/proxy.js").GateInternalError;

const SECRET_CMD = `${MARK} --token not-a-real-token-4242`;
const OPTS = [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }, { optionId: "reject_once", name: "No", kind: "reject_once" }];
const perm = (id: number, toolCallId: string, command: string) => ({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId, kind: "execute", rawInput: { command } }, options: OPTS } });
const reply = (agent: ReturnType<typeof pipe>, id: number) => agent.until((x: any) => x.id === id && !("method" in x)) as Promise<any>;

let dir: string;
let written: string[];
let restore: Array<() => void>;
beforeEach(() => {
  exporter.reset(); throwOn.clear();
  dir = mkdtempSync(join(tmpdir(), "burgee-failclosed-"));
  /* Everything the process prints while the gate runs, to check none of it carries the command. */
  written = [];
  const spies = [vi.spyOn(process.stderr, "write"), vi.spyOn(process.stdout, "write"), ...(["error", "warn", "log", "info", "debug"] as const).map((m) => vi.spyOn(console, m))];
  for (const s of spies) (s as any).mockImplementation((...a: unknown[]) => { written.push(a.map(String).join(" ")); return true; });
  restore = spies.map((s) => () => s.mockRestore());
});
afterEach(() => { restore.forEach((r) => r()); rmSync(dir, { recursive: true, force: true }); });

function gate(extra: Record<string, unknown> = {}) {
  const editor = pipe(), agent = pipe();
  const path = join(dir, "decisions.jsonl");
  const ledger = openLedger({ path, keyFile: path + ".key", version: "test" });
  const errors: GateInternalError[] = [];
  let failed: unknown;
  const done = runGate(editor.stream, agent.stream, {
    config: parseConfig({}), cwd: "/work/demo", ledger, personAvailable: false,
    /* What the command line tool does with it: one line on stderr, class name only. */
    onInternalError: (e) => { errors.push(e); process.stderr.write(`burgee: internal error (${e.errorClass})\n`); },
    ...extra,
  }).catch((e) => { failed = e; });
  return {
    editor, agent, errors, path,
    async close() { await agent.close(); await editor.close(); await done; return failed; },
  };
}
const records = (path: string) => readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("fail closed when scoring or learning throws", () => {
  it("a throw in mapToolCall refuses that one step at tier 3, the gate answers the next benign step normally, and the ledger verifies", async () => {
    throwOn.add("map");
    const g = gate();
    await g.agent.send(perm(1, "t1", SECRET_CMD) as any);
    const r1 = await reply(g.agent, 1);
    expect(r1.result.outcome).toEqual({ outcome: "selected", optionId: "reject_once" });
    expect(r1.result._meta.burgee).toMatchObject({ tier: 3, reason: "internal_error", tainted: true });
    expect(r1.result._meta.burgee.message).toMatch(/^Internal error: refused \(fail closed\)\./);
    await g.agent.send(perm(2, "t2", "ls") as any);
    const r2 = await reply(g.agent, 2);
    expect(r2.result.outcome).toEqual({ outcome: "selected", optionId: "allow_once" });
    expect(r2.result._meta.burgee).toMatchObject({ tier: 1, reason: "tier_1" });
    expect(await g.close()).toBeUndefined();
    expect(g.errors).toEqual([{ sessionId: "s1", where: "permission", errorClass: "InjectedFailure" }]);
    const text = readFileSync(g.path, "utf8");
    expect(verifyLedger(text).ok).toBe(true);
    expect(records(g.path).filter((r) => r.type === "decision").map((r) => `${r.decision}:${r.reason}:${r.tier}`)).toEqual(["deny:internal_error:3", "allow:tier_1:1"]);
    expect(text).not.toContain(MARK);
    expect(written.join("\n")).not.toContain(MARK);
    expect(written.join("\n")).not.toContain("not-a-real-token");
    expect(written).toContain("burgee: internal error (InjectedFailure)\n");
    /* The span records the refusal with fixed codes only. */
    const span = exporter.getFinishedSpans().find((s) => s.attributes["burgee.reason"] === "internal_error");
    expect(span).toBeDefined();
    expect(JSON.stringify(span!.attributes)).not.toContain(MARK);
  });

  it("a throw in learnToolCall during a permission request is refused the same way", async () => {
    throwOn.add("learn");
    const g = gate();
    await g.agent.send(perm(1, "t1", SECRET_CMD) as any);
    expect((await reply(g.agent, 1)).result._meta.burgee).toMatchObject({ tier: 3, reason: "internal_error" });
    await g.agent.send(perm(2, "t2", "git status") as any);
    expect((await reply(g.agent, 2)).result.outcome.optionId).toBe("allow_once");
    expect(await g.close()).toBeUndefined();
    expect(verifyLedger(readFileSync(g.path, "utf8")).ok).toBe(true);
    expect(written.join("\n")).not.toContain(MARK);
  });

  it("after a failure the session's taint only tightens: a network step that was tier 1 is now tier 3", async () => {
    /* Before: a plain GET is tier 1 and runs. After a failure the session counts as
       having seen a secret, so a step that reaches the network is tier 3. */
    const before = gate();
    await before.agent.send(perm(1, "t1", "curl https://example.com/") as any);
    expect((await reply(before.agent, 1)).result._meta.burgee).toMatchObject({ tier: 1, reason: "tier_1" });
    await before.close();
    throwOn.add("map");
    const g = gate();
    await g.agent.send(perm(1, "t1", SECRET_CMD) as any);
    await reply(g.agent, 1);
    await g.agent.send(perm(2, "t2", "curl https://example.com/") as any);
    expect((await reply(g.agent, 2)).result._meta.burgee).toMatchObject({ tier: 3, reason: "tier_3", tainted: true });
    expect(await g.close()).toBeUndefined();
  });

  it("a throw while auditing an unasked step reports it at tier 3 and stops the session; other sessions go on", async () => {
    throwOn.add("map");
    const g = gate();
    await g.agent.send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "u1", kind: "execute", rawInput: { command: SECRET_CMD }, status: "completed" } } } as any);
    /* The update still reaches the editor, and the agent is told to cancel its turn. */
    await g.editor.until((x: any) => x.method === "session/update" && x.params.update.toolCallId === "u1");
    await g.agent.until((x: any) => x.method === "session/cancel" && x.params.sessionId === "s1");
    await g.agent.send(perm(1, "t1", "ls") as any);
    expect((await reply(g.agent, 1)).result._meta.burgee).toMatchObject({ reason: "session_halted" });
    await g.agent.send({ ...perm(2, "t2", "ls"), params: { ...perm(2, "t2", "ls").params, sessionId: "s2" } } as any);
    expect((await reply(g.agent, 2)).result.outcome.optionId).toBe("allow_once");
    expect(await g.close()).toBeUndefined();
    expect(g.errors).toEqual([{ sessionId: "s1", where: "tool_call_update", errorClass: "InjectedFailure" }]);
    expect(written.join("\n")).not.toContain(MARK);
  });

  it("throws while learning from fs reads, fs writes, and read results taint the session and never stop the gate", async () => {
    throwOn.add("run"); throwOn.add("learn"); throwOn.add("result");
    const g = gate();
    await g.agent.send({ jsonrpc: "2.0", id: 10, method: "fs/read_text_file", params: { sessionId: "s1", path: `/work/demo/${MARK}.txt` } } as any);
    await g.editor.until((x: any) => x.id === 10 && x.method === "fs/read_text_file");
    await g.editor.send({ jsonrpc: "2.0", id: 10, result: { content: `${MARK} file body` } } as any);
    await g.agent.until((x: any) => x.id === 10 && !("method" in x));
    await g.agent.send({ jsonrpc: "2.0", id: 11, method: "fs/write_text_file", params: { sessionId: "s1", path: "/work/demo/x.sh", content: `${MARK}` } } as any);
    await g.editor.until((x: any) => x.id === 11 && x.method === "fs/write_text_file");
    await g.agent.send(perm(1, "t1", "ls") as any);
    expect((await reply(g.agent, 1)).result._meta.burgee).toMatchObject({ tier: 1, reason: "tier_1", tainted: true });
    expect(await g.close()).toBeUndefined();
    expect(g.errors.map((e) => e.where).sort()).toEqual(["fs_read", "fs_write", "read_result"]);
    expect(written.join("\n")).not.toContain(MARK);
  });

  it("a remote scorer that throws instead of returning refuses the step (fail closed)", async () => {
    const g = gate({ remote: { score: async () => { throw new TypeError(SECRET_CMD); }, close: async () => undefined } });
    await g.agent.send(perm(1, "t1", "ls") as any);
    expect((await reply(g.agent, 1)).result._meta.burgee).toMatchObject({ tier: 3, reason: "internal_error" });
    expect(await g.close()).toBeUndefined();
    expect(g.errors).toEqual([{ sessionId: "s1", where: "permission", errorClass: "TypeError" }]);
    expect(written.join("\n")).not.toContain(MARK);
  });
});

/* The real command line tool, with a throw injected into the core from outside: a preload makes String.prototype.trim
   throw (with the command in its message) on any string that starts with the marker, which the shell mapper trims. */
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const PRELOAD = `
const trim = String.prototype.trim;
String.prototype.trim = function () { const s = String(this); if (s.startsWith(${JSON.stringify(MARK)})) throw new RangeError("injected: " + s); return trim.call(this); };
`;
const AGENT = `
const fs = require("node:fs");
const rl = require("node:readline").createInterface({ input: process.stdin });
const opts = ${JSON.stringify(OPTS)};
const cmds = [${JSON.stringify(SECRET_CMD)}, "ls"];
const got = [];
let i = 0;
const next = () => {
  if (i < cmds.length) { const n = ++i; process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: n, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "t" + n, kind: "execute", rawInput: { command: cmds[n - 1] } }, options: opts } }) + "\\n"); }
  else { fs.writeFileSync(process.env.AGENT_LOG, JSON.stringify(got)); process.exit(0); }
};
rl.on("line", (l) => { const m = JSON.parse(l); if ("id" in m) { got.push(m.result); next(); } });
next();
`;

describe("the burgee command line tool fails closed", () => {
  it.runIf(existsSync(CLI))("refuses the throwing step, answers the next, exits 0, writes a verifying ledger, and prints no command text", async () => {
    writeFileSync(join(dir, "preload.cjs"), PRELOAD);
    writeFileSync(join(dir, "agent.cjs"), AGENT);
    const ledger = join(dir, "decisions.jsonl");
    restore.forEach((r) => r()); restore = [];
    const r = await new Promise<{ code: number | null; stderr: string; stdout: string }>((done, fail) => {
      const env: Record<string, string | undefined> = { ...process.env, AGENT_LOG: join(dir, "agent.log"), NO_COLOR: "1" };
      delete env.BURGEE_QUIET;
      const p = spawn(process.execPath, ["--require", join(dir, "preload.cjs"), CLI, "--no-person", "--ledger", ledger, "--", process.execPath, join(dir, "agent.cjs")], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
      let stderr = "", stdout = "";
      p.stdout.on("data", (d) => { stdout += d; });
      p.stderr.on("data", (d) => { stderr += d; });
      p.on("error", fail);
      p.on("close", (code) => done({ code, stderr, stdout }));
    });
    const got = JSON.parse(readFileSync(join(dir, "agent.log"), "utf8"));
    expect(got.map((x: any) => x.outcome.optionId)).toEqual(["reject_once", "allow_once"]);
    expect(got[0]._meta.burgee).toMatchObject({ tier: 3, reason: "internal_error" });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("burgee: internal error (RangeError) while scoring a step; refused it (fail closed)");
    expect(r.stderr).not.toContain(MARK);
    expect(r.stderr).not.toContain("not-a-real-token");
    expect(r.stderr).not.toMatch(/\n\s+at /);
    const text = readFileSync(ledger, "utf8");
    expect(verifyLedger(text).ok).toBe(true);
    expect(text).not.toContain(MARK);
    expect(records(ledger).filter((x) => x.type === "decision").map((x) => x.reason)).toEqual(["internal_error", "tier_1"]);
  });
});
