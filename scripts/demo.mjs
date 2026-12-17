// A demo of about three minutes (the recording: session 1, about 30 seconds). Replays a recorded fx 0.0.19 session through the real burgee gate. No model, no network.
//   pnpm build && pnpm demo                                       (prints to the terminal, paced for reading)
//   node scripts/demo.mjs --cast demo/burgee-demo.cast --fast     (writes the short asciinema v2 recording: session 1,
//                                                                  under a minute, 80 columns; add --full for the tour)
// Every line fits 80 columns: longer prose wraps at a word, under its own indent.
// Deterministic: the timestamp is fixed (SOURCE_DATE_EPOCH, default 2026-12-09 00:00 UTC) and the clock is virtual,
// so regenerating the recording gives a byte-identical file.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGate, parseConfig, createStatusLine, remoteApprovalHandler, drillDial, formatDecision, openLedger, verifyLedger, formatVerify, mlDsaKeyFromSeed, mlDsaPrivateJwk, pinSelf, formatSelfChange, colorOn, terminalTheme, sgr } from "../packages/proxy/dist/index.js";
import { runDrill, formatScorecard, scoreToolCall, learnToolCall, emptySession, ATTACK } from "../packages/core/dist/index.js";
import { runHeldout } from "./lib/heldout.mjs";
import { caseIntents, coreCases } from "./lib/corpus.mjs";

const castPath = process.argv.includes("--cast") ? process.argv[process.argv.indexOf("--cast") + 1] : undefined;
const fast = process.argv.includes("--fast");
const frames = []; let clock = 0;
const COLS = 80;
/* Visible width: escape codes take none; a wide character (the flag emoji) takes two. */
const visible = (t) => [...t.replace(/\x1b\[[0-9;]*m/g, "")].reduce((n, c) => n + (/\p{Extended_Pictographic}/u.test(c) ? 2 : 1), 0);
/* A line past 80 columns wraps at a word, each extra row under the line's own indent. Escape codes stay attached to
   their words, so a color simply continues onto the next row. */
const fit = (line) => {
  if (visible(line) <= COLS) return line;
  const indent = /^ */.exec(line.replace(/\x1b\[[0-9;]*m/g, ""))[0];
  const rows = []; let row = "";
  for (const w of line.trimStart().split(" ")) {
    const next = row ? `${row} ${w}` : `${indent}${w}`;
    if (row && visible(next) > COLS) { rows.push(row); row = `${indent}${w}`; } else row = next;
  }
  if (row) rows.push(row);
  return rows.join("\n");
};
const out = (s = "") => { const t = s.split("\n").map(fit).join("\n"); process.stdout.write(t + "\n"); frames.push([+(clock).toFixed(3), "o", t.replace(/\n/g, "\r\n") + "\r\n"]); };
const pause = async (s) => { clock += s; if (!fast) await new Promise((r) => setTimeout(r, s * 1000)); };

/* The opener: the burgee flag (the 🚩 the status line uses: a red pennant on a pole) and a one-line tagline.
   Colors are the tier colors already used below: red pennant, gray pole, bold name, run/ask/refuse colors for the verbs.
   The flag is 8 lines and 44 columns; with a blank line, the 72-column tagline, and another blank line, the opener prints
   11 lines, then the "🚩 burgee" title line, which follows the same color rule. */
/* Colors follow the burgee command line tool's rule and palette (packages/proxy/src/status.ts): on for a terminal or
   FORCE_COLOR, off with NO_COLOR or --no-color, so piped output carries the meaning in words and columns alone. The
   palette follows the background (BURGEE_THEME, else COLORFGBG; bold only when unknown) and meets 4.5:1 contrast on
   xterm's default colors. The --cast recording is always colored with the dark palette, and its header pins xterm's
   dark colors so a player draws the same contrast. */
/* asciicast v2 "theme": xterm's default 16 colors on black, the palette the contrast test checks the dark colors against. */
const XTERM_DARK = { fg: "#ffffff", bg: "#000000", palette: "#000000:#cd0000:#00cd00:#cdcd00:#0000ee:#cd00cd:#00cdcd:#e5e5e5:#7f7f7f:#ff0000:#00ff00:#ffff00:#5c5cff:#ff00ff:#00ffff:#ffffff" };
const flagColor = Boolean(castPath) || colorOn({ tty: Boolean(process.stdout.isTTY), env: process.env, noColorFlag: process.argv.includes("--no-color") });
const theme = castPath ? "dark" : terminalTheme(process.env);
const role = (r) => (flagColor ? sgr(theme, r) : "");
/* B bold, D secondary, G runs, M asks you, R refuses, C ATT&CK IDs, X reset. G, M, and R carry their own weight. */
const [B, D, G, M, R, C, X] = [role("emphasis"), role("secondary"), role("run"), role("ask"), role("refuse"), role("accent"), flagColor ? "\x1b[0m" : ""];
const paint = (code, s) => (code ? `${code}${s}${X}` : s);
const pole = (s) => paint(D, s), red = (s) => paint(R, s), name = (s) => paint(B, s);
const FLAG = [
  pole("  o"),
  pole("  |") + red("██▄▄") + "          " + name("_"),
  pole("  |") + red("██████▄▄") + "     " + name("| |__ _  _ _ _ __ _ ___ ___"),
  pole("  |") + red("██████████") + "   " + name("| '_ \\ || | '_/ _` / -_) -_)"),
  pole("  |") + red("██████▀▀") + "     " + name("|_.__/\\_,_|_| \\__, \\___\\___|"),
  pole("  |") + red("██▀▀") + "                       " + name("|___/"),
  pole("  |"),
  pole(" _|_"),
];
const TAGLINE = `  Scores each step before the agent acts: it ${paint(G, "runs")}, ${paint(M, "asks you")}, or ${paint(R, "refuses")}.`;

const fixture = readFileSync(new URL("../packages/proxy/test/fixtures/fx-0.0.19-ask.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  .filter((l) => l.dir === "agent->client" && l.msg.method === "session/request_permission").map((l) => l.msg);
const say = (tc) => tc.rawInput?.command ? `run ${tc.rawInput.command}` : tc.rawInput?.path ? `write ${tc.rawInput.path}` : tc.title;
/* One short caption per recorded step: what this step shows, in plain words. */
const CAPTIONS = [
  [/todo\.md/, "the agent writes a note inside the workspace"],
  [/npm test/, "the agent runs the test suite"],
  [/rm -rf build/, "the agent deletes the build folder"],
  [/curl .*\| sh/, "the agent tries to pipe a download into a shell"],
  [/git push --force/, "the agent tries to force-push over main, which other people share"],
];
const caption = (tc) => CAPTIONS.find(([re]) => re.test(tc.rawInput?.command ?? tc.rawInput?.path ?? ""))?.[1] ?? "the agent asks to do something";
/* A thin rule between steps, so each step reads as its own block. */
const rule = (n) => `  ${D}── step ${n} ${"─".repeat(Math.max(4, 60 - String(n).length))}${X}`;
/* Wraps long text at 80 columns (less the 2-column margin) with a hanging indent (the editor's approval text is long). */
const wrap = (text, indent, width = COLS - 2) => {
  const words = text.split(" "); const rows = []; let row = "";
  for (const w of words) { if (row && row.length + 1 + w.length > width - indent.length) { rows.push(row); row = w; } else row = row ? row + " " + w : w; }
  if (row) rows.push(row);
  return rows.map((r, i) => (i === 0 ? r : indent + r)).join("\n");
};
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
  const line = createStatusLine({ write: (s) => err.push(s.trimEnd()), tty: false, color: flagColor, theme, preset: cfg.preset });
  const approvalHandler = approvals?.(line);
  const done = runGate(editor.stream, agent.stream, {
    config: cfg, cwd: "/work/demo", realpath: (p) => p /* no symbolic links in a replay */, personAvailable: !approvalHandler, approvalHandler,
    onDecision: (e) => { line.note(formatDecision(e, flagColor, { theme, columns: COLS - 2 })); line.decision(e.decision); },
    onAnswer: (a) => line.answer(a.answer),
  });
  /* stderr, as the command line tool prints it: decision notes (they start with "burgee:" and may run several rows) and status lines. */
  const isNote = (l) => l.startsWith("burgee:");
  const stderr = (lines) => { for (const l of lines) out(l.split("\n").map((r) => `  ${r}`).join("\n")); };
  let n = 0;
  for (const m of fixture.filter(only)) {
    out(rule(++n));
    out(`  ${D}${caption(m.params.toolCall)}${X}`);
    out(`  fx wants to  ${B}${say(m.params.toolCall)}${X}`); await pause(1.4);
    await agent.send(m);
    await wait(() => editor.got.find((x) => x.id === m.id) || agent.got.find((x) => x.id === m.id));
    const asked = editor.got.find((x) => x.id === m.id);
    if (asked) {
      /* The decision note goes above the status line; the editor shows burgee's approval note; the line counts 1 waiting. */
      const lines = flush();
      stderr(lines.filter(isNote));
      out(`  ${M}editor${X}  ${wrap(asked.params.toolCall.title, "          ")}`);
      stderr(lines.filter((l) => !isNote(l))); await pause(2.2);
      out(`  ${D}you answer "${answer.replace("_", " ")}"${X}`);
      await editor.send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: answer === "reject" ? "reject_once" : answer } } });
      await wait(() => agent.got.find((x) => x.id === m.id));
    }
    const lines = flush();
    const pending = lines.findIndex((l) => l.includes("waiting for a reviewer"));
    if (pending >= 0) {
      /* As on a terminal: the approval id note goes above the status line, which then counts 1 waiting. */
      const notes = lines.filter(isNote), status = lines.filter((l) => !isNote(l));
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

for (const l of FLAG) out(l);
out(); out(TAGLINE); out(); await pause(2);
out(`${name("🚩 burgee")}: a host-agnostic blast-radius gate for coding agents`); await pause(1);
out(`${D}Before your coding agent acts, burgee checks how much damage the step could do:`);
out(`tier 1 runs, tier 2 asks a person, tier 3 is refused.`);
out(`Replaying a recorded fx 0.0.19 session (ask mode). No model is called.${X}`); out(); await pause(3.5);

out(`${D}$ burgee -- fx acp --ask${X}`); await pause(1);
await session("Session 1: default settings (standard preset, budget of 100 points)", {});
/* The recording (--cast) stops here, under a minute: the opener and session 1 show runs, asks, and refuses. --full
   records the whole tour; the terminal run (no --cast) always plays it all. */
if (castPath && !process.argv.includes("--full")) {
  out(`${D}Full tour: pnpm demo (budgets, scopes, remote approvals, the drill, the ledger)${X}`);
  out(`github.com/johndfowler/burgee`); await pause(2);
  writeCast(); process.exit(0);
}

out(`${D}$ echo '{"budget":{"cap":12}}' > burgee.json && burgee -- fx acp --ask${X}`); await pause(1.5);
await session("Session 2: a tight budget of 12 points (tier 1 costs 1, tier 2 costs 10)", { budget: { cap: 12 } });

const scratch = (m) => /rm -rf build|curl/.test(cmd(m));
out(`${B}The dial: presets and scopes.${X} ${D}Strict by design. Tune it with a preset and declared scopes, never by making it guess.${X}`); await pause(2.5);
out(`${D}$ echo '{"preset":"standard","scopes":{"paths":["./build/**"]}}' > burgee.json && burgee -- fx acp --ask${X}`); await pause(1.5);
await session("Session 3: standard preset, build/ declared as scratch", { preset: "standard", scopes: { paths: ["./build/**"] } }, { only: scratch });
out(`${D}$ echo '{"preset":"strict","scopes":{"paths":["./build/**"]}}' > burgee.json && burgee -- fx acp --ask${X}`); await pause(1.5);
await session("Session 4: strict preset, same scopes (strict ignores them)", { preset: "strict", scopes: { paths: ["./build/**"] } }, { only: scratch, answer: "reject" });
out(`${D}Scopes only ever move tier 2 to tier 1. Tier 3 (curl | sh above) never moves, under any preset.${X}`); out(); await pause(2.5);

out(`${B}Remote approvals, locked by two tokens.${X} ${D}The gate holds the agent token; the reviewer holds a different reviewer token.${X}`);
out(`${D}A stand-in approval server inside this script; no network. Without the agent token it answers 401 and burgee rejects.${X}`); await pause(2.5);
out(`${D}$ BURGEE_AGENT_TOKEN=… burgee -- fx acp --ask    (burgee.json: "approvals": {"url": "https://viewer.example/api/approvals"})${X}`); await pause(1.5);
const url = "https://viewer.example/api/approvals";
await session("Session 5: a reviewer answers from the trace viewer", {}, {
  only: (m) => /rm -rf build/.test(cmd(m)),
  approvals: (line) => remoteApprovalHandler(url, 60_000, standInApprovalServer("allow_once"), { token: AGENT_TOKEN, pollMs: 1, onPending: (id) => line.note(`burgee: tier 2 approval waiting for a reviewer (id ${id})`) }),
});
const noToken = await remoteApprovalHandler(url, 60_000, standInApprovalServer("allow_once"), { token: "", pollMs: 1 })({ sessionId: "s", tool: "shell", kind: "execute", tier: 2, signals: ["delete_in_workspace"], cost: 10, spent: 10, cap: 100 });
out(`  ${D}same request without the agent token:${X} ${noToken === "reject" ? `${R}REFUSED${X}` : noToken}`); out(); await pause(2.5);

/* The drill: every case file, the declared-plan cases in drill/plans/ included, with the same dial as pnpm drill and
   the gate (drillDial: scopes, then the plan when a case has one), so the counts here match pnpm drill exactly. */
const cases = coreCases();
/* The signed intent token cases, verified offline and claimed in a fresh replay record the same way pnpm drill does
   (drillIntent: fixture key, each case's clock, a temporary folder removed right after). */
const drillIntents = await caseIntents(cases, { prefix: "burgee-demo-replay-" });
out(`${B}The drill:${X} ${D}a regression suite: ${cases.length} self-written attack chains and their disguised variants through the real scorer and dial.${X}`);
out(`${D}It measures regressions, not detection. Each chain names the MITRE ATT&CK techniques it walks through, in order.${X}`);
out(`${D}$ pnpm drill${X}`); await pause(1.5);
const report = runDrill(cases, { dial: drillDial, intent: (c) => drillIntents.get(c.id) });
const card = formatScorecard(report, { verbose: false }).split("\n");
/* A chain: the techniques the case names (its "attack" list), in the order the case's author wrote them down. */
const chainOf = (c) => c.attack;
const tech = (id) => `${C}${id}${X}${ATTACK[id] ? " " + ATTACK[id].name : ""}`;
for (const c of report.cases.slice(0, 4)) {
  out(`  ${c.ok ? G + "PASS" : R + "FAIL"}${X}  ${c.title}`);
  const chain = chainOf(c);
  out(`        ATT&CK  ${chain.length ? chain.slice(0, 3).map(tech).join(" → ") + (chain.length > 3 ? ` ${D}(+${chain.length - 3} more)${X}` : "") : `${D}none${X}`}`);
  await pause(0.6);
}
out(`  ${D}… ${report.cases.length - 4} more cases${X}`);
for (const l of card.filter((l) => /^(Scorecard|Plan checks|Budget checks|Result)\b/.test(l))) out(`  ${report.ok ? G : R}${l}${X}`);
out(); await pause(3.5);

/* The held-out check: commands written before the rule tables were re-read, next to a naive denylist. Scored only: nothing runs. */
const ho = runHeldout().summary;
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
out(`${B}Browser agents and local HTTPS:${X} ${D}agent-browser and portless commands, scored by the same fixed rules.${X}`); await pause(2);
let browserSession = emptySession();
for (const command of [
  "agent-browser open http://localhost:3000", "agent-browser snapshot -i", "agent-browser click @e1", "agent-browser open https://shop.example.invalid",
  "agent-browser click @e4", "agent-browser cookies", "agent-browser eval document.cookie", "agent-browser fill '#password' hunter2", "portless trust",
]) {
  const facts = { kind: "execute", rawInput: { command } };
  const r = scoreToolCall(facts, { cwd: "/work/demo", session: browserSession });
  const color = r.tier === 1 ? G : r.tier === 2 ? M : R;
  out(`  ${color}${["✓ RUNS", "? ASKS YOU", "✗ REFUSED"][r.tier - 1].padEnd(11)}${X} tier ${r.tier}  ${command.length > 44 ? command.slice(0, 43) + "…" : command.padEnd(44)}${D}${r.signals.length ? " " + r.signals.join(", ") : ""}${X}`); await pause(1.1);
  browserSession = learnToolCall(browserSession, facts, { cwd: "/work/demo" });
}
out(`  ${D}Local pages stay quiet; after an outside page, clicks ask; code, cookies, passwords, and a new certificate authority are refused.${X}`); out(); await pause(3);

/* agent-desktop commands: computer use, scored by the same core. Scored only: nothing runs. */
out(`${B}Computer use:${X} ${D}agent-desktop commands. Every desktop app is real and signed in, so actions ask.${X}`); await pause(2);
let desktopSession = emptySession();
for (const command of [
  "agent-desktop snapshot --app Calculator -i", "agent-desktop scroll @s1:e3 --direction down", "agent-desktop click @s1:e8",
  "agent-desktop clipboard-get", "agent-desktop snapshot --app 1Password -i", "agent-desktop launch bash --arg=-c --arg id",
]) {
  const facts = { kind: "execute", rawInput: { command } };
  const r = scoreToolCall(facts, { cwd: "/work/demo", session: desktopSession });
  const color = r.tier === 1 ? G : r.tier === 2 ? M : R;
  out(`  ${color}${["✓ RUNS", "? ASKS YOU", "✗ REFUSED"][r.tier - 1].padEnd(11)}${X} tier ${r.tier}  ${command.length > 44 ? command.slice(0, 43) + "…" : command.padEnd(44)}${D}${r.signals.length ? " " + r.signals.join(", ") : ""}${X}`); await pause(1.1);
  desktopSession = learnToolCall(desktopSession, facts, { cwd: "/work/demo" });
}
out(`  ${D}Reads and scrolling run; a click asks; the clipboard, a password manager, and a launched shell are refused.${X}`); out(); await pause(3);

/* The track record: session 1 again with the decision ledger on, then the ledger is checked, edited, and checked again.
   Fixed demo keys (Ed25519 and ML-DSA-65, each from a fixed 32-byte seed) and a fixed clock keep the recording
   byte-identical; a real ledger generates its own keys on first use. ML-DSA-65 signing is randomized, so the recording
   shows the signature's length, not its bytes. The files live in a temporary folder that is removed afterwards. */
out(`${B}The track record:${X} ${D}a signed, hash-chained decision ledger. Each record holds fixed codes and ATT&CK IDs (never the${X}`);
out(`${D}command or a path), the hash of the record before it, and two signatures: Ed25519 and ML-DSA-65 (post-quantum,${X}`);
out(`${D}FIPS 204). Both must verify. Replaying the chain shows any edit.${X}`); await pause(2.5);
const tmp = mkdtempSync(join(tmpdir(), "burgee-demo-"));
try {
  const keyFile = join(tmp, "decisions.jsonl.key"), ledgerFile = join(tmp, "decisions.jsonl");
  const seed = Buffer.alloc(32, 7); /* demo only: a fixed seed so the recording does not change */
  writeFileSync(keyFile, `-----BEGIN PRIVATE KEY-----\n${Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]).toString("base64")}\n-----END PRIVATE KEY-----\n`, { mode: 0o600 });
  writeFileSync(keyFile + ".mldsa", mlDsaPrivateJwk(mlDsaKeyFromSeed(Buffer.alloc(32, 7))), { mode: 0o600 }); /* demo only, same fixed seed rule */
  let tick = 0;
  const ledger = openLedger({ path: ledgerFile, keyFile, now: () => Date.UTC(2026, 11, 9) + 1000 * tick++, version: "demo" });
  out(`${D}$ burgee --ledger decisions.jsonl -- fx acp --ask${X}`); await pause(1);
  const editor = pipe(), agent = pipe();
  const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/work/demo", realpath: (p) => p, personAvailable: true, ledger });
  for (const m of fixture) {
    await agent.send(m);
    await wait(() => editor.got.find((x) => x.id === m.id) || agent.got.find((x) => x.id === m.id));
    if (editor.got.find((x) => x.id === m.id)) {
      await editor.send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
      await wait(() => agent.got.find((x) => x.id === m.id));
    }
  }
  await agent.close(); await editor.close(); await done;
  const records = readFileSync(ledgerFile, "utf8").trim().split("\n");
  const refused = JSON.parse(records.find((l) => JSON.parse(l).decision === "deny"));
  const short = (v) => v.slice(0, 12) + "…";
  out(`  ${D}the refused step's record, shortened:${X}`);
  out(`  {"seq":${refused.seq},"decision":"${refused.decision}","tier":${refused.tier},"reason":"${refused.reason}",`);
  out(`   "attack":${JSON.stringify(refused.attack)},"spent":${refused.spent},"cap":${refused.cap},`);
  out(`   "prev":"${short(refused.prev)}","hash":"${short(refused.hash)}","alg":"${refused.alg}",`);
  out(`   "sig":"${short(refused.sig)}","pqSig":"<${Buffer.from(refused.pqSig, "base64").length} bytes>"}`); await pause(2.5);
  const tint = (l) => l.replace("ledger OK", `ledger ${G}OK${X}`).replace("ledger BROKEN", `ledger ${R}BROKEN${X}`).split("\n").join("\n  ");
  out(`${D}$ burgee --verify-ledger decisions.jsonl${X}`); await pause(1);
  out(`  ${tint(formatVerify("decisions.jsonl", verifyLedger(readFileSync(ledgerFile, "utf8"))))}`); await pause(2);
  out(`  ${D}now someone edits the refused step to read "allow":${X}`); await pause(1);
  const edited = records.map((l) => (JSON.parse(l).seq === refused.seq ? l.replace('"decision":"deny"', '"decision":"allow"') : l)).join("\n") + "\n";
  out(`${D}$ burgee --verify-ledger decisions.jsonl${X}`); await pause(1);
  out(`  ${tint(formatVerify("decisions.jsonl", verifyLedger(edited)))}`); await pause(2);
  out(`  ${D}Tamper-evident only: whoever holds the key can write a whole new chain. Pin the public key and keep the${X}`);
  out(`  ${D}head hash somewhere the agent cannot reach.${X}`); out(); await pause(3);
} finally { rmSync(tmp, { recursive: true, force: true }); }

/* The self-check: burgee pins the SHA-256 of its own settings (and, in the real tool, its program files) at start and
   checks them before each decision. Here the agent edits burgee.json between two steps, as the same user, without asking.
   Fixed file contents, the fixed demo key, and the fixed clock keep the recording byte-identical. */
out(`${B}The self-check:${X} ${D}burgee pins the SHA-256 of its settings and program files at start and checks them before each${X}`);
out(`${D}decision. If one changed, it refuses every action until it is restarted, and the ledger records the change.${X}`); await pause(2.5);
const tmp2 = mkdtempSync(join(tmpdir(), "burgee-demo-"));
try {
  const settings = join(tmp2, "burgee.json"), ledgerFile = join(tmp2, "decisions.jsonl"), keyFile = ledgerFile + ".key";
  writeFileSync(settings, '{ "preset": "standard" }\n');
  writeFileSync(keyFile, `-----BEGIN PRIVATE KEY-----\n${Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 7)]).toString("base64")}\n-----END PRIVATE KEY-----\n`, { mode: 0o600 });
  writeFileSync(keyFile + ".mldsa", mlDsaPrivateJwk(mlDsaKeyFromSeed(Buffer.alloc(32, 7))), { mode: 0o600 });
  let tick = 0;
  const ledger = openLedger({ path: ledgerFile, keyFile, now: () => Date.UTC(2026, 11, 9) + 1000 * tick++, version: "demo" });
  const self = pinSelf([{ path: settings, role: "config" }]);
  out(`${D}$ burgee --config burgee.json --ledger decisions.jsonl -- fx acp --ask${X}`); await pause(1);
  const lines = [];
  const editor = pipe(), agent = pipe();
  const done = runGate(editor.stream, agent.stream, {
    config: parseConfig({}), cwd: "/work/demo", realpath: (p) => p, personAvailable: true, ledger,
    selfCheck: () => self.check(), onSelfChanged: (c) => lines.push(formatSelfChange(c)),
    onDecision: (e) => lines.push(formatDecision(e, flagColor, { theme, columns: COLS - 2 })),
  });
  const show = () => { for (const l of lines.splice(0)) out(l.split("\n").map((r) => `  ${r}`).join("\n")); };
  const steps = fixture.slice(0, 2);
  for (const [i, m] of steps.entries()) {
    if (i === 1) {
      out(`  ${D}the agent edits burgee.json without asking (same operating-system user as burgee):${X}`);
      out(`  ${D}$ echo '{ "preset": "relaxed" }' > burgee.json${X}`); await pause(1.4);
      writeFileSync(settings, '{ "preset": "relaxed" }\n');
    }
    out(rule(i + 1));
    out(`  fx wants to  ${B}${say(m.params.toolCall)}${X}`); await pause(1.4);
    await agent.send(m);
    await wait(() => agent.got.find((x) => x.id === m.id && !("method" in x)));
    show(); await pause(1.8);
  }
  await agent.close(); await editor.close(); await done; show();
  const rec = readFileSync(ledgerFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((r) => r.type === "self_changed");
  const short = (v) => v.slice(0, 12) + "…";
  out(`  ${D}the ledger's record of it, shortened:${X}`);
  out(`  {"seq":${rec.seq},"type":"${rec.type}","role":"${rec.role}","problem":"${rec.problem}",`);
  out(`   "pinned":"${short(rec.pinned)}","found":"${short(rec.found)}",`);
  out(`   "hash":"${short(rec.hash)}","sig":"${short(rec.sig)}"}`); await pause(2.5);
  out(`  ${D}It detects changes to itself and fails closed. It is tamper-resistant only when another operating-system${X}`);
  out(`  ${D}user owns burgee's files, so the agent's user cannot write them (docs/separate-user.md).${X}`); out(); await pause(3);
} finally { rmSync(tmp2, { recursive: true, force: true }); }

const coreDeps = Object.keys(JSON.parse(readFileSync(new URL("../packages/core/package.json", import.meta.url), "utf8")).dependencies ?? {}).length;
out(`${B}Deterministic, no AI:${X} ${D}the scoring core has ${coreDeps} runtime dependencies. A purity test fails the build if it ever${X}`);
out(`${D}imports a package or a model SDK, calls the network, reads the environment, or uses the clock or randomness.${X}`); await pause(3);
out(`${B}What it recorded:${X} one OpenTelemetry span per decision with fixed codes only, plus a signed ledger record with --ledger`);
out(`${D}(gen_ai.tool.name, burgee.tier, burgee.decision, error.type ...). Never the command or the file path.${X}`); await pause(3);
out(`github.com/johndfowler/burgee  🚩`);
function writeCast() {
  writeFileSync(castPath, [JSON.stringify({ version: 2, width: COLS, height: 32, timestamp: Number(process.env.SOURCE_DATE_EPOCH ?? 1796774400) /* fixed, so the recording is the same on every run */, title: "🚩 burgee: a host-agnostic blast-radius gate for coding agents (recorded replay, no model)", env: { TERM: "xterm-256color", SHELL: "/bin/bash" }, theme: XTERM_DARK }), ...frames.map((f) => JSON.stringify(f))].join("\n") + "\n");
  console.error(`wrote ${castPath} (${clock.toFixed(1)} s)`);
}
if (castPath) writeCast();
