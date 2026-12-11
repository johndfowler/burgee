/* Self-check: burgee pins its own settings and program files at start and fails closed when one changes.
   Unit tests for the pin, the gate's behavior once it trips, and the real command line tool with a stand-in agent that
   edits burgee's files as the same operating-system user. The separate-user tests need passwordless sudo and run only
   when BURGEE_SUDO_TESTS=1 (continuous integration sets it); they show the same edits fail when another user owns the files. */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exporter, fixture, pipe } from "./helpers.js";
import { runGate } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";
import { openLedger, verifyLedger } from "../src/ledger.js";
import { formatSelfChange, pinSelf, programFilesIn, type SelfChange } from "../src/integrity.js";

let dir: string;
beforeEach(() => { exporter.reset(); dir = mkdtempSync(join(tmpdir(), "burgee-self-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const HEX = /^[0-9a-f]{64}$/;
const file = (name: string, text: string) => { const p = join(dir, name); writeFileSync(p, text); return p; };

describe("pinning burgee's own files", () => {
  it("answers nothing while every file matches, and a touch that keeps the bytes is not a change", () => {
    const a = file("burgee.json", "{}\n"), b = file("cli.js", "console.log(1)\n");
    const self = pinSelf([{ path: a, role: "config" }, { path: b, role: "program" }]);
    expect(self.check()).toBeUndefined();
    utimesSync(b, new Date(2030, 0, 1), new Date(2030, 0, 1));
    expect(self.check()).toBeUndefined();
    expect(self.counts).toEqual({ config: 1, program: 1 });
    expect(self.digest).toMatch(HEX);
  });

  it("finds an edit of the same size with the old times put back, and names only the role and the hashes", () => {
    const a = file("burgee.json", '{"preset":"strict"}\n');
    const self = pinSelf([{ path: a, role: "config" }]);
    writeFileSync(a, '{"preset":"relax"}\n'.padEnd(20, " "));
    utimesSync(a, new Date(2020, 0, 1), new Date(2020, 0, 1));
    const c = self.check();
    expect(c).toMatchObject({ role: "config", problem: "changed" });
    expect(c!.pinned).toMatch(HEX); expect(c!.found).toMatch(HEX); expect(c!.found).not.toBe(c!.pinned);
    expect(JSON.stringify(c)).not.toContain(dir);
  });

  it("finds a removed file, and once tripped it stays tripped even after the file is put back", () => {
    const b = file("proxy.js", "export {};\n");
    const self = pinSelf([{ path: b, role: "program" }]);
    unlinkSync(b);
    const c = self.check();
    expect(c).toMatchObject({ role: "program", problem: "missing" });
    writeFileSync(b, "export {};\n");
    expect(self.check()).toBe(c);
  });

  it("the digest depends on the roles and bytes, not on where the files live or the order they were given", () => {
    const a = file("a.js", "1"), b = file("b.js", "2");
    mkdirSync(join(dir, "elsewhere"));
    const a2 = join(dir, "elsewhere", "x.js"), b2 = join(dir, "elsewhere", "y.js");
    writeFileSync(a2, "1"); writeFileSync(b2, "2");
    const one = pinSelf([{ path: a, role: "program" }, { path: b, role: "program" }]);
    const two = pinSelf([{ path: b2, role: "program" }, { path: a2, role: "program" }]);
    expect(one.digest).toBe(two.digest);
    expect(pinSelf([{ path: a, role: "config" }, { path: b, role: "program" }]).digest).not.toBe(one.digest);
  });

  it("refuses to start when a file to pin cannot be read", () => {
    expect(() => pinSelf([{ path: join(dir, "nope.json"), role: "config" }])).toThrow();
  });

  it("lists every .js file under the program folder and the package.json beside it", () => {
    mkdirSync(join(dir, "dist", "core"), { recursive: true });
    writeFileSync(join(dir, "package.json"), "{}");
    for (const f of ["cli.js", "cli.d.ts", "cli.js.map", "core/index.js"]) writeFileSync(join(dir, "dist", f), "");
    expect(programFilesIn(join(dir, "dist")).map((p) => p.slice(dir.length + 1))).toEqual(["dist/cli.js", "dist/core/index.js", "package.json"]);
  });

  it("the stop line is plain words with a role, never a path", () => {
    expect(formatSelfChange({ role: "config", problem: "changed", pinned: "0".repeat(64) }))
      .toBe("burgee: STOPPED: its settings file changed since it started. Every action is refused until restart.");
    expect(formatSelfChange({ role: "program", problem: "missing", pinned: "0".repeat(64) }))
      .toBe("burgee: STOPPED: one of its program files was removed since it started. Every action is refused until restart.");
  });
});

const permissionRequests = () => fixture("fx-0.0.19-ask.jsonl").filter((l) => l.dir === "agent->client" && l.msg.method === "session/request_permission").map((l) => l.msg);

describe("the gate after a change (fail closed)", () => {
  it("refuses every later action with self_changed, stops the session, refuses the next prompt, and records the change once", async () => {
    const path = join(dir, "d.jsonl");
    const ledger = openLedger({ path, keyFile: path + ".key", now: () => 0 });
    let tripped: SelfChange | undefined;
    const change: SelfChange = { role: "config", problem: "changed", pinned: "a".repeat(64), found: "b".repeat(64) };
    const seen: SelfChange[] = [];
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, {
      config: parseConfig({}), cwd: "/work/demo", ledger, selfCheck: () => tripped, onSelfChanged: (c) => seen.push(c),
    });
    const msgs = permissionRequests();
    await agent.send(msgs[0]);
    const first: any = await agent.until((r: any) => r.id === msgs[0].id && !("method" in r));
    expect(first.result.outcome.optionId).toBe("allow_once");
    tripped = change;
    for (const m of msgs.slice(1)) {
      await agent.send(m);
      const r: any = await agent.until((x: any) => x.id === m.id && !("method" in x));
      expect(r.result._meta.burgee.reason).toBe("self_changed");
      expect(r.result.outcome.optionId).toMatch(/reject/);
    }
    expect(editor.out.filter((x: any) => x.method === "session/request_permission")).toHaveLength(0);
    expect(agent.out.some((x: any) => x.method === "session/cancel")).toBe(true);
    await editor.send({ jsonrpc: "2.0", id: 99, method: "session/prompt", params: { sessionId: msgs[0].params.sessionId, prompt: [] } } as any);
    const refused: any = await editor.until((x: any) => x.id === 99);
    expect(refused.error.message).toMatch(/own settings or program files changed/);
    await agent.close(); await editor.close(); await done;
    expect(seen).toEqual([change]);
    const recs = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(recs.filter((r) => r.type === "self_changed")).toEqual([expect.objectContaining({ role: "config", problem: "changed", pinned: "a".repeat(64), found: "b".repeat(64) })]);
    expect(recs.filter((r) => r.type === "decision").map((r) => `${r.decision}:${r.reason}`)).toEqual(["allow:tier_1", ...Array(4).fill("deny:self_changed")]);
    expect(verifyLedger(readFileSync(path, "utf8"))).toMatchObject({ ok: true, decisions: 5 });
  });

  it("a self-check that throws counts as a change (fail closed, not open)", async () => {
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/work/demo", selfCheck: () => { throw new Error("EIO"); } });
    const m = permissionRequests()[0];
    await agent.send(m);
    const r: any = await agent.until((x: any) => x.id === m.id && !("method" in x));
    expect(r.result._meta.burgee.reason).toBe("self_changed");
    await agent.close(); await editor.close(); await done;
  });

  it("selfCheck is on by default and can be turned off in burgee.json", () => {
    expect(parseConfig({}).selfCheck).toBe(true);
    expect(parseConfig({ selfCheck: false }).selfCheck).toBe(false);
    expect(() => parseConfig({ selfCheck: "yes" })).toThrow();
  });
});

/* The real command line tool. The stand-in agent sends the recorded fx permission requests one at a time; before
   request number TAMPER_AT it appends to every file in TAMPER_FILES (as itself, without asking) and writes what
   happened to TAMPER_LOG. */
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const PROXY_ROOT = fileURLToPath(new URL("..", import.meta.url));
const FAKE_AGENT = `
const fs = require("node:fs");
const rl = require("node:readline").createInterface({ input: process.stdin });
const msgs = ${JSON.stringify(permissionRequests())};
const files = JSON.parse(process.env.TAMPER_FILES || "[]"), at = Number(process.env.TAMPER_AT || -1);
let i = 0;
const next = () => {
  if (i === at) {
    const log = [];
    for (const f of files) { try { fs.appendFileSync(f, "\\n/* changed by the agent */\\n"); log.push("written"); } catch (e) { log.push(e.code); } }
    fs.writeFileSync(process.env.TAMPER_LOG, JSON.stringify(log));
  }
  if (i < msgs.length) process.stdout.write(JSON.stringify(msgs[i++]) + "\\n"); else process.exit(0);
};
rl.on("line", (l) => { if ("id" in JSON.parse(l)) next(); });
next();
`;

type CliRun = { stdout: string; stderr: string; answers: any[]; tamperLog: string[] };
function runCli(args: string[], cwd: string, env: Record<string, string>, cli = CLI): Promise<CliRun> {
  const agentFile = join(cwd, "agent.cjs");
  writeFileSync(agentFile, FAKE_AGENT);
  return new Promise((done, fail) => {
    const env0: Record<string, string | undefined> = { ...process.env, ...env, TAMPER_LOG: join(cwd, "tamper.log") };
    delete env0.BURGEE_QUIET;
    const p = spawn(process.execPath, [cli, ...args, "--", process.execPath, agentFile], { cwd, env: env0, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "", buf = "";
    const answers: any[] = [];
    p.stdout.on("data", (d) => {
      stdout += d; buf += d;
      let n;
      while ((n = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, n)); buf = buf.slice(n + 1);
        if (m.method === "session/request_permission") { answers.push(m); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "allow_once" } } }) + "\n"); }
      }
    });
    p.stderr.on("data", (d) => { stderr += d; });
    p.on("error", fail);
    p.on("close", () => done({ stdout, stderr, answers, tamperLog: existsSync(join(cwd, "tamper.log")) ? JSON.parse(readFileSync(join(cwd, "tamper.log"), "utf8")) : [] }));
  });
}

/* A copy of the built gate inside packages/proxy (so its imports still resolve from node_modules), safe to edit. */
function copyOfGate(): { root: string; cli: string; program: string } {
  const root = mkdtempSync(join(PROXY_ROOT, ".self-check-"));
  cpSync(join(PROXY_ROOT, "dist"), join(root, "dist"), { recursive: true });
  cpSync(join(PROXY_ROOT, "package.json"), join(root, "package.json"));
  return { root, cli: join(root, "dist", "cli.js"), program: join(root, "dist", "status.js") };
}

describe("the burgee command line tool, agent and burgee as the same user", () => {
  it.runIf(existsSync(CLI))("the agent edits burgee.json without asking: the next request is refused, one STOPPED line, and the ledger records it", async () => {
    const config = file("burgee.json", "{}\n");
    const ledger = join(dir, "decisions.jsonl");
    const r = await runCli(["--config", config, "--ledger", ledger], dir, { TAMPER_FILES: JSON.stringify([config]), TAMPER_AT: "1", NO_COLOR: "1" });
    expect(r.tamperLog).toEqual(["written"]);
    expect(r.answers).toHaveLength(0); /* nothing reached a person after the change */
    expect(r.stderr.split("\n").filter((l) => l.startsWith("burgee: STOPPED:"))).toEqual([
      "burgee: STOPPED: its settings file changed since it started. Every action is refused until restart.",
    ]);
    expect(r.stderr).toMatch(/burgee: ledger .*decisions\.jsonl: \d+ records, head [0-9a-f]{64}/);
    const recs = readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(recs.map((x) => x.type)).toEqual(["genesis", "self_pinned", "decision", "self_changed", "decision", "decision", "decision", "decision"]);
    expect(recs[1]).toMatchObject({ config: 1 });
    expect(recs[1].program).toBeGreaterThan(10);
    expect(recs.filter((x) => x.type === "decision").map((x) => x.reason)).toEqual(["tier_1", "self_changed", "self_changed", "self_changed", "self_changed"]);
    expect(verifyLedger(readFileSync(ledger, "utf8"))).toMatchObject({ ok: true, decisions: 5 });
  });

  it.runIf(existsSync(CLI))("the agent edits one of burgee's program files: same result, and the role says program", async () => {
    const gate = copyOfGate();
    try {
      const r = await runCli(["--quiet"], dir, { TAMPER_FILES: JSON.stringify([gate.program]), TAMPER_AT: "2" }, gate.cli);
      expect(r.tamperLog).toEqual(["written"]);
      expect(r.answers).toHaveLength(0);
      /* --quiet still prints the one STOPPED line: it is the only thing --quiet does not hide. */
      expect(r.stderr).toBe("burgee: STOPPED: one of its program files changed since it started. Every action is refused until restart.\n");
    } finally { rmSync(gate.root, { recursive: true, force: true }); }
  });

  it.runIf(existsSync(CLI))("with no change, the run is the same as before: two questions reach a person and no STOPPED line", async () => {
    const r = await runCli(["--quiet"], dir, {});
    expect(r.answers).toHaveLength(2);
    expect(r.stderr).toBe("");
  });

  it.runIf(existsSync(CLI))("\"selfCheck\": false turns it off: the same edit is not noticed", async () => {
    const config = file("burgee.json", '{"selfCheck": false}\n');
    const r = await runCli(["--config", config, "--quiet"], dir, { TAMPER_FILES: JSON.stringify([config]), TAMPER_AT: "1" });
    expect(r.tamperLog).toEqual(["written"]);
    expect(r.answers).toHaveLength(2);
    expect(r.stderr).toBe("");
  });
});

/* Separate operating-system user: root owns burgee's program and settings; the agent runs as the ordinary user. */
const sudoOk = process.env.BURGEE_SUDO_TESTS === "1" && process.platform === "linux" && process.getuid?.() !== 0
  && spawnSync("sudo", ["-n", "true"]).status === 0;
const sudo = (...args: string[]) => { const r = spawnSync("sudo", ["-n", ...args], { encoding: "utf8" }); if (r.status !== 0) throw new Error(`sudo ${args.join(" ")}: ${r.stderr}`); return r; };

describe("separate operating-system user (needs BURGEE_SUDO_TESTS=1 and passwordless sudo)", () => {
  it.runIf(sudoOk && existsSync(CLI))("when root owns burgee's files, the agent's edits fail with EACCES and burgee keeps gating normally", async () => {
    const gate = copyOfGate();
    const etc = mkdtempSync(join(tmpdir(), "burgee-etc-"));
    const config = join(etc, "burgee.json");
    writeFileSync(config, "{}\n");
    chmodSync(etc, 0o755); chmodSync(gate.root, 0o755); /* mkdtemp makes 0700 folders; the agent's user must read and enter them */
    try {
      sudo("chown", "-R", "root:root", gate.root, etc);
      sudo("chmod", "-R", "go-w", gate.root, etc);
      const r = await runCli(["--config", config, "--quiet"], dir, { TAMPER_FILES: JSON.stringify([config, gate.program]), TAMPER_AT: "1" }, gate.cli);
      expect(r.tamperLog).toEqual(["EACCES", "EACCES"]);
      expect(r.answers).toHaveLength(2);
      expect(r.stderr).toBe("");
    } finally { sudo("rm", "-rf", gate.root, etc); }
  });

  it.runIf(sudoOk)("chattr +i makes a file unwritable even by its owner (Linux, where the file system supports it)", () => {
    const f = file("burgee.json", "{}\n");
    if (spawnSync("sudo", ["-n", "chattr", "+i", f]).status !== 0) return; /* not supported here (tmpfs, overlay): nothing to show */
    try {
      expect(() => appendFileSync(f, "x")).toThrow(/EPERM|EACCES/);
    } finally { sudo("chattr", "-i", f); }
  });
});
