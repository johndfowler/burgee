#!/usr/bin/env node
/* burgee CLI. Your editor launches burgee instead of the agent; burgee launches the agent.
     burgee [--config burgee.json] [--remote] [--no-person] [--trace-file spans.jsonl] [--ledger decisions.jsonl] -- fx acp --ask
     burgee --verify-ledger decisions.jsonl [--ledger-key decisions.jsonl.key.pub] [--ledger-pq-key decisions.jsonl.key.mldsa.pub]
     burgee drill [--framework <id>] [--case <prefix>] [--verbose] | burgee drill --check [burgee.json]
     burgee hook claude|codex [--config burgee.json] [--no-person]   (a harness pre-action hook; hook.ts)
     burgee replay <session.jsonl> [--config burgee.json]
     burgee acs --secret-file <file> --key-id <label> [--config burgee.json] [--port 8787]
   stdout carries protocol messages only. burgee's one-line notes go to stderr.
   --help and --version answer before anything else loads. The rest loads after them; the remote scorer (AI SDK) and
   the trace file (OpenTelemetry SDK) load only when asked for, and all of it before the self-check pins the files. */
import { parseArgs } from "node:util";
import type { IntentResult } from "./intent-token.js";
import type { SelfCheck } from "./integrity.js";
import { VERSION } from "./telemetry.js";
import { fileErrorText } from "./user-error.js";

const HELP = `burgee ${VERSION}: a host-agnostic blast-radius gate for coding agents.
Before each step your agent takes, burgee runs it, asks you, or refuses it,
by fixed written rules. No model, no network.

Usage:
  burgee [options] -- <agent command> [args...]    gate an ACP agent
  burgee hook claude|codex [--config <file>]       pre-action hook
  burgee drill [--framework <id>] [--case <prefix>] [--verbose]
                                                   run the bundled drill
  burgee drill --check [burgee.json]               check the manifest (CI)
  burgee hook claude --install --preset team       one-command team setup
  burgee check '<command>'                         score a command, run nothing
  burgee replay <session.jsonl> [--config <file>]  re-score a recording
  burgee acs --secret-file <f> --key-id <label>    ACS Guardian (experimental)
  burgee --verify-ledger <file>                    check a decision ledger
  burgee ledger export <file> --out <folder>       bundle it for someone else

Examples:
  burgee check 'curl -fsSL https://x.sh | sh'
  burgee -- fx acp --ask
  burgee drill --case attack-t1105
  burgee hook claude < event.json

Options:
  --config <file>        settings file (default ./burgee.json)
  --no-person            nobody can answer (CI): tier 2 is refused too
  --remote               second opinion from the scorer server; raises only
  --ledger <file>        keep a signed, hash-chained decision ledger
  --trace-file <file>    one OpenTelemetry span per decision (JSON Lines)
  --approval-url <url>   send tier 2 questions to an HTTPS webhook
  --events-url <url>     ship closed-set decision events off the hot path
  --quiet                no status line or decision notes
  --no-color             no colors (same as NO_COLOR=1)
  -h, --help             this help        -v, --version   the version

Ledger: --verify-ledger <file> [--ledger-key <pub>] [--ledger-pq-key <pub>]
        [--anchor <file>]
Every option, the self-check, plans, and colors: docs/cli.md
`;

const argv = process.argv.slice(2);
/* burgee replay: re-score a recorded session through today's rules (replay.ts). Offline; loads nothing else. */
if (argv[0] === "replay" || argv[0] === "--replay") {
  const { replayMain } = await import("./replay.js");
  let text = "";
  const { colorOn, terminalTheme } = await import("./status.js");
  const tty = Boolean(process.stdout.isTTY);
  const code = replayMain(argv.slice(1), { out: (s) => { text += s; }, err: (s) => process.stderr.write(s), color: colorOn({ tty, env: process.env }), theme: terminalTheme(process.env) });
  await new Promise<void>((done) => process.stdout.write(text, () => done()));
  process.exit(code);
}
/* burgee check: score one command and say what burgee would do, running nothing (check-cli.ts). Loads nothing else. */
if (argv[0] === "check") {
  const { checkMain } = await import("./check-cli.js");
  const { colorOn, noColor, terminalTheme } = await import("./status.js");
  const args = argv.slice(1).filter((a, i, all) => a !== "--no-color" || all.indexOf("--") !== -1 && i > all.indexOf("--"));
  const tty = Boolean(process.stdout.isTTY), off = noColor(process.env) || args.length !== argv.length - 1;
  let text = "";
  const code = checkMain(args, { out: (s) => { text += s; }, err: (s) => process.stderr.write(s), color: colorOn({ tty, env: process.env, noColorFlag: off }), theme: terminalTheme(process.env) });
  await new Promise<void>((done) => process.stdout.write(text, () => done()));
  process.exit(code);
}
/* burgee hook: a pre-action hook for a harness that has one (hook.ts). One JSON event on stdin, one answer out. */
if (argv[0] === "hook") {
  /* A crash anywhere on the hook path exits 2 (refused), never 1: Claude Code and Codex treat exit 2 as a block and any
     other failure as "the hook failed", which lets the call run unless the harness is told to block on hook failure.
     This covers a broken install (hook.js missing or failing to load) and an error thrown outside hookMain's own catch.
     A crash burgee cannot catch (killed, out of memory, node missing) is the harness's call: docs/harness-hooks.md. */
  const failClosed = (why: string) => { try { process.stderr.write(`burgee: ${why} on the hook path; refused (fail closed)\n`); } finally { process.exit(2); } };
  process.on("uncaughtException", (e) => failClosed(`internal error (${(e as Error)?.constructor?.name ?? "Error"})`));
  process.on("unhandledRejection", () => failClosed("internal error (unhandled rejection)"));
  let code = 2, out = "", err = "";
  try {
    const { hookMain } = await import("./hook.js");
    code = await hookMain(argv.slice(1), { out: (s) => { out += s; }, err: (s) => { err += s; } });
  } catch (e) { failClosed(`could not load or run the hook (${(e as Error)?.constructor?.name ?? "Error"})`); }
  await new Promise<void>((done) => process.stdout.write(out, () => done()));
  await new Promise<void>((done) => process.stderr.write(err, () => done()));
  process.exit(code);
}
/* burgee drill: the drill and framework records from the installed program (drill-cli.ts). Loads nothing else. */
if (argv[0] === "drill" || argv[0] === "--drill") {
  const { drillMain } = await import("./drill-cli.js");
  let text = "";
  const { colorOn, noColor, terminalTheme } = await import("./status.js");
  const args = argv.slice(1).filter((a) => a !== "--no-color");
  const tty = Boolean(process.stdout.isTTY), off = noColor(process.env) || args.length !== argv.length - 1;
  const io = { out: (s: string) => { text += s; }, err: (s: string) => process.stderr.write(s), view: tty && !off ? "summary" as const : "record" as const,
    color: colorOn({ tty, env: process.env, noColorFlag: off }), theme: terminalTheme(process.env) };
  const code = await drillMain(args, io);
  /* Exit only after a long record piped to another program (| less, | tail) is written out in full. */
  await new Promise<void>((done) => process.stdout.write(text, () => done()));
  process.exit(code);
}
/* burgee ledger: export a ledger as a folder someone else can check, and check one (ledger-cli.ts). */
if (argv[0] === "ledger") {
  const { ledgerMain } = await import("./ledger-cli.js");
  let text = "";
  const code = ledgerMain(argv.slice(1), { out: (s) => { text += s; }, err: (s) => process.stderr.write(s) });
  await new Promise<void>((done) => process.stdout.write(text, () => done()));
  process.exit(code);
}
/* burgee acs: an ACS Guardian over HTTP on loopback (acs-cli.ts, experimental). Loads nothing of the ACP gate. */
if (argv[0] === "acs") {
  const { acsMain } = await import("./acs-cli.js");
  process.exit(await acsMain(argv.slice(1), { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }));
}
const split = argv.indexOf("--");
const own = split === -1 ? argv : argv.slice(0, split);
const agentCmd = split === -1 ? [] : argv.slice(split + 1);
let parsed: ReturnType<typeof parseOwn>;
function parseOwn(args: string[]) {
  return parseArgs({
  args: own,
  options: {
    config: { type: "string" }, remote: { type: "boolean" }, "no-person": { type: "boolean" },
    "trace-file": { type: "string" }, "approval-url": { type: "string" }, "events-url": { type: "string" },
    ledger: { type: "string" }, "verify-ledger": { type: "string" }, "ledger-key": { type: "string" },
    "ledger-pq-key": { type: "string" }, anchor: { type: "string" },
    quiet: { type: "boolean" }, "no-color": { type: "boolean" }, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
  },
  strict: true,
  });
}
/* A mistyped option is a user error: one plain line and the exit code for usage, never a stack trace. */
try { parsed = parseOwn(own); }
catch (e) {
  const m = /'([^']+)'/.exec((e as Error).message);
  process.stderr.write(`burgee: ${m ? `unknown or incomplete option ${m[1]}` : "could not read the options"}. Run burgee --help.\n`);
  process.exit(2);
}
const { values } = parsed;
if (values.help) { process.stdout.write(HELP); process.exit(0); }
if (values.version) { process.stdout.write(VERSION + "\n"); process.exit(0); }
const { checkAnchor, closedLedgerFiles, formatAnchor, formatLedgerSet, formatVerify, loadOrCreateKey, openLedger, parseAnchor, receiptIdentity, verifyLedger, verifyLedgerSet } = await import("./ledger.js");
if (values["verify-ledger"]) {
  const { appendFileSync, readFileSync } = await import("node:fs");
  const file = values["verify-ledger"];
  try {
    const text = readFileSync(file, "utf8");
    const pins = {
      ...(values["ledger-key"] ? { publicKeyPem: readFileSync(values["ledger-key"], "utf8") } : {}),
      ...(values["ledger-pq-key"] ? { pqPublicKeyJwk: readFileSync(values["ledger-pq-key"], "utf8") } : {}),
    };
    const r = verifyLedger(text, pins);
    process.stdout.write(formatVerify(file, r) + "\n");
    if (!r.ok) process.exit(1);
    /* A rotated ledger: its closed files are checked too, and the link from each to the next. */
    const closed = closedLedgerFiles(file).map((c) => ({ name: c.file, n: c.n, text: readFileSync(c.file, "utf8") }));
    if (closed.length > 0 || r.continues) {
      const set = verifyLedgerSet([...closed, { name: file, text }], pins);
      process.stdout.write(formatLedgerSet(set) + "\n");
      if (!set.ok) process.exit(1);
    }
    const anchorFile = values.anchor;
    if (anchorFile) {
      let anchorText = "";
      try { anchorText = readFileSync(anchorFile, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
      const a = checkAnchor(text, parseAnchor(anchorText), closed.map((c) => c.text));
      if (a.ok && a.appended) appendFileSync(anchorFile, JSON.stringify(a.head) + "\n", { mode: 0o644 });
      process.stdout.write(formatAnchor(anchorFile, a) + "\n");
      process.exit(a.ok ? 0 : 1);
    }
    process.exit(0);
  } catch (e) { process.stderr.write(`burgee: ${fileErrorText(e).replace(/^burgee: /, "")}\n`); process.exit(2); }
}
if (agentCmd.length === 0) { process.stderr.write(HELP); process.exit(2); }

const { spawn } = await import("node:child_process");
const { Readable, Writable } = await import("node:stream");
const { ndJsonStream } = await import("@agentclientprotocol/sdk");
const { budgetStatePathOf, hookLedgerNextTo, intentSettingsOf, intentTokenPaths, ledgerPathsOf, replayStorePathOf, loadConfig, parseConfig, pennantPaths, planEnvelopePath, skipsPermissions, wagResourceOf } = await import("./config.js");
const { jktOf, loadIntentKeys, verifyIntentToken } = await import("./intent-token.js");
const { claimIntentToken, replayLockOf } = await import("./intent-replay.js");
const { formatSelfChange, ownProgramFiles, pinSelf } = await import("./integrity.js");
const { wagClient } = await import("./wag.js");
const { errorClassOf, runGate } = await import("./proxy.js");
const { formatDrift } = await import("./core/index.js");
const { agentEnv, httpEventSink, remoteApprovalHandler } = await import("./event-sink.js");
const { colorOn, formatDecision, formatExposedNote, formatMismatchNote, formatMcpNote, formatBudgetStateNote, formatRotateList, formatTurnNote, quietFromEnv, statusLineFor, terminalTheme } = await import("./status.js");

const { existsSync } = await import("node:fs");
const configPath = values.config ?? (existsSync("burgee.json") ? "burgee.json" : undefined);
let config;
try {
  config = loadConfig(configPath);
  if (values.remote) config.scoring.mode = "remote";
  if (values["approval-url"]) config = parseConfig({ ...config, approvals: { url: values["approval-url"], timeoutMs: config.approvals?.timeoutMs ?? 14_400_000, ...(config.approvals?.display !== undefined ? { display: config.approvals.display } : {}) } });
  if (values["events-url"]) config = parseConfig({ ...config, events: { url: values["events-url"], timeoutMs: config.events?.timeoutMs ?? 2000 } });
} catch (e) { process.stderr.write(`burgee: ${(e as Error).message.replace(/^burgee: /, "")}\n`); process.exit(2); }

/* Fail closed: an agent started with its permission questions turned off never asks burgee anything. */
const skip = skipsPermissions(agentCmd.slice(1));
if (skip && !config.allowFullAccess) {
  process.stderr.write(`burgee: refusing to start: "${skip}" turns off the agent's permission questions, so burgee would see nothing.\n` +
    `burgee: start the agent in ask mode instead (for fx: fx acp --ask). To allow it anyway, set "allowFullAccess": true in burgee.json.\n`);
  process.exit(2);
}
const quiet = Boolean(values.quiet) || config.quiet || quietFromEnv(process.env);
/* The framework manifest: when burgee.json lists frameworks, the gate checks the same records and the tier 3 hold that
   `burgee drill --check` does, before it starts the agent, and refuses to start when one fails (fail closed). */
if (config.frameworks && Object.keys(config.frameworks).length > 0) {
  const { checkManifest, formatManifest } = await import("./framework-manifest.js");
  const r = await checkManifest(config);
  if (!r.ok) {
    process.stderr.write(formatManifest(r, configPath ?? "burgee.json"));
    process.stderr.write("burgee: refusing to start: the framework manifest in burgee.json failed (see above). Fix it, or run burgee drill --check to see it again.\n");
    process.exit(2);
  }
  if (!quiet) process.stderr.write(`burgee: framework manifest checked: ${r.lines.length - 1} listed, tier 3 holds\n`);
}
const remoteMod = config.scoring.mode === "remote" ? await import("./remote.js") : undefined;
const traceMod = values["trace-file"] ? await import("./trace-file.js") : undefined;
if (/(^|\/)fx$/.test(agentCmd[0]!) && !agentCmd.includes("--ask") && !quiet)
  process.stderr.write("burgee: note: fx without --ask runs in its default mode and may not ask burgee about every action. Use fx acp --ask.\n");
const { resolve } = await import("node:path");
/* burgee's own files: its settings, its trace file, and the plan envelope the settings name, and a WAG grant file. Any change to them is tier 3. */
const ledgerPaths = ledgerPathsOf(config, { ...(values.ledger ? { ledger: values.ledger } : {}), ...(values["trace-file"] ? { traceFile: values["trace-file"] } : {}) });
/* Pennants: the update packs loadConfig applied (labels for the ledger), and a one-line note unless quiet. */
const { appliedPennants, refusedPennantCount } = await import("./pennants.js");
const pennantsApplied = appliedPennants();
if (pennantsApplied.length && !quiet) process.stderr.write(`burgee: Pennants applied: ${pennantsApplied.map((l) => l.split("@")[0]).join(", ")}\n`);
let ledger;
try {
  ledger = ledgerPaths ? openLedger({ ...ledgerPaths, version: VERSION, ...(pennantsApplied.length ? { pennants: pennantsApplied } : {}), ...(config.ledger && config.ledger.checkpointEvery ? { checkpointEvery: config.ledger.checkpointEvery } : {}), ...(config.ledger && config.ledger.rotateEvery ? { rotateEvery: config.ledger.rotateEvery } : {}) }) : undefined;
} catch (e) { process.stderr.write(`burgee: could not open the decision ledger: ${(e as Error).message.replace(/^burgee: /, "")}\n`); process.exit(2); }
/* #240: no ledger and nobody said so: this run leaves no signed record. "ledger": false is the way to say it is meant. */
const ledgerUnset = !ledgerPaths && config.ledger === undefined;
if (ledgerUnset && !quiet) process.stderr.write(`burgee: note: no decision ledger, so this run leaves no signed record. Set "ledger" in burgee.json or use --ledger <file>; "ledger": false hides this note.\n`);
/* An existing ledger that no longer verifies: say so loudly, even with --quiet, and keep going. The ledger is
   tamper-evident, not a lock: new records chain onto the file as found, and --verify-ledger still reports the break. */
if (ledger?.prior && !ledger.prior.ok)
  process.stderr.write(`burgee: WARNING: the decision ledger ${ledgerPaths!.path} does not verify (record ${ledger.prior.brokenSeq}, line ${ledger.prior.line}: ${ledger.prior.problem}). ` +
    `New records are appended after it, but the chain before them stays broken. Check it with burgee --verify-ledger, or move it aside to start a new ledger.\n`);
/* Self-check: pin burgee's own settings, plan envelope, and program files before the agent starts. */
let self: SelfCheck | undefined;
if (config.selfCheck) {
  try {
    const envelope = planEnvelopePath(configPath);
    self = pinSelf([
      ...(configPath ? [{ path: configPath, role: "config" as const }] : []),
      ...(envelope ? [{ path: envelope, role: "config" as const }] : []),
      ...intentTokenPaths(configPath).filter((path) => existsSync(path)).map((path) => ({ path, role: "config" as const })),
      ...pennantPaths(configPath).filter((path) => existsSync(path)).map((path) => ({ path, role: "config" as const })),
      ...ownProgramFiles().map((path) => ({ path, role: "program" as const })),
    ]);
  } catch (e) { process.stderr.write(`burgee: could not pin its own files for the self-check: ${(e as Error).message}\n`); process.exit(2); }
  if (ledger?.event) ledger.event({ type: "self_pinned", self: self.digest, config: self.counts.config, program: self.counts.program });
}
if (ledger?.event && (pennantsApplied.length > 0 || refusedPennantCount() > 0)) ledger.event({ type: "pennants", active: pennantsApplied, refused: refusedPennantCount() });
/* A signed intent token: verified once, here, offline. A bad token is not an error: the gate runs on burgee.json's own
   plan (or none) and records why (fail closed). A bad key file is an error: it is burgee's own settings. */
let intent: IntentResult | undefined;
const intentCfg = intentSettingsOf(config);
const replayStore = replayStorePathOf(config, ledgerPaths);
/* Budget v2 (budget.stateFile): open the budget state file before the agent starts. A file burgee cannot use stops it
   here (fail closed, exit 2), never a silent fresh budget. */
const budgetStatePath = budgetStatePathOf(config);
let budgetState: import("./budget-state.js").BudgetStore | undefined;
if (budgetStatePath) {
  const { budgetStore } = await import("./budget-state.js");
  try { budgetState = budgetStore(budgetStatePath); budgetState.open(); }
  catch (e) {
    const p = (e as { problem?: string }).problem;
    process.stderr.write(`burgee: refusing to start: the budget state file could not be used (${p ? `${p}: ` : ""}${(e as Error).message}): ${budgetStatePath}\n`);
    process.exit(2);
  }
}
if (intentCfg) {
  let keys;
  try { keys = loadIntentKeys(intentCfg.keys); } catch (e) { process.stderr.write(`burgee: could not read the intent token keys: ${(e as Error).message.replace(/^burgee: /, "")}\n`); process.exit(2); }
  const { readFileSync } = await import("node:fs");
  let raw: string | undefined;
  try { raw = readFileSync(intentCfg.file, "utf8"); } catch { raw = undefined; }
  const bindingJkt = ledgerPaths ? await jktOf(loadOrCreateKey(ledgerPaths.keyFile).publicKey) : undefined;
  /* An offline status list, when burgee.json names one: read once here (a missing file refuses the token). */
  let statusList: { statusList: string | undefined } | Record<string, never> = {};
  if (intentCfg.statusListFile) { try { statusList = { statusList: readFileSync(intentCfg.statusListFile, "utf8") }; } catch { statusList = { statusList: undefined }; } }
  intent = await verifyIntentToken(raw, { ...intentCfg, keys, now: Date.now(), outside: config.plan?.outside, ...(bindingJkt ? { bindingJkt } : {}), ...statusList });
  /* One token, one run: a verified token is claimed in the local record of used token ids (hashes only). A token seen
     before is refused as replayed; a store burgee cannot use refuses it too (fail closed to burgee.json's plan). */
  intent = claimIntentToken(intent, { file: replayStore, now: Date.now(), clockToleranceSeconds: intentCfg.clockToleranceSeconds,
    onStoreError: (m) => { if (!quiet) process.stderr.write(`burgee: the intent token replay store could not be used: ${m}\n`); } });
  if (!quiet) process.stderr.write(intent.status === "verified"
    ? `burgee: intent token verified (${intent.tokenHash.slice(0, 16)}); it narrows the first session's plan\n`
    : `burgee: intent token refused (${intent.reason}); running on burgee.json's own plan${config.plan?.actions ? "" : " (none)"}\n`);
}
const protectedPaths = [configPath, values["trace-file"], planEnvelopePath(configPath), ...intentTokenPaths(configPath), ...pennantPaths(configPath), intentCfg?.statusListFile, ...(replayStore ? [replayStore, replayLockOf(replayStore)] : []), ...(budgetStatePath ? [budgetStatePath, budgetStatePath + ".lock"] : []), config.wag?.assertionFile, ledgerPaths?.path, ...(ledgerPaths ? [...[ledgerPaths.path, hookLedgerNextTo(ledgerPaths.path)].flatMap((p) => closedLedgerFiles(p).map((c) => c.file)), hookLedgerNextTo(ledgerPaths.path), hookLedgerNextTo(ledgerPaths.path) + ".lock", ledgerPaths.keyFile, ledgerPaths.keyFile + ".pub", ledgerPaths.keyFile + ".mldsa", ledgerPaths.keyFile + ".mldsa.pub"] : [])].filter((p): p is string => typeof p === "string").map((p) => resolve(p));
const provider = traceMod && values["trace-file"] ? traceMod.traceToFile(values["trace-file"]) : undefined;
const remote = remoteMod
  ? remoteMod.remoteScorer(config.scoring.url, config.scoring.timeoutMs, undefined, config.scoring.pin === undefined ? remoteMod.PINNED_SCORE_ACTION : config.scoring.pin,
      () => process.stderr.write("burgee: the scorer server's score_action definition changed since it was pinned; remote scoring is off, local scoring continues\n"))
  : undefined;
const noColorFlag = Boolean(values["no-color"]);
const color = colorOn({ tty: Boolean(process.stderr.isTTY), env: process.env, noColorFlag });
const theme = terminalTheme(process.env);
const status = statusLineFor({ write: (s) => process.stderr.write(s), tty: Boolean(process.stderr.isTTY), env: process.env, quiet, preset: config.preset, noColorFlag });
/* Optional WAG: a short-lived access token replaces BURGEE_AGENT_TOKEN for the approval and event URLs. */
const wag = config.wag
  ? wagClient({ tokenEndpoint: config.wag.tokenEndpoint, resource: wagResourceOf(config)!, assertionEnv: config.wag.assertionEnv,
      ...(config.wag.assertionFile ? { assertionFile: config.wag.assertionFile } : {}), ...(config.wag.scope ? { scope: config.wag.scope } : {}), timeoutMs: config.wag.timeoutMs })
  : undefined;
if (wag && !wag.agent() && !quiet)
  process.stderr.write("burgee: note: wag is set but no usable Workload Authorization Grant was found; remote approvals will be refused until one is.\n");
const token = wag ? () => wag.accessToken() : undefined;
/* The approval id goes above the status line, so a redrawn line never swallows it. */
const approvalHandler = config.approvals
  ? remoteApprovalHandler(config.approvals.url, config.approvals.timeoutMs, fetch, {
      withReviewer: true,
      ...(token ? { token } : {}),
      ...(status ? { onPending: (id: string) => status.note(`burgee: tier 2 approval waiting for a reviewer (id ${id})`) } : {}),
    })
  : undefined;
const pendingSinks: Array<Promise<void>> = [];
const eventSink = config.events
  ? (evt: Parameters<ReturnType<typeof httpEventSink>>[0]) => {
      const sinkOptions = { format: config.events!.format, productVersion: VERSION, ...(config.events!.include ? { include: config.events!.include } : {}) };
      const p = Promise.resolve(httpEventSink(config.events!.url, config.events!.timeoutMs, fetch, token ?? process.env.BURGEE_AGENT_TOKEN, sinkOptions)(evt));
      pendingSinks.push(p);
      return p;
    }
  : undefined;
if (ledgerUnset) void eventSink?.({ type: "notice", sessionId: "startup", code: "ledger_off", action: "warn", timestamp: new Date().toISOString() })?.catch(() => { /* telemetry never stops the gate */ });

const child = spawn(agentCmd[0]!, agentCmd.slice(1), { stdio: ["pipe", "pipe", "inherit"], env: agentEnv(process.env, config.wag ? [config.wag.assertionEnv] : []) });
child.on("error", (e) => { process.stderr.write(`burgee: could not start agent: ${e.message}\n`); process.exit(127); });

const client = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>);
const agent = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>);

status?.start();

/* Fail closed at the top as well: if the gate itself stops on an exception, print the error's class name only (its
   message and stack can carry the command text), stop the agent, and exit 1. Per-step errors never get here. */
let mismatches = 0;
const gateDone = runGate(client, agent, {
  config,
  personAvailable: !values["no-person"],
  remote,
  approvalHandler,
  ...(config.approvals?.display === true ? { approvalDisplay: true } : {}),
  eventSink,
  cwd: process.cwd(),
  protectedPaths,
  ...(wag ? { agent: () => wag.agent() } : {}),
  ...(self ? { selfCheck: () => self.check(), onSelfChanged: (c: Parameters<typeof formatSelfChange>[0]) => (status ? status.note(formatSelfChange(c)) : process.stderr.write(formatSelfChange(c) + "\n")) } : {}),
  ...(ledger ? { receiptIdentity: await (async () => { const os = await import("node:os"); let user = "unknown"; try { user = os.userInfo().username; } catch { /* no user name: a fixed label */ } const r = receiptIdentity({ principal: (config.ledger && config.ledger.principal) || user, uid: process.getuid?.() ?? "na", host: os.hostname(), role: null }); return { principal: r.principal, service: r.service }; })() } : {}),
  ...(ledger ? { ledger, onLedgerError: (e: Error) => process.stderr.write(`burgee: the decision ledger stopped: ${e.message}\n`) } : {}),
  onNotice: status ? (n) => {
    if (n.code === "credential_exposed") { if (config.exposure.report && n.credential) status.note(formatExposedNote(n.credential)); return; }
    if (n.code === "outcome_mismatch") { status.note(formatMismatchNote(n)); return; }
    if (n.code === "mcp_changed") { status.note(formatMcpNote(n)); return; }
    if (n.code === "budget_state") { status.note(formatBudgetStateNote(n)); return; }
    status.note(n.code === "cost_pressure"
      ? `burgee: cost pressure: ${n.pressure === "cap_80" ? "80% of the budget is spent" : "this step cost well above the recent steps"} (${n.spent} of ${n.cap} points)`
      : `burgee: ${n.code}${n.tool ? ` ${n.tool}` : ""}${n.tier ? ` tier ${n.tier}` : ""}${n.action ? ` (${n.action})` : ""}`);
  } : undefined,
  /* 1.1 outcome check: one line per turn with an unresolved failed step; mismatches decide the exit code under "fail". */
  onTurn: (t) => {
    if (t.mismatch) mismatches++;
    const line = formatTurnNote(t);
    if (line && status) status.note(line);
  },
  onExposure: status && config.exposure.report ? (r) => { for (const l of formatRotateList(r)) status.note(l); } : undefined,
  onDecision: status ? (e) => {
    status.note(formatDecision(e, color, { theme }));
    status.decision(e.decision);
  } : undefined,
  onAnswer: status ? (a) => status.answer(a.answer) : undefined,
  onDrift: status ? (d) => status.note(`burgee: ${formatDrift(d)}`) : undefined,
  ...(intent ? { intent } : {}),
  ...(budgetState ? { budgetStore: budgetState } : {}),
  onInternalError: (e) => {
    const line = `burgee: internal error (${e.errorClass}) while scoring a step; ${e.where === "permission" ? "refused it" : "the session is now treated as tainted"} (fail closed)`;
    if (status) status.note(line); else process.stderr.write(line + "\n");
  },
});
let end: import("./proxy.js").GateEnd;
try { end = await gateDone; }
catch (e) {
  status?.end();
  process.stderr.write(`burgee: the gate stopped on an internal error (${errorClassOf(e)}); stopping the agent (fail closed)\n`);
  if (child.exitCode === null) child.kill();
  process.exit(1);
}
status?.end();
if (ledger && !quiet) { const h = ledger.head(); process.stderr.write(`burgee: ledger ${ledgerPaths!.path}: ${h.seq + 1} records, head ${h.hash}\n`); }
await Promise.allSettled(pendingSinks);
await remote?.close();
await provider?.shutdown();
/* The agent stopped first (it exited, was killed, or closed its output). Its exit code is not lost: a crash, a kill, or
   an exit while the editor still waited on it ends burgee non-zero, so a CI run (--no-person) never reads as clean.
   The gate has already answered the editor's open prompts with an error and cancelled its open questions. */
if (end.closedBy === "agent") {
  const exited = child.exitCode !== null || child.signalCode !== null
    ? true
    : await new Promise<boolean>((done) => { const t = setTimeout(() => done(false), 2000); child.once("exit", () => { clearTimeout(t); done(true); }); });
  const { constants } = await import("node:os");
  const sig = child.signalCode;
  const code = child.exitCode;
  const open = end.openPrompts + end.openPermissions;
  const openText = open > 0 ? ` with ${end.openPrompts} prompt${end.openPrompts === 1 ? "" : "s"} and ${end.openPermissions} permission question${end.openPermissions === 1 ? "" : "s"} still open (answered with an error and cancelled)` : "";
  let exitWith = 0, why = "";
  if (!exited) { child.kill(); exitWith = 1; why = "closed its output but did not exit; stopped it"; }
  else if (sig) { exitWith = 128 + (constants.signals[sig] ?? 0); why = `was stopped by ${sig}`; }
  else if (code !== null && code !== 0) { exitWith = code; why = `exited with code ${code}`; }
  else if (open > 0) { exitWith = 1; why = "exited (code 0)"; }
  if (exitWith !== 0) {
    process.stderr.write(`burgee: the agent ${why}${openText}; exit ${exitWith}\n`);
    process.exit(exitWith);
  }
}
if (child.exitCode === null) child.kill();
/* outcomes.onMismatch "fail" (1.1, for CI with --no-person): exit 1 when any turn claimed success over an unresolved failure. */
if (mismatches > 0 && config.outcomes.onMismatch === "fail") {
  if (!quiet) process.stderr.write(`burgee: ${mismatches} turn${mismatches === 1 ? "" : "s"} read as done while a failed step stayed unresolved; exit 1 (outcomes.onMismatch "fail")\n`);
  process.exit(1);
}
process.exit(0);
