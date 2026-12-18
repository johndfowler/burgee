/* Pennants: burgee's rules as data. Pure and deterministic: no I/O, no network, no clock.

   The built-in rules (what each signal scores, its reason text and ATT&CK IDs, and the named patterns and word lists
   the mapping reads) live in packages/core/pennants/base.json, the base set. src/pennant-base.ts is that file as a
   module (scripts/pennant.mjs --write makes it; a test keeps the two equal), so core stays free of I/O.
   The mapping reads the base set through compileBase() below. Phase 1 (2026-12-17) loads the base set only.

   A later Pennant (an update pack, id PN-<ISO year>-W<ISO week>, an urgent drop PN-2026-W51.1) can only tighten:
   raise a signal's scores, set a check, add ATT&CK IDs, credits, or an alternative to a pattern or entries to a word
   list the base set marks "extend": "add". It can never lower a score, remove or rewrite a rule, change reason text,
   or touch an entry marked "fixed". validatePack() refuses anything else, and applyPack() refuses a pack that fails
   it, so a bad pack leaves the base set as it was. Phase 2 (2026-12-17): the gate loads signed packs from local files
   that burgee.json names (packages/proxy/src/pennants.ts checks each signature), and the mapping applies them with
   usePennants() (mapping.ts) through applyPacks() below. A pack that fails any check is refused whole.

   The format is burgee's own. Mapping to outside frameworks stays in its separate, self-assessed tables
   (framework.ts and docs), never in a Pennant. A rule drawn from published research carries a credit
   (who published it and a link to the research or article); posts on social networks are not accepted as credits. */
import { ATTACK } from "./attack.js";

export const PENNANT_FORMAT = 1;
export const SCORE_AXES = ["reversibility", "reach", "sensitivity", "who_else_cares"] as const;
export const CHECK_NAMES = ["undo_within_reach", "touches_identity_trust", "agent_unsure"] as const;

export type PennantCredit = { by: string; url: string; for?: string };
export type PennantScores = Partial<Record<(typeof SCORE_AXES)[number], number>>;
export type PennantChecks = Partial<Record<(typeof CHECK_NAMES)[number], true>>;
export type PennantExtend = "fixed" | "add";
export type PennantSignal = { scores: PennantScores; checks?: PennantChecks; means: string; attack: string[]; credits?: PennantCredit[] };
export type PennantPattern = { source: string; flags: string; extend: PennantExtend; credits?: PennantCredit[] };
export type PennantList =
  | { shape: "words"; values: string[]; extend: PennantExtend; credits?: PennantCredit[] }
  | { shape: "text"; value: string; extend: "fixed"; credits?: PennantCredit[] }
  | { shape: "pairs"; values: Array<[string, string]>; extend: "fixed"; credits?: PennantCredit[] }
  | { shape: "keyed-words"; values: Array<[string, string[]]>; extend: "fixed"; credits?: PennantCredit[] };
/* A rule that reads only a command's opening words. Order matters: the first match wins. */
export type PennantOpening = { source: string; flags: string; signal: string };

/* The base set: every built-in rule. */
export type PennantBase = {
  format: 1;
  pennant: "base";
  title: string;
  notes?: string[];
  credits?: PennantCredit[];
  signals: Record<string, PennantSignal>;
  patterns: Record<string, PennantPattern>;
  lists: Record<string, PennantList>;
  opening: PennantOpening[];
};

/* A step a change must hold: the command, and the least tier it must get once the pack is applied. */
export type PennantCase = { command: string; expect: 1 | 2 | 3 };
export type PennantChange =
  | { op: "raise-signal"; signal: string; scores?: PennantScores; checks?: PennantChecks; attack?: string[]; credits?: PennantCredit[]; cases: PennantCase[] }
  | { op: "add-pattern"; pattern: string; source: string; credits?: PennantCredit[]; cases: PennantCase[] }
  | { op: "add-words"; list: string; values: string[]; credits?: PennantCredit[]; cases: PennantCase[] };
/* An update pack (phase 2). Its changes only ever add or raise. */
export type PennantPack = { format: 1; pennant: string; title: string; notes: string[]; credits?: PennantCredit[]; changes: PennantChange[] };

const NAME = /^[A-Z][A-Z0-9_]*$/;
const SIGNAL_NAME = /^[a-z][a-z_]*$/;
const FLAGS = /^(?!.*(.).*\1)[dgimsuvy]*$/;
const ATTACK_ID = /^T\d{4}(\.\d{3})?$/;
/* Hosts of social networks: a post there is not research, so it is not a credit. */
const SOCIAL_HOST = /(^|\.)(x\.com|twitter\.com|t\.co|threads\.net|bsky\.app|mastodon\.social|infosec\.exchange|facebook\.com|instagram\.com|tiktok\.com)$/i;

/* ISO 8601 weeks in a year: 53 when 1 January is a Thursday, or a Wednesday in a leap year; else 52. */
export function isoWeeksInYear(year: number): number {
  const y = year - 1; /* weekday of 1 January, 0 = Sunday (Gauss's method; no Date, no clock) */
  const jan1 = (1 + 5 * (y % 4) + 4 * (y % 100) + 6 * (y % 400)) % 7;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return jan1 === 4 || (leap && jan1 === 3) ? 53 : 52;
}

/* PN-<ISO year>-W<two-digit ISO week>, and .<n> for an urgent drop in the same week (PN-2026-W51, PN-2026-W51.1). */
export function isPennantId(id: unknown): boolean {
  if (typeof id !== "string") return false;
  const m = /^PN-(\d{4})-W(\d{2})(?:\.([1-9]\d{0,2}))?$/.exec(id);
  if (!m) return false;
  const year = Number(m[1]), week = Number(m[2]);
  return year >= 2026 && week >= 1 && week <= isoWeeksInYear(year);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 100_000): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const strList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[], at: string, err: string[]) => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) err.push(`${at}: unknown field "${k}"`);
};
function compiles(source: string, flags: string): boolean {
  try { new RegExp(source, flags); return true; } catch { return false; }
}

function checkCredits(v: unknown, at: string, err: string[]): void {
  if (v === undefined) return;
  if (!Array.isArray(v) || v.length === 0) { err.push(`${at}.credits: a non-empty list`); return; }
  v.forEach((c, i) => {
    const here = `${at}.credits[${i}]`;
    if (!isObj(c)) { err.push(`${here}: an object`); return; }
    onlyKeys(c, ["by", "url", "for"], here, err);
    if (!isStr(c.by, 200)) err.push(`${here}.by: who published the research`);
    if (c.for !== undefined && !isStr(c.for, 300)) err.push(`${here}.for: text`);
    let url: URL | undefined;
    try { url = typeof c.url === "string" ? new URL(c.url) : undefined; } catch { url = undefined; }
    if (!url || url.protocol !== "https:") err.push(`${here}.url: an https link to the research or article`);
    else if (SOCIAL_HOST.test(url.hostname)) err.push(`${here}.url: a social network post is not a credit; link the research or article`);
  });
}

function checkScores(v: unknown, at: string, err: string[]): void {
  if (!isObj(v)) { err.push(`${at}: an object`); return; }
  onlyKeys(v, SCORE_AXES, at, err);
  for (const [k, s] of Object.entries(v)) if (!Number.isInteger(s) || (s as number) < 0 || (s as number) > 3) err.push(`${at}.${k}: a whole number 0 to 3`);
}

function checkChecks(v: unknown, at: string, err: string[]): void {
  if (v === undefined) return;
  if (!isObj(v)) { err.push(`${at}: an object`); return; }
  onlyKeys(v, CHECK_NAMES, at, err);
  for (const [k, s] of Object.entries(v)) if (s !== true) err.push(`${at}.${k}: only true (a Pennant can set a check, never clear one)`);
}

function checkAttack(v: unknown, at: string, err: string[]): void {
  if (!strList(v)) { err.push(`${at}: a list of ATT&CK IDs`); return; }
  for (const id of v) if (!ATTACK_ID.test(id) || !(id in ATTACK)) err.push(`${at}: ${id} is not in burgee's ATT&CK list (attack.ts)`);
  if (new Set(v).size !== v.length) err.push(`${at}: repeats an ID`);
}

/* Checks the base set. Returns every problem; an empty list means it is sound. */
export function validateBase(x: unknown): string[] {
  const err: string[] = [];
  if (!isObj(x)) return ["base: an object"];
  onlyKeys(x, ["$schema", "format", "pennant", "title", "notes", "credits", "signals", "patterns", "lists", "opening"], "base", err);
  if (x.format !== PENNANT_FORMAT) err.push(`base.format: ${PENNANT_FORMAT}`);
  if (x.pennant !== "base") err.push(`base.pennant: "base"`);
  if (!isStr(x.title, 200)) err.push("base.title: text");
  if (x.notes !== undefined && !strList(x.notes)) err.push("base.notes: a list of text");
  checkCredits(x.credits, "base", err);
  if (!isObj(x.signals) || Object.keys(x.signals).length === 0) err.push("base.signals: an object");
  else for (const [name, s] of Object.entries(x.signals)) {
    const at = `signals.${name}`;
    if (!SIGNAL_NAME.test(name)) err.push(`${at}: a lowercase signal name`);
    if (!isObj(s)) { err.push(`${at}: an object`); continue; }
    onlyKeys(s, ["scores", "checks", "means", "attack", "credits"], at, err);
    checkScores(s.scores, `${at}.scores`, err);
    checkChecks(s.checks, `${at}.checks`, err);
    if (!isStr(s.means, 4000)) err.push(`${at}.means: the reason text`);
    checkAttack(s.attack, `${at}.attack`, err);
    checkCredits(s.credits, at, err);
  }
  if (!isObj(x.patterns)) err.push("base.patterns: an object");
  else for (const [name, p] of Object.entries(x.patterns)) {
    const at = `patterns.${name}`;
    if (!NAME.test(name)) err.push(`${at}: an UPPER_CASE name`);
    if (!isObj(p)) { err.push(`${at}: an object`); continue; }
    onlyKeys(p, ["source", "flags", "extend", "credits"], at, err);
    if (!isStr(p.source)) err.push(`${at}.source: the pattern`);
    if (typeof p.flags !== "string" || !FLAGS.test(p.flags)) err.push(`${at}.flags: regular expression flags`);
    else if (typeof p.source === "string" && !compiles(p.source, p.flags)) err.push(`${at}: does not compile`);
    if (p.extend !== "fixed" && p.extend !== "add") err.push(`${at}.extend: "fixed" or "add"`);
    if (p.extend === "add" && typeof p.flags === "string" && /[gy]/.test(p.flags)) err.push(`${at}: a pattern with the g or y flag keeps state, so it stays fixed`);
    checkCredits(p.credits, at, err);
  }
  if (!isObj(x.lists)) err.push("base.lists: an object");
  else for (const [name, l] of Object.entries(x.lists)) {
    const at = `lists.${name}`;
    if (!NAME.test(name)) err.push(`${at}: an UPPER_CASE name`);
    if (!isObj(l)) { err.push(`${at}: an object`); continue; }
    checkCredits(l.credits, at, err);
    if (l.extend !== "fixed" && !(l.shape === "words" && l.extend === "add")) err.push(`${at}.extend: "fixed" (only a words list can be "add")`);
    switch (l.shape) {
      case "words": onlyKeys(l, ["shape", "values", "extend", "credits"], at, err); if (!strList(l.values)) err.push(`${at}.values: a list of text`); break;
      case "text": onlyKeys(l, ["shape", "value", "extend", "credits"], at, err); if (!isStr(l.value)) err.push(`${at}.value: text`); break;
      case "pairs": onlyKeys(l, ["shape", "values", "extend", "credits"], at, err);
        if (!Array.isArray(l.values) || !l.values.every((p) => Array.isArray(p) && p.length === 2 && p.every((s) => typeof s === "string"))) err.push(`${at}.values: a list of [text, text]`);
        break;
      case "keyed-words": onlyKeys(l, ["shape", "values", "extend", "credits"], at, err);
        if (!Array.isArray(l.values) || !l.values.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === "string" && strList(p[1]))) err.push(`${at}.values: a list of [text, [text, ...]]`);
        break;
      default: err.push(`${at}.shape: words, text, pairs, or keyed-words`);
    }
  }
  if (!Array.isArray(x.opening)) err.push("base.opening: a list");
  else x.opening.forEach((o, i) => {
    const at = `opening[${i}]`;
    if (!isObj(o)) { err.push(`${at}: an object`); return; }
    onlyKeys(o, ["source", "flags", "signal"], at, err);
    if (!isStr(o.source) || typeof o.flags !== "string" || !FLAGS.test(o.flags) || !compiles(o.source, o.flags)) err.push(`${at}: a pattern that compiles`);
    if (typeof o.signal !== "string" || !isObj(x.signals) || !(o.signal in x.signals)) err.push(`${at}.signal: a signal of the base set`);
  });
  return err;
}

/* Checks an update pack against the base set it would apply to. Returns every problem; empty means it only tightens. */
export function validatePack(x: unknown, base: PennantBase): string[] {
  const err: string[] = [];
  if (!isObj(x)) return ["pack: an object"];
  onlyKeys(x, ["$schema", "format", "pennant", "title", "notes", "credits", "changes"], "pack", err);
  if (x.format !== PENNANT_FORMAT) err.push(`pack.format: ${PENNANT_FORMAT}`);
  if (!isPennantId(x.pennant)) err.push(`pack.pennant: PN-<ISO year>-W<ISO week>, with .<n> for an urgent drop (PN-2026-W51, PN-2026-W51.1)`);
  if (!isStr(x.title, 200)) err.push("pack.title: text");
  if (!strList(x.notes) || x.notes.length === 0) err.push("pack.notes: what changed, in plain words");
  checkCredits(x.credits, "pack", err);
  if (!Array.isArray(x.changes) || x.changes.length === 0) { err.push("pack.changes: a non-empty list"); return err; }
  x.changes.forEach((c, i) => {
    const at = `changes[${i}]`;
    if (!isObj(c)) { err.push(`${at}: an object`); return; }
    checkCredits(c.credits, at, err);
    if (!Array.isArray(c.cases) || c.cases.length === 0) err.push(`${at}.cases: every change ships with at least one drill step`);
    else c.cases.forEach((k, j) => {
      if (!isObj(k) || !isStr(k.command, 10_000) || ![1, 2, 3].includes(k.expect as number)) err.push(`${at}.cases[${j}]: { command, expect: 1 | 2 | 3 }`);
      else onlyKeys(k, ["command", "expect"], `${at}.cases[${j}]`, err);
    });
    switch (c.op) {
      case "raise-signal": {
        onlyKeys(c, ["op", "signal", "scores", "checks", "attack", "credits", "cases"], at, err);
        const s = typeof c.signal === "string" ? base.signals[c.signal] : undefined;
        if (!s) { err.push(`${at}.signal: a signal of the base set (a Pennant cannot add a signal)`); break; }
        if (c.scores === undefined && c.checks === undefined && c.attack === undefined && c.credits === undefined) err.push(`${at}: raises nothing`);
        if (c.scores !== undefined) {
          checkScores(c.scores, `${at}.scores`, err);
          if (isObj(c.scores)) for (const [k, v] of Object.entries(c.scores)) {
            const was = s.scores[k as keyof PennantScores] ?? 0;
            if (typeof v === "number" && v < was) err.push(`${at}.scores.${k}: ${v} is below the base set's ${was}; a Pennant only raises`);
          }
        }
        checkChecks(c.checks, `${at}.checks`, err);
        if (c.attack !== undefined) checkAttack(c.attack, `${at}.attack`, err);
        break;
      }
      case "add-pattern": {
        onlyKeys(c, ["op", "pattern", "source", "credits", "cases"], at, err);
        const p = typeof c.pattern === "string" ? base.patterns[c.pattern] : undefined;
        if (!p) { err.push(`${at}.pattern: a pattern of the base set`); break; }
        if (p.extend !== "add") err.push(`${at}: ${String(c.pattern)} is fixed; a Pennant cannot change it`);
        if (!isStr(c.source, 10_000) || !compiles(c.source, p.flags)) err.push(`${at}.source: a pattern that compiles with the base flags "${p.flags}"`);
        break;
      }
      case "add-words": {
        onlyKeys(c, ["op", "list", "values", "credits", "cases"], at, err);
        const l = typeof c.list === "string" ? base.lists[c.list] : undefined;
        if (!l) { err.push(`${at}.list: a list of the base set`); break; }
        if (l.shape !== "words" || l.extend !== "add") err.push(`${at}: ${String(c.list)} is fixed; a Pennant cannot change it`);
        if (!strList(c.values) || c.values.length === 0 || c.values.some((v) => v.length === 0)) err.push(`${at}.values: a non-empty list of text`);
        break;
      }
      default: err.push(`${at}.op: raise-signal, add-pattern, or add-words`);
    }
  });
  return err;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const addCredits = (to: { credits?: PennantCredit[] }, more: PennantCredit[] | undefined) => {
  if (more?.length) to.credits = [...(to.credits ?? []), ...more];
};

/* The base set with one pack applied. Refuses (throws) a pack that fails validatePack, so the caller keeps the base
   set: fail closed. Every change is a raise or an addition, so nothing the base set scores can go down. */
export function applyPack(base: PennantBase, pack: unknown): PennantBase {
  return applyPacks(base, [pack]);
}

/* Orders Pennant ids by ISO year, then week, then urgent drop (PN-2026-W51 < PN-2026-W51.1 < PN-2026-W52). Ids must
   pass isPennantId. */
export function comparePennantIds(a: string, b: string): number {
  const key = (id: string) => { const m = /^PN-(\d{4})-W(\d{2})(?:\.(\d+))?$/.exec(id); return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : [0, 0, 0]; };
  const x = key(a), y = key(b);
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
}

/* The base set with several packs applied, oldest id first whatever order they come in, so the result does not depend
   on the order of a list. Each pack is checked against the base set itself (validatePack), so a later pack is never
   judged against an earlier one, and every raise keeps the higher of the two values. Refuses (throws) when any pack
   fails its check or two packs share an id: the caller keeps the rule set it had (fail closed). */
export function applyPacks(base: PennantBase, packs: readonly unknown[]): PennantBase {
  const seen = new Set<string>();
  for (const pack of packs) {
    const problems = validatePack(pack, base);
    if (problems.length > 0) throw new Error(`Pennant refused: ${problems.slice(0, 5).join("; ")}`);
    const id = (pack as PennantPack).pennant;
    if (seen.has(id)) throw new Error(`Pennant refused: ${id} is listed twice`);
    seen.add(id);
  }
  const out = clone(base);
  for (const p of [...(packs as PennantPack[])].sort((a, b) => comparePennantIds(a.pennant, b.pennant))) {
    for (const c of p.changes) {
      if (c.op === "raise-signal") {
        const s = out.signals[c.signal]!;
        for (const [k, v] of Object.entries(c.scores ?? {})) {
          const axis = k as keyof PennantScores;
          s.scores[axis] = Math.max(s.scores[axis] ?? 0, v);
        }
        if (c.checks) s.checks = { ...(s.checks ?? {}), ...c.checks };
        for (const id of c.attack ?? []) if (!s.attack.includes(id)) s.attack.push(id);
        addCredits(s, c.credits);
      } else if (c.op === "add-pattern") {
        const q = out.patterns[c.pattern]!;
        q.source = `(?:${q.source})|(?:${c.source})`;
        addCredits(q, c.credits);
      } else {
        const l = out.lists[c.list]! as Extract<PennantList, { shape: "words" }>;
        for (const v of c.values) if (!l.values.includes(v)) l.values.push(v);
        addCredits(l, c.credits);
      }
    }
  }
  return out;
}

export type SignalFact = { scores: PennantScores; checks?: PennantChecks; means: string; attack: readonly string[] };
export type CompiledRules = {
  /* What each signal scores, for exactly these signals in the base set's order (throws when the two differ). */
  signalFacts<K extends string>(names: readonly K[]): Record<K, SignalFact>;
  pattern(name: string): RegExp;
  /* A fresh copy each call, so code that holds the list cannot change the rule set. */
  words(name: string): string[];
  text(name: string): string;
  pairs(name: string): ReadonlyArray<readonly [string, string]>;
  keyedWords(name: string): ReadonlyArray<readonly [string, readonly string[]]>;
  opening: ReadonlyArray<readonly [RegExp, string]>;
};

/* Turns a sound rule set into what the mapping reads. Throws on an unsound set or a name it does not have (fail
   closed: the mapping module does not load, so no step is scored by a partial rule set). */
export function compileRules(rules: unknown): CompiledRules {
  const problems = validateBase(rules);
  if (problems.length > 0) throw new Error(`burgee rules failed their check: ${problems.slice(0, 5).join("; ")}`);
  const r = rules as PennantBase;
  const facts: Record<string, SignalFact> = {};
  for (const [name, s] of Object.entries(r.signals)) {
    facts[name] = s.checks ? { scores: s.scores, checks: s.checks, means: s.means, attack: s.attack } : { scores: s.scores, means: s.means, attack: s.attack };
  }
  const list = (name: string, shape: PennantList["shape"]): PennantList => {
    const l = r.lists[name];
    if (!l || l.shape !== shape) throw new Error(`burgee rules: no ${shape} list named ${name}`);
    return l;
  };
  return {
    signalFacts<K extends string>(names: readonly K[]): Record<K, SignalFact> {
      const have = Object.keys(facts);
      if (have.length !== names.length || names.some((n, i) => have[i] !== n)) throw new Error("burgee rules: the base set's signals differ from the mapping's");
      return facts as Record<K, SignalFact>;
    },
    pattern(name) {
      const p = r.patterns[name];
      if (!p) throw new Error(`burgee rules: no pattern named ${name}`);
      return new RegExp(p.source, p.flags);
    },
    words: (name) => [...(list(name, "words") as Extract<PennantList, { shape: "words" }>).values],
    text: (name) => (list(name, "text") as Extract<PennantList, { shape: "text" }>).value,
    pairs: (name) => (list(name, "pairs") as Extract<PennantList, { shape: "pairs" }>).values,
    keyedWords: (name) => (list(name, "keyed-words") as Extract<PennantList, { shape: "keyed-words" }>).values,
    opening: r.opening.map((o) => [new RegExp(o.source, o.flags), o.signal] as const),
  };
}

/* The published JSON Schema of a Pennant file (the base set or an update pack). scripts/pennant.mjs --write writes it to
   pennant.schema.json; a test keeps the two equal. The checks above are the ones that count: they also test what a
   schema cannot (patterns compile, ATT&CK IDs are on burgee's list, a pack only raises). */
export function pennantJsonSchema(): Record<string, unknown> {
  const credit = { type: "object", additionalProperties: false, required: ["by", "url"], properties: { by: { type: "string", minLength: 1, maxLength: 200, description: "Who published the research or article." }, url: { type: "string", pattern: "^https://", description: "A link to the research or article (not a social network post)." }, for: { type: "string", maxLength: 300 } } };
  const credits = { type: "array", minItems: 1, items: { $ref: "#/$defs/credit" } };
  const axis = { type: "integer", minimum: 0, maximum: 3 };
  const scores = { type: "object", additionalProperties: false, properties: Object.fromEntries(SCORE_AXES.map((a) => [a, axis])) };
  const checks = { type: "object", additionalProperties: false, properties: Object.fromEntries(CHECK_NAMES.map((c) => [c, { const: true }])) };
  const extend = { enum: ["fixed", "add"] };
  const kase = { type: "object", additionalProperties: false, required: ["command", "expect"], properties: { command: { type: "string", minLength: 1 }, expect: { enum: [1, 2, 3] } } };
  const cases = { type: "array", minItems: 1, items: kase };
  const name = "^[A-Z][A-Z0-9_]*$";
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://github.com/johndfowler/burgee/blob/main/pennant.schema.json",
    title: "burgee Pennant",
    description: "burgee's rules as data: the built-in base set, or an update pack (Pennant) that only adds or raises rules.",
    $defs: { credit, scores, checks },
    oneOf: [
      {
        title: "base set",
        type: "object",
        additionalProperties: false,
        required: ["format", "pennant", "title", "signals", "patterns", "lists", "opening"],
        properties: {
          $schema: { type: "string" }, format: { const: PENNANT_FORMAT }, pennant: { const: "base" }, title: { type: "string" },
          notes: { type: "array", items: { type: "string" } }, credits,
          signals: { type: "object", additionalProperties: { type: "object", additionalProperties: false, required: ["scores", "means", "attack"], properties: { scores: { $ref: "#/$defs/scores" }, checks: { $ref: "#/$defs/checks" }, means: { type: "string", minLength: 1 }, attack: { type: "array", uniqueItems: true, items: { type: "string", pattern: "^T\\d{4}(\\.\\d{3})?$" } }, credits } } },
          patterns: { type: "object", propertyNames: { pattern: name }, additionalProperties: { type: "object", additionalProperties: false, required: ["source", "flags", "extend"], properties: { source: { type: "string", minLength: 1 }, flags: { type: "string", pattern: "^[dgimsuvy]*$" }, extend, credits } } },
          lists: { type: "object", propertyNames: { pattern: name }, additionalProperties: { type: "object", required: ["shape", "extend"], properties: { shape: { enum: ["words", "text", "pairs", "keyed-words"] }, values: { type: "array" }, value: { type: "string" }, extend, credits } } },
          opening: { type: "array", items: { type: "object", additionalProperties: false, required: ["source", "flags", "signal"], properties: { source: { type: "string" }, flags: { type: "string" }, signal: { type: "string" } } } },
        },
      },
      {
        title: "update pack",
        type: "object",
        additionalProperties: false,
        required: ["format", "pennant", "title", "notes", "changes"],
        properties: {
          $schema: { type: "string" }, format: { const: PENNANT_FORMAT },
          pennant: { type: "string", pattern: "^PN-\\d{4}-W(0[1-9]|[1-4]\\d|5[0-3])(\\.[1-9]\\d{0,2})?$", description: "PN-<ISO year>-W<ISO week>; .<n> marks an urgent drop in that week." },
          title: { type: "string" }, notes: { type: "array", minItems: 1, items: { type: "string" } }, credits,
          changes: {
            type: "array", minItems: 1,
            items: {
              oneOf: [
                { type: "object", additionalProperties: false, required: ["op", "signal", "cases"], properties: { op: { const: "raise-signal" }, signal: { type: "string" }, scores: { $ref: "#/$defs/scores" }, checks: { $ref: "#/$defs/checks" }, attack: { type: "array", items: { type: "string" } }, credits, cases } },
                { type: "object", additionalProperties: false, required: ["op", "pattern", "source", "cases"], properties: { op: { const: "add-pattern" }, pattern: { type: "string", pattern: name }, source: { type: "string", minLength: 1 }, credits, cases } },
                { type: "object", additionalProperties: false, required: ["op", "list", "values", "cases"], properties: { op: { const: "add-words" }, list: { type: "string", pattern: name }, values: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } }, credits, cases } },
              ],
            },
          },
        },
      },
    ],
  };
}
