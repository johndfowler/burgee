/* burgee's signature: one status line on stderr, and the words on a tier 2 approval request.
   Pure and deterministic: no clocks, no timers, no spinners. Same inputs, same bytes.
   stdout carries the Agent Client Protocol (ACP) messages, so nothing here ever writes to it. */
import { ATTACK, clipLabel, FACTS, REASON_TEXT, tierOf, type PlanCode, type Reason, type Signal } from "./core/index.js";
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

/* Colors: only the basic ANSI foreground colors, which each terminal theme sets for its own background, chosen to read on
   light and dark themes. Never 256-color or RGB, never a background, never white, black, or yellow text (yellow is
   unreadable on a white background). Some default palettes still make one color faint on one background (green and cyan
   on white, red on black), so every color is a cue, never the only signal: the words and the columns carry the meaning
   when colors are off or faint. Dim only for secondary detail. */
const SGR = { bold: "\x1b[1m", dim: "\x1b[2m", green: "\x1b[32m", magenta: "\x1b[35m", red: "\x1b[31m", cyan: "\x1b[36m", blue: "\x1b[34m", reset: "\x1b[0m" } as const;
const paint = (color: boolean, code: keyof typeof SGR, s: string) => (color ? SGR[code] + s + SGR.reset : s);
const verbPaint = (color: boolean, code: "green" | "magenta" | "red", s: string) => (color ? SGR.bold + SGR[code] + s + SGR.reset : s);

/* 🚩 burgee · standard · 12 ran · 1 waiting · 0 blocked */
export function formatStatus(preset: Preset, c: StatusCounts, color = false): string {
  const sep = paint(color, "dim", " · ");
  const waiting = `${c.waiting} waiting`;
  const blocked = `${c.blocked} blocked`;
  return [
    paint(color, "bold", BRAND),
    preset,
    `${c.ran} ran`,
    c.waiting > 0 ? paint(color, "magenta", waiting) : waiting,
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

/* ---- The decision note: what burgee decided, in words a person can follow line by line. ----

     burgee: REFUSED   tier 3  run a shell command           deny · tier_3 · budget 2/100
                       ATT&CK  T1105 Ingress Tool Transfer → T1059 Command and Scripting Interpreter
                       why     Downloads code and runs it.

   The verb column is fixed width, so lines align with or without color. RUNS is one line; ASKS YOU and REFUSED add the
   ATT&CK line (only when a technique is mapped) and a "why" line. The trailing fields (decision code, reason code,
   budget) stay for anyone who greps the log. Built from fixed codes only: never the command, a path, or the title. */

export const VERBS = { allow: "RUNS", forward: "ASKS YOU", deny: "REFUSED" } as const;
const VERB_COLOR = { allow: "green", forward: "magenta", deny: "red" } as const;
export const DECISION_PREFIX = "burgee: ";
const VERB_WIDTH = 10;
const LABEL_WIDTH = 8;
const WHAT_WIDTH = 28;
const MAX_WHY = 140;
const INDENT = " ".repeat(DECISION_PREFIX.length + VERB_WIDTH);

export type DecisionNoteInput = {
  tool: string;
  kind: string;
  tier?: 1 | 2 | 3;
  decision: "allow" | "forward" | "deny";
  reason: Reason;
  spent: number;
  cap: number;
  signals?: readonly Signal[];
  attack?: readonly string[];
  scoped?: boolean;
  plan?: PlanCode;
};

/* COLORFGBG (set by some terminals, for example rxvt and iTerm2, as "foreground;background"): a background of 7 or 15 is
   light. Optional: when it is missing, burgee assumes nothing and uses the defaults below. */
export const lightBackground = (env: Record<string, string | undefined>): boolean => {
  const bg = Number((env.COLORFGBG ?? "").split(";").at(-1));
  return bg === 7 || bg === 15;
};

/* One technique: "T1105 Ingress Tool Transfer", the ID in the accent color and the name in normal weight.
   The accent is cyan, or blue when the terminal says its background is light (cyan is faint on white in several
   default palettes; blue is faint on black). */
const technique = (id: string, color: boolean, light = false) => paint(color, light ? "blue" : "cyan", id) + (ATTACK[id] ? " " + ATTACK[id]!.name : "");

/* Signals whose techniques happen one after the other, so they are shown as a chain with an arrow (download, then run).
   Every other signal lists techniques it can be evidence of, which are alternatives, so they are joined with commas. */
const SEQUENCE_SIGNALS: ReadonlySet<Signal> = new Set<Signal>(["remote_code"]);

/* The ATT&CK line: "T1105 Ingress Tool Transfer → T1059 Command and Scripting Interpreter". With signals, techniques
   follow the order the signals give them; without, the given order. Unknown IDs are shown bare. */
export function attackLine(ids: readonly string[], color = false, signals: readonly Signal[] = [], light = false): string {
  const want = new Set(ids);
  const groups: Array<{ ids: string[]; seq: boolean }> = [];
  const used = new Set<string>();
  for (const s of signals) {
    const g = FACTS[s].attack.filter((id) => want.has(id) && !used.has(id));
    g.forEach((id) => used.add(id));
    if (g.length) groups.push({ ids: g, seq: SEQUENCE_SIGNALS.has(s) });
  }
  const rest = ids.filter((id) => !used.has(id));
  if (rest.length) groups.push({ ids: rest, seq: false });
  return groups.map((g) => g.ids.map((id) => technique(id, color, light)).join(g.seq ? " → " : ", ")).join(", ");
}

/* The ATT&CK rows of a decision note: the line above, wrapped after a comma so no row runs past about 100 columns. */
function attackRows(ids: readonly string[], color: boolean, signals: readonly Signal[], light: boolean): string[] {
  const plain = attackLine(ids, false, signals);
  const painted = attackLine(ids, color, signals, light);
  const width = 100 - INDENT.length - LABEL_WIDTH;
  const pParts = plain.split(", "), cParts = painted.split(", ");
  const rows: string[] = [];
  let pRow = "", cRow = "";
  pParts.forEach((p, i) => {
    const sep = pRow ? ", " : "";
    if (pRow && pRow.length + sep.length + p.length > width) { rows.push(cRow + ","); pRow = p; cRow = cParts[i]!; }
    else { pRow += sep + p; cRow += sep + cParts[i]; }
  });
  if (pRow) rows.push(cRow);
  return rows;
}

/* The first sentence, without its parenthetical examples. */
const firstSentence = (s: string) => {
  let t = s;
  for (let prev = ""; prev !== t;) { prev = t; t = t.replace(/\s*\([^()]*\)/g, ""); }
  const m = /^(.*?[.!?])(\s|$)/.exec(t);
  return (m ? m[1]! : t).replace(/,? (in one step )?or by [^.]*\./, ".");
};

/* Why, in plain words: the reason text when the reason is not the tier itself, otherwise what the riskiest signals mean. */
export function whyText(reason: Reason, signals: readonly Signal[] = []): string {
  if (reason !== "tier_1" && reason !== "tier_2" && reason !== "tier_3") return firstSentence(REASON_TEXT[reason]);
  const risky = signals.filter((s) => tierOf(s) >= 2);
  const list = (risky.length > 0 ? risky : signals).slice(0, 1).map((s) => firstSentence(FACTS[s].means));
  return clipLabel(list.join(" "), MAX_WHY);
}

/* What the step is, in plain words, from its kind (plus the tool name when the kind alone does not say). */
export function whatText(tool: string, kind: string): string {
  const what = KIND_TEXT[kind] ?? KIND_TEXT.other!;
  return (kind === "other" || !(kind in KIND_TEXT)) && tool !== kind && tool !== "unknown" ? `${what} (${clipLabel(tool, 40)})` : what;
}

/* The decision note, one string with one line per row (joined by "\n"). */
export function formatDecision(e: DecisionNoteInput, color = false, opts: { light?: boolean } = {}): string {
  const verb = VERBS[e.decision];
  const head = verbPaint(color, VERB_COLOR[e.decision], verb) + " ".repeat(VERB_WIDTH - verb.length);
  const tier = (e.tier ? `tier ${e.tier}` : "tier -").padEnd(LABEL_WIDTH);
  const what = whatText(e.tool, e.kind);
  const fields = [e.decision, e.reason, ...(e.scoped ? ["in scope"] : []), ...(e.plan && e.plan !== e.reason ? [e.plan] : []), `budget ${e.spent}/${e.cap}`].join(" · ");
  const lines = [`${DECISION_PREFIX}${head}${tier}${what.padEnd(WHAT_WIDTH)}  ${paint(color, "dim", fields)}`];
  if (e.decision !== "allow") {
    if (e.attack && e.attack.length > 0) attackRows(e.attack, color, e.signals ?? [], opts.light ?? false).forEach((r, i) => lines.push(`${INDENT}${(i === 0 ? "ATT&CK" : "").padEnd(LABEL_WIDTH)}${r}`));
    const why = whyText(e.reason, e.signals);
    if (why) lines.push(`${INDENT}${"why".padEnd(LABEL_WIDTH)}${why}`);
  }
  return lines.join("\n");
}
