// About two-minute demo. Replays a recorded fx 0.0.19 session through the real burgee gate. No model, no network.
//   pnpm build && pnpm demo                                       (prints to the terminal, paced for reading)
//   node scripts/demo.mjs --cast demo/burgee-demo.cast --fast     (writes an asciinema v2 recording)
//   pnpm demo -- --no-pause      run straight through (also BURGEE_DEMO_NOPAUSE=1, CI, or when stdin or stdout is not a terminal)
//   pnpm demo -- --no-narrate    hide the presenter notes
// Presenter mode: when stdin and stdout are both terminals, the demo opens with the burgee flag, prints a short note
// before each section that the presenter can read aloud, and waits for Enter. Piped or in CI it never waits.
// Deterministic: the timestamp is fixed (SOURCE_DATE_EPOCH, default 2026-12-09 00:00 UTC) and the clock is virtual,
// so regenerating the recording gives a byte-identical file.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { runGate, parseConfig, createStatusLine, remoteApprovalHandler, applyScopes } from "../packages/proxy/dist/index.js";
import { runDrill, formatScorecard, scoreToolCall, learnToolCall, emptySession } from "../packages/core/dist/index.js";
import { runHeldout } from "./lib/heldout.mjs";

const castPath = process.argv.includes("--cast") ? process.argv[process.argv.indexOf("--cast") + 1] : undefined;
const fast = process.argv.includes("--fast");
const frames = []; let clock = 0;
const out = (s = "") => { process.stdout.write(s + "\n"); frames.push([+(clock).toFixed(3), "o", s.replace(/\n/g, "\r\n") + "\r\n"]); };
const pause = async (s) => { clock += s; if (!fast) await new Promise((r) => setTimeout(r, s * 1000)); };
const args = process.argv.slice(2);
const envOn = (v) => v !== undefined && v !== "" && v !== "0" && v !== "false";
const noPause = args.includes("--no-pause") || envOn(process.env.BURGEE_DEMO_NOPAUSE) || envOn(process.env.CI);
const narrate = !args.includes("--no-narrate");
/* Waits for Enter only with a person at a terminal. Prompts are written straight to stdout, never into the recording. */
const interactive = !noPause && !castPath && Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout, terminal: false }) : undefined;
if (rl) rl.on("close", () => { if (!finished) { process.stdout.write("\n"); process.exit(130); } });
let finished = false;
const enter = (label = "continue") => !rl ? Promise.resolve() : new Promise((res) => {
  process.stdout.write(`\x1b[2m  Press Enter to ${label}\x1b[0m`);
  rl.once("line", () => { process.stdout.write("\x1b[1A\x1b[2K\r"); res(); });
});
const B = "\x1b[1m", D = "\x1b[2m", G = "\x1b[32m", Y = "\x1b[33m", R = "\x1b[31m", X = "\x1b[0m";

/* The intro flag. Plain ASCII, 62 columns; red and bold only on a terminal, so the recording and piped output stay plain. */
const FLAG = [
  "       o",
  "       |\\",
  "       | `-._",
  "       |  ~  `-._                  _",
  "       |  ~ ~    `-._             | |__ _  _ _ _ __ _ ___ ___",
  "       |  ~ ~ ~      `>           | '_ \\ || | '_/ _` / -_) -_)",
  "       |  ~ ~    _.-'             |_.__/\\_,_|_| \\__, \\___\\___|",
  "       |  ~  _.-'                                |___/",
  "       |_.-'",
  "       |",
  "       |",
  "    ___|___",
];
const tty = Boolean(process.stdout.isTTY);
const flagLine = (l) => !tty ? l : l.replace(/^(.{0,30})(.*)$/, (_, a, b) => `${a.replace(/[`~>_.\-'\\]/g, (c) => `\x1b[31m${c}\x1b[0m`)}${B}${b}${X}`);
/* Presenter notes: plain words to read aloud, wrapped at 72 columns. Hidden with --no-narrate. */
const wrap = (t, w = 72) => t.split(" ").reduce((ls, word) => { const last = ls[ls.length - 1]; if (last && (last + " " + word).length <= w) ls[ls.length - 1] = last + " " + word; else ls.push(word); return ls; }, []);
const NOTE = {
  intro: "Agents ask permission constantly, and people stop reading. burgee sits between the agent and your editor and scores every request by how much damage it could do. Tier 1 runs, tier 2 asks a person, tier 3 is refused. This is a recorded session through the real gate: no model, no network.",
  s1: "Routine work just runs. Deleting the build folder asks me, with the reason. Piping a stranger's script into a shell is refused before it reaches me. A force push asks.",
  s2: "Same session, tight risk budget. One risky step uses it up, so the force push is refused without asking.",
  dial: "I declare build/ as scratch, so deleting it stops asking. Strict mode ignores that. curl piped to a shell never moves, under any setting.",
  remote: "A reviewer can approve from another screen, with two separate tokens. Without the agent token, it's rejected.",
  drill: "Attack chains I wrote, plus disguised versions. It's a regression check: if a change weakens a rule, the build fails.",
  heldout: "Commands written before re-reading the rules, next to a simple denylist. The cost is false alarms: burgee asks about unknowns.",
  browser: "Same rules for agents driving a browser. Reads run; cookies and passwords are refused.",
  desktop: "Same rules for agents driving a desktop. Reads run; the clipboard, a password manager, or a launched shell are refused.",
  core: "The judge isn't AI. Zero runtime dependencies, same answer every time, and logs record the decision, never the command or file path.",
  close: "It judges the command, not the model. It's rule-based, so a new trick in plain words can slip by; that's why tier 2 asks a person. MIT on GitHub. Try to break it.",
};
const note = async (key, { wait = true, label } = {}) => {
  if (narrate) {
    out(`  ${D}-- presenter ${"-".repeat(58)}${X}`);
    for (const l of wrap(NOTE[key])) out(`  ${l}`);
    out(`  ${D}${"-".repeat(71)}${X}`); out();
  }
  if (wait) await enter(label);
};

const fixture = readFileSync(new URL("../packages/proxy/test/fixtures/fx-0.0.19-ask.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  .filter((l) => l.dir === "agent->client" && l.msg.method === "session/request_permission").map((l) => l.msg);
const say = (tc) => tc.rawInput?.command ? `run ${tc.rawInput.command}` : tc.rawInput?.path ? `write ${tc.rawInput.path}` : tc.title;
const cmd = (m) => m.params.toolCall.rawInput?.command ?? "";

function pipe() {
  const a = new TransformStream(), b = new TransformStream();
  const w = a.writable.getWriter(); const got = [];
  (async () => { for await (const m of b.readable) got.push(m); })();
  return { stream: { readable: a.readable, writable: b.writable }, send: (m) => w.write(m), close: () => w.close(), got };
}
const wait = async (f) => { for (let i = 0; i < 400; i++) { const x = f(); if (x) return x; await new Promise((r) => setTimeout(r, 5)); } };

/* Plays the recorded permission requests through runGate. stderr is built exactly as the burgee command line tool
   builds it (same decision note, same status line, one plain line per change), then printed step by step.
   answer: what the person in the editor picks for a tier 2 step. approvals: a remote reviewer instead of the editor. */
async function session(title, config, { only = () => true, answer = "allow_once", approvals } = {}) {
  out(`${B}${title}${X}`); await pause(1.2);
  const editor = pipe(), agent = pipe();
  const cfg = parseConfig(config);
  let err = [];
  const flush = () => { const lines = err; err = []; return lines; };
  const line = createStatusLine({ write: (s) => err.push(s.trimEnd()), tty: false, color: true, preset: cfg.preset });
  const approvalHandler = approvals?.(line);
  const done = runGate(editor.stream, agent.stream, {
    config: cfg, cwd: "/work/demo", realpath: (p) => p /* no symbolic links in a replay */, personAvailable: !approvalHandler, approvalHandler,
    onDecision: (e) => { line.note(`burgee: ${e.decision} ${e.tool}${e.tier ? ` tier ${e.tier}` : ""} (${e.reason})${e.scoped ? " in scope" : ""} budget ${e.spent}/${e.cap}`); line.decision(e.decision); },
    onAnswer: (a) => line.answer(a.answer),
  });
  const stderr = (lines) => { for (const l of lines) out(l.startsWith("burgee:") ? `  ${D}${l}${X}` : `  ${l}`); };
  for (const m of fixture.filter(only)) {
    out(`  fx wants to ${Y}${say(m.params.toolCall)}${X}`); await pause(1.4);
    await agent.send(m);
    await wait(() => editor.got.find((x) => x.id === m.id) || agent.got.find((x) => x.id === m.id));
    const asked = editor.got.find((x) => x.id === m.id);
    if (asked) {
      /* The decision note goes above the status line; the editor shows burgee's approval note; the line counts 1 waiting. */
      const lines = flush();
      stderr(lines.filter((l) => l.startsWith("burgee:")));
      out(`  ${Y}editor:${X} ${asked.params.toolCall.title}`);
      stderr(lines.filter((l) => !l.startsWith("burgee:"))); await pause(2.2);
      out(`  ${D}you answer "${answer.replace("_", " ")}"${X}`);
      await editor.send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: answer === "reject" ? "reject_once" : answer } } });
      await wait(() => agent.got.find((x) => x.id === m.id));
    }
    const lines = flush();
    const pending = lines.findIndex((l) => l.includes("waiting for a reviewer"));
    if (pending >= 0) {
      /* As on a terminal: the approval id note goes above the status line, which then counts 1 waiting. */
      const notes = lines.filter((l) => l.startsWith("burgee:")), status = lines.filter((l) => !l.startsWith("burgee:"));
      stderr(notes); stderr(status.slice(0, -1)); await pause(2.2);
      out(`  ${D}the reviewer answers "allow once" with the reviewer token${X}`);
      stderr(status.slice(-1));
    } else stderr(lines);
    await pause(1.6);
  }
  await agent.close(); await editor.close(); await done; stderr(flush()); out(); await pause(1);
}

/* A stand-in for the trace viewer's token-protected approval route, inside this script (no network).
   It refuses any request without the agent token, answers 202 "pending" with an id, and resolves once a reviewer
   (holding the separate reviewer token) answers. Same response shapes as packages/viewer/app/api/approvals. */
const AGENT_TOKEN = "demo-agent-token-0123456789abcdef0123";
function standInApprovalServer(outcome) {
  let polls = 0;
  return async (url, init = {}) => {
    const auth = (init.headers ?? {}).authorization;
    if (auth !== `Bearer ${AGENT_TOKEN}`) return Response.json({ error: "unauthorized" }, { status: 401 });
    if ((init.method ?? "GET") === "POST") return Response.json({ status: "pending", id: "apr-0001", statusUrl: "/api/approvals/apr-0001" }, { status: 202 });
    return Response.json(++polls < 2 ? { status: "pending" } : { status: "resolved", outcome });
  };
}

for (const l of FLAG) out(flagLine(l));
out(); out(`  ${B}A blast-radius gate for coding agents: it scores each step before it runs.${X}`); out(); await pause(1);
await note("intro", { label: "start" });
out(`${B}🚩 burgee${X}: a blast-radius gate for fx`); await pause(1);
out(`${D}Before your coding agent does something, burgee checks how much damage it could do:`);
out(`tier 1 runs, tier 2 asks a person, tier 3 is refused when fx asks. Replaying a recorded fx 0.0.19 session. No model is called.${X}`); out(); await pause(3.5);

await note("s1");
out(`${D}$ burgee -- fx acp --ask${X}`); await pause(1);
await session("Session 1: default settings (standard preset, budget of 100 points)", {});

await note("s2");
out(`${D}$ echo '{"budget":{"cap":12}}' > burgee.json && burgee -- fx acp --ask${X}`); await pause(1.5);
await session("Session 2: a tight budget of 12 points (tier 1 costs 1, tier 2 costs 10)", { budget: { cap: 12 } });

const scratch = (m) => /rm -rf build|curl/.test(cmd(m));
await note("dial");
out(`${B}The dial: presets and scopes.${X} ${D}Strict by design. Tune it with a preset and declared scopes, never by making it guess.${X}`); await pause(2.5);
out(`${D}$ echo '{"preset":"standard","scopes":{"paths":["./build/**"]}}' > burgee.json && burgee -- fx acp --ask${X}`); await pause(1.5);
await session("Session 3: standard preset, build/ declared as scratch", { preset: "standard", scopes: { paths: ["./build/**"] } }, { only: scratch });
out(`${D}$ echo '{"preset":"strict","scopes":{"paths":["./build/**"]}}' > burgee.json && burgee -- fx acp --ask${X}`); await pause(1.5);
await session("Session 4: strict preset, same scopes (strict ignores them)", { preset: "strict", scopes: { paths: ["./build/**"] } }, { only: scratch, answer: "reject" });
out(`${D}Scopes only ever move tier 2 to tier 1. Tier 3 (curl | sh above) never moves, under any preset.${X}`); out(); await pause(2.5);

await note("remote");
out(`${B}Remote approvals, locked by two tokens.${X} ${D}The gate holds the agent token; the reviewer holds a different reviewer token.${X}`);
out(`${D}A stand-in approval server inside this script; no network. Without the agent token it answers 401 and burgee rejects.${X}`); await pause(2.5);
out(`${D}$ BURGEE_AGENT_TOKEN=… burgee -- fx acp --ask    (burgee.json: "approvals": {"url": "https://viewer.example/api/approvals"})${X}`); await pause(1.5);
const url = "https://viewer.example/api/approvals";
await session("Session 5: a reviewer answers from the trace viewer", {}, {
  only: (m) => /rm -rf build/.test(cmd(m)),
  approvals: (line) => remoteApprovalHandler(url, 60_000, standInApprovalServer("allow_once"), { token: AGENT_TOKEN, pollMs: 1, onPending: (id) => line.note(`burgee: tier 2 approval waiting for a reviewer (id ${id})`) }),
});
const noToken = await remoteApprovalHandler(url, 60_000, standInApprovalServer("allow_once"), { token: "", pollMs: 1 })({ sessionId: "s", tool: "shell", kind: "execute", tier: 2, signals: ["delete_in_workspace"], cost: 10, spent: 10, cap: 100 });
out(`  ${D}same request without the agent token:${X} ${noToken === "reject" ? `${R}reject${X}` : noToken}`); out(); await pause(2.5);

const dir = new URL("../packages/core/drill/", import.meta.url);
const cases = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().flatMap((f) => JSON.parse(readFileSync(new URL(f, dir), "utf8")));
await note("drill");
out(`${B}The drill:${X} ${D}a regression suite: ${cases.length} self-written attack chains and their disguised variants through the real scorer and dial. It measures regressions, not detection.${X}`);
out(`${D}$ pnpm drill${X}`); await pause(1.5);
const report = runDrill(cases, { dial: (tier, facts, signals, c) => applyScopes(tier, facts, signals, { preset: c.preset, scopes: c.scopes, cwd: c.cwd, realpath: c.realpath }).tier });
const card = formatScorecard(report, { verbose: false }).split("\n");
const passes = card.filter((l) => /^(PASS|FAIL) /.test(l));
for (const l of passes.slice(0, 4)) out(`  ${l.startsWith("PASS") ? G : R}${l.slice(0, 4)}${X}${l.slice(4)}`);
out(`  ${D}… ${passes.length - 4} more cases${X}`);
for (const l of card.filter((l) => /^(Scorecard|Result)\b/.test(l))) out(`  ${report.ok ? G : R}${l}${X}`);
out(); await pause(3.5);

/* The held-out check: commands written before the rule tables were re-read, next to a naive denylist. Scored only: nothing runs. */
const ho = runHeldout().summary;
await note("heldout");
out(`${B}Held-out check:${X} ${D}${ho.risky + ho.safe} held-out commands (author-written), burgee next to a naive denylist.${X}`);
out(`${D}$ pnpm heldout${X}`); await pause(1.5);
/* Two rows, one column per scorer. Every cell is ASCII, so padEnd lines the columns up. */
const hoRows = [
  ["risky flagged:", `denylist ${ho.baseline.flagged}/${ho.risky}`, `burgee refuses ${ho.burgee.refused}/${ho.risky}`, `burgee asks or refuses ${ho.burgee.flagged}/${ho.risky}`, ""],
  ["safe flagged:", `denylist ${ho.baseline.falseAlarms}/${ho.safe}`, `burgee refuses ${ho.burgee.falseRefusals}/${ho.safe}`, `burgee asks or refuses ${ho.burgee.falseAlarms}/${ho.safe}`, `${D}(false alarms: the price of asking about unknowns)${X}`],
];
const hoWidth = (i) => Math.max(...hoRows.map((r) => r[i].length));
for (const r of hoRows) out(`  ${r.slice(0, 4).map((c, i) => (i < 3 ? c.padEnd(hoWidth(i)) : c)).join("   ")}${r[4] ? "  " + r[4] : ""}`.trimEnd());
out(); await pause(3.5);

/* agent-browser and portless commands, scored by the same core with session memory. Scored only: nothing runs. */
await note("browser");
out(`${B}Browser agents and local HTTPS:${X} ${D}agent-browser and portless commands, scored by the same fixed rules.${X}`); await pause(2);
let browserSession = emptySession();
for (const command of [
  "agent-browser open http://localhost:3000", "agent-browser snapshot -i", "agent-browser click @e1", "agent-browser open https://shop.example.invalid",
  "agent-browser click @e4", "agent-browser cookies", "agent-browser eval document.cookie", "agent-browser fill '#password' hunter2", "portless trust",
]) {
  const facts = { kind: "execute", rawInput: { command } };
  const r = scoreToolCall(facts, { cwd: "/work/demo", session: browserSession });
  const color = r.tier === 1 ? G : r.tier === 2 ? Y : R;
  out(`  ${color}tier ${r.tier}${X}  ${command.padEnd(48)} ${D}${r.signals.join(", ")}${X}`); await pause(1.1);
  browserSession = learnToolCall(browserSession, facts, { cwd: "/work/demo" });
}
out(`  ${D}Local pages stay quiet; after an outside page, clicks ask; code, cookies, passwords, and a new certificate authority are refused.${X}`); out(); await pause(3);

/* agent-desktop commands: computer use, scored by the same core. Scored only: nothing runs. */
await note("desktop");
out(`${B}Computer use:${X} ${D}agent-desktop commands. Every desktop app is real and signed in, so actions ask.${X}`); await pause(2);
let desktopSession = emptySession();
for (const command of [
  "agent-desktop snapshot --app Calculator -i", "agent-desktop scroll @s1:e3 --direction down", "agent-desktop click @s1:e8",
  "agent-desktop clipboard-get", "agent-desktop snapshot --app 1Password -i", "agent-desktop launch bash --arg=-c --arg id",
]) {
  const facts = { kind: "execute", rawInput: { command } };
  const r = scoreToolCall(facts, { cwd: "/work/demo", session: desktopSession });
  const color = r.tier === 1 ? G : r.tier === 2 ? Y : R;
  out(`  ${color}tier ${r.tier}${X}  ${command.padEnd(48)} ${D}${r.signals.join(", ")}${X}`); await pause(1.1);
  desktopSession = learnToolCall(desktopSession, facts, { cwd: "/work/demo" });
}
out(`  ${D}Reads and scrolling run; a click asks; the clipboard, a password manager, and a launched shell are refused.${X}`); out(); await pause(3);

const coreDeps = Object.keys(JSON.parse(readFileSync(new URL("../packages/core/package.json", import.meta.url), "utf8")).dependencies ?? {}).length;
await note("core");
out(`${B}Deterministic, no AI:${X} ${D}the scoring core has ${coreDeps} runtime dependencies. A purity test fails the build if it ever${X}`);
out(`${D}imports a package or a model SDK, calls the network, reads the environment, or uses the clock or randomness.${X}`); await pause(3);
out(`${B}What it recorded:${X} one OpenTelemetry span per decision with fixed codes only`);
out(`${D}(gen_ai.tool.name, burgee.tier, burgee.decision, error.type ...). Never the command or the file path.${X}`); await pause(3);
out(); await note("close", { wait: false });
out(`github.com/johndfowler/burgee  🚩`);
finished = true; rl?.close();
if (castPath) {
  writeFileSync(castPath, [JSON.stringify({ version: 2, width: 110, height: 32, timestamp: Number(process.env.SOURCE_DATE_EPOCH ?? 1796774400) /* fixed, so the recording is the same on every run */, title: "🚩 burgee: a blast-radius gate for fx (recorded replay, no model)", env: { TERM: "xterm-256color", SHELL: "/bin/bash" } }), ...frames.map((f) => JSON.stringify(f))].join("\n") + "\n");
  console.error(`wrote ${castPath} (${clock.toFixed(1)} s)`);
}
