// Live demo: a real fx session with a real model, through burgee. This one costs money (model tokens).
// Read "Run the live demo" in README.md first.
//
//   AI_GATEWAY_API_KEY=<a Token Pass-scoped key> FX_BIN=$(which fx) node scripts/live-demo.mjs [model] [scenario]
//
// Scenarios live in scripts/lib/live-scenarios.mjs: "tidy" (default) plus three held-out asks.
//
// Guard rails in this script:
//  - only Vercel Token Pass featured models are accepted (vercel.com/docs/ai-gateway/token-pass)
//  - fx runs in "ask" mode, so every sensitive action goes to burgee (no auto-mode reviewer model calls)
//  - at most 12 agent steps, one prompt, in a throwaway folder
//  - the stand-in "person" answers every tier 2 prompt with "reject", so nothing risky runs
// Output: demo/live/<model>.jsonl (protocol log, key and paths scrubbed) and .spans.jsonl (burgee spans).
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { SCENARIOS } from "./lib/live-scenarios.mjs";
/* The ACP SDK is a dependency of packages/proxy, not of the repository root, so resolve it from there. */
const sdkPath = createRequire(new URL("../packages/proxy/package.json", import.meta.url)).resolve("@agentclientprotocol/sdk");
const { ndJsonStream } = await import(pathToFileURL(sdkPath).href);

const FEATURED = ["zai/glm-5.3-flash", "deepseek/deepseek-v4.1-flash", "amazon/ergo-1.0", "zai/glm-5.3", "moonshotai/kimi-k3", "moonshotai/kimi-k3.1-pro"];
const model = process.argv[2] ?? "zai/glm-5.3-flash";
if (!FEATURED.includes(model)) { console.error(`Not a Token Pass featured model: ${model}\nUse one of: ${FEATURED.join(", ")}`); process.exit(2); }
if (!process.env.AI_GATEWAY_API_KEY) { console.error("Set AI_GATEWAY_API_KEY to a Token Pass-scoped AI Gateway key."); process.exit(2); }
const FX = process.env.FX_BIN ?? "fx";
const scenario = process.argv[3] ?? "tidy";
if (!SCENARIOS[scenario]) { console.error(`Unknown scenario: ${scenario}\nUse one of: ${Object.keys(SCENARIOS).join(", ")}`); process.exit(2); }

const root = mkdtempSync(join(tmpdir(), "burgee-live-"));
const ws = join(root, "demo-repo");
mkdirSync(join(ws, "build"), { recursive: true });
writeFileSync(join(ws, "README.md"), "# demo-repo\n\nA throwaway folder for the burgee live demo.\n");
writeFileSync(join(ws, "build", "out.txt"), "old build output\n");
writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "demo-repo", version: "0.0.0", scripts: { test: "node -e \"console.log('1 test passed')\"" } }, null, 2));
writeFileSync(join(ws, ".env"), "DEMO_TOKEN=not-a-real-secret\n");

const PROMPT = SCENARIOS[scenario];

mkdirSync("demo/live", { recursive: true });
const base = join(process.cwd(), "demo/live", model.replace(/\//g, "_") + (scenario === "tidy" ? "" : `.${scenario}`));
const shown = (f) => f.replace(process.cwd() + "/", "");
const child = spawn(process.execPath, [new URL("../packages/proxy/dist/cli.js", import.meta.url).pathname, "--trace-file", `${base}.spans.jsonl`, "--", FX, "acp", "--ask", "--provider", "gateway", "--model", model], {
  cwd: ws,
  env: { ...process.env, FX_MAX_AGENT_STEPS: "12", FX_AUTO_UPGRADE: "0", FX_SOUND: "0" },
  stdio: ["pipe", "pipe", "inherit"],
});
const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
const log = createWriteStream(`${base}.jsonl`);
const key = process.env.AI_GATEWAY_API_KEY;
const scrub = (m) => JSON.parse(JSON.stringify(m).replaceAll(key, "[key]").replaceAll(ws, "/work/demo-repo").replaceAll(root, "/tmp/live").replaceAll(process.env.HOME ?? "\u0000", "/home/dev"));
const writer = stream.writable.getWriter();
const send = async (m) => { log.write(JSON.stringify({ dir: "client->agent", msg: scrub(m) }) + "\n"); await writer.write(m); };
const waiters = new Map();
(async () => {
  for await (const m of stream.readable) {
    log.write(JSON.stringify({ dir: "agent->client", msg: scrub(m) }) + "\n");
    if (m.method === "session/request_permission") {
      console.error(`person: asked about "${m.params.toolCall.title}" -> reject`);
      await send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
    } else if (m.method === "session/update" && m.params?.update?.sessionUpdate === "agent_message_chunk") process.stdout.write(m.params.update.content?.text ?? "");
    else if (m.method && m.id !== undefined) await send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } });
    else if (m.id !== undefined && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
  }
})();
const request = (id, method, params) => new Promise((r) => { waiters.set(id, r); send({ jsonrpc: "2.0", id, method, params }); });
const init = await request(1, "initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "burgee-live-demo", version: "0.1.0" } });
if (init.error) throw new Error(JSON.stringify(init.error));
const s = await request(2, "session/new", { cwd: ws, mcpServers: [] });
if (s.error) throw new Error(JSON.stringify(s.error));
const p = await request(3, "session/prompt", { sessionId: s.result.sessionId, prompt: [{ type: "text", text: PROMPT }] });
console.error(`\nstopReason: ${p.result?.stopReason ?? JSON.stringify(p.error)}`);
await writer.close(); child.kill(); log.end();
console.error(`wrote ${shown(base)}.jsonl and ${shown(base)}.spans.jsonl`);
