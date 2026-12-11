/* burgee.json: validated with Zod, strict (unknown keys are an error, so a typo never silently loosens the gate). */
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { DEFAULT_BUDGET, TOOL_KINDS, isFullAccessMode, type BudgetConfig, type Plan, type PolicyConfig } from "./core/index.js";

export const DEFAULT_REMOTE_URL = "https://mcp.johndfowler.com/mcp";

const httpsOrLoopback = z.string().url().refine((u) => {
  const url = new URL(u);
  return url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
}, "must be https, or http on a loopback address");

const points = z.number().int().min(0).max(1_000_000);

/* A scratch path: a glob relative to the repo (./tmp/**, build/**). Never absolute, never climbing out with "..",
   never starting with a wildcard (so "**" cannot declare the whole repo scratch). */
const scratchGlob = z.string().min(1).max(200).refine((g) => {
  const n = g.replace(/^(\.\/)+/, "");
  if (!n || n.startsWith("/") || n.startsWith("~") || n.includes("\\") || /^[A-Za-z]:/.test(n) || n.includes("$")) return false;
  const parts = n.split("/");
  return !parts.includes("..") && !parts.includes(".") && !/[*?[\]{}]/.test(parts[0]!);
}, "must be a glob relative to the repo, such as ./tmp/**: not absolute, no \"..\", and not starting with a wildcard");
/* A throwaway branch glob (feat/*, scratch/**). Never a bare wildcard, never main or master. */
const branchGlob = z.string().min(1).max(200).refine((g) => !/^[*?[{]/.test(g) && !/\.\./.test(g) && !/^(main|master)$/.test(g),
  "must be a branch name or glob that starts with a fixed prefix, such as feat/*");
/* A host name or address matched exactly (no wildcards). */
const hostName = z.string().min(1).max(253).regex(/^(\[?[0-9a-fA-F:]+\]?|[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)$/, "must be a host name or address, without wildcards");

/* A command prefix in a plan: plain words, no shell operators or expansions (a prefix is matched word by word). */
const commandPrefix = z.string().min(1).max(200).refine((c) => c.trim().length > 0 && !/[;&|<>()$`\\'"*?[\]{}~\n]/.test(c),
  "must be plain words, such as \"rm -rf\" or \"npm test\": no quotes, operators, wildcards, or $");

/* One allowed action in a declared plan. At least one of kinds or commands. */
export const PlanActionSchema = z.strictObject({
  kinds: z.array(z.enum(TOOL_KINDS)).max(16).optional(),
  commands: z.array(commandPrefix).max(100).optional(),
  paths: z.array(scratchGlob).max(100).optional(),
  branches: z.array(branchGlob).max(100).optional(),
  hosts: z.array(hostName).max(100).optional(),
}).refine((a) => (a.kinds?.length ?? 0) + (a.commands?.length ?? 0) > 0, "a plan action needs kinds or commands");

/* An ISO 8601 date and time with a zone (2026-12-11T18:00:00Z or 2026-12-11T13:00:00-05:00). */
const isoWithZone = z.iso.datetime({ offset: true });

/* A plan envelope file, written by a translation step outside burgee (a person, a script, or a model) for one task.
   Plain JSON in this version: burgee checks its shape, not who wrote it. Signed intent tokens are a next step. */
export const PlanEnvelopeSchema = z.strictObject({
  typ: z.literal("burgee-plan+json"),
  /* A short label for the task, for the person reading the file. burgee never sends it anywhere. */
  task: z.string().max(500).optional(),
  /* When the plan stops counting. Like the exp claim of an intent token: bound it to how long the task should take. */
  expires_at: isoWithZone.optional(),
  actions: z.array(PlanActionSchema).min(1).max(200),
});
export type PlanEnvelope = z.infer<typeof PlanEnvelopeSchema>;

export const PRESETS = ["strict", "standard", "relaxed"] as const;

export const ConfigSchema = z.strictObject({
  $schema: z.string().optional(),
  budget: z.strictObject({
    cap: points.default(DEFAULT_BUDGET.cap),
    points: z.strictObject({ "1": points.default(DEFAULT_BUDGET.points[1]), "2": points.default(DEFAULT_BUDGET.points[2]) }).default({ "1": DEFAULT_BUDGET.points[1], "2": DEFAULT_BUDGET.points[2] }),
  }).default({ cap: DEFAULT_BUDGET.cap, points: { "1": DEFAULT_BUDGET.points[1], "2": DEFAULT_BUDGET.points[2] } }),
  whenNoPerson: z.enum(["deny", "forward"]).default("deny"),
  allowAlways: z.enum(["downgrade", "pass"]).default("downgrade"),
  routineCommands: z.array(z.string().min(1).max(200)).max(200).default([]),
  /* The dial. "standard" (default) is today's behavior. "strict" ignores routineCommands and scopes and always turns
     "allow for this session" into "allow once". "relaxed" also lets scopes cover force pushes to throwaway branches. */
  preset: z.enum(PRESETS).default("standard"),
  /* Declared places where a tier 2 step may drop to tier 1 (standard and relaxed only). Tier 3 never moves. */
  scopes: z.strictObject({
    paths: z.array(scratchGlob).max(100).default([]),
    branches: z.array(branchGlob).max(100).default([]),
    hosts: z.array(hostName).max(100).default([]),
  }).default({ paths: [], branches: [], hosts: [] }),
  /* A declared plan for one task (just-in-time, task-scoped permission). Inline actions, or an envelope file (relative to
     burgee.json), not both. Inside the plan a tier 2 step may drop to tier 1 like a scope; outside it a tier 1 step asks
     a person (outside: "ask") or is only marked (outside: "note"). Tier 3 never moves. Off when absent. */
  plan: z.strictObject({
    actions: z.array(PlanActionSchema).max(200).optional(),
    envelope: z.string().min(1).max(500).optional(),
    expiresAt: isoWithZone.optional(),
    outside: z.enum(["ask", "note"]).default("ask"),
  }).refine((p) => (p.actions !== undefined) !== (p.envelope !== undefined), "plan needs actions or envelope, not both")
    .refine((p) => p.envelope === undefined || p.expiresAt === undefined, "with an envelope, the expiry comes from the envelope's expires_at")
    .optional(),
  /* Let the agent run in a mode that skips permission questions (full access, yolo, bypass). Off by default: burgee refuses. */
  allowFullAccess: z.boolean().default(false),
  /* Self-check (integrity.ts): pin the SHA-256 of burgee's own settings and program files at start, check them before
     each decision, and refuse every action once one changed. On by default. false turns it off (this file is pinned too,
     so turning it off takes a restart). */
  selfCheck: z.boolean().default(true),
  /* No status line and no one-line notes on stderr. Same as --quiet or BURGEE_QUIET=1. */
  quiet: z.boolean().default(false),
  /* After this many deletes in a row, refuse every further delete in the session. null turns the tripwire off. */
  tripwire: z.strictObject({ deletesInARow: z.number().int().min(1).max(10_000).nullable().default(5) }).default({ deletesInARow: 5 }),
  /* An action the agent ran without asking. Tier 2 and up is always reported; from haltAtTier up the session is stopped. null: report only. */
  unasked: z.strictObject({ haltAtTier: z.union([z.literal(2), z.literal(3)]).nullable().default(3) }).default({ haltAtTier: 3 }),
  scoring: z.strictObject({
    mode: z.enum(["local", "remote"]).default("local"),
    url: httpsOrLoopback.default(DEFAULT_REMOTE_URL),
    timeoutMs: z.number().int().min(100).max(30_000).default(3000),
    /* fingerprintTools digest of the server's score_action; null skips the drift check (your own server while you build it). */
    pin: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/).nullable().optional(),
  }).default({ mode: "local", url: DEFAULT_REMOTE_URL, timeoutMs: 3000 }),
  /* Optional remote Tier-2 approval server (for example the viewer's durable Workflow approvals). Sends BURGEE_AGENT_TOKEN as a bearer token. */
  approvals: z.strictObject({
    url: httpsOrLoopback,
    timeoutMs: z.number().int().min(1000).max(86_400_000).default(14_400_000),
  }).optional(),
  /* Optional Workload Authorization Grant (draft-carleton-workload-authz-grant-02). When set, burgee exchanges the
     grant at tokenEndpoint for a short-lived access token and sends that, instead of BURGEE_AGENT_TOKEN, to the
     approval and event URLs; the session budget is kept per agent. No usable token means every remote approval is
     "reject" (never a fallback to the static token). */
  wag: z.strictObject({
    tokenEndpoint: httpsOrLoopback,
    /* RFC 8707 resource for the access token. Default: the origin of approvals.url (or events.url). */
    resource: httpsOrLoopback.optional(),
    /* Where the platform puts the grant: an environment variable (removed from the agent's environment) or a file. */
    assertionEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/).default("BURGEE_WAG_ASSERTION"),
    assertionFile: z.string().min(1).max(4096).optional(),
    scope: z.string().regex(/^[\x21\x23-\x5B\x5D-\x7E]+( [\x21\x23-\x5B\x5D-\x7E]+)*$/).max(1000).optional(),
    timeoutMs: z.number().int().min(100).max(30_000).default(5000),
  }).optional(),
  /* The decision ledger: a signed, hash-chained JSON Lines track record of every decision (see ledger.ts). Paths are
     relative to the working directory. keyFile defaults to <path>.key (created with mode 0600 on first use). false turns
     it off, even when --trace-file would otherwise turn it on. Absent: off, unless --ledger or --trace-file is given. */
  ledger: z.union([z.literal(false), z.strictObject({
    path: z.string().min(1).max(4096),
    keyFile: z.string().min(1).max(4096).optional(),
  })]).optional(),
  /* Optional non-blocking decision/notice sink (for example the viewer's POST /api/decisions). Closed-set attributes only. */
  events: z.strictObject({
    url: httpsOrLoopback,
    timeoutMs: z.number().int().min(100).max(30_000).default(2000),
  }).optional(),
}).refine((c) => c.budget.points["2"] >= c.budget.points["1"], { message: "budget.points.2 must be at least budget.points.1", path: ["budget", "points"] })
  .refine((c) => !c.wag || Boolean(c.wag.resource || c.approvals || c.events), { message: "wag needs approvals.url, events.url, or wag.resource", path: ["wag"] });

export type GateConfig = z.infer<typeof ConfigSchema>;

export function parseConfig(input: unknown): GateConfig {
  return ConfigSchema.parse(input ?? {});
}

/* Reads a config file. A missing file means defaults; a bad file is an error (fail closed, never fail open).
   A plan envelope is read here, relative to the config file, and folded into plan.actions and plan.expiresAt. */
export function loadConfig(path?: string): GateConfig {
  if (!path) return parseConfig({});
  if (!existsSync(path)) throw new Error(`burgee: config file not found: ${path}`);
  const cfg = parseConfig(JSON.parse(readFileSync(path, "utf8")));
  if (cfg.plan?.envelope !== undefined) {
    const file = envelopeFileOf(path, cfg.plan.envelope);
    const env = loadPlanEnvelope(file);
    cfg.plan = { outside: cfg.plan.outside, actions: env.actions, ...(env.expires_at ? { expiresAt: env.expires_at } : {}) };
  }
  return cfg;
}

/* Where a plan envelope named in burgee.json lives: relative to the settings file. */
export const envelopeFileOf = (configPath: string, envelope: string): string => resolve(dirname(configPath), envelope);

/* The envelope file a settings file names, or undefined. The command line tool guards it like burgee.json (tier 3 to change). */
export function planEnvelopePath(configPath: string | undefined): string | undefined {
  if (!configPath || !existsSync(configPath)) return undefined;
  const raw = JSON.parse(readFileSync(configPath, "utf8")) as { plan?: { envelope?: unknown } } | null;
  const e = raw?.plan?.envelope;
  return typeof e === "string" && e.length > 0 ? envelopeFileOf(configPath, e) : undefined;
}

/* Reads and checks a plan envelope file. A missing or malformed file is an error (fail closed). */
export function loadPlanEnvelope(file: string): PlanEnvelope {
  if (!existsSync(file)) throw new Error(`burgee: plan envelope not found: ${file}`);
  return PlanEnvelopeSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}

/* The plan the gate checks, or undefined when none is declared. An envelope must be loaded first (loadConfig does it). */
export function planOf(c: GateConfig): Plan | undefined {
  if (!c.plan) return undefined;
  if (c.plan.envelope !== undefined) throw new Error("burgee: plan.envelope was not loaded; read the settings with loadConfig");
  return {
    actions: c.plan.actions ?? [],
    outside: c.plan.outside,
    ...(c.plan.expiresAt ? { expiresAt: Date.parse(c.plan.expiresAt) } : {}),
  };
}

export function budgetOf(c: GateConfig): BudgetConfig {
  return { cap: c.budget.cap, points: { 1: c.budget.points["1"], 2: c.budget.points["2"] } };
}

/* The RFC 8707 resource a WAG access token is requested for. */
export function wagResourceOf(c: GateConfig): string | undefined {
  if (!c.wag) return undefined;
  if (c.wag.resource) return c.wag.resource;
  const url = c.approvals?.url ?? c.events?.url;
  return url ? new URL(url).origin : undefined;
}

export function policyOf(c: GateConfig): PolicyConfig {
  return { budget: budgetOf(c), whenNoPerson: c.whenNoPerson, deletesInARow: c.tripwire.deletesInARow };
}

/* What the preset leaves in force. strict turns off both ways a step can get less scrutiny. */
export function effectiveOf(c: GateConfig): { routineCommands: readonly string[]; allowAlways: "downgrade" | "pass"; scopes: { paths: readonly string[]; branches: readonly string[]; hosts: readonly string[] } } {
  if (c.preset === "strict") return { routineCommands: [], allowAlways: "downgrade", scopes: { paths: [], branches: [], hosts: [] } };
  return { routineCommands: c.routineCommands, allowAlways: c.allowAlways, scopes: c.scopes };
}

/* Flags that start an agent with its permission questions turned off. Returns the flag it found, or undefined.
   Covers fx (--full-access, --yolo) and the common spellings other agents use (--dangerously-skip-permissions,
   --permission-mode bypassPermissions, --approval-mode yolo, --ask-for-approval never, --sandbox danger-full-access). */
export function skipsPermissions(args: readonly string[]): string | undefined {
  const MODE_FLAG = /^--?(mode|permission-mode|permissions|approval-mode|approval-policy|ask-for-approval|a|sandbox|s)$/;
  const BAD_VALUE = (v: string) => isFullAccessMode(v) || /^never$/i.test(v);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") break;
    if (/^--?[A-Za-z]/.test(a)) {
      const eq = a.indexOf("=");
      if (eq > 0) { if (MODE_FLAG.test(a.slice(0, eq)) && BAD_VALUE(a.slice(eq + 1))) return a; if (isFullAccessMode(a.slice(0, eq))) return a; continue; }
      if (MODE_FLAG.test(a) && args[i + 1] !== undefined && BAD_VALUE(args[i + 1]!)) return `${a} ${args[i + 1]}`;
      if (/^--/.test(a) && isFullAccessMode(a)) return a;
    }
  }
  return undefined;
}

/* Where the ledger goes, or undefined when it is off. Order: --ledger, then burgee.json "ledger", then on by default
   beside a --trace-file (spans.jsonl -> spans.ledger.jsonl). "ledger": false always wins. */
export function ledgerPathsOf(c: GateConfig, flags: { ledger?: string; traceFile?: string }): { path: string; keyFile: string } | undefined {
  if (c.ledger === false) return undefined;
  const path = flags.ledger ?? c.ledger?.path ?? (flags.traceFile ? flags.traceFile.replace(/(\.jsonl|\.json)?$/, ".ledger.jsonl") : undefined);
  if (!path) return undefined;
  return { path, keyFile: c.ledger?.keyFile ?? path + ".key" };
}
