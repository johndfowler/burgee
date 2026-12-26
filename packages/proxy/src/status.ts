/* burgee's signature: one status line on stderr, and the words on a tier 2 approval request.
   Pure and deterministic: no clocks, no timers, no spinners. Same inputs, same bytes.
   stdout carries the Agent Client Protocol (ACP) messages, so nothing here ever writes to it. */
import { isAbsolute, resolve as resolvePath } from "node:path";
import { ATTACK, clipLabel, mcpLabel, CREDENTIAL_TEXT, FACTS, REASON_TEXT, tierOf, type CredentialClass, type PlanCode, type Reason, type Signal } from "./core/index.js";
import type { Preset } from "./scopes.js";
import { BUDGET_STATE_TEXT, type BudgetStateProblem } from "./budget-state.js";

export const FLAG = "🚩";
export const BRAND = `${FLAG} burgee`;

/* Counts for this run of burgee, across its sessions.
   ran: allowed by burgee or by a person. waiting: asking a person now. blocked: refused by burgee or by a person. */
export type StatusCounts = { ran: number; waiting: number; blocked: number };

/* NO_COLOR (https://no-color.org): when it is set to anything but the empty string, no colors. The flag emoji stays. */
export const noColor = (env: Record<string, string | undefined>): boolean => (env.NO_COLOR ?? "") !== "";

/* BURGEE_QUIET=1 (or true, yes, on) works like --quiet. */
export const quietFromEnv = (env: Record<string, string | undefined>): boolean => /^(1|true|yes|on)$/i.test(env.BURGEE_QUIET ?? "");

/* FORCE_COLOR (https://force-color.org): set to anything but "", "0", or "false", colors stay on when the output is not a
   terminal. NO_COLOR and --no-color still win: burgee never colors against an explicit "no". */
export const forceColor = (env: Record<string, string | undefined>): boolean => !/^(|0|false)$/i.test(env.FORCE_COLOR ?? "");

/* Colors on or off. Off with NO_COLOR or --no-color, whatever else is set. Otherwise on for a terminal, or with FORCE_COLOR. */
export const colorOn = (o: { tty: boolean; env: Record<string, string | undefined>; noColorFlag?: boolean }): boolean =>
  !noColor(o.env) && !o.noColorFlag && (o.tty || forceColor(o.env));

/* The terminal's background, as far as burgee can tell. BURGEE_THEME=dark or light says it outright. Otherwise COLORFGBG
   (set by some terminals, for example rxvt and iTerm2, as "foreground;background"): background 0 or 8 is dark, 7 or 15
   is light. Anything else, or nothing, is "unknown". */
export type Theme = "dark" | "light" | "unknown";
export const terminalTheme = (env: Record<string, string | undefined>): Theme => {
  const said = (env.BURGEE_THEME ?? "").toLowerCase();
  if (said === "dark" || said === "light") return said;
  const bg = Number((env.COLORFGBG ?? "").split(";").at(-1) || NaN);
  return bg === 7 || bg === 15 ? "light" : bg === 0 || bg === 8 ? "dark" : "unknown";
};

/* Colors meet WCAG 2.2 SC 1.4.3 contrast (4.5:1 for normal text) on xterm's default 16-color palette, checked in
   test/contrast.test.ts. No basic ANSI color reaches 4.5:1 on both a black and a white background, so the palette
   follows the background:
   - dark: the bright variants (90-97), which are the ones that read on black (red 31 and magenta 35 fall short).
   - light: red 31, magenta 35, blue 34, never with bold (xterm draws bold 30-37 as the bright color, which is faint on
     white). Green and cyan fall short on white in every variant, so RUNS is bold in the terminal's own foreground.
   - unknown: no hue at all, only bold, so the text is the terminal's own foreground on its own background.
   Never 256-color or RGB, never a background color, never dim (dim text falls short on one background or the other),
   never yellow. Every color is a cue, never the only signal: the words and the columns carry the meaning without it.
   Each value is the SGR parameter list; "" means the terminal's own foreground, normal weight. */
export type ColorRole = "brand" | "emphasis" | "separator" | "secondary" | "waiting" | "blocked" | "run" | "ask" | "refuse" | "accent";
export const PALETTES: Readonly<Record<Theme, Readonly<Record<ColorRole, string>>>> = {
  dark: { brand: "1", emphasis: "1", separator: "90", secondary: "90", waiting: "95", blocked: "91", run: "1;92", ask: "1;95", refuse: "1;91", accent: "96" },
  light: { brand: "1", emphasis: "1", separator: "", secondary: "", waiting: "35", blocked: "31", run: "1", ask: "35", refuse: "31", accent: "34" },
  unknown: { brand: "1", emphasis: "1", separator: "", secondary: "", waiting: "1", blocked: "1", run: "1", ask: "1", refuse: "1", accent: "" },
};
/* The escape that starts a role's color, or "" when the role has none. */
export const sgr = (theme: Theme, role: ColorRole): string => (PALETTES[theme][role] ? `\x1b[${PALETTES[theme][role]}m` : "");
const RESET = "\x1b[0m";
const paint = (color: boolean, theme: Theme, role: ColorRole, s: string) => (color && sgr(theme, role) ? sgr(theme, role) + s + RESET : s);

/* 🚩 burgee · standard · 12 ran · 1 waiting · 0 blocked */
export function formatStatus(preset: Preset, c: StatusCounts, color = false, theme: Theme = "unknown"): string {
  const sep = paint(color, theme, "separator", " · ");
  const waiting = `${c.waiting} waiting`;
  const blocked = `${c.blocked} blocked`;
  return [
    paint(color, theme, "brand", BRAND),
    preset,
    `${c.ran} ran`,
    c.waiting > 0 ? paint(color, theme, "waiting", waiting) : waiting,
    c.blocked > 0 ? paint(color, theme, "blocked", blocked) : blocked,
  ].join(sep);
}

export type StatusLineOptions = {
  /* Where the line goes. The command line tool passes process.stderr's write. Never stdout. */
  write: (s: string) => void;
  /* A terminal: redraw the line in place with a carriage return. Otherwise: one plain line per change. */
  tty: boolean;
  /* Colors on. The command line tool turns them on for a terminal or FORCE_COLOR, and never with NO_COLOR or --no-color. */
  color: boolean;
  /* The palette for the terminal's background (terminalTheme). Default "unknown": bold only, no hue. */
  theme?: Theme;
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
    const line = formatStatus(o.preset, c, o.color, o.theme ?? "unknown");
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
   redrawn in place on a terminal, colors as colorOn says, in the palette for terminalTheme. */
export function statusLineFor(o: { write: (s: string) => void; tty: boolean; env: Record<string, string | undefined>; quiet: boolean; preset: Preset; noColorFlag?: boolean }): StatusLine | undefined {
  if (o.quiet || quietFromEnv(o.env)) return undefined;
  return createStatusLine({ write: o.write, tty: o.tty, color: colorOn({ tty: o.tty, env: o.env, noColorFlag: o.noColorFlag }), theme: terminalTheme(o.env), preset: o.preset });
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
  /* The hand-back summary (the core's formatHandBack): planned versus actual, fixed codes and counts only. */
  handBack?: string;
  /* Which agent is asking, when a Workload Authorization Grant names one (its sub, cleaned to a safe label).
     Shown to the person in the editor; never sent off the machine (telemetry carries only a salted hash). */
  agent?: string;
  /* 1.0 item 27: the full action, for the person in the editor only (never sent off the machine): what will run (the
     tool call's own command, not the agent's title), the resolved targets, and the ID of the rule that asks. */
  command?: string;
  targets?: readonly string[];
  rule?: string;
};

const MAX_TITLE = 160;
const MAX_COMMAND = 400;
const MAX_TARGETS = 3;
/* Control characters, line separators, invisible characters, and the bidi marks used to make text read differently than
   it runs are shown as U+FFFD, so what the person reads is what will run. The viewer refuses the same set
   (packages/viewer/lib/approval-display.ts). */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const shown = (s: string, max: number) => clipLabel(s.replace(/[\r\n\t]+/g, " ").replace(UNSAFE, "\ufffd").trim(), max);

/* The full action of a tool call, for the approval text: its command (string, or argv joined with spaces) and the paths
   it names (locations and the usual rawInput path fields), each resolved against the session's working directory. */
export function fullActionOf(facts: { rawInput?: unknown; locations?: ReadonlyArray<{ path?: unknown }> | null }, cwd: string | undefined): { command?: string; targets: string[] } {
  const raw = (facts.rawInput && typeof facts.rawInput === "object" ? facts.rawInput : {}) as Record<string, unknown>;
  const c = raw.command ?? raw.cmd;
  const command = typeof c === "string" ? c : Array.isArray(c) && c.every((x) => typeof x === "string") ? c.join(" ") : undefined;
  const paths: string[] = [];
  for (const l of facts.locations ?? []) if (typeof l?.path === "string") paths.push(l.path);
  for (const k of ["path", "file_path", "filePath", "abs_path", "target", "destination"]) if (typeof raw[k] === "string") paths.push(raw[k] as string);
  const targets = [...new Set(paths.filter((p) => p.length > 0).map((p) => (cwd && !isAbsolute(p) ? resolvePath(cwd, p) : p)))];
  return { ...(command !== undefined && command.trim().length > 0 ? { command } : {}), targets };
}

/* The three parts of the approval text that name the operation itself, shared by the editor prompt (approvalText) and
   the opt-in display line for a remote reviewer (approvalDisplayText), so both read the same words. */
const runsPart = (command: string) => `Runs: \`${shown(command, MAX_COMMAND)}\`.`;
const targetsPart = (targets: readonly string[]) => {
  const more = targets.length > MAX_TARGETS ? ` and ${targets.length - MAX_TARGETS} more` : "";
  return `Target${targets.length === 1 ? "" : "s"}: ${targets.slice(0, MAX_TARGETS).map((x) => shown(x, 160)).join(", ")}${more}.`;
};
const rulePart = (rule: string | undefined) => (rule && /^[a-z_]+\.[a-z0-9_]+$/.test(rule) ? `Rule: ${rule}.` : undefined);

/* The display line a remote reviewer reads when approvals.display is on (opt-in; see docs/adr/0021): the Runs, Target
   and Rule parts of the editor prompt, word for word, built from the tool call's own command and paths (fullActionOf over
   the exact rawInput the gate decided on) and the rule ID. Never the agent's title or any other agent-chosen text.
   Undefined when the call names no command and no path: there is nothing about the operation to show. */
export function approvalDisplayText(p: { command?: string; targets?: readonly string[]; rule?: string }): string | undefined {
  if (p.command === undefined && !(p.targets && p.targets.length > 0)) return undefined;
  const parts: string[] = [];
  if (p.command !== undefined) parts.push(runsPart(p.command));
  if (p.targets && p.targets.length > 0) parts.push(targetsPart(p.targets));
  const rule = rulePart(p.rule);
  if (rule) parts.push(rule);
  return parts.join(" ");
}

/* The words on a tier 2 approval request. Built from fixed codes, plus the agent's title only when one is passed in.
   🚩 burgee asks you: run a shell command ("rm -rf build"). This is tier 2 of 3 (a person decides). Why: Deletes inside the workspace. Recoverable with effort. */
export function approvalText(p: ApprovalTextInput): string {
  const what = KIND_TEXT[p.kind] ?? KIND_TEXT.other!;
  /* Name the tool only when the kind alone does not say what it is (an "other" tool, such as an MCP tool). */
  const tool = (p.kind === "other" || !(p.kind in KIND_TEXT)) && p.tool !== p.kind && p.tool !== "unknown" ? ` (${p.tool})` : "";
  const t = p.title?.replace(/\s+/g, " ").replace(UNSAFE, "\ufffd").trim();
  const title = t ? ` ("${clipLabel(t, MAX_TITLE)}")` : ""; /* cut on whole characters: never half an emoji */
  const risky = p.signals.filter((s) => tierOf(s) >= 2);
  /* A long rule text is cut to its first sentence, the short plain summary; the full catalog stays in the README table. */
  const why = (risky.length > 0 ? risky : p.signals).map((s) => { const m = FACTS[s].means; return m.length > 160 ? m.split(/(?<=\.)\s/)[0]! : m; });
  const agent = p.agent ? ` Agent: ${clipLabel(p.agent.replace(/[^A-Za-z0-9_.:/-]/g, "_"), 64)}.` : "";
  const parts = [`${BRAND} asks you: ${what}${tool}${title}.${agent}`];
  if (p.command !== undefined) {
    parts.push(runsPart(p.command));
    const norm = (s: string) => s.replace(/\s+/g, " ").replace(UNSAFE, "\ufffd").trim();
    if (t && norm(t) !== norm(p.command) && !norm(t).includes(norm(p.command))) parts.push("Note: the agent's title is not the command that will run; answer about the command.");
  }
  if (p.targets && p.targets.length > 0) parts.push(targetsPart(p.targets));
  parts.push(`This is ${TIER_TEXT[p.tier]}.`);
  if (why.length > 0) parts.push(`Why: ${why.join(" ")}`);
  const rule = rulePart(p.rule);
  if (rule) parts.push(rule);
  if (p.scoped) parts.push("In scope: a declared scope covers every target, so it counts as tier 1.");
  else if (p.scopesDeclared && p.preset === "strict") parts.push("The strict preset ignores declared scopes.");
  else if (p.scopesDeclared) parts.push("Not in scope: declared scopes do not cover every target.");
  if (p.handBack) parts.push(p.handBack);
  else if (p.plan === "outside_plan") parts.push("Outside the plan: no action in the declared plan for this task covers it.");
  else if (p.plan === "plan_expired") parts.push("The declared plan for this task has expired, so nothing counts as in plan.");
  return parts.join(" ");
}

/* ---- The decision note: what burgee decided, in words a person can follow line by line. ----

     burgee: ✗ REFUSED  tier 3  run a shell command       deny · budget 2/100
                         ATT&CK  T1105 Ingress Tool Transfer,
                                 T1059 Command and Scripting Interpreter
                         why     Downloads code and runs it.

   One glyph and one color per verb (✓ RUNS, ? ASKS YOU, ✗ REFUSED); the glyph and the word carry the meaning without
   color. The verb column is fixed width, so lines align with or without color, and every row fits 80 columns: the
   ATT&CK and "why" rows wrap under their label. RUNS is one line; ASKS YOU and REFUSED add the ATT&CK row (only when a
   technique is mapped) and a "why" row. The trailing fields (decision code, the reason code when it is not just the
   tier, budget) stay for anyone who greps the log. Built from fixed codes only: never the command, a path, or the title. */

export const VERBS = { allow: "RUNS", forward: "ASKS YOU", deny: "REFUSED" } as const;
/* One glyph per verb, the same in every output (decision notes, drill, replay): run, ask, refuse. */
export const GLYPHS = { allow: "✓", forward: "?", deny: "✗" } as const;
/* The note's width budget: every row fits an 80-column terminal. */
export const NOTE_COLUMNS = 80;
const VERB_COLOR = { allow: "run", forward: "ask", deny: "refuse" } as const;
export const DECISION_PREFIX = "burgee: ";
const VERB_WIDTH = 12;
const LABEL_WIDTH = 8;
const WHAT_WIDTH = 24;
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

/* Kept for callers of 0.4: true when terminalTheme says the background is light. */
export const lightBackground = (env: Record<string, string | undefined>): boolean => terminalTheme(env) === "light";

/* The theme from the older { light } option or a theme. */
const themeOf = (t: Theme | boolean | undefined): Theme => (t === true ? "light" : t === false || t === undefined ? "unknown" : t);

/* One technique: "T1105 Ingress Tool Transfer", the ID in the accent color and the name in normal weight. */
const technique = (id: string, color: boolean, theme: Theme) => paint(color, theme, "accent", id) + (ATTACK[id] ? " " + ATTACK[id]!.name : "");

/* Signals whose techniques happen one after the other, so they are shown as a chain with an arrow (download, then run).
   Every other signal lists techniques it can be evidence of, which are alternatives, so they are joined with commas. */
const SEQUENCE_SIGNALS: ReadonlySet<Signal> = new Set<Signal>(["remote_code"]);

/* The ATT&CK line: "T1105 Ingress Tool Transfer → T1059 Command and Scripting Interpreter". With signals, techniques
   follow the order the signals give them; without, the given order. Unknown IDs are shown bare. */
export function attackLine(ids: readonly string[], color = false, signals: readonly Signal[] = [], theme: Theme | boolean = "unknown"): string {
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
  return groups.map((g) => g.ids.map((id) => technique(id, color, themeOf(theme))).join(g.seq ? " → " : ", ")).join(", ");
}

/* The ATT&CK rows of a decision note: the line above, wrapped after a comma or arrow so every row fits 80 columns. */
function attackRows(ids: readonly string[], color: boolean, signals: readonly Signal[], theme: Theme, columns = NOTE_COLUMNS): string[] {
  const plain = attackLine(ids, false, signals);
  const painted = attackLine(ids, color, signals, theme);
  const width = columns - INDENT.length - LABEL_WIDTH - 1;
  /* Split after each ", " or " → ", keeping the separator, so a row ends in "," or " →" and the next starts clean. */
  const pParts = plain.split(/(, | → )/), cParts = painted.split(/(, | → )/);
  const rows: string[] = [];
  let pRow = "", cRow = "";
  for (let i = 0; i < pParts.length; i += 2) {
    const sep = i > 0 ? pParts[i - 1]! : "";
    const p = pParts[i]!, c = cParts[i]!;
    if (pRow && pRow.length + sep.length + p.length > width) { rows.push(cRow + sep.trimEnd()); pRow = p; cRow = c; }
    else { pRow += sep + p; cRow += sep + c; }
  }
  if (pRow) rows.push(cRow);
  return rows;
}

/* Plain text cut into rows of at most width characters, on spaces (a single longer word keeps its own row). */
export function wrapWords(text: string, width: number): string[] {
  const rows: string[] = [];
  let row = "";
  for (const w of text.split(" ")) {
    if (row && row.length + 1 + w.length > width) { rows.push(row); row = w; } else row = row ? `${row} ${w}` : w;
  }
  if (row) rows.push(row);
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
/* opts.columns: the width every row fits (default 80); a caller that indents the note passes less. When the first row
   would run past it (a long reason or plan code), the trailing codes move to their own "codes" row. */
export function formatDecision(e: DecisionNoteInput, color = false, opts: { theme?: Theme; light?: boolean; columns?: number } = {}): string {
  const columns = opts.columns ?? NOTE_COLUMNS;
  const theme = opts.theme ?? themeOf(opts.light);
  const verb = `${GLYPHS[e.decision]} ${VERBS[e.decision]}`;
  const head = paint(color, theme, VERB_COLOR[e.decision], verb) + " ".repeat(VERB_WIDTH - verb.length);
  const tier = (e.tier ? `tier ${e.tier}` : "tier -").padEnd(LABEL_WIDTH);
  const what = whatText(e.tool, e.kind);
  const fields = [e.decision, ...(e.reason !== `tier_${e.tier}` ? [e.reason] : []), ...(e.scoped ? ["in scope"] : []), ...(e.plan && e.plan !== e.reason ? [e.plan] : []), `budget ${e.spent}/${e.cap}`].join(" · ");
  const first = `${DECISION_PREFIX}${head}${tier}${what.padEnd(WHAT_WIDTH)}`;
  const fits = DECISION_PREFIX.length + VERB_WIDTH + LABEL_WIDTH + Math.max(WHAT_WIDTH, [...what].length) + 2 + [...fields].length <= columns;
  const lines = fits ? [`${first}  ${paint(color, theme, "secondary", fields)}`] : [first.trimEnd(), `${INDENT}${"codes".padEnd(LABEL_WIDTH)}${paint(color, theme, "secondary", fields)}`];
  if (e.decision !== "allow") {
    if (e.attack && e.attack.length > 0) attackRows(e.attack, color, e.signals ?? [], theme, columns).forEach((r, i) => lines.push(`${INDENT}${(i === 0 ? "ATT&CK" : "").padEnd(LABEL_WIDTH)}${r}`));
    const why = whyText(e.reason, e.signals);
    if (why) wrapWords(why, columns - INDENT.length - LABEL_WIDTH).forEach((r, i) => lines.push(`${INDENT}${(i === 0 ? "why" : "").padEnd(LABEL_WIDTH)}${r}`));
  }
  return lines.join("\n");
}

/* The rotate list (1.1): which kinds of credential a session's steps read or printed, as fixed classes and counts.
   Never a path, a value, or a file name. Says plainly what burgee did not do: it revokes nothing, and a revoked or
   rotated token can keep working for a while. The 60-minute figure is Microsoft DART's for an Entra service-principal
   token (Containment and Recovery Operation Guidance in the Fight Against Agentic Intrusions, 2026-12-14). */
export const ROTATE_LIST_LIMITS = [
  "burgee revokes nothing. Rotate or revoke these yourself, from a clean device.",
  "A token already issued can keep working after you revoke or rotate it: Microsoft's incident response team (DART) notes that an Entra service-principal token stays valid for 60 minutes after it is issued (the default lifetime), even if the app is disabled or its secret rotated.",
  "This lists what the agent's steps read or printed, not what left the machine.",
] as const;
export function formatRotateList(r: { credentials: ReadonlyArray<{ credential: CredentialClass; count: number }>; halted?: boolean }): string[] {
  const steps = (n: number) => `${n} step${n === 1 ? "" : "s"}`;
  return [
    `burgee: rotate list${r.halted ? " (session stopped)" : ""}: this session saw ${r.credentials.length === 1 ? "one kind" : `${r.credentials.length} kinds`} of credential`,
    ...r.credentials.map((c) => `  - ${CREDENTIAL_TEXT[c.credential]} (${c.credential}): ${steps(c.count)}`),
    ...ROTATE_LIST_LIMITS.map((l) => `  ${l}`),
  ];
}
/* The status-line note for a credential class the session saw for the first time. */
export const formatExposedNote = (c: CredentialClass): string => `burgee: the session saw ${CREDENTIAL_TEXT[c]} (${c}); it is on the rotate list`;

/* The outcome check (1.1, ADR 0020). One line for a turn that ended with a failed step not retried successfully, and
   one for a turn whose final message read as done while that was so. Counts only. burgee's count is the agent's own
   report of each step, not a check of the work. */
export function formatTurnNote(r: { turn: number; steps: number; unresolvedFailed: number }): string | undefined {
  if (r.unresolvedFailed <= 0) return undefined;
  return `burgee: turn ${r.turn}: ${r.unresolvedFailed} of ${r.steps} step${r.steps === 1 ? "" : "s"} failed and ${r.unresolvedFailed === 1 ? "was" : "were"} not retried successfully. Check any "done" against the ledger.`;
}
export const formatMismatchNote = (r: { turn?: number; unresolved?: number }): string =>
  `burgee: outcome mismatch: turn ${r.turn ?? "?"}'s final message reads as done while ${r.unresolved ?? 0} failed step${r.unresolved === 1 ? "" : "s"} stayed unresolved (a phrase match, not a check of the work)`;

/* MCP pinning (1.2): one line per tainting change, labels only (mcpLabel: a name that is not short and plain shows as
   "other"). Never the server's command, address, environment, or headers. A removal gets no line: it does not taint.
   burgee: MCP tools changed mid-session (tool added: notes/wipe_all); session is now strict */
const MCP_NOTE_TEXT = { server_added: ["servers", "server added"], server_changed: ["servers", "server changed"], tool_added: ["tools", "tool added"] } as const;
export function formatMcpNote(n: { mcpChange?: keyof typeof MCP_NOTE_TEXT; server?: string; mcpTool?: string }): string {
  const [what, change] = MCP_NOTE_TEXT[n.mcpChange ?? "server_changed"];
  const server = mcpLabel(n.server ?? "other");
  const name = n.mcpChange === "tool_added" ? `${server}/${mcpLabel(n.mcpTool ?? "other")}` : server;
  return `burgee: MCP ${what} changed mid-session (${change}: ${name}); session is now strict`;
}

/* Budget v2 (1.2, budget.stateFile): the budget state file could not be used, so every call that costs points is
   refused. One line per problem (again only after the file worked in between). A fixed code and fixed words, never the
   path or the command.
   burgee: budget_state: the budget state file could not be used (corrupt: it is not a burgee budget state file); calls that cost points are refused (fail closed) */
export function formatBudgetStateNote(n: { budgetProblem?: BudgetStateProblem }): string {
  const p = n.budgetProblem ?? "unreadable";
  return `burgee: budget_state: the budget state file could not be used (${p}: ${BUDGET_STATE_TEXT[p]}); calls that cost points are refused (fail closed)`;
}
