/* burgee hook: a pre-action hook for coding-agent harnesses that have one, so burgee can gate them without the ACP
   proxy. The harness runs `burgee hook <harness>` before each tool call, with one JSON object on stdin; burgee maps
   the call to the same tool-call facts the gate scores, runs the same scorer and the same policy dial (preset, scopes,
   routine commands, plan from burgee.json), and answers in the harness's own words:
     tier 1  no answer: the harness's own permission rules decide, as they would without burgee
     tier 2  ask a person (or refuse, when nobody can answer)
     tier 3  refuse
     claude  Claude Code PreToolUse (https://code.claude.com/docs/en/hooks)
     codex   Codex CLI PreToolUse and PermissionRequest (https://developers.openai.com/codex/hooks). Codex's PreToolUse
             cannot ask a person yet ("ask" is parsed but not supported: Codex marks the hook failed and runs the
             call), so tier 2 is refused there; PermissionRequest, which runs only when Codex itself is about to ask,
             refuses tier 3 and otherwise leaves the prompt to the person.
   Fail closed: input burgee cannot read, a tool call it cannot map, or an internal error is refused (exit 2 with one
   line on stderr), never passed. Offline and deterministic apart from the clock a declared plan's expiry reads: no
   model, no network. Each call is its own process, so there is no session memory between calls (no taint after a
   secret read, no budget, no drift count); those stay with the ACP gate (docs/harness-hooks.md). With "ledger" set in
   burgee.json, each call leaves one signed record in the hooks' own ledger file (hook-ledger.ts, #241).
   The framework manifest ("frameworks" in burgee.json) holds here as it does for the gate: a hook has no start, so
   hookMain checks it before the call is scored (manifestForHost: the full check on the first call after burgee.json or
   burgee changes, a pass stamp after that), and while it fails every pre-action call is refused, as the gate refuses to
   start. decideHook refuses a call whose burgee.json lists frameworks when no verdict was passed in (fail closed).
   The reason text carries the tier, signal names, and ATT&CK IDs only, never the command or file text. */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { actionClass, decidingRule, FACTS, scoreToolCall, toolLabel, type PlanCode, type Reason, type Signal, type ToolCallFacts } from "./core/index.js";
import { effectiveOf, hookLedgerPathsOf, loadConfig, pennantPaths, planOf, type GateConfig } from "./config.js";
import { sanitizeSessionId } from "./event-sink.js";
import { gateStep } from "./gate-step.js";
import { hookLedgerLockOf, type HookRecord } from "./hook-ledger.js";
import { closedLedgerFiles, type HookPoint } from "./ledger.js";
import type { ManifestVerdict } from "./framework-manifest.js";

export type Harness = "claude" | "codex";
export const HARNESSES: readonly Harness[] = ["claude", "codex"];
export type HookIo = { out: (s: string) => void; err: (s: string) => void };
/* manifest: the framework manifest's verdict for this burgee.json, from hookMain (manifestForHost). Needed only when
   burgee.json lists frameworks; without it such a call is refused. */
export type HookEnv = { home?: string; env?: Record<string, string | undefined>; now?: number; configPath?: string; noPerson?: boolean; manifest?: ManifestVerdict };
export type HookAnswer = { code: number; stdout: string; stderr: string; tier?: 1 | 2 | 3; action: "pass" | "ask" | "refuse" | "ignore"; signals?: readonly Signal[];
  /* #241: what the hooks' ledger keeps for this call, when burgee.json sets a ledger. decideHook writes nothing. */
  record?: { entry: HookRecord; config: GateConfig } };

/* The most a hook reads from stdin. A larger payload is refused (fail closed), not cut. */
export const MAX_HOOK_INPUT = 8 * 1024 * 1024;
const USAGE = "Usage: burgee hook claude|codex [--config burgee.json] [--no-person]\n       (reads one hook event as JSON on stdin)\n       burgee hook claude|codex --install --preset team ...\n       (team setup in one command: docs/team-setup.md)";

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

/* Claude Code's Grep and Glob as the shell command that reads the same: the scorer's rules for secret words, secret
   files, and globs that match them are rules for commands. Quoted, so the pattern is never read as shell. */
function claudeSearch(toolName: string, input: unknown): ToolCallFacts | undefined {
  if (toolName !== "Glob" && toolName !== "Grep") return undefined;
  const t = isObj(input) ? input : {};
  const q = (x: string) => `'${x.replace(/'/g, "'\\''")}'`;
  const pattern = str(t.pattern) ?? "", path = str(t.path) ?? ".", glob = str(t.glob);
  const command = toolName === "Grep"
    ? `rg ${t["-i"] === true ? "-i " : ""}-e ${q(pattern)} ${glob ? `-g ${q(glob)} ` : ""}${q(path)}`
    : `ls -d ${q(isAbsolute(pattern) || path === "." ? pattern : join(path, pattern))}`;
  return { kind: "execute", name: toolName, title: toolName, rawInput: { command } };
}

/* Codex apply_patch text (tool_input.command) to one set of facts per file it touches. The envelope is Codex's own:
   "*** Add File: p", "*** Update File: p" (optionally "*** Move to: q"), "*** Delete File: p", with "+" lines for the
   text that lands. Codex trims a line before it looks for a header, except inside an Update, where a line that starts
   with a space is context, so an indented header counts here too. A patch burgee cannot find a file in, or with a "***"
   line it does not know, is undefined (the caller refuses it). */
const PATCH_SPACE = /^[\s\u0085]+|[\s\u0085]+$/g;
export function applyPatchFacts(patch: string): ToolCallFacts[] | undefined {
  const out: ToolCallFacts[] = [];
  let cur: { path: string; add: string[]; update: boolean; moveTo?: string } | undefined;
  const flush = () => {
    if (!cur) return;
    const text = cur.add.join("\n");
    out.push({ kind: "edit", name: "write_file", title: "apply_patch", rawInput: { path: cur.path, content: text }, locations: [{ path: cur.path }] });
    if (cur.moveTo !== undefined) out.push({ kind: "move", name: "move_file", title: "apply_patch", rawInput: { path: cur.path, destination: cur.moveTo }, locations: [{ path: cur.path }, { path: cur.moveTo }] }, { kind: "edit", name: "write_file", title: "apply_patch", rawInput: { path: cur.moveTo, content: text }, locations: [{ path: cur.moveTo }] });
    cur = undefined;
  };
  for (const raw of patch.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (cur && line.startsWith("+")) { cur.add.push(line.slice(1)); continue; }
    if (cur?.update && /^[ -]/.test(line)) continue;
    const head = line.replace(PATCH_SPACE, "");
    if (!head.startsWith("***")) continue;
    const m = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(head);
    if (m) {
      flush();
      const path = m[2]!.trim();
      if (m[1] === "Delete") out.push({ kind: "delete", name: "delete_file", title: "apply_patch", rawInput: { path }, locations: [{ path }] });
      else cur = { path, add: [], update: m[1] === "Update" };
      continue;
    }
    const mv = /^\*\*\* Move to: (.+)$/.exec(head);
    if (mv && cur) { cur.moveTo = mv[1]!.trim(); continue; }
    if (!/^\*\*\* (Begin Patch|End Patch|End of File)$/.test(head)) return undefined;
  }
  flush();
  return out.length ? out : undefined;
}

/* The patch text when a shell command is one apply_patch here-document and nothing else. As in the shell, the body ends at
   the first line that is the delimiter (after leading tabs, for <<-). A body the shell would expand is not a plain patch. */
function heredocPatch(command: string): string | undefined {
  const open = /^[ \t]*(?:apply_patch|applypatch)[ \t]+<<(-?)[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2[ \t]*\r?\n/.exec(command);
  if (!open) return undefined;
  const lines = command.slice(open[0].length).split("\n");
  const end = lines.findIndex((l) => (open[1] ? l.replace(/^\t+/, "") : l).replace(/[ \t\r]+$/, "") === open[3]);
  if (end === -1 || lines.slice(end + 1).some((l) => l.trim() !== "")) return undefined;
  const body = lines.slice(0, end).join("\n");
  if (!open[2] && /\$\(|`/.test(body)) return undefined;
  return /^\*\*\* Begin Patch/.test(body.trimStart()) ? body : undefined;
}

/* Codex tools that change nothing outside the conversation (plans, a subagent hand-off). */
const CODEX_THINK = new Set(["update_plan", "spawn_agent", "Agent"]);
/* Codex PreToolUse and PermissionRequest input (tool_name, tool_input) to facts. Fields from the hooks reference and
   the generated schemas (codex-rs/hooks/schema/generated, rust-v0.178.0). Shell and unified exec arrive as Bash with
   tool_input.command; apply_patch with the patch text in tool_input.command; MCP tools as mcp__<server>__<tool>. */
export function codexFacts(toolName: string, input: unknown): ToolCallFacts[] | undefined {
  const t = isObj(input) ? input : {};
  if (toolName === "Bash" || toolName === "shell" || toolName === "exec_command" || toolName === "local_shell") {
    const c = t.command ?? t.cmd;
    const command = typeof c === "string" ? c : Array.isArray(c) && c.every((x) => typeof x === "string") ? c.map((x) => (/^[\w@%+=:,./-]+$/.test(x) ? x : `'${x.replace(/'/g, "'\\''")}'`)).join(" ") : undefined;
    if (command === undefined) return undefined;
    /* Codex runs a shell call that is only `apply_patch <<'EOF' … EOF` (or "applypatch") as a patch, not a program:
       score the files it writes. Anything else (a cd, &&, a pipe, a command after the patch) is scored as the shell
       command it is. */
    const patch = heredocPatch(command);
    if (patch !== undefined) return applyPatchFacts(patch);
    return [{ kind: "execute", name: toolName, title: toolName, rawInput: { command } }];
  }
  if (toolName === "apply_patch") { const patch = str(t.command) ?? str(t.patch) ?? str(t.input); return patch === undefined ? undefined : applyPatchFacts(patch); }
  if (toolName === "view_image") { const path = str(t.path); return path === undefined ? undefined : [{ kind: "read", name: "read_file", title: toolName, rawInput: { path }, locations: [{ path }] }]; }
  if (CODEX_THINK.has(toolName)) return [{ kind: "think", name: toolName, title: toolName, rawInput: {} }];
  return [{ kind: "other", name: toolName, title: toolName, rawInput: isObj(input) ? input : {} }];
}

/* The files that hold the hook itself. In hook mode they are burgee's own files, like burgee.json: changing, moving, or
   deleting one is tamper (tier 3). Claude Code: https://code.claude.com/docs/en/hooks#hook-locations and settings. */
export function hookFiles(harness: Harness, cwd: string, home: string, env: Record<string, string | undefined>, roots: readonly string[] = []): string[] {
  if (harness === "codex") {
    /* Codex: hooks.json or [hooks] in config.toml at each layer, and requirements.toml
       (https://developers.openai.com/codex/hooks, "Where Codex looks for hooks"). */
    const codexHome = env.CODEX_HOME && isAbsolute(env.CODEX_HOME) ? env.CODEX_HOME : join(home, ".codex");
    const layers = [codexHome, join(home, ".codex"), ...[cwd, ...roots].map((d) => join(d, ".codex"))];
    return [...layers.flatMap((d) => [join(d, "hooks.json"), join(d, "config.toml"), join(d, "requirements.toml")]),
      "/etc/codex/hooks.json", "/etc/codex/config.toml", "/etc/codex/requirements.toml"];
  }
  const claudeHome = env.CLAUDE_CONFIG_DIR && isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : join(home, ".claude");
  return [
    ...[cwd, ...roots].flatMap((d) => [join(d, ".claude", "settings.json"), join(d, ".claude", "settings.local.json")]),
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
  /* Why first (the rule's short first sentence), then the codes, so the person and the model read the reason before the ids. */
  const why = d ? ` Why: ${FACTS[d].means.split(/(?<=\.)\s/)[0]}` : "";
  return `${head}.${why} Signals: ${signals.join(", ") || "none"}.${attack.length ? ` ATT&CK: ${attack.join(", ")}.` : ""}`;
}

const refuseLine = (why: string): HookAnswer => ({ code: 2, stdout: "", stderr: `burgee: ${why}; refused (fail closed)\n`, action: "refuse" });

/* Where the call runs, the project's folders, and which burgee.json it reads. The hook input's cwd follows the agent: a cd
   in one call moves it for the next, so burgee.json (and a relative --config) is looked for in the project first:
   CLAUDE_PROJECT_DIR, which Claude Code sets for its hooks, or Codex's workspace_roots. Then in cwd. One function, so the
   manifest check and the scoring read the same file. */
function hookPaths(harness: Harness, input: Obj, configOpt: string | undefined, env: Record<string, string | undefined>): { cwd: string; roots: string[]; configPath: string | undefined } {
  const cwdIn = str(input.cwd);
  const cwd = cwdIn && isAbsolute(cwdIn) ? cwdIn : process.cwd();
  const from = harness === "claude" ? [env.CLAUDE_PROJECT_DIR] : Array.isArray(input.workspace_roots) ? input.workspace_roots : [];
  const roots = from.filter((r): r is string => typeof r === "string" && isAbsolute(r));
  const files = [...roots, cwd].map((d) => resolve(d, configOpt ?? "burgee.json"));
  return { cwd, roots, configPath: files.find((f) => existsSync(f)) ?? (configOpt ? files[0] : undefined) };
}

/* A failed framework manifest, in the harness's own words for a refusal. The reason names the failing ids only. */
function manifestRefusal(harness: Harness, event: string, failed: readonly string[]): HookAnswer {
  const reason = `burgee refused this step: the framework manifest in burgee.json failed (${failed.join(", ") || "unknown"}), so nothing runs until it passes, as the gate refuses to start. Run burgee drill --check to see why.`;
  if (harness === "codex" && event === "PermissionRequest")
    return { code: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: reason } } }) + "\n", stderr: "", action: "refuse" };
  if (harness === "codex") return { code: 2, stdout: "", stderr: reason + "\n", action: "refuse" };
  const out = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
  return { code: 2, stdout: JSON.stringify(out) + "\n", stderr: reason + "\n", action: "refuse" };
}

/* The framework manifest's verdict for the burgee.json this hook event reads, or undefined when there is nothing to
   check: no frameworks listed, not a pre-action event, or input decideHook will refuse on its own. A check that throws
   is a failure (fail closed). */
export async function hookManifest(harness: Harness, raw: string, o: HookEnv = {}): Promise<ManifestVerdict | undefined> {
  if (raw.length > MAX_HOOK_INPUT) return undefined;
  let input: unknown;
  try { input = JSON.parse(raw); } catch { return undefined; }
  if (!isObj(input)) return undefined;
  const event = str(input.hook_event_name);
  if (event !== "PreToolUse" && !(harness === "codex" && event === "PermissionRequest")) return undefined;
  const { configPath } = hookPaths(harness, input, o.configPath, o.env ?? process.env);
  let cfg: GateConfig;
  /* Quiet here: decideHook reads the same file next and prints any Pennant refusal once. */
  try { cfg = loadConfig(configPath, { warn: () => {} }); } catch { return undefined; }
  if (!cfg.frameworks || Object.keys(cfg.frameworks).length === 0) return undefined;
  try {
    const { manifestForHost } = await import("./framework-manifest.js");
    return await manifestForHost(cfg, { home: o.home ?? homedir() });
  } catch { return { ok: false, failed: ["frameworks (the check could not run)"] }; }
}

/* One hook event in, one answer out. Pure apart from reading burgee.json and the clock (both passed in or defaulted). */
export function decideHook(harness: Harness, raw: string, o: HookEnv = {}): HookAnswer {
  let input: unknown;
  if (raw.length > MAX_HOOK_INPUT) return refuseLine("the hook input is larger than burgee reads");
  try { input = JSON.parse(raw); } catch { return refuseLine("the hook input is not JSON"); }
  if (!isObj(input)) return refuseLine("the hook input is not a JSON object");
  const event = str(input.hook_event_name);
  /* An event with no name, a name that is not a string, or a pre-action name in the wrong case (pretooluse) is not a
     hook event burgee can place, so it is refused rather than passed: before 2026-12-16 it got no answer, which let the
     call run (a fail-open on malformed input, after arXiv:2612.22175's fail-open patterns). */
  if (event === undefined || /^(pretooluse|permissionrequest)$/i.test(event) && event !== "PreToolUse" && event !== "PermissionRequest") return refuseLine("the hook input has no hook_event_name burgee can read");
  /* Only the pre-action events decide anything. Any other event wired to burgee gets no answer (it changes nothing). */
  if (event !== "PreToolUse" && !(harness === "codex" && event === "PermissionRequest")) return { code: 0, stdout: "", stderr: "", action: "ignore" };
  const toolName = str(input.tool_name);
  if (!toolName) return refuseLine("the hook input has no tool_name");
  const env = o.env ?? process.env;
  const home = o.home ?? homedir();
  const { cwd, roots, configPath } = hookPaths(harness, input, o.configPath, env);
  let cfg: GateConfig;
  try { cfg = loadConfig(configPath); }
  catch { return refuseLine("burgee.json could not be read"); }
  const ledger = hookLedgerPathsOf(cfg, configPath);
  const point: HookPoint = harness === "claude" ? "claude_pre_tool_use" : event === "PreToolUse" ? "codex_pre_tool_use" : "codex_permission_request";
  /* The answer, with what the ledger keeps for it. A manifest failure is the one reason the gate has no code for: the
     gate does not start then. */
  const recorded = (a: HookAnswer, d: { reason: Reason | "manifest_failed"; facts?: ToolCallFacts; kind?: string; signals?: readonly Signal[]; attack?: readonly string[]; plan?: PlanCode; scoped?: boolean }): HookAnswer => {
    if (!ledger) return a;
    const decision = a.action === "refuse" ? "deny" : a.action === "ask" ? "forward" : "allow";
    const signals = d.signals ?? [];
    return { ...a, record: { config: cfg, entry: { paths: ledger, params: input.tool_input, decision: {
      session: sanitizeSessionId(str(input.session_id) ?? "session"), tool: d.facts ? toolLabel(d.facts) : toolLabel({ name: toolName }), kind: d.kind ?? "unknown",
      ...(a.tier ? { tier: a.tier } : {}), signals, attack: d.attack ?? [], decision, reason: d.reason, scorer: "local", hook: point,
      ...(d.plan ? { plan: d.plan } : {}), ...(d.scoped ? { scoped: true } : {}),
      ...(d.reason === "manifest_failed" ? { actionClass: "forbidden", rule: "policy.manifest_failed" } : { actionClass: actionClass(decision, d.reason, signals), rule: decidingRule(d.reason, signals) }),
      ...(decision === "forward" ? {} : { approver: "gate" as const }),
    } } } };
  };
  /* The framework manifest: while it fails, nothing runs, as the gate refuses to start. */
  if (cfg.frameworks && Object.keys(cfg.frameworks).length > 0) {
    if (!o.manifest) return recorded(refuseLine("burgee.json lists frameworks and the framework manifest was not checked"), { reason: "manifest_failed" });
    if (!o.manifest.ok) return recorded(manifestRefusal(harness, event, o.manifest.failed), { reason: "manifest_failed" });
  }
  const all = harness === "codex" ? codexFacts(toolName, input.tool_input) : (() => { const f = claudeFacts(toolName, input.tool_input); return f ? [f] : undefined; })();
  if (!all) return recorded(refuseLine(`the ${toolName} call has no input burgee can read`), { reason: "malformed_request" });
  const mode = str(input.permission_mode);
  /* Nobody answers a question in these modes: bypassPermissions skips the prompt, dontAsk denies it. */
  const noPerson = Boolean(o.noPerson) || mode === "bypassPermissions" || mode === "dontAsk";
  const eff = effectiveOf(cfg);
  const protectedPaths = [...(configPath ? [configPath, ...pennantPaths(configPath)] : []), ...hookFiles(harness, cwd, home, env, roots), ...ledgerFiles(cfg, configPath)];
  /* One tool call can touch several files (a Codex patch): each is scored, and the worst tier wins. */
  let tier: 1 | 2 | 3 = 1;
  let worst: { facts: ToolCallFacts; kind: string; plan?: PlanCode; scoped: boolean } | undefined;
  const signalSet = new Set<Signal>(), attackSet = new Set<string>();
  const search = harness === "claude" ? claudeSearch(toolName, input.tool_input) : undefined;
  for (const facts of search ? [...all, search] : all) {
    const s = scoreToolCall(facts, { cwd, routineCommands: eff.routineCommands, protectedPaths });
    if (facts === search && s.tier === 1) continue; /* nothing to add to the search's own score */
    const g = gateStep(s.tier, facts, s.signals, { preset: cfg.preset, scopes: eff.scopes, cwd, plan: planOf(cfg), now: o.now ?? Date.now(), tainted: false });
    if (!worst || g.tier > tier) worst = { facts, kind: s.kind, scoped: g.scoped, ...(g.planned.code ? { plan: g.planned.code } : {}) };
    if (g.tier > tier) tier = g.tier;
    for (const x of s.signals) signalSet.add(x);
    for (const x of s.attack) attackSet.add(x);
  }
  const signals = [...signalSet], attack = [...attackSet].sort();
  const scored = (a: HookAnswer): HookAnswer => {
    const planned = worst?.plan;
    const reason: Reason = tier === 2 ? (a.action === "refuse" ? "no_person" : planned && planned !== "in_plan" ? planned : "tier_2") : `tier_${tier}`;
    return recorded(a, { reason, signals, attack, ...worst });
  };
  if (tier === 1) return scored({ code: 0, stdout: "", stderr: "", tier, action: "pass", signals });
  if (harness === "codex") return scored(codexAnswer(event, tier, signals, attack, noPerson));
  const refuse = tier === 3 || noPerson;
  const reason = reasonOf(tier, signals, attack, noPerson);
  const out = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: refuse ? "deny" : "ask", permissionDecisionReason: reason } };
  /* A refusal also exits 2: Claude Code keeps a PreToolUse call blocked on exit 2 whatever the JSON says, so a refusal
     holds even if the JSON were not read. */
  return scored(refuse
    ? { code: 2, stdout: JSON.stringify(out) + "\n", stderr: reason + "\n", tier, action: "refuse", signals }
    : { code: 0, stdout: JSON.stringify(out) + "\n", stderr: "", tier, action: "ask", signals });
}

/* The gate's ledger and the hooks', with their keys, closed files, and lock: burgee's own files, like burgee.json. */
function ledgerFiles(cfg: GateConfig, configPath: string | undefined): string[] {
  const own = hookLedgerPathsOf(cfg, configPath);
  if (!own) return [];
  const main = resolve(dirname(resolve(configPath!)), (cfg.ledger as { path: string }).path);
  return [main, own.path, hookLedgerLockOf(own.path), ...[main, own.path].flatMap((p) => closedLedgerFiles(p).map((c) => c.file)), ...["", ".pub", ".mldsa", ".mldsa.pub"].map((x) => own.keyFile + x)];
}

/* Codex's answers. PreToolUse: a refusal is exit 2 with the reason on stderr (the hooks reference's documented block);
   tier 2 is refused too, since Codex's PreToolUse cannot ask a person yet and would run the call if burgee said "ask".
   PermissionRequest (Codex is about to ask a person anyway): tier 3 is denied with the documented decision object;
   tier 2 gets no answer, so the person sees Codex's own prompt. */
function codexAnswer(event: string, tier: 2 | 3, signals: readonly Signal[], attack: readonly string[], noPerson: boolean): HookAnswer {
  if (event === "PermissionRequest") {
    if (tier === 2 && !noPerson) return { code: 0, stdout: "", stderr: "", tier, action: "ask", signals };
    const reason = reasonOf(tier, signals, attack, noPerson);
    const out = { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: reason } } };
    return { code: 0, stdout: JSON.stringify(out) + "\n", stderr: "", tier, action: "refuse", signals };
  }
  const reason = tier === 3 ? reasonOf(3, signals, attack, noPerson)
    : `burgee refused this step (tier 2: it needs a person's yes, and Codex's PreToolUse hook cannot ask one yet). Signals: ${signals.join(", ") || "none"}.${attack.length ? ` ATT&CK: ${attack.join(", ")}.` : ""} Run it yourself, or let it run with a scope, routine command, or plan in burgee.json.`;
  return { code: 2, stdout: "", stderr: reason + "\n", tier, action: "refuse", signals };
}

/* burgee hook <harness> [--config file] [--no-person]: reads stdin, answers on stdout and stderr, returns the exit code. */
export async function hookMain(argv: readonly string[], io: HookIo, stdin: AsyncIterable<Buffer | string> = process.stdin): Promise<number> {
  const harness = argv[0];
  if (harness === "-h" || harness === "--help") { io.out(USAGE + "\n"); return 0; }
  if (!harness || !(HARNESSES as readonly string[]).includes(harness)) { io.err(USAGE + "\n"); return 2; }
  /* burgee hook <harness> --install --preset team: write (Claude Code) or print (Codex) the team preset, then exit.
     Not a hook call: it reads no stdin (hook-install.ts, docs/team-setup.md). */
  if (argv.includes("--install")) { const { installMain } = await import("./hook-install.js"); return installMain(harness, argv.slice(1), io); }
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
    /* Decoded across chunks: a character split between two of them must not change the text that is scored. */
    const utf8 = new StringDecoder("utf8");
    for await (const chunk of stdin) {
      raw += typeof chunk === "string" ? chunk : utf8.write(chunk);
      if (raw.length > MAX_HOOK_INPUT) break;
    }
    raw += utf8.end();
  } catch { io.err("burgee: could not read the hook input; refused (fail closed)\n"); return 2; }
  let a: HookAnswer;
  try {
    const base = { ...(configPath ? { configPath } : {}), noPerson };
    const manifest = await hookManifest(harness as Harness, raw, base);
    a = decideHook(harness as Harness, raw, { ...base, ...(manifest ? { manifest } : {}) });
  }
  catch (e) { io.err(`burgee: internal error (${(e as Error)?.constructor?.name ?? "Error"}) while scoring a hook call; refused (fail closed)\n`); return 2; }
  if (a.stdout) io.out(a.stdout);
  if (a.stderr) io.err(a.stderr);
  /* After the answer is made, and never a reason to change it. */
  if (a.record) {
    try { const { appendHookRecord } = await import("./hook-ledger.js"); appendHookRecord(a.record.entry, a.record.config); }
    catch (e) { io.err(`burgee: this call is not in the decision ledger: ${((e as Error)?.message ?? "error").replace(/^burgee: /, "")}\n`); }
  }
  return a.code;
}
