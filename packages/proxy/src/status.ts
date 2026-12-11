/* burgee's signature: one status line on stderr, and the words on a tier 2 approval request.
   Pure and deterministic: no clocks, no timers, no spinners. Same inputs, same bytes.
   stdout carries the Agent Client Protocol (ACP) messages, so nothing here ever writes to it. */
import { clipLabel, FACTS, tierOf, type PlanCode, type Signal } from "./core/index.js";
import type { Preset } from "./scopes.js";

export const FLAG = "🚩";
export const BRAND = `${FLAG} burgee`;

/* Counts for this run of burgee, across its sessions.
   ran: allowed by burgee or by a person. waiting: asking a person now. blocked: refused by burgee or by a person. */
export type StatusCounts = { ran: number; waiting: number; blocked: number };

/* NO_COLOR (https://no-color.org): when it is set to anything but the empty string, no colors. The flag emoji stays. */
export const noColor = (env: Record<string, string | undefined>): boolean => (env.NO_COLOR ?? "") !== "";

/* BURGEE_QUIET=1 (or true, yes, on) works like --quiet. */
export const quietFromEnv = (env: Record<string, string | undefined>): boolean => /^(1|true|yes|on)$/i.test(env.BURGEE_QUIET ?? "");

const SGR = { bold: "\x1b[1m", dim: "\x1b[2m", yellow: "\x1b[33m", red: "\x1b[31m", reset: "\x1b[0m" } as const;
const paint = (color: boolean, code: keyof typeof SGR, s: string) => (color ? SGR[code] + s + SGR.reset : s);

/* 🚩 burgee · standard · 12 ran · 1 waiting · 0 blocked */
export function formatStatus(preset: Preset, c: StatusCounts, color = false): string {
  const sep = paint(color, "dim", " · ");
  const waiting = `${c.waiting} waiting`;
  const blocked = `${c.blocked} blocked`;
  return [
    paint(color, "bold", BRAND),
    preset,
    `${c.ran} ran`,
    c.waiting > 0 ? paint(color, "yellow", waiting) : waiting,
    c.blocked > 0 ? paint(color, "red", blocked) : blocked,
  ].join(sep);
}

export type StatusLineOptions = {
  /* Where the line goes. The command line tool passes process.stderr's write. Never stdout. */
  write: (s: string) => void;
  /* A terminal: redraw the line in place with a carriage return. Otherwise: one plain line per change. */
  tty: boolean;
  /* Colors on. The command line tool turns them on only for a terminal, and never when NO_COLOR is set. */
  color: boolean;
  preset: Preset;
};

export type PersonAnswerCode = "allow_once" | "allow_always" | "allow_always_downgraded" | "reject" | "cancelled" | "error";

export type StatusLine = {
  /* Draws the first line (terminal only, so a log file does not open with a line of zeros). */
  start(): void;
  /* burgee decided: allow (ran), forward (waiting for a person), or deny (blocked). */
  decision(decision: "allow" | "forward" | "deny"): void;
  /* A person answered a forwarded request (or it closed unanswered). */
  answer(code: PersonAnswerCode): void;
  /* Writes another note on its own line without leaving a half-drawn status line behind it. */
  note(line: string): void;
  /* Leaves the cursor on a fresh line. */
  end(): void;
  counts(): StatusCounts;
};

const CLEAR = "\r\x1b[2K"; /* carriage return, then erase the line. A cursor control, not a color. */

export function createStatusLine(o: StatusLineOptions): StatusLine {
  const c: StatusCounts = { ran: 0, waiting: 0, blocked: 0 };
  let drawn = false;
  let last = "";
  const draw = () => {
    const line = formatStatus(o.preset, c, o.color);
    if (o.tty) { o.write(CLEAR + line); drawn = true; }
    else if (line !== last) o.write(line + "\n");
    last = line;
  };
  return {
    start() { if (o.tty) draw(); },
    decision(d) {
      if (d === "allow") c.ran++;
      else if (d === "forward") c.waiting++;
      else c.blocked++;
      draw();
    },
    answer(code) {
      if (c.waiting > 0) c.waiting--;
      if (code === "allow_once" || code === "allow_always" || code === "allow_always_downgraded") c.ran++;
      else c.blocked++;
      draw();
    },
    note(line) {
      if (o.tty && drawn) { o.write(CLEAR + line + "\n"); o.write(CLEAR + last); }
      else o.write(line + "\n");
    },
    end() { if (o.tty && drawn) { o.write("\n"); drawn = false; } },
    counts: () => ({ ...c }),
  };
}

/* How the command line tool picks the status line: none when quiet (the flag, the setting, or BURGEE_QUIET),
   redrawn in place on a terminal, colors only on a terminal and only when NO_COLOR is not set. */
export function statusLineFor(o: { write: (s: string) => void; tty: boolean; env: Record<string, string | undefined>; quiet: boolean; preset: Preset }): StatusLine | undefined {
  if (o.quiet || quietFromEnv(o.env)) return undefined;
  return createStatusLine({ write: o.write, tty: o.tty, color: o.tty && !noColor(o.env), preset: o.preset });
}

/* What a step is, in plain words, from its kind. */
const KIND_TEXT: Record<string, string> = {
  read: "read a file", edit: "create or edit a file", delete: "delete files", move: "move or rename files",
  search: "search files", execute: "run a shell command", think: "think", fetch: "fetch something over the network",
  switch_mode: "switch the agent's mode", other: "use a tool", unknown: "do something burgee cannot classify",
};

const TIER_TEXT: Record<1 | 2 | 3, string> = {
  1: "tier 1 of 3 (low blast radius)",
  2: "tier 2 of 3 (a person decides)",
  3: "tier 3 of 3 (never allowed)",
};

export type ApprovalTextInput = {
  tool: string;
  kind: string;
  tier: 1 | 2 | 3;
  signals: readonly Signal[];
  preset: Preset;
  /* True when a declared scope moved this step from tier 2 to tier 1. */
  scoped?: boolean;
  /* Whether burgee.json declares any scopes (paths, branches, or hosts). */
  scopesDeclared?: boolean;
  /* The agent's own title for the step. Shown to the person in the editor; left out of anything sent off the machine. */
  title?: string;
  /* With a declared plan: whether the step was inside it. */
  plan?: PlanCode;
  /* Which agent is asking, when a Workload Authorization Grant names one (its sub, cleaned to a safe label).
     Shown to the person in the editor; never sent off the machine (telemetry carries only a salted hash). */
  agent?: string;
};

const MAX_TITLE = 160;

/* The words on a tier 2 approval request. Built from fixed codes, plus the agent's title only when one is passed in.
   🚩 burgee asks you: run a shell command ("rm -rf build"). This is tier 2 of 3 (a person decides). Why: Deletes inside the workspace. Recoverable with effort. */
export function approvalText(p: ApprovalTextInput): string {
  const what = KIND_TEXT[p.kind] ?? KIND_TEXT.other!;
  /* Name the tool only when the kind alone does not say what it is (an "other" tool, such as an MCP tool). */
  const tool = (p.kind === "other" || !(p.kind in KIND_TEXT)) && p.tool !== p.kind && p.tool !== "unknown" ? ` (${p.tool})` : "";
  const t = p.title?.replace(/\s+/g, " ").trim();
  const title = t ? ` ("${clipLabel(t, MAX_TITLE)}")` : ""; /* cut on whole characters: never half an emoji */
  const risky = p.signals.filter((s) => tierOf(s) >= 2);
  const why = (risky.length > 0 ? risky : p.signals).map((s) => FACTS[s].means);
  const agent = p.agent ? ` Agent: ${clipLabel(p.agent.replace(/[^A-Za-z0-9_.:/-]/g, "_"), 64)}.` : "";
  const parts = [`${BRAND} asks you: ${what}${tool}${title}.${agent}`, `This is ${TIER_TEXT[p.tier]}.`];
  if (why.length > 0) parts.push(`Why: ${why.join(" ")}`);
  if (p.scoped) parts.push("In scope: a declared scope covers every target, so it counts as tier 1.");
  else if (p.scopesDeclared && p.preset === "strict") parts.push("The strict preset ignores declared scopes.");
  else if (p.scopesDeclared) parts.push("Not in scope: declared scopes do not cover every target.");
  if (p.plan === "outside_plan") parts.push("Outside the plan: no action in the declared plan for this task covers it.");
  else if (p.plan === "plan_expired") parts.push("The declared plan for this task has expired, so nothing counts as in plan.");
  return parts.join(" ");
}
