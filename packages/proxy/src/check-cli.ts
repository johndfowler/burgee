/* burgee check: score one shell command and say what burgee would do with it, running nothing.
     burgee check [--config <file>] [--json] [--no-color] '<command>'
     burgee check [--config <file>] -- <command> [args...]
   The same scorer, the same burgee.json (preset, scopes, routine commands, plan), and the same plan-aware dial the gate
   and the hooks use, on one `execute` step in the current folder. It is a way to see a decision without wiring up a
   host; it is not a separate rule set. Offline, no model, no network; nothing is run, written, or recorded.
   Exit 0 when the step would run (tier 1), 1 when it would ask a person (tier 2), 3 when it would be refused (tier 3),
   2 on a usage or settings error. Quote a command with a pipe or a redirect, or your shell acts on it first. */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { scoreToolCall, type ToolCallFacts } from "./core/index.js";
import { effectiveOf, loadConfig, parseConfig, pennantPaths, planOf, type GateConfig } from "./config.js";
import { gateStep } from "./gate-step.js";
import { GLYPHS, VERBS, attackLine, sgr, whyText, wrapWords, type ColorRole, type Theme } from "./status.js";
import { fileErrorText } from "./user-error.js";

export const CHECK_USAGE = "Usage: burgee check [--config <file>] [--json] '<command>'\n       burgee check [--config <file>] -- <command> [args...]\n       (scores one shell command and runs nothing; quote pipes and redirects)";

export type CheckIo = { out: (s: string) => void; err: (s: string) => void; color?: boolean; theme?: Theme; cwd?: string; now?: number };
export type CheckResult = { command: string; tier: 1 | 2 | 3; decision: "allow" | "forward" | "deny"; signals: string[]; attack: string[]; why: string; scoped: boolean };

const DECISION = { 1: "allow", 2: "forward", 3: "deny" } as const;
const EXIT = { 1: 0, 2: 1, 3: 3 } as const;
const LABEL = 8, INDENT = " ".repeat(12), COLUMNS = 80;

/* Scores one command as the gate would score an `execute` step that runs it. */
export function checkCommand(command: string, cfg: GateConfig, o: { cwd: string; configPath?: string; now?: number }): CheckResult {
  const facts: ToolCallFacts = { kind: "execute", name: "shell", title: "shell", rawInput: { command } };
  const eff = effectiveOf(cfg);
  const s = scoreToolCall(facts, { cwd: o.cwd, routineCommands: eff.routineCommands, protectedPaths: o.configPath ? [o.configPath, ...pennantPaths(o.configPath)] : [] });
  const g = gateStep(s.tier, facts, s.signals, { preset: cfg.preset, scopes: eff.scopes, cwd: o.cwd, plan: planOf(cfg), now: o.now ?? Date.now(), tainted: false });
  const tier = g.tier;
  return { command, tier, decision: DECISION[tier], signals: [...s.signals], attack: [...s.attack].sort(), why: tier === 1 ? "" : whyText(`tier_${tier}`, s.signals), scoped: g.scoped };
}

/* The answer as rows that fit 80 columns: verb, tier, and the command; then ATT&CK, why, and signals under a label. */
export function formatCheck(r: CheckResult, color = false, theme: Theme = "unknown"): string {
  const paint = (role: ColorRole, t: string) => (color && sgr(theme, role) ? `${sgr(theme, role)}${t}\x1b[0m` : t);
  const role: ColorRole = r.decision === "allow" ? "run" : r.decision === "forward" ? "ask" : "refuse";
  const verb = `${GLYPHS[r.decision]} ${VERBS[r.decision]}`;
  const lines = [`${paint(role, verb)}${" ".repeat(12 - verb.length)}tier ${r.tier}${r.scoped ? " (in scope)" : ""}`];
  const row = (label: string, text: string, width = COLUMNS - INDENT.length - LABEL) =>
    wrapWords(text, width).forEach((t, i) => lines.push(`${INDENT}${(i === 0 ? label : "").padEnd(LABEL)}${t}`));
  row("command", r.command.length > 200 ? r.command.slice(0, 199) + "…" : r.command);
  if (r.attack.length > 0) {
    /* One technique per row, so a technique's name never breaks across rows. */
    const parts = attackLine(r.attack, false, r.signals as never).split(/ → |, /);
    parts.forEach((p, i) => lines.push(`${INDENT}${(i === 0 ? "ATT&CK" : "").padEnd(LABEL)}${p.replace(/^(T\d{4}(?:\.\d{3})?)/, (id) => paint("accent", id))}`));
  }
  if (r.why) row("why", r.why);
  if (r.signals.length > 0) row("signals", r.signals.join(", "));
  lines.push(paint("secondary", r.tier === 1 ? "Nothing was run. A host would run this step." : r.tier === 2 ? "Nothing was run. A host would ask you first." : "Nothing was run. A host would refuse this step."));
  return lines.join("\n") + "\n";
}

export function checkMain(args: readonly string[], io: CheckIo): number {
  let configPath: string | undefined, json = false;
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") { words.push(...args.slice(i + 1)); break; }
    if (a === "--config") { configPath = args[++i]; if (!configPath) { io.err(CHECK_USAGE + "\n"); return 2; } }
    else if (a === "--json") json = true;
    else if (a === "-h" || a === "--help") { io.out(CHECK_USAGE + "\n"); return 0; }
    else if (a.startsWith("-") && words.length === 0) { io.err(`burgee check: unknown option ${a}\n${CHECK_USAGE}\n`); return 2; }
    else words.push(a);
  }
  const command = words.join(" ").trim();
  if (!command) { io.err(CHECK_USAGE + "\n"); return 2; }
  const cwd = io.cwd ?? process.cwd();
  if (!configPath && existsSync(resolve(cwd, "burgee.json"))) configPath = resolve(cwd, "burgee.json");
  let cfg: GateConfig;
  try { cfg = configPath ? loadConfig(configPath) : parseConfig({}); }
  catch (e) { io.err(`burgee check: ${fileErrorText(e).replace(/^burgee: /, "")}\n`); return 2; }
  const r = checkCommand(command, cfg, { cwd, ...(configPath ? { configPath } : {}), ...(io.now !== undefined ? { now: io.now } : {}) });
  io.out(json ? JSON.stringify(r) + "\n" : formatCheck(r, Boolean(io.color), io.theme ?? "unknown"));
  return EXIT[r.tier];
}
