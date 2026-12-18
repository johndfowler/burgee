/* burgee acs: run burgee as an OWASP Agent Control Standard (ACS) Guardian over HTTP on loopback (experimental; acs.ts).
     burgee acs --secret-file <file> --key-id <label> [--config burgee.json] [--host 127.0.0.1] [--port 8787]
                [--allow-remote-bind] [--no-ask] [--audit-file <file>] [--quiet]
   node:http only. One POST body is one JSON-RPC request. Bodies over ACS_MAX_BODY_BYTES get HTTP 413 before they are
   read in full; a body that does not arrive within the read deadline closes the connection. The secret file holds at
   least 32 bytes and must not be readable by group or others (as the ACS reference adapters require). */
import { appendFileSync, closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { effectiveOf, loadConfig, pennantPaths, policyOf, type GateConfig } from "./config.js";
import { ACS_MAX_BODY_BYTES, ACS_MIN_SECRET_BYTES, createGuardian, isLoopback, type AcsAudit, type AcsGuardian } from "./acs.js";
import { VERSION } from "./telemetry.js";

export const ACS_HELP = `burgee acs: run burgee as an ACS Guardian (OWASP Agent Control Standard, spec v0.1.0). Experimental.

Usage:
  burgee acs --secret-file <file> --key-id <label> [options]

An agent host with an ACS adapter (Claude Code, Codex, Cursor, ...) asks burgee before each step, over
JSON-RPC 2.0 on HTTP. burgee answers allow (tier 1), ask (tier 2), or deny (tier 3, a spent budget, a
tripwire). Requests are HMAC-SHA256 signed with a per-session key derived from the shared secret.
This is not an ACS conformance claim; see docs/acs.md.

Options:
  --secret-file <file>   The shared secret, at least ${ACS_MIN_SECRET_BYTES} bytes, mode 0600 or 0400
                         (or ACS_HMAC_SECRET_FILE). The same file the adapter reads.
  --key-id <label>       The label that names the secret (or ACS_HMAC_KEY_ID)
  --config <file>        Settings file (default: ./burgee.json when it exists): preset, scopes, budget, tripwire.
                         When it lists frameworks, the manifest is checked first and a failure refuses to start
  --host <address>       Address to listen on (default 127.0.0.1). Loopback only unless --allow-remote-bind
  --port <n>             Port (default 8787)
  --allow-remote-bind    Listen on a non-loopback address. HMAC authenticates but does not encrypt
  --no-ask               No host can answer an ask: tier 2 is refused (approver_unavailable)
  --audit-file <file>    Append one JSON line per audit event (labels and codes only), mode 0600
  --quiet                No decision lines on stderr
  -h, --help             Show this help
`;

export type AcsIo = { out: (s: string) => void; err: (s: string) => void };

/* The secret file: at least 32 bytes after trailing whitespace is trimmed, no group or other access (POSIX). Opened once
   (not through a symbolic link where the system can refuse one) and checked and read through that one descriptor, so
   the file checked is the file read. */
export function readSecretFile(path: string): Buffer {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`burgee acs: the secret file is not a regular file: ${path}`);
    if (process.platform !== "win32" && (st.mode & 0o077) !== 0) throw new Error(`burgee acs: the secret file ${path} is readable or writable by group or others (mode ${(st.mode & 0o777).toString(8)}). Fix: chmod 600 ${path}`);
    if (st.size > 65_536) throw new Error(`burgee acs: the secret file ${path} is larger than 64 KiB`);
    const raw = readFileSync(fd);
    let end = raw.length;
    while (end > 0 && [0x0a, 0x0d, 0x09, 0x20].includes(raw[end - 1]!)) end--;
    const secret = raw.subarray(0, end);
    if (secret.length < ACS_MIN_SECRET_BYTES) throw new Error(`burgee acs: the secret is ${secret.length} bytes; at least ${ACS_MIN_SECRET_BYTES} are required`);
    return Buffer.from(secret);
  } finally { closeSync(fd); }
}

/* Read one body, at most `max` bytes, within `deadlineMs`. */
function readBody(req: IncomingMessage, max: number, deadlineMs: number): Promise<{ body?: string; tooLarge?: boolean; timedOut?: boolean }> {
  return new Promise((done) => {
    const declared = req.headers["content-length"];
    if (declared !== undefined && (!/^\d{1,12}$/.test(declared) || Number(declared) > max)) { done({ tooLarge: true }); return; }
    const chunks: Buffer[] = [];
    let size = 0, settled = false;
    const finish = (r: { body?: string; tooLarge?: boolean; timedOut?: boolean }) => { if (!settled) { settled = true; clearTimeout(timer); done(r); } };
    const timer = setTimeout(() => finish({ timedOut: true }), deadlineMs);
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) { finish({ tooLarge: true }); req.pause(); return; }
      chunks.push(c);
    });
    req.on("end", () => finish({ body: Buffer.concat(chunks).toString("utf8") }));
    req.on("error", () => finish({ timedOut: true }));
  });
}

export function acsServer(guardian: AcsGuardian, opts: { maxBodyBytes?: number; bodyDeadlineMs?: number } = {}): Server {
  const max = opts.maxBodyBytes ?? ACS_MAX_BODY_BYTES;
  const send = (res: ServerResponse, status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text), "cache-control": "no-store" });
    res.end(text);
  };
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") { res.writeHead(405, { allow: "POST", "content-length": 0 }); res.end(); return; }
    const r = await readBody(req, max, opts.bodyDeadlineMs ?? 30_000);
    if (r.tooLarge) { res.setHeader("connection", "close"); send(res, 413, { jsonrpc: "2.0", id: null, error: { code: -32600, message: `Invalid Request: the body is over ${max} bytes` } }); return; }
    if (r.timedOut || r.body === undefined) { res.destroy(); return; }
    let answer;
    try { answer = guardian.handle(r.body); } catch { answer = { status: 500, body: { jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } } }; }
    send(res, answer.status, answer.body);
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 60_000;
  return server;
}

/* Build the Guardian from settings, flags, and the secret. Exported for tests. */
export function guardianFromConfig(config: GateConfig, o: { secrets: Map<string, Uint8Array>; noAsk?: boolean; protectedPaths?: string[]; now?: () => number; onAudit?: (e: AcsAudit) => void; cwd?: string }) {
  const eff = effectiveOf(config);
  return createGuardian({
    secrets: o.secrets, policy: policyOf(config), preset: config.preset, scopes: eff.scopes, routineCommands: eff.routineCommands,
    allowFullAccess: config.allowFullAccess, protectedPaths: o.protectedPaths, noAsk: o.noAsk, version: VERSION,
    ...(o.now ? { now: o.now } : {}), ...(o.onAudit ? { onAudit: o.onAudit } : {}), ...(o.cwd ? { cwd: o.cwd } : {}),
    ...(config.approvals?.timeoutMs ? { askTimeoutSeconds: Math.max(1, Math.round(config.approvals.timeoutMs / 1000)) } : {}),
  });
}

export async function acsMain(argv: string[], io: AcsIo, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        "secret-file": { type: "string" }, "key-id": { type: "string" }, config: { type: "string" }, host: { type: "string" },
        port: { type: "string" }, "allow-remote-bind": { type: "boolean" }, "no-ask": { type: "boolean" }, "audit-file": { type: "string" },
        quiet: { type: "boolean" }, help: { type: "boolean", short: "h" },
      },
      strict: true,
    }));
  } catch (e) { io.err(`burgee acs: ${(e as Error).message.replace(/^burgee: /, "")}\n`); return 2; }
  if (values.help) { io.out(ACS_HELP); return 0; }
  const host = values.host ?? "127.0.0.1";
  if (!isLoopback(host) && !values["allow-remote-bind"]) {
    io.err(`burgee acs: refusing to listen on ${host}: not a loopback address. HMAC authenticates requests but does not encrypt them. Pass --allow-remote-bind to do it anyway.\n`);
    return 2;
  }
  const port = Number(values.port ?? "8787");
  if (!Number.isInteger(port) || port < 0 || port > 65535) { io.err("burgee acs: --port must be a whole number from 0 to 65535\n"); return 2; }
  const secretFile = values["secret-file"] ?? env.ACS_HMAC_SECRET_FILE;
  const keyId = values["key-id"] ?? env.ACS_HMAC_KEY_ID;
  if (!secretFile || !keyId) { io.err("burgee acs: --secret-file and --key-id are required (or ACS_HMAC_SECRET_FILE and ACS_HMAC_KEY_ID)\n"); return 2; }
  let secret: Buffer, config: GateConfig;
  const { existsSync } = await import("node:fs");
  const configPath = values.config ?? (existsSync("burgee.json") ? "burgee.json" : undefined);
  try { secret = readSecretFile(secretFile); config = loadConfig(configPath); } catch (e) { io.err(`${(e as Error).message.startsWith("burgee") ? "" : "burgee acs: "}${(e as Error).message}\n`); return 2; }
  /* The framework manifest: the same check the ACP gate runs before it starts the agent. A failure refuses to start the
     Guardian (fail closed); adapters then get no answer and deny on their declared failure posture. */
  if (config.frameworks && Object.keys(config.frameworks).length > 0) {
    const { checkManifest, formatManifest } = await import("./framework-manifest.js");
    const r = await checkManifest(config);
    if (!r.ok) {
      io.err(formatManifest(r, configPath ?? "burgee.json"));
      io.err("burgee acs: refusing to start: the framework manifest in burgee.json failed (see above). Fix it, or run burgee drill --check to see it again.\n");
      return 2;
    }
    if (!values.quiet) io.err(`burgee acs: framework manifest checked: ${r.lines.length - 1} listed, tier 3 holds\n`);
  }
  const auditFile = values["audit-file"];
  const quiet = Boolean(values.quiet);
  const onAudit = (e: AcsAudit) => {
    if (auditFile) appendFileSync(auditFile, JSON.stringify({ t: new Date().toISOString(), ...e }) + "\n", { mode: 0o600 });
    if (!quiet && e.event === "decision") io.err(`burgee acs: ${String(e.decision).toUpperCase().padEnd(5)} ${String(e.method)}${typeof e.tier === "number" ? ` tier ${e.tier}` : ""}${Array.isArray(e.reason_codes) ? ` ${e.reason_codes.join(",")}` : ""}\n`);
    else if (!quiet && (e.event === "session_halted" || e.event === "substitution" || e.event === "refused")) io.err(`burgee acs: ${e.event} ${JSON.stringify(e)}\n`);
  };
  const protectedPaths = [configPath, ...pennantPaths(configPath), secretFile, auditFile].filter((p): p is string => typeof p === "string").map((p) => resolve(p));
  const guardian = guardianFromConfig(config, { secrets: new Map([[keyId, secret]]), noAsk: Boolean(values["no-ask"]), protectedPaths, onAudit });
  const server = acsServer(guardian);
  await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(port, host, () => done()); });
  const addr = server.address();
  const where = typeof addr === "object" && addr ? `${addr.address.includes(":") ? `[${addr.address}]` : addr.address}:${addr.port}` : String(addr);
  io.err(`burgee acs: Guardian listening on http://${where}/ (ACS spec v0.1.0, on_decision_failure deny, preset ${config.preset}). Not a conformance claim.\n`);
  if (!isLoopback(host)) io.err("burgee acs: WARNING: listening on a non-loopback address; anyone who can reach it can try requests, and traffic is not encrypted.\n");
  await new Promise<void>((done) => {
    const stop = () => server.close(() => done());
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}
