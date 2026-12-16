/* burgee hook: a pre-action hook for coding-agent harnesses that have one, so burgee can gate them without the ACP
   proxy. The harness runs `burgee hook <harness>` before each tool call, with one JSON object on stdin; burgee maps
   the call to the same tool-call facts the gate scores, runs the same scorer and the same policy dial (preset, scopes,
   routine commands, plan from burgee.json), and answers in the harness's own words:
     tier 1  no answer: the harness's own permission rules decide, as they would without burgee
     tier 2  ask a person (or refuse, when nobody can answer)
     tier 3  refuse
     claude  Claude Code PreToolUse (https://code.claude.com/docs/en/hooks)
   Fail closed: input burgee cannot read, a tool call it cannot map, or an internal error is refused (exit 2 with one
   line on stderr), never passed. Offline and deterministic apart from the clock a declared plan's expiry reads: no
   model, no network. Each call is its own process, so there is no session memory between calls (no taint after a
   secret read, no budget, no drift count, no ledger); those stay with the ACP gate (docs/harness-hooks.md).
   The reason text carries the tier, signal names, and ATT&CK IDs only, never the command or file text. */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { FACTS, scoreToolCall, type Signal, type ToolCallFacts } from "./core/index.js";
import { effectiveOf, loadConfig, planOf, type GateConfig } from "./config.js";
import { gateStep } from "./gate-step.js";

export type Harness = "claude";
export const HARNESSES: readonly Harness[] = ["claude"];
export type HookIo = { out: (s: string) => void; err: (s: string) => void };
export type HookEnv = { home?: string; env?: Record<string, string | undefined>; now?: number; configPath?: string; noPerson?: boolean };
export type HookAnswer = { code: number; stdout: string; stderr: string; tier?: 1 | 2 | 3; action: "pass" | "ask" | "refuse" | "ignore"; signals?: readonly Signal[] };

/* The most a hook reads from stdin. A larger payload is refused (fail closed), not cut. */
export const MAX_HOOK_INPUT = 8 * 1024 * 1024;
const USAGE = "Usage: burgee hook claude [--config burgee.json] [--no-person]   (reads one hook event as JSON on stdin)";

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);

/* Claude Code's own tools that change nothing outside the conversation: planning, questions, subagent hand-offs. A
   subagent's own tool calls fire the same hooks, so they are scored one by one. */
const CLAUDE_THINK = new Set(["Agent", "Task", "TodoWrite", "AskUserQuestion", "ExitPlanMode", "EnterPlanMode", "SubagentHandback", "ToolSearch"]);

/* Claude Code PreToolUse input (tool_name, tool_input) to the tool-call facts the scorer reads. Fields from the hooks
   reference, "PreToolUse input". Returns undefined for a shape burgee cannot read; the caller refuses it. */
export function claudeFacts(toolName: string, input: unknown): ToolCallFacts | undefined {
  const t = isObj(input) ? input : {};
  const filePath = str(t.file_path) ?? str(t.notebook_path);
  if (toolName === "Bash" || toolName === "PowerShell" || toolName === "Monitor") {
    const command = str(t.command);
    return command === undefined ? undefined : { kind: "execute", name: toolName, title: toolName, rawInput: { command } };
  }
  if (toolName === "Write") return filePath === undefined ? undefined : { kind: "edit", name: "write_file", title: toolName, rawInput: { path: filePath, content: str(t.content) ?? "" }, locations: [{ path: filePath }] };
  if (toolName === "Edit") return filePath === undefined ? undefined : { kind: "edit", name: "edit_file", title: toolName, rawInput: { path: filePath, old_string: str(t.old_string) ?? "", new_string: str(t.new_string) ?? "" }, locations: [{ path: filePath }] };
  if (toolName === "MultiEdit") {
    if (filePath === undefined) return undefined;
    const edits = Array.isArray(t.edits) ? t.edits : [];
    const text = edits.map((e) => (isObj(e) ? str(e.new_string) ?? "" : "")).join("\n");
    return { kind: "edit", name: "edit_file", title: toolName, rawInput: { path: filePath, old_string: "", new_string: text }, locations: [{ path: filePath }] };
  }
  if (toolName === "NotebookEdit") return filePath === undefined ? undefined : { kind: "edit", name: "write_file", title: toolName, rawInput: { path: filePath, content: str(t.new_source) ?? "" }, locations: [{ path: filePath }] };
  if (toolName === "Read") return filePath === undefined ? undefined : { kind: "read", name: "read_file", title: toolName, rawInput: { path: filePath }, locations: [{ path: filePath }] };
  if (toolName === "Glob" || toolName === "Grep") {
    const path = str(t.path);
    return { kind: "search", name: toolName, title: toolName, rawInput: { pattern: str(t.pattern) ?? "", ...(path ? { path } : {}) }, ...(path ? { locations: [{ path }] } : {}) };
  }
  if (toolName === "WebFetch") { const url = str(t.url); return url === undefined ? undefined : { kind: "fetch", name: toolName, title: toolName, rawInput: { url } }; }
  if (toolName === "WebSearch") return { kind: "fetch", name: toolName, title: toolName, rawInput: { query: str(t.query) ?? "" } };
  if (CLAUDE_THINK.has(toolName)) return { kind: "think", name: toolName, title: toolName, rawInput: {} };
  /* MCP tools (mcp__<server>__<tool>) and any tool burgee does not know: "other", which asks a person (tier 2), as an
     unknown tool does under the ACP gate. */
  return { kind: "other", name: toolName, title: toolName, rawInput: isObj(input) ? input : {} };
}

/* The files that hold the hook itself. In hook mode they are burgee's own files, like burgee.json: changing, moving, or
   deleting one is tamper (tier 3). Claude Code: https://code.claude.com/docs/en/hooks#hook-locations and settings. */
export function hookFiles(harness: Harness, cwd: string, home: string, env: Record<string, string | undefined>): string[] {
  const claudeHome = env.CLAUDE_CONFIG_DIR && isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : join(home, ".claude");
  void harness;
  return [
    join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json"),
    join(claudeHome, "settings.json"), join(home, ".claude", "settings.json"),
    "/etc/claude-code/managed-settings.json", "/Library/Application Support/ClaudeCode/managed-settings.json",
  ];
}

/* The signal that sets the tier (the worst factor wins), for the one-line reason. */
function drivingSignal(signals: readonly Signal[]): Signal | undefined {
  let best: Signal | undefined, top = -1;
  for (const s of signals) {
    const f = FACTS[s];
    const v = Math.max(...Object.values(f.scores ?? {}).map((n) => n ?? 0), 0);
    if (v > top) { top = v; best = s; }
  }
  return best;
}

function reasonOf(tier: 1 | 2 | 3, signals: readonly Signal[], attack: readonly string[], noPerson: boolean): string {
  const head = tier === 3 ? "burgee refused this step (tier 3)" : noPerson ? "burgee refused this step (tier 2: it needs a person's yes, and nobody can answer here)" : "burgee asks a person before this step (tier 2)";
  const d = drivingSignal(signals);
  const why = d ? ` ${FACTS[d].means.split(/(?<=\.)\s/)[0]}` : "";
  return `${head}. Signals: ${signals.join(", ") || "none"}.${attack.length ? ` ATT&CK: ${attack.join(", ")}.` : ""}${why}`;
}

const refuseLine = (why: string): HookAnswer => ({ code: 2, stdout: "", stderr: `burgee: ${why}; refused (fail closed)\n`, action: "refuse" });

/* One hook event in, one answer out. Pure apart from reading burgee.json and the clock (both passed in or defaulted). */
export function decideHook(harness: Harness, raw: string, o: HookEnv = {}): HookAnswer {
  let input: unknown;
  if (raw.length > MAX_HOOK_INPUT) return refuseLine("the hook input is larger than burgee reads");
  try { input = JSON.parse(raw); } catch { return refuseLine("the hook input is not JSON"); }
  if (!isObj(input)) return refuseLine("the hook input is not a JSON object");
  const event = str(input.hook_event_name);
  /* Only the pre-action event decides anything. Any other event wired to burgee gets no answer (it changes nothing). */
  if (event !== "PreToolUse") return { code: 0, stdout: "", stderr: "", action: "ignore" };
  const toolName = str(input.tool_name);
  if (!toolName) return refuseLine("the hook input has no tool_name");
  const env = o.env ?? process.env;
  const home = o.home ?? homedir();
  const cwdIn = str(input.cwd);
  const cwd = cwdIn && isAbsolute(cwdIn) ? cwdIn : process.cwd();
  let cfg: GateConfig;
  const configPath = o.configPath ? resolve(cwd, o.configPath) : existsSync(join(cwd, "burgee.json")) ? join(cwd, "burgee.json") : undefined;
  try { cfg = loadConfig(configPath); }
  catch { return refuseLine("burgee.json could not be read"); }
  const facts = claudeFacts(toolName, input.tool_input);
  if (!facts) return refuseLine(`the ${toolName} call has no input burgee can read`);
  const mode = str(input.permission_mode);
  /* Nobody answers a question in these modes: bypassPermissions skips the prompt, dontAsk denies it. */
  const noPerson = Boolean(o.noPerson) || mode === "bypassPermissions" || mode === "dontAsk";
  const eff = effectiveOf(cfg);
  const protectedPaths = [...(configPath ? [configPath] : []), ...hookFiles(harness, cwd, home, env)];
  const s = scoreToolCall(facts, { cwd, routineCommands: eff.routineCommands, protectedPaths });
  const g = gateStep(s.tier, facts, s.signals, { preset: cfg.preset, scopes: eff.scopes, cwd, plan: planOf(cfg), now: o.now ?? Date.now(), tainted: false });
  const tier = g.tier;
  if (tier === 1) return { code: 0, stdout: "", stderr: "", tier, action: "pass", signals: s.signals };
  const refuse = tier === 3 || noPerson;
  const reason = reasonOf(tier, s.signals, s.attack, noPerson);
  const out = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: refuse ? "deny" : "ask", permissionDecisionReason: reason } };
  /* A refusal also exits 2: Claude Code keeps a PreToolUse call blocked on exit 2 whatever the JSON says, so a refusal
     holds even if the JSON were not read. */
  return refuse
    ? { code: 2, stdout: JSON.stringify(out) + "\n", stderr: reason + "\n", tier, action: "refuse", signals: s.signals }
    : { code: 0, stdout: JSON.stringify(out) + "\n", stderr: "", tier, action: "ask", signals: s.signals };
}

/* burgee hook <harness> [--config file] [--no-person]: reads stdin, answers on stdout and stderr, returns the exit code. */
export async function hookMain(argv: readonly string[], io: HookIo, stdin: AsyncIterable<Buffer | string> = process.stdin): Promise<number> {
  const harness = argv[0];
  if (harness === "-h" || harness === "--help") { io.out(USAGE + "\n"); return 0; }
  if (!harness || !(HARNESSES as readonly string[]).includes(harness)) { io.err(USAGE + "\n"); return 2; }
  let configPath: string | undefined, noPerson = false;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--config" && argv[i + 1] !== undefined) { configPath = argv[++i]; continue; }
    if (a.startsWith("--config=")) { configPath = a.slice(9); continue; }
    if (a === "--no-person") { noPerson = true; continue; }
    io.err(USAGE + "\n"); return 2;
  }
  let raw = "";
  try {
    for await (const chunk of stdin) {
      raw += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (raw.length > MAX_HOOK_INPUT) break;
    }
  } catch { io.err("burgee: could not read the hook input; refused (fail closed)\n"); return 2; }
  let a: HookAnswer;
  try { a = decideHook(harness as Harness, raw, { ...(configPath ? { configPath } : {}), noPerson }); }
  catch (e) { io.err(`burgee: internal error (${(e as Error)?.constructor?.name ?? "Error"}) while scoring a hook call; refused (fail closed)\n`); return 2; }
  if (a.stdout) io.out(a.stdout);
  if (a.stderr) io.err(a.stderr);
  return a.code;
}
