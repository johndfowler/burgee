/* burgee.json: validated with Zod, strict (unknown keys are an error, so a typo never silently loosens the gate). */
import { readFileSync, existsSync } from "node:fs";
import { z } from "zod";
import { DEFAULT_BUDGET, isFullAccessMode, type BudgetConfig, type PolicyConfig } from "./core/index.js";

export const DEFAULT_REMOTE_URL = "https://mcp.johndfowler.com/mcp";

const httpsOrLoopback = z.string().url().refine((u) => {
  const url = new URL(u);
  return url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
}, "must be https, or http on a loopback address");

const points = z.number().int().min(0).max(1_000_000);

export const ConfigSchema = z.strictObject({
  $schema: z.string().optional(),
  budget: z.strictObject({
    cap: points.default(DEFAULT_BUDGET.cap),
    points: z.strictObject({ "1": points.default(DEFAULT_BUDGET.points[1]), "2": points.default(DEFAULT_BUDGET.points[2]) }).default({ "1": DEFAULT_BUDGET.points[1], "2": DEFAULT_BUDGET.points[2] }),
  }).default({ cap: DEFAULT_BUDGET.cap, points: { "1": DEFAULT_BUDGET.points[1], "2": DEFAULT_BUDGET.points[2] } }),
  whenNoPerson: z.enum(["deny", "forward"]).default("deny"),
  allowAlways: z.enum(["downgrade", "pass"]).default("downgrade"),
  routineCommands: z.array(z.string().min(1).max(200)).max(200).default([]),
  /* Let the agent run in a mode that skips permission questions (full access, yolo, bypass). Off by default: burgee refuses. */
  allowFullAccess: z.boolean().default(false),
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
  /* Optional remote Tier-2 approval webhook (for example durable Vercel Workflow + Chat SDK approvals). */
  approvals: z.strictObject({
    url: httpsOrLoopback,
    timeoutMs: z.number().int().min(1000).max(86_400_000).default(14_400_000),
  }).optional(),
  /* Optional non-blocking decision/notice sink (for example Vercel Queues ingestion). Closed-set attributes only. */
  events: z.strictObject({
    url: httpsOrLoopback,
    timeoutMs: z.number().int().min(100).max(30_000).default(2000),
  }).optional(),
}).refine((c) => c.budget.points["2"] >= c.budget.points["1"], { message: "budget.points.2 must be at least budget.points.1", path: ["budget", "points"] });

export type GateConfig = z.infer<typeof ConfigSchema>;

export function parseConfig(input: unknown): GateConfig {
  return ConfigSchema.parse(input ?? {});
}

/* Reads a config file. A missing file means defaults; a bad file is an error (fail closed, never fail open). */
export function loadConfig(path?: string): GateConfig {
  if (!path) return parseConfig({});
  if (!existsSync(path)) throw new Error(`burgee: config file not found: ${path}`);
  return parseConfig(JSON.parse(readFileSync(path, "utf8")));
}

export function budgetOf(c: GateConfig): BudgetConfig {
  return { cap: c.budget.cap, points: { 1: c.budget.points["1"], 2: c.budget.points["2"] } };
}

export function policyOf(c: GateConfig): PolicyConfig {
  return { budget: budgetOf(c), whenNoPerson: c.whenNoPerson, deletesInARow: c.tripwire.deletesInARow };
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
