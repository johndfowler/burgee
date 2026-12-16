/* Budget v2 (1.2, budget.stateFile): the budget in a local state file. The file format and its strict reader, reserve
   then settle and release (pure), the store on a real file (mode 0600, labels and counts only, restart keeps spend, a
   crash between reserve and settle), every fail-closed case (corrupt, another version, unreadable, unwritable, locked,
   missing, full), two burgee processes on one file, the gate end to end (settle on the result, release on a no, the
   hand-back and cost pressure with reservations counted, budget_state refusals and their notice), and the command line
   tool refusing to start on a bad file. The default (no stateFile) is covered by every other gate test. Offline. */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { exporter, pipe } from "./helpers.js";
import { runGate, type GateEvent, type GateNotice } from "../src/proxy.js";
import { budgetOf, budgetStatePathOf, loadConfig, parseConfig } from "../src/config.js";
import { ExportedEventSchema, type ExportedEvent } from "../src/event-sink.js";
import { toOcsf } from "../src/ocsf.js";
import { formatBudgetStateNote } from "../src/status.js";
import {
  BUDGET_STATE_PROBLEMS, BudgetStateError, MAX_BUDGETS, ackIn, budgetKeyId, budgetStateLockOf, budgetStore, emptyBudgetFile, formatBudgetFile,
  parseBudgetFile, releaseIn, reserveIn, settleIn, stateIn, type BudgetStateProblem,
} from "../src/budget-state.js";

beforeEach(() => exporter.reset());
const tmp: string[] = [];
afterAll(() => { for (const d of tmp) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const dirOf = () => { const d = mkdtempSync(join(tmpdir(), "burgee-budget-state-")); tmp.push(d); return d; };

const CFG = { cap: 25, points: { 1: 1, 2: 10 } as { 1: number; 2: number }, handBackAt: 0.8 };
const RUN_A = "aaaaaaaaaaaa", RUN_B = "bbbbbbbbbbbb";
const K = "session:S";
const problemOf = (fn: () => unknown): BudgetStateProblem | "none" => {
  try { fn(); return "none"; } catch (e) { return e instanceof BudgetStateError ? e.problem : (() => { throw e; })(); }
};

describe("the state file format", () => {
  it("round-trips, keeps only hashed keys and counts, and drops a budget with nothing in it", () => {
    const id = budgetKeyId(K);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    let f = emptyBudgetFile();
    const r = reserveIn(f, id, `${RUN_A}-1`, 2, CFG);
    expect(r.outcome).toBe("reserved");
    f = r.next;
    expect(stateIn(f, id)).toEqual({ spent: 10, actions: 1 });
    expect(parseBudgetFile(formatBudgetFile(f))).toEqual(f);
    expect(formatBudgetFile(f)).toBe(`{"version":1,"budgets":{"${id}":{"spent":10,"actions":1,"reserved":{"${RUN_A}-1":10}}}}\n`);
    expect(formatBudgetFile(releaseIn(f, id, `${RUN_A}-1`))).toBe('{"version":1,"budgets":{}}\n');
  });

  it("settle keeps the points spent; release gives them back once; a repeat is a no-op", () => {
    const id = budgetKeyId(K);
    let f = reserveIn(emptyBudgetFile(), id, `${RUN_A}-1`, 2, CFG).next;
    f = reserveIn(f, id, `${RUN_A}-2`, 1, CFG).next;
    expect(stateIn(f, id)).toEqual({ spent: 11, actions: 2 });
    const settled = settleIn(f, id, `${RUN_A}-1`);
    expect(stateIn(settled, id)).toEqual({ spent: 11, actions: 2 });
    expect(settled.budgets[id]!.reserved).toEqual({ [`${RUN_A}-2`]: 1 });
    expect(settleIn(settled, id, `${RUN_A}-1`)).toBe(settled);
    expect(releaseIn(settled, id, `${RUN_A}-1`)).toBe(settled); /* settled: cannot be given back */
    const released = releaseIn(settled, id, `${RUN_A}-2`);
    expect(stateIn(released, id)).toEqual({ spent: 10, actions: 1 });
    expect(releaseIn(released, id, `${RUN_A}-2`)).toBe(released);
    expect(stateIn(ackIn(released, id), id)).toEqual({ spent: 10, actions: 1, handedBack: true });
  });

  it("refuses a step over the cap and a budget past the file's room", () => {
    const id = budgetKeyId(K);
    let f = emptyBudgetFile();
    f = reserveIn(f, id, `${RUN_A}-1`, 2, CFG).next;
    f = reserveIn(f, id, `${RUN_A}-2`, 2, CFG).next;
    expect(reserveIn(f, id, `${RUN_A}-3`, 2, CFG).outcome).toBe("over");
    expect(reserveIn(f, id, `${RUN_A}-3`, 1, CFG).outcome).toBe("reserved");
    const budgets: Record<string, any> = {};
    for (let i = 0; i < MAX_BUDGETS; i++) budgets[budgetKeyId(`session:${i}`)] = { spent: 1, actions: 1, reserved: {} };
    expect(reserveIn({ version: 1, budgets }, budgetKeyId("session:new"), `${RUN_A}-1`, 1, CFG).outcome).toBe("full");
  });

  it("reads strictly: anything else is corrupt, another version is wrong_version", () => {
    const id = budgetKeyId(K);
    const ok = { spent: 10, actions: 1, reserved: { [`${RUN_A}-1`]: 10 } };
    const corrupt: unknown[] = [
      "", "{", "[]", "null", "1", JSON.stringify({ budgets: {} }), JSON.stringify({ version: "1", budgets: {} }),
      JSON.stringify({ version: 1 }), JSON.stringify({ version: 1, budgets: [] }), JSON.stringify({ version: 1, budgets: {}, extra: 1 }),
      JSON.stringify({ version: 1, budgets: { "session:S": ok } }),
      JSON.stringify({ version: 1, budgets: { [id]: { ...ok, command: "rm -rf build" } } }),
      JSON.stringify({ version: 1, budgets: { [id]: { ...ok, spent: -1 } } }),
      JSON.stringify({ version: 1, budgets: { [id]: { ...ok, spent: 1.5 } } }),
      JSON.stringify({ version: 1, budgets: { [id]: { ...ok, handedBack: false } } }),
      JSON.stringify({ version: 1, budgets: { [id]: { ...ok, reserved: { "x-1": 10 } } } }),
      JSON.stringify({ version: 1, budgets: { [id]: { ...ok, reserved: { [`${RUN_A}-1`]: 11 } } } }),
      JSON.stringify({ version: 1, budgets: { [id]: { spent: 20, actions: 1, reserved: { [`${RUN_A}-1`]: 10, [`${RUN_A}-2`]: 10 } } } }),
      JSON.stringify({ version: 1, budgets: { [id]: { spent: 10, actions: 1 } } }),
    ];
    for (const text of corrupt) expect(problemOf(() => parseBudgetFile(text as string)), String(text)).toBe("corrupt");
    expect(problemOf(() => parseBudgetFile(JSON.stringify({ version: 2, budgets: {} })))).toBe("wrong_version");
    expect(problemOf(() => parseBudgetFile(JSON.stringify({ version: 0, budgets: {} })))).toBe("wrong_version");
  });
});

describe("the store on a real file", () => {
  it("open creates the file, mode 0600, with no session id, command, or path in it", () => {
    const file = join(dirOf(), "budget.json");
    const s = budgetStore(file, { run: RUN_A });
    s.open();
    expect(readFileSync(file, "utf8")).toBe('{"version":1,"budgets":{}}\n');
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    const r = s.reserve("session:secret-session-id", 2, CFG);
    expect(r).toMatchObject({ outcome: "reserved", id: `${RUN_A}-1`, state: { spent: 10, actions: 1 } });
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("secret-session-id");
    expect(text).not.toContain("session:");
    expect(text).toBe(`{"version":1,"budgets":{"${budgetKeyId("session:secret-session-id")}":{"spent":10,"actions":1,"reserved":{"${RUN_A}-1":10}}}}\n`);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(budgetStateLockOf(file))).toBe(false);
  });

  it("a restart keeps what was spent", () => {
    const file = join(dirOf(), "budget.json");
    const a = budgetStore(file, { run: RUN_A });
    a.open();
    const r = a.reserve(K, 2, CFG);
    if (r.outcome !== "reserved") throw new Error("not reserved");
    a.settle(K, r.id);
    const b = budgetStore(file, { run: RUN_B });
    b.open();
    expect(b.read(K)).toEqual({ spent: 10, actions: 1 });
    expect(b.reserve(K, 2, CFG).outcome).toBe("reserved");
    expect(b.reserve(K, 2, CFG).outcome).toBe("over");
    expect(b.read("session:other")).toEqual({ spent: 0, actions: 0 });
  });

  it("a crash between reserve and settle: the next run counts the reservation as spent, and it never expires", () => {
    const file = join(dirOf(), "budget.json");
    const a = budgetStore(file, { run: RUN_A });
    a.open();
    a.reserve(K, 2, CFG);
    /* burgee A is gone (no settle, no release). */
    const b = budgetStore(file, { run: RUN_B });
    b.open();
    expect(b.read(K)).toEqual({ spent: 10, actions: 1 });
    expect(parseBudgetFile(readFileSync(file, "utf8")).budgets[budgetKeyId(K)]!.reserved).toEqual({ [`${RUN_A}-1`]: 10 });
    /* B's own settle and release touch only B's ids. */
    b.release(K, `${RUN_B}-1`);
    expect(b.read(K)).toEqual({ spent: 10, actions: 1 });
  });

  it("fails closed: corrupt, another version, unreadable, unwritable, locked, missing, full; never a silent reset", () => {
    const dir = dirOf();
    const file = join(dir, "budget.json");
    writeFileSync(file, "not json");
    expect(problemOf(() => budgetStore(file).open())).toBe("corrupt");
    expect(problemOf(() => budgetStore(file).read(K))).toBe("corrupt");
    expect(problemOf(() => budgetStore(file).reserve(K, 1, CFG))).toBe("corrupt");
    expect(readFileSync(file, "utf8")).toBe("not json");
    writeFileSync(file, JSON.stringify({ version: 2, budgets: {} }));
    expect(problemOf(() => budgetStore(file).open())).toBe("wrong_version");

    const s = budgetStore(file, { run: RUN_A, lockWaitMs: 60 });
    writeFileSync(file, '{"version":1,"budgets":{}}\n');
    s.open();
    writeFileSync(budgetStateLockOf(file), "4242\n");
    expect(problemOf(() => s.reserve(K, 1, CFG))).toBe("locked");
    try { s.open(); } catch (e) { expect((e as Error).message).toContain(budgetStateLockOf(file)); }
    rmSync(budgetStateLockOf(file));
    expect(s.reserve(K, 1, CFG).outcome).toBe("reserved");

    rmSync(file);
    expect(problemOf(() => s.read(K))).toBe("missing");
    expect(problemOf(() => s.reserve(K, 1, CFG))).toBe("missing");

    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      writeFileSync(file, '{"version":1,"budgets":{}}\n');
      chmodSync(file, 0o000);
      expect(problemOf(() => budgetStore(file).open())).toBe("unreadable");
      chmodSync(file, 0o600);
      const t = budgetStore(file, { run: RUN_B });
      t.open();
      chmodSync(dir, 0o500);
      expect(problemOf(() => t.reserve(K, 1, CFG))).toBe("unwritable");
      expect(problemOf(() => budgetStore(join(dir, "new.json")).open())).toBe("unwritable");
      chmodSync(dir, 0o700);
    }

    const budgets: Record<string, any> = {};
    for (let i = 0; i < MAX_BUDGETS; i++) budgets[budgetKeyId(`session:${i}`)] = { spent: 1, actions: 1, reserved: {} };
    writeFileSync(file, JSON.stringify({ version: 1, budgets }));
    expect(problemOf(() => budgetStore(file).reserve("session:new", 1, CFG))).toBe("full");
    expect(budgetStore(file).read("session:1")).toEqual({ spent: 1, actions: 1 });
  });
});

const DIST = fileURLToPath(new URL("../dist/budget-state.js", import.meta.url));
describe("two burgee processes on one file", () => {
  it("never both spend the same headroom (four processes, 40 tries at 1 point, cap 20)", async () => {
    if (!existsSync(DIST)) throw new Error("build packages/proxy first (dist/budget-state.js)");
    const file = join(dirOf(), "budget.json");
    const script = `const { budgetStore } = await import(${JSON.stringify(new URL(`file://${DIST}`).href)});
const s = budgetStore(${JSON.stringify(file)}, { lockWaitMs: 10000 });
let n = 0; for (let i = 0; i < 10; i++) if (s.reserve("agent:shared", 1, { cap: 20, points: { 1: 1, 2: 10 } }).outcome === "reserved") n++;
process.stdout.write(String(n));`;
    const runs = await Promise.all([0, 1, 2, 3].map(() => new Promise<number>((done, fail) => {
      const p = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = "";
      p.stdout.on("data", (d) => { out += d; });
      p.stderr.on("data", (d) => { err += d; });
      p.on("close", (code) => code === 0 ? done(Number(out)) : fail(new Error(err)));
    })));
    expect(runs.reduce((a, b) => a + b, 0)).toBe(20);
    const f = parseBudgetFile(readFileSync(file, "utf8"));
    expect(stateIn(f, budgetKeyId("agent:shared"))).toEqual({ spent: 20, actions: 20 });
    expect(Object.keys(f.budgets[budgetKeyId("agent:shared")]!.reserved)).toHaveLength(20);
  }, 60_000);
});

/* ---- The gate end to end. ---- */
const NOW = Date.parse("Tue 2026-12-15 11:45 PM EST (UTC-05:00)");
const OPTS = [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }];
const C = { push: "git push --force origin main", clean: "rm -rf build", test: "npm test", list: "ls", env: "cat .env" };
const perm = (id: number, command: string, sessionId = "S") => ({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId, toolCall: { toolCallId: `c${id}`, kind: "execute", name: "shell", title: command, rawInput: { command } }, options: OPTS } });
const result = (id: number, status: "completed" | "failed" = "completed", sessionId = "S") => ({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: `c${id}`, status } } });

function gate(config: object, file: string, run: string, extra: { lockWaitMs?: number } = {}) {
  const editor = pipe(), agent = pipe();
  const events: GateEvent[] = [];
  const notices: GateNotice[] = [];
  const sink: ExportedEvent[] = [];
  const store = budgetStore(file, { run, lockWaitMs: extra.lockWaitMs ?? 60 });
  store.open();
  const done = runGate(editor.stream, agent.stream, {
    config: parseConfig(config), cwd: "/work/demo", realpath: (p) => p, now: () => NOW, budgetStore: store,
    onDecision: (e) => events.push(e), onNotice: (n) => notices.push(n), eventSink: (e) => { sink.push(e); },
  });
  return { editor, agent, events, notices, sink, store, close: async () => { await agent.close(); await editor.close(); await done; } };
}
type G = ReturnType<typeof gate>;
const answered = (g: G, id: number) => g.agent.until((x: any) => x.id === id && !("method" in x)) as Promise<any>;
const asked = (g: G, id: number) => g.editor.until((x: any) => x.id === id && x.method === "session/request_permission") as Promise<any>;
const say = (g: G, id: number, optionId: "allow_once" | "reject_once") => g.editor.send({ jsonrpc: "2.0", id, result: { outcome: { outcome: "selected", optionId } } } as any);
async function viaPerson(g: G, id: number, command: string, optionId: "allow_once" | "reject_once" = "allow_once") {
  await g.agent.send(perm(id, command) as any);
  await asked(g, id);
  await say(g, id, optionId);
  return answered(g, id);
}
async function ran(g: G, id: number, status: "completed" | "failed" = "completed") {
  await g.agent.send(result(id, status) as any);
  await g.editor.until((x: any) => x.method === "session/update" && x.params?.update?.toolCallId === `c${id}` && x.params?.update?.status === status);
}
const fileState = (file: string, key = K) => {
  const f = parseBudgetFile(readFileSync(file, "utf8"));
  return { ...stateIn(f, budgetKeyId(key)), open: Object.keys(f.budgets[budgetKeyId(key)]?.reserved ?? {}).length };
};
const trail = (g: G) => g.events.map((e) => `${e.tier}:${e.decision}:${e.reason}:${e.spent}`);

describe("budget.stateFile in burgee.json", () => {
  it("is off by default; a path is taken relative to the settings file", () => {
    expect(parseConfig({}).budget).toEqual({ cap: 100, points: { "1": 1, "2": 10 }, handBackAt: 0.8 });
    expect(budgetStatePathOf(parseConfig({}))).toBeUndefined();
    expect(budgetStatePathOf(parseConfig({ budget: { stateFile: null } }))).toBeUndefined();
    expect(budgetOf(parseConfig({ budget: { stateFile: "b.json" } }))).toEqual({ cap: 100, points: { 1: 1, 2: 10 }, handBackAt: 0.8 });
    for (const bad of ["", 1, true, "x".repeat(501)]) expect(() => parseConfig({ budget: { stateFile: bad } }), String(bad)).toThrow();
    const dir = dirOf();
    writeFileSync(join(dir, "burgee.json"), JSON.stringify({ budget: { stateFile: "state/budget.json" } }));
    expect(budgetStatePathOf(loadConfig(join(dir, "burgee.json")))).toBe(join(dir, "state/budget.json"));
  });
});

describe("the gate with a budget state file", () => {
  it("reserves before a step runs, settles on its result, releases on a no; a restart keeps the spend", async () => {
    const file = join(dirOf(), "budget.json");
    const g = gate({ budget: { cap: 25 } }, file, RUN_A);
    expect((await viaPerson(g, 1, C.push)).result.outcome.optionId).toBe("allow_once");
    expect(fileState(file)).toEqual({ spent: 10, actions: 1, open: 1 });
    await ran(g, 1);
    expect(fileState(file)).toEqual({ spent: 10, actions: 1, open: 0 });
    expect((await viaPerson(g, 2, C.clean, "reject_once")).result.outcome.optionId).toBe("reject_once");
    expect(fileState(file)).toEqual({ spent: 10, actions: 1, open: 0 });
    await g.agent.send(perm(3, C.list) as any);
    expect((await answered(g, 3)).result._meta.burgee.reason).toBe("tier_1");
    expect(fileState(file)).toEqual({ spent: 11, actions: 2, open: 1 });
    await ran(g, 3, "failed");
    expect(fileState(file)).toEqual({ spent: 11, actions: 2, open: 0 });
    await g.close();
    expect(trail(g)).toEqual(["2:forward:tier_2:10", "2:forward:tier_2:20", "1:allow:tier_1:11"]);

    /* burgee restarts: the same session picks up where it was. */
    const h = gate({ budget: { cap: 25 } }, file, RUN_B);
    await viaPerson(h, 4, C.push);
    await ran(h, 4);
    await h.agent.send(perm(5, C.clean) as any);
    const a5 = await answered(h, 5);
    expect(a5.result._meta.burgee).toMatchObject({ reason: "budget_exhausted" });
    await h.close();
    expect(trail(h)).toEqual(["2:forward:tier_2:21", "2:deny:budget_exhausted:21"]);
    expect(fileState(file)).toEqual({ spent: 21, actions: 3, open: 0 });
  });

  it("a crash between reserve and settle leaves the reservation spent; a question open at close is released", async () => {
    const file = join(dirOf(), "budget.json");
    const g = gate({ budget: { cap: 25 } }, file, RUN_A);
    await g.agent.send(perm(1, C.list) as any);
    await answered(g, 1);
    await g.agent.send(perm(2, C.push) as any);
    await asked(g, 2);
    /* While burgee A runs (or after it is killed here), a new burgee reads both reservations as spent. */
    expect(budgetStore(file, { run: RUN_B }).read(K)).toEqual({ spent: 11, actions: 2 });
    expect(fileState(file).open).toBe(2);
    await g.close();
    /* A clean close: the open question never ran (released); the allowed step may have run (settled, still spent). */
    expect(fileState(file)).toEqual({ spent: 1, actions: 1, open: 0 });
  });

  it("two gates on one file and one budget never both spend the same headroom", async () => {
    const file = join(dirOf(), "budget.json");
    const a = gate({ budget: { cap: 15, handBackAt: null } }, file, RUN_A);
    const b = gate({ budget: { cap: 15, handBackAt: null } }, file, RUN_B);
    await a.agent.send(perm(1, C.push) as any);
    await asked(a, 1);
    await b.agent.send(perm(2, C.push) as any);
    expect((await answered(b, 2)).result._meta.burgee).toMatchObject({ reason: "budget_exhausted" });
    await say(a, 1, "allow_once");
    await answered(a, 1);
    await a.close(); await b.close();
    expect(fileState(file)).toEqual({ spent: 10, actions: 1, open: 0 });
  });

  it("the 80% hand-back and cost pressure count reservations", async () => {
    const file = join(dirOf(), "budget.json");
    const g = gate({ budget: { cap: 25 } }, file, RUN_A);
    await viaPerson(g, 1, C.push);
    await g.agent.send(perm(2, C.clean) as any); /* still open: its 10 points are reserved */
    await asked(g, 2);
    await g.agent.send(perm(3, C.test) as any);
    const ask = await asked(g, 3);
    expect(ask.params._meta.burgee).toMatchObject({ tier: 1, reason: "budget_hand_back" });
    expect(ask.params.toolCall.title).toContain("Actual: 20 spent over 2 actions, 5 left.");
    expect(g.notices.filter((n) => n.code === "cost_pressure").map((n) => [n.pressure, n.spent])).toEqual([["cap_80", 20]]);
    await say(g, 3, "allow_once");
    await answered(g, 3);
    expect(fileState(file).handedBack).toBe(true);
    await say(g, 2, "reject_once");
    await answered(g, 2);
    await g.close();
    expect(fileState(file)).toEqual({ spent: 11, actions: 2, handedBack: true, open: 0 });
  });

  it("a file burgee cannot use refuses every call that costs points (budget_state), with one notice per problem", async () => {
    const file = join(dirOf(), "budget.json");
    const g = gate({ budget: { cap: 25 } }, file, RUN_A);
    writeFileSync(file, "{ not a budget");
    await g.agent.send(perm(1, C.list) as any);
    const a1 = await answered(g, 1);
    expect(a1.result.outcome.optionId).toBe("reject_once");
    expect(a1.result._meta.burgee).toMatchObject({ tier: 1, reason: "budget_state", actionClass: "forbidden", rule: "policy.budget_state" });
    await g.agent.send(perm(2, C.push) as any);
    expect((await answered(g, 2)).result._meta.burgee.reason).toBe("budget_state");
    await g.agent.send(perm(3, C.env) as any);
    expect((await answered(g, 3)).result._meta.burgee.reason).toBe("tier_3");
    expect(readFileSync(file, "utf8")).toBe("{ not a budget");
    /* Locked by another (or a killed) burgee. */
    writeFileSync(file, '{"version":1,"budgets":{}}\n');
    writeFileSync(budgetStateLockOf(file), "4242\n");
    await g.agent.send(perm(4, C.list) as any);
    expect((await answered(g, 4)).result._meta.burgee.reason).toBe("budget_state");
    rmSync(budgetStateLockOf(file));
    await g.agent.send(perm(5, C.list) as any);
    expect((await answered(g, 5)).result._meta.burgee.reason).toBe("tier_1");
    rmSync(file);
    await g.agent.send(perm(6, C.list) as any);
    expect((await answered(g, 6)).result._meta.burgee.reason).toBe("budget_state");
    await g.close();
    const notes = g.notices.filter((n) => n.code === "budget_state");
    expect(notes.map((n) => n.budgetProblem)).toEqual(["corrupt", "locked", "missing"]);
    expect(notes.map((n) => formatBudgetStateNote(n))).toEqual([
      "burgee: budget_state: the budget state file could not be used (corrupt: it is not a burgee budget state file); calls that cost points are refused (fail closed)",
      "burgee: budget_state: the budget state file could not be used (locked: another burgee holds its lock); calls that cost points are refused (fail closed)",
      "burgee: budget_state: the budget state file could not be used (missing: it went missing after burgee wrote it); calls that cost points are refused (fail closed)",
    ]);
    expect(trail(g).map((t) => t.split(":").slice(0, 3).join(":"))).toEqual(["1:deny:budget_state", "2:deny:budget_state", "3:deny:tier_3", "1:deny:budget_state", "1:allow:tier_1", "1:deny:budget_state"]);
    /* The same notice reaches the event sink (strict schema) and OCSF, with the fixed code only. */
    const sinkNotes = g.sink.filter((e) => e.type === "notice" && e.code === "budget_state");
    expect(sinkNotes).toHaveLength(3);
    for (const e of sinkNotes) {
      expect(ExportedEventSchema.parse(e)).toEqual(e);
      expect(JSON.stringify(e)).not.toContain(file);
      expect((toOcsf(e, "test").unmapped as Record<string, unknown>).budget_problem).toBe((e as any).budgetProblem);
    }
    const spans = exporter.getFinishedSpans().filter((s) => s.name === "burgee budget_state");
    expect(spans.map((s) => s.attributes["burgee.budget.state_problem"])).toEqual(["corrupt", "locked", "missing"]);
  });

  it("the event schema, the notice, and the problem list agree", () => {
    for (const p of BUDGET_STATE_PROBLEMS) expect(() => ExportedEventSchema.parse({ type: "notice", sessionId: "S", code: "budget_state", budgetProblem: p, timestamp: new Date(NOW).toISOString() })).not.toThrow();
    expect(formatBudgetStateNote({ budgetProblem: "unwritable" })).not.toMatch(/\x1b/);
  });
});

/* The real command line tool refuses to start on a budget state file it cannot use. */
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
describe("the command line tool", () => {
  it("refuses to start (exit 2) on a corrupt or wrong-version file, naming the file; starts and creates it otherwise", () => {
    const dir = dirOf();
    const settings = join(dir, "burgee.json");
    writeFileSync(settings, JSON.stringify({ selfCheck: false, budget: { stateFile: "budget-state.json" } }));
    const agent = join(dir, "agent.cjs");
    writeFileSync(agent, "process.exit(0)\n");
    const run = () => spawnSync(process.execPath, [CLI, "--config", settings, "--no-person", "--", process.execPath, agent], { cwd: dir, input: "", encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
    writeFileSync(join(dir, "budget-state.json"), "garbage");
    let r = run();
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("burgee: refusing to start: the budget state file could not be used (corrupt: it is not a burgee budget state file (not JSON)): " + join(dir, "budget-state.json"));
    writeFileSync(join(dir, "budget-state.json"), JSON.stringify({ version: 9, budgets: {} }));
    r = run();
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("(wrong_version: ");
    rmSync(join(dir, "budget-state.json"));
    r = run();
    expect(r.stderr).not.toContain("refusing to start");
    expect(readFileSync(join(dir, "budget-state.json"), "utf8")).toBe('{"version":1,"budgets":{}}\n');
  });
});
