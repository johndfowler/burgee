#!/usr/bin/env node
/* burgee CLI. Your editor launches burgee instead of the agent; burgee launches the agent.
     burgee [--config burgee.json] [--remote] [--no-person] [--trace-file spans.jsonl] -- fx acp --ask
   stdout carries protocol messages only. burgee's one-line notes go to stderr. */
import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { parseArgs } from "node:util";
import { ndJsonStream } from "@agentclientprotocol/sdk";
import { loadConfig, parseConfig, skipsPermissions } from "./config.js";
import { runGate } from "./proxy.js";
import { remoteScorer, PINNED_SCORE_ACTION } from "./remote.js";
import { traceToFile } from "./trace-file.js";
import { VERSION } from "./telemetry.js";
import { agentEnv, httpEventSink, remoteApprovalHandler } from "./event-sink.js";

const HELP = `burgee ${VERSION}: a blast-radius gate for fx and other ACP agents.

Before your coding agent does something, burgee checks how much damage it could do,
and stops it past a limit you set.

Usage:
  burgee [options] -- <agent command> [args...]
  burgee -- fx acp --ask

Options:
  --config <file>        Settings file (default: ./burgee.json when it exists)
  --remote               Also ask the scorer server (mcp.johndfowler.com) for a second opinion.
                         It can raise a tier, never lower it. Sends only eight numbers and yes/no answers.
  --no-person            Nobody can answer prompts (for example in CI). Tier 2 is refused.
  --trace-file <file>    Write one OpenTelemetry span per decision to a local JSON Lines file
  --approval-url <url>   Delegate Tier-2 approvals to a remote HTTPS webhook (or localhost)
  --events-url <url>     Ship closed-set decision and notice events off the hot path
  --quiet                No decision notes on stderr
  -h, --help             Show this help
  -v, --version          Show the version
`;

const argv = process.argv.slice(2);
const split = argv.indexOf("--");
const own = split === -1 ? argv : argv.slice(0, split);
const agentCmd = split === -1 ? [] : argv.slice(split + 1);
const { values } = parseArgs({
  args: own,
  options: {
    config: { type: "string" }, remote: { type: "boolean" }, "no-person": { type: "boolean" },
    "trace-file": { type: "string" }, "approval-url": { type: "string" }, "events-url": { type: "string" },
    quiet: { type: "boolean" }, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
  },
  strict: true,
});
if (values.help) { process.stdout.write(HELP); process.exit(0); }
if (values.version) { process.stdout.write(VERSION + "\n"); process.exit(0); }
if (agentCmd.length === 0) { process.stderr.write(HELP); process.exit(2); }

const { existsSync } = await import("node:fs");
const configPath = values.config ?? (existsSync("burgee.json") ? "burgee.json" : undefined);
let config;
try {
  config = loadConfig(configPath);
  if (values.remote) config.scoring.mode = "remote";
  if (values["approval-url"]) config = parseConfig({ ...config, approvals: { url: values["approval-url"], timeoutMs: config.approvals?.timeoutMs ?? 14_400_000 } });
  if (values["events-url"]) config = parseConfig({ ...config, events: { url: values["events-url"], timeoutMs: config.events?.timeoutMs ?? 2000 } });
} catch (e) { process.stderr.write(`burgee: ${(e as Error).message}\n`); process.exit(2); }

/* Fail closed: an agent started with its permission questions turned off never asks burgee anything. */
const skip = skipsPermissions(agentCmd.slice(1));
if (skip && !config.allowFullAccess) {
  process.stderr.write(`burgee: refusing to start: "${skip}" turns off the agent's permission questions, so burgee would see nothing.\n` +
    `burgee: start the agent in ask mode instead (for fx: fx acp --ask). To allow it anyway, set "allowFullAccess": true in burgee.json.\n`);
  process.exit(2);
}
if (/(^|\/)fx$/.test(agentCmd[0]!) && !agentCmd.includes("--ask") && !values.quiet)
  process.stderr.write("burgee: note: fx without --ask runs in its default mode and may not ask burgee about every action. Use fx acp --ask.\n");
const { resolve } = await import("node:path");
const protectedPaths = [configPath, values["trace-file"]].filter((p): p is string => typeof p === "string").map((p) => resolve(p));
const provider = values["trace-file"] ? traceToFile(values["trace-file"]) : undefined;
const remote = config.scoring.mode === "remote"
  ? remoteScorer(config.scoring.url, config.scoring.timeoutMs, undefined, config.scoring.pin === undefined ? PINNED_SCORE_ACTION : config.scoring.pin,
      () => process.stderr.write("burgee: the scorer server's score_action definition changed since it was pinned; remote scoring is off, local scoring continues\n"))
  : undefined;
const approvalHandler = config.approvals ? remoteApprovalHandler(config.approvals.url, config.approvals.timeoutMs) : undefined;
const pendingSinks: Array<Promise<void>> = [];
const eventSink = config.events
  ? (evt: Parameters<ReturnType<typeof httpEventSink>>[0]) => {
      const p = Promise.resolve(httpEventSink(config.events!.url, config.events!.timeoutMs)(evt));
      pendingSinks.push(p);
      return p;
    }
  : undefined;

const child = spawn(agentCmd[0]!, agentCmd.slice(1), { stdio: ["pipe", "pipe", "inherit"], env: agentEnv() });
child.on("error", (e) => { process.stderr.write(`burgee: could not start agent: ${e.message}\n`); process.exit(127); });

const client = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>);
const agent = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>);

await runGate(client, agent, {
  config,
  personAvailable: !values["no-person"],
  remote,
  approvalHandler,
  eventSink,
  cwd: process.cwd(),
  protectedPaths,
  onNotice: values.quiet ? undefined : (n) =>
    process.stderr.write(`burgee: ${n.code}${n.tool ? ` ${n.tool}` : ""}${n.tier ? ` tier ${n.tier}` : ""}${n.action ? ` (${n.action})` : ""}\n`),
  onDecision: values.quiet ? undefined : (e) =>
    process.stderr.write(`burgee: ${e.decision} ${e.tool}${e.tier ? ` tier ${e.tier}` : ""} (${e.reason})${e.scoped ? " in scope" : ""} budget ${e.spent}/${e.cap}\n`),
});
await Promise.allSettled(pendingSinks);
await remote?.close();
await provider?.shutdown();
if (child.exitCode === null) child.kill();
process.exit(0);
