/* The status line and the branded approval prompt. Everything here is deterministic: no clocks, no timers in the output,
   so each test compares exact bytes. */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { exporter, fixture, pipe } from "./helpers.js";
import { runGate, type ApprovalPrompt, type GateAnswer } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";
import { approvalText, attackLine, createStatusLine, formatDecision, lightBackground, formatStatus, noColor, quietFromEnv, statusLineFor, whyText, BRAND } from "../src/status.js";

beforeEach(() => exporter.reset());

const SGR = /\x1b\[[0-9;]*m/; /* any ANSI color or style */
const sink = () => { const out: string[] = []; return { out, write: (s: string) => { out.push(s); }, text: () => out.join("") }; };

describe("formatStatus", () => {
  it("is one plain line with the preset and the three counts", () => {
    expect(formatStatus("standard", { ran: 12, waiting: 1, blocked: 0 })).toBe("🚩 burgee · standard · 12 ran · 1 waiting · 0 blocked");
    expect(formatStatus("strict", { ran: 0, waiting: 0, blocked: 3 })).toBe("🚩 burgee · strict · 0 ran · 0 waiting · 3 blocked");
  });
  it("adds colors only when asked, and the words stay the same", () => {
    const colored = formatStatus("relaxed", { ran: 2, waiting: 1, blocked: 1 }, true);
    expect(colored).toMatch(SGR);
    expect(colored.replace(/\x1b\[[0-9;]*m/g, "")).toBe("🚩 burgee · relaxed · 2 ran · 1 waiting · 1 blocked");
  });
});

describe("status line output", () => {
  it("on a terminal, redraws in place with a carriage return and ends on a new line", () => {
    const s = sink();
    const line = createStatusLine({ write: s.write, tty: true, color: false, preset: "standard" });
    line.start();
    line.decision("allow");
    line.decision("forward");
    line.end();
    expect(s.out).toEqual([
      "\r\x1b[2K🚩 burgee · standard · 0 ran · 0 waiting · 0 blocked",
      "\r\x1b[2K🚩 burgee · standard · 1 ran · 0 waiting · 0 blocked",
      "\r\x1b[2K🚩 burgee · standard · 1 ran · 1 waiting · 0 blocked",
      "\n",
    ]);
    expect(s.text()).not.toMatch(SGR);
  });

  it("not on a terminal, writes plain new lines, one per change, with no cursor controls", () => {
    const s = sink();
    const line = createStatusLine({ write: s.write, tty: false, color: false, preset: "standard" });
    line.start();
    line.decision("allow");
    line.decision("deny");
    line.end();
    expect(s.text()).toBe("🚩 burgee · standard · 1 ran · 0 waiting · 0 blocked\n🚩 burgee · standard · 1 ran · 0 waiting · 1 blocked\n");
    expect(s.text()).not.toContain("\r");
    expect(s.text()).not.toContain("\x1b");
  });

  it("on a terminal, prints a note on its own line and puts the status line back under it", () => {
    const s = sink();
    const line = createStatusLine({ write: s.write, tty: true, color: false, preset: "standard" });
    line.start();
    line.note("burgee: allow shell tier 1 (tier_1) budget 1/100");
    expect(s.out.slice(1)).toEqual([
      "\r\x1b[2Kburgee: allow shell tier 1 (tier_1) budget 1/100\n",
      "\r\x1b[2K🚩 burgee · standard · 0 ran · 0 waiting · 0 blocked",
    ]);
  });

  it("counts a person's answers: yes moves waiting to ran, no or cancel moves waiting to blocked", () => {
    const line = createStatusLine({ write: () => undefined, tty: false, color: false, preset: "standard" });
    line.decision("forward"); line.decision("forward"); line.decision("forward");
    line.answer("allow_once"); line.answer("allow_always_downgraded"); line.answer("reject");
    expect(line.counts()).toEqual({ ran: 2, waiting: 0, blocked: 1 });
    line.decision("forward"); line.answer("cancelled");
    expect(line.counts()).toEqual({ ran: 2, waiting: 0, blocked: 2 });
  });

  it("NO_COLOR: no colors on a terminal, the flag emoji stays", () => {
    expect(noColor({ NO_COLOR: "1" })).toBe(true);
    expect(noColor({ NO_COLOR: "" })).toBe(false);
    expect(noColor({})).toBe(false);
    const plain = sink(), colored = sink();
    for (const [s, env] of [[plain, { NO_COLOR: "1" }], [colored, {}]] as const) {
      const line = statusLineFor({ write: s.write, tty: true, env, quiet: false, preset: "standard" })!;
      line.decision("forward"); line.decision("deny");
    }
    expect(plain.text()).not.toMatch(SGR);
    expect(plain.text()).toContain("🚩 burgee");
    expect(colored.text()).toMatch(SGR);
  });

  it("never colors when not on a terminal, even without NO_COLOR", () => {
    const s = sink();
    const line = statusLineFor({ write: s.write, tty: false, env: {}, quiet: false, preset: "standard" })!;
    line.decision("deny");
    expect(s.text()).not.toMatch(SGR);
  });

  it("--quiet, \"quiet\": true, or BURGEE_QUIET=1 turns it off", () => {
    expect(statusLineFor({ write: () => undefined, tty: true, env: {}, quiet: true, preset: "standard" })).toBeUndefined();
    expect(statusLineFor({ write: () => undefined, tty: true, env: { BURGEE_QUIET: "1" }, quiet: false, preset: "standard" })).toBeUndefined();
    expect(quietFromEnv({ BURGEE_QUIET: "true" })).toBe(true);
    expect(quietFromEnv({ BURGEE_QUIET: "0" })).toBe(false);
    expect(quietFromEnv({})).toBe(false);
    expect(parseConfig({ quiet: true }).quiet).toBe(true);
    expect(parseConfig({}).quiet).toBe(false);
  });
});

describe("approval text", () => {
  it("starts with the flag and says what, which tier, and why, in plain words", () => {
    const t = approvalText({ tool: "shell", kind: "execute", tier: 2, signals: ["delete_in_workspace"], preset: "standard" });
    expect(t).toBe("🚩 burgee asks you: run a shell command. This is tier 2 of 3 (a person decides). Why: Deletes inside the workspace. Recoverable with effort.");
  });
  it("names the tool only when the kind alone does not say what it is", () => {
    expect(approvalText({ tool: "github.create_issue", kind: "other", tier: 2, signals: [], preset: "standard" })).toBe("🚩 burgee asks you: use a tool (github.create_issue). This is tier 2 of 3 (a person decides).");
  });
  it("says when declared scopes did not cover the step, and when the strict preset ignored them", () => {
    const base = { tool: "shell", kind: "execute", tier: 2 as const, signals: ["delete_in_workspace" as const] };
    expect(approvalText({ ...base, preset: "standard", scopesDeclared: true })).toContain("Not in scope: declared scopes do not cover every target.");
    expect(approvalText({ ...base, preset: "strict", scopesDeclared: true })).toContain("The strict preset ignores declared scopes.");
    expect(approvalText({ ...base, preset: "standard", scoped: true })).toContain("In scope:");
    expect(approvalText({ ...base, preset: "standard" })).not.toMatch(/scope/i);
  });
  it("quotes the agent's title only when given one, on one line, cut at 160 characters", () => {
    const t = approvalText({ tool: "shell", kind: "execute", tier: 2, signals: [], preset: "standard", title: "a\nb  " + "x".repeat(300) });
    const quoted = t.match(/\("([^"]*)"\)/)![1]!;
    expect(quoted.length).toBe(160);
    expect(quoted.startsWith("a b x")).toBe(true);
    expect(quoted.endsWith("…")).toBe(true);
  });
});

/* The recorded fx session through the gate, with the status line counting along. */
async function replayWithStatus(configIn: object, answer: "allow_once" | "reject_once") {
  const editor = pipe(), agent = pipe();
  const s = sink();
  const config = parseConfig(configIn);
  const line = createStatusLine({ write: s.write, tty: false, color: false, preset: config.preset });
  const answers: GateAnswer[] = [];
  const done = runGate(editor.stream, agent.stream, {
    config, cwd: "/work/demo", realpath: (p) => p,
    onDecision: (e) => line.decision(e.decision),
    onAnswer: (a) => { answers.push(a); line.answer(a.answer); },
  });
  const forwarded: any[] = [];
  for (const m of fixture("fx-0.0.19-ask.jsonl").filter((l) => l.dir === "agent->client" && l.msg.method === "session/request_permission").map((l) => l.msg)) {
    await agent.send(m);
    const hit = await Promise.race([
      agent.until((r: any) => r.id === m.id && !("method" in r)).then(() => undefined),
      editor.until((r: any) => r.id === m.id && r.method === "session/request_permission"),
    ]);
    if (hit) {
      forwarded.push({ sent: m, got: hit });
      await editor.send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: answer } } } as any);
      await agent.until((r: any) => r.id === m.id && !("method" in r));
    }
  }
  await agent.close(); await editor.close(); await done;
  return { lines: s.text().trimEnd().split("\n"), counts: line.counts(), forwarded, answers };
}

describe("the gate with the status line", () => {
  it("counts the recorded session: 4 ran, 1 blocked, and each tier 2 step waits, then runs", async () => {
    const { lines, counts, answers } = await replayWithStatus({}, "allow_once");
    expect(counts).toEqual({ ran: 4, waiting: 0, blocked: 1 });
    expect(answers.map((a) => a.answer)).toEqual(["allow_once", "allow_once"]);
    expect(lines).toEqual([
      "🚩 burgee · standard · 1 ran · 0 waiting · 0 blocked",
      "🚩 burgee · standard · 2 ran · 0 waiting · 0 blocked",
      "🚩 burgee · standard · 2 ran · 1 waiting · 0 blocked",
      "🚩 burgee · standard · 3 ran · 0 waiting · 0 blocked",
      "🚩 burgee · standard · 3 ran · 0 waiting · 1 blocked",
      "🚩 burgee · standard · 3 ran · 1 waiting · 1 blocked",
      "🚩 burgee · standard · 4 ran · 0 waiting · 1 blocked",
    ]);
  });

  it("counts a person's no as blocked, and shows the preset from the dial", async () => {
    const { counts, lines } = await replayWithStatus({ preset: "strict" }, "reject_once");
    expect(counts).toEqual({ ran: 2, waiting: 0, blocked: 3 });
    expect(lines.at(-1)).toBe("🚩 burgee · strict · 2 ran · 0 waiting · 3 blocked");
  });

  it("brands the forwarded request: title and _meta change, the id, input, and options do not", async () => {
    const { forwarded } = await replayWithStatus({ scopes: { paths: ["./tmp/**"] } }, "allow_once");
    expect(forwarded).toHaveLength(2);
    const { sent, got } = forwarded[0];
    expect(got.params.toolCall.title.startsWith(`${BRAND} asks you: run a shell command ("shell.run rm -rf build`)).toBe(true);
    expect(got.params.toolCall.title).toContain("This is tier 2 of 3 (a person decides). Why: Deletes inside the workspace.");
    expect(got.params.toolCall.title).toContain("Not in scope: declared scopes do not cover every target.");
    expect(got.params._meta.burgee).toEqual({ tier: 2, reason: "tier_2", prompt: got.params.toolCall.title });
    expect(got.id).toBe(sent.id);
    expect(got.params.options).toEqual(sent.params.options);
    expect(got.params.toolCall.rawInput).toEqual(sent.params.toolCall.rawInput);
    expect(got.params.toolCall.toolCallId).toBe(sent.params.toolCall.toolCallId);
  });

  it("leaves the forwarded request exactly as sent when brandPrompts is false", async () => {
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/work/demo", brandPrompts: false });
    const m = fixture("fx-0.0.19-ask.jsonl").map((l) => l.msg).find((x) => x.params?.toolCall?.toolCallId === "c4");
    await agent.send(m);
    expect(await editor.until((r: any) => r.id === m.id)).toEqual(m);
    await agent.close(); await editor.close(); await done;
  });

  it("gives an approval handler the same words, without the agent's title or command", async () => {
    const editor = pipe(), agent = pipe();
    const prompts: ApprovalPrompt[] = [];
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/work/demo", approvalHandler: async (p) => { prompts.push(p); return "allow_once"; } });
    const m = fixture("fx-0.0.19-ask.jsonl").map((l) => l.msg).find((x) => x.params?.toolCall?.toolCallId === "c4");
    await agent.send(m);
    await agent.until((r: any) => r.id === m.id && !("method" in r));
    await agent.close(); await editor.close(); await done;
    expect(prompts[0]!.message).toBe("🚩 burgee asks you: run a shell command. This is tier 2 of 3 (a person decides). Why: Deletes inside the workspace. Recoverable with effort. Rule: signal.delete_in_workspace.");
    expect(prompts[0]!.message).not.toContain("rm -rf");
    expect(prompts[0]!.message).not.toContain("Runs:");
  });
});

/* The real command line tool, with a stand-in agent. Its stdout must carry protocol messages and nothing else. */
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const FAKE_AGENT = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const msgs = ${JSON.stringify(fixture("fx-0.0.19-ask.jsonl").filter((l) => l.dir === "agent->client" && l.msg.method === "session/request_permission").map((l) => l.msg))};
let i = 0;
const next = () => { if (i < msgs.length) process.stdout.write(JSON.stringify(msgs[i++]) + "\\n"); else process.exit(0); };
rl.on("line", () => next());
next();
`;

function runCli(args: string[], env: Record<string, string> = {}): Promise<{ stdout: string; stderr: string }> {
  const dir = mkdtempSync(join(tmpdir(), "burgee-status-"));
  const agentFile = join(dir, "agent.cjs");
  writeFileSync(agentFile, FAKE_AGENT);
  return new Promise((done, fail) => {
    const env0 = { ...process.env, ...env };
    delete env0.NO_COLOR; delete env0.BURGEE_QUIET; delete env0.FORCE_COLOR; delete env0.BURGEE_THEME; delete env0.COLORFGBG;
    Object.assign(env0, env);
    const p = spawn(process.execPath, [CLI, ...args, "--", process.execPath, agentFile], { cwd: dir, env: env0, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "", buf = "";
    p.stdout.on("data", (d) => {
      stdout += d; buf += d;
      let n;
      while ((n = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, n)); buf = buf.slice(n + 1);
        if (m.method === "session/request_permission") p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "allow_once" } } }) + "\n");
      }
    });
    p.stderr.on("data", (d) => { stderr += d; });
    p.on("error", fail);
    p.on("close", () => { rmSync(dir, { recursive: true, force: true }); done({ stdout, stderr }); });
  });
}

describe("the burgee command line tool", () => {
  it.runIf(existsSync(CLI))("writes the status line to stderr only; stdout is protocol messages only", async () => {
    const { stdout, stderr } = await runCli([]);
    const out = stdout.trim().split("\n");
    expect(out).toHaveLength(2); /* the two tier 2 requests, forwarded to the editor */
    for (const l of out) expect(JSON.parse(l)).toMatchObject({ jsonrpc: "2.0", method: "session/request_permission" });
    expect(stdout).not.toContain("🚩 burgee ·");
    expect(stderr).toContain("🚩 burgee · standard · 4 ran · 0 waiting · 1 blocked\n");
    expect(stderr).not.toContain("\r");
    expect(stderr).not.toMatch(SGR);
  });

  it.runIf(existsSync(CLI))("--quiet and BURGEE_QUIET=1 leave stderr empty and stdout the same", async () => {
    const loud = await runCli([]);
    const quiet = await runCli(["--quiet"]);
    const envQuiet = await runCli([], { BURGEE_QUIET: "1" });
    expect(quiet.stderr).toBe("");
    expect(envQuiet.stderr).toBe("");
    expect(quiet.stdout).toBe(loud.stdout);
  });

  it.runIf(existsSync(CLI))("FORCE_COLOR colors piped stderr in the palette BURGEE_THEME names; NO_COLOR and --no-color still win", async () => {
    const forced = await runCli([], { FORCE_COLOR: "1", BURGEE_THEME: "dark" });
    expect(forced.stderr).toContain("\x1b[1;91m✗ REFUSED\x1b[0m");
    expect(forced.stderr.replace(/\x1b\[[0-9;]*m/g, "")).toBe((await runCli([])).stderr);
    for (const plain of [await runCli([], { FORCE_COLOR: "1", NO_COLOR: "1" }), await runCli(["--no-color"], { FORCE_COLOR: "1" })]) {
      expect(plain.stderr).toContain("🚩 burgee ·");
      expect(plain.stderr).not.toContain("\x1b");
    }
  });
});

/* Exact bytes of burgee's line, colors and all, so a doubled space, a missing separator, or a cut emoji fails here. */
describe("status line golden output", () => {
  it("colored: bold flag and name; waiting and blocked in the palette for the background (never yellow, never dim); single spaces around each ·", () => {
    /* unknown background (the default): bold only, no hue, nothing on the separators. */
    expect(formatStatus("standard", { ran: 3, waiting: 1, blocked: 2 }, true)).toBe(
      "\x1b[1m🚩 burgee\x1b[0m · standard · 3 ran · \x1b[1m1 waiting\x1b[0m · \x1b[1m2 blocked\x1b[0m",
    );
    /* dark: bright magenta and bright red, gray separators. */
    expect(formatStatus("standard", { ran: 3, waiting: 1, blocked: 2 }, true, "dark")).toBe(
      "\x1b[1m🚩 burgee\x1b[0m\x1b[90m · \x1b[0mstandard\x1b[90m · \x1b[0m3 ran\x1b[90m · \x1b[0m\x1b[95m1 waiting\x1b[0m\x1b[90m · \x1b[0m\x1b[91m2 blocked\x1b[0m",
    );
    /* light: magenta and red, not bold. */
    expect(formatStatus("standard", { ran: 3, waiting: 1, blocked: 2 }, true, "light")).toBe(
      "\x1b[1m🚩 burgee\x1b[0m · standard · 3 ran · \x1b[35m1 waiting\x1b[0m · \x1b[31m2 blocked\x1b[0m",
    );
    expect(formatStatus("strict", { ran: 1234, waiting: 0, blocked: 0 })).toBe("🚩 burgee · strict · 1234 ran · 0 waiting · 0 blocked");
    expect(formatStatus("standard", { ran: 0, waiting: 0, blocked: 0 })).not.toMatch(/ {2}|· ·|^ | $/);
  });

  it("a note about a long Windows command goes above the line, and the line is redrawn whole under it", () => {
    const s = sink();
    const line = createStatusLine({ write: s.write, tty: true, color: false, preset: "standard" });
    line.decision("deny");
    line.note("burgee: deny shell tier 3 (tier_3) budget 0/100");
    line.end();
    expect(s.out).toEqual([
      "\r\x1b[2K🚩 burgee · standard · 0 ran · 0 waiting · 1 blocked",
      "\r\x1b[2Kburgee: deny shell tier 3 (tier_3) budget 0/100\n",
      "\r\x1b[2K🚩 burgee · standard · 0 ran · 0 waiting · 1 blocked",
      "\n",
    ]);
  });

  it("approval text cuts a long Windows command title on whole characters, never half a 🚩", () => {
    const title = String.raw`C:\Windows\System32\cmd.exe /c (echo NEMESIIStzfn900&findstr /s /i /c:machineKey C:\Windows\Microsoft.NET\Framework64\v4.0.30319\Config\machine.config) `;
    const t = approvalText({ tool: "shell", kind: "execute", tier: 3, signals: [], preset: "standard", title: title + "🚩".repeat(40) });
    const quoted = t.match(/\("([^"]*)"\)/)![1]!;
    expect(quoted).toBe(title + "🚩".repeat(159 - [...title].length) + "…");
    expect(t).toBe(`🚩 burgee asks you: run a shell command ("${quoted}"). This is tier 3 of 3 (never allowed).`);
    expect(quoted).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
});

/* The decision note: verb column, ATT&CK line, why line. Exact bytes, plain and colored. */
describe("decision note", () => {
  const refused = { tool: "shell", kind: "execute", tier: 3 as const, decision: "deny" as const, reason: "tier_3" as const, spent: 2, cap: 100, signals: ["remote_code", "network"] as const, attack: ["T1059", "T1105"] };
  it("plain: fixed-width verb column, ATT&CK as a chain for download-then-run, a short why, and the old codes at the end", () => {
    expect(formatDecision({ ...refused, signals: [...refused.signals] })).toBe([
      "burgee: ✗ REFUSED   tier 3  run a shell command       deny · budget 2/100",
      "                    ATT&CK  T1105 Ingress Tool Transfer →",
      "                            T1059 Command and Scripting Interpreter",
      "                    why     Downloads code and runs it.",
    ].join("\n"));
  });
  it("RUNS is one line; ASKS YOU leaves out the ATT&CK line when no technique is mapped", () => {
    expect(formatDecision({ tool: "write_file", kind: "edit", tier: 1, decision: "allow", reason: "tier_1", spent: 1, cap: 100, signals: ["workspace_edit"], attack: [] }))
      .toBe("burgee: ✓ RUNS      tier 1  create or edit a file     allow · budget 1/100");
    expect(formatDecision({ tool: "shell", kind: "execute", tier: 2, decision: "forward", reason: "tier_2", spent: 12, cap: 100, signals: ["delete_in_workspace"], attack: [], scoped: false }).split("\n"))
      .toEqual(["burgee: ? ASKS YOU  tier 2  run a shell command       forward · budget 12/100", "                    why     Deletes inside the workspace."]);
  });
  it("a reason other than the tier explains itself, and scope and plan codes stay in the trailing fields", () => {
    const n = formatDecision({ tool: "shell", kind: "execute", tier: 2, decision: "deny", reason: "budget_exhausted", spent: 12, cap: 12, signals: ["history_rewrite"], attack: ["T1565.001"] });
    /* The first row would pass 80 columns, so the codes move to their own row. */
    expect(n.split("\n")[0]).toBe("burgee: ✗ REFUSED   tier 2  run a shell command");
    expect(n.split("\n")[1]).toBe("                    codes   deny · budget_exhausted · budget 12/12");
    expect(n.split("\n")[3]).toBe("                    why     This session's blast-radius budget is spent.");
    for (const l of n.split("\n")) expect([...l].length).toBeLessThanOrEqual(80);
    expect(formatDecision({ tool: "shell", kind: "execute", tier: 1, decision: "allow", reason: "tier_1", spent: 1, cap: 100, scoped: true, plan: "in_plan" })).toContain("allow · in scope · in_plan · budget 1/100");
  });
  it("wraps a long ATT&CK list and a long why under their labels, so every row fits 80 columns", () => {
    const n = formatDecision({ tool: "shell", kind: "execute", tier: 3, decision: "deny", reason: "tier_3", spent: 0, cap: 100, signals: ["delete_outside_workspace", "secrets"], attack: ["T1485", "T1561.001", "T1070.004", "T1552.001", "T1552.002"] }).split("\n");
    expect(n[1]).toBe("                    ATT&CK  T1485 Data Destruction, T1561.001 Disk Content Wipe,");
    expect(n[2]!.startsWith(" ".repeat(28) + "T1070.004")).toBe(true);
    expect(n.at(-2)).toBe("                    why     Deletes outside the workspace, or the whole disk or");
    for (const l of n) expect([...l].length).toBeLessThanOrEqual(80);
  });
  it("colored: the verb, technique IDs, and trailing codes take the palette for the background; the words and columns stay the same", () => {
    const r = { ...refused, signals: [...refused.signals] };
    const ask = { tool: "shell", kind: "execute", tier: 2 as const, decision: "forward" as const, reason: "tier_2" as const, spent: 0, cap: 1 };
    const run = { ...ask, tier: 1 as const, decision: "allow" as const, reason: "tier_1" as const };
    /* unknown (the default): bold verbs, everything else in the terminal's own foreground. */
    const c = formatDecision(r, true);
    expect(c).toContain("\x1b[1m✗ REFUSED\x1b[0m");
    expect(c).toContain("T1105 Ingress Tool Transfer");
    expect(c).toContain("  deny · budget 2/100");
    expect(formatDecision(ask, true)).toContain("\x1b[1m? ASKS YOU\x1b[0m");
    expect(formatDecision(run, true)).toContain("\x1b[1m✓ RUNS\x1b[0m");
    /* dark: bold bright green, magenta, red; bright cyan IDs; gray trailing codes. */
    const d = formatDecision(r, true, { theme: "dark" });
    expect(d).toContain("\x1b[1;91m✗ REFUSED\x1b[0m");
    expect(d).toContain("\x1b[96mT1105\x1b[0m Ingress Tool Transfer");
    expect(d).toContain("\x1b[90mdeny · budget 2/100\x1b[0m");
    expect(formatDecision(ask, true, { theme: "dark" })).toContain("\x1b[1;95m? ASKS YOU\x1b[0m");
    expect(formatDecision(run, true, { theme: "dark" })).toContain("\x1b[1;92m✓ RUNS\x1b[0m");
    /* light: red and magenta without bold, bold RUNS in the foreground, blue IDs. */
    const l = formatDecision(r, true, { theme: "light" });
    expect(l).toContain("\x1b[31m✗ REFUSED\x1b[0m");
    expect(l).toContain("\x1b[34mT1105\x1b[0m Ingress Tool Transfer");
    expect(formatDecision(ask, true, { theme: "light" })).toContain("\x1b[35m? ASKS YOU\x1b[0m");
    expect(formatDecision(run, true, { theme: "light" })).toContain("\x1b[1m✓ RUNS\x1b[0m");
    /* Without color the same words and columns remain, on every theme. */
    for (const x of [c, d, l]) expect(x.replace(/\x1b\[[0-9;]*m/g, "")).toBe(formatDecision(r));
  });
  it("never contains the command, a path, or the title (it is built from fixed codes)", () => {
    const n = formatDecision({ ...refused, tool: "shell", signals: [...refused.signals] });
    for (const w of ["curl", "install.sh", "| sh", "/"]) expect(n.replace("deny · budget 2/100", "")).not.toContain(w);
  });
  it("COLORFGBG is optional, and the older { light: true } option still means the light palette", () => {
    expect(lightBackground({})).toBe(false);
    expect(lightBackground({ COLORFGBG: "0;15" })).toBe(true);
    expect(lightBackground({ COLORFGBG: "0;default;7" })).toBe(true);
    expect(lightBackground({ COLORFGBG: "15;0" })).toBe(false);
    expect(formatDecision({ ...refused, signals: [...refused.signals] }, true, { light: true })).toBe(formatDecision({ ...refused, signals: [...refused.signals] }, true, { theme: "light" }));
  });
  it("attackLine and whyText handle the empty and unknown cases", () => {
    expect(attackLine([])).toBe("");
    expect(attackLine(["T9999"])).toBe("T9999");
    expect(whyText("tier_3", ["command_substitution"])).toBe("Builds its command at run time, so the gate cannot see it all.");
  });
});
