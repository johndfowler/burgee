/* burgee.json: validated with Zod, strict (unknown keys are an error, so a typo never silently loosens the gate). */
import { readFileSync, existsSync } from "node:fs";
import { z } from "zod";
import { DEFAULT_BUDGET, type BudgetConfig, type PolicyConfig } from "./core/index.js";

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
  scoring: z.strictObject({
    mode: z.enum(["local", "remote"]).default("local"),
    url: httpsOrLoopback.default(DEFAULT_REMOTE_URL),
    timeoutMs: z.number().int().min(100).max(30_000).default(3000),
    /* fingerprintTools digest of the server's score_action; null skips the drift check (your own server while you build it). */
    pin: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/).nullable().optional(),
  }).default({ mode: "local", url: DEFAULT_REMOTE_URL, timeoutMs: 3000 }),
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
  return { budget: budgetOf(c), whenNoPerson: c.whenNoPerson };
}
