/* burgee drill: the drill and its framework records from the installed program, no clone of the repository needed.
     burgee drill [--framework <id>] [--case <prefix>] [--verbose]
     burgee drill --check [burgee.json]   (the framework manifest and the tier 3 check; framework-manifest.ts)
   Reads the corpus that ships inside @johndfowler/burgee-core (its drill/ folder), runs it through the same scorer and
   the same plan-aware dial the gate uses, and prints the same scorecard or record as `pnpm drill` in a clone, byte for
   byte. Offline and deterministic: no model, no network, no clock. It writes only a temporary folder for the intent
   token replay records, removed before it prints. Exit 0 when everything holds, 1 on a miss, 2 on a usage error.
   The installed program has no test files, so a record does not check that the test files a map cites exist (the
   repository's CI does). */
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatFrameworkRecord, formatScorecard, runDrill, runFramework, type DrillCase, type DrillIntent, type FrameworkMap } from "./core/index.js";
import { drillIntent, type DrillTokenFixtures } from "./drill-intent.js";
import { drillDial } from "./gate-step.js";

export type DrillIo = { out: (s: string) => void; err: (s: string) => void };
const USAGE = "Usage: burgee drill [--framework <id>] [--case <prefix>] [--verbose] | burgee drill --check [burgee.json]";

/* burgee drill --check burgee.json: the framework manifest and the tier 3 check (framework-manifest.ts). */
async function checkMain(configPath: string, io: DrillIo): Promise<number> {
  const { loadConfig } = await import("./config.js");
  const { checkManifest, formatManifest } = await import("./framework-manifest.js");
  let cfg;
  try { cfg = loadConfig(configPath); }
  catch (e) { io.err(`burgee drill: ${(e as Error).message.replace(/^burgee: /, "")}\n`); return 2; }
  const r = await checkManifest(cfg);
  io.out(formatManifest(r, configPath));
  return r.ok ? 0 : 1;
}

/* The corpus folder shipped with the core package: <core>/drill/, next to <core>/dist/index.js. */
export function drillDir(): string {
  return fileURLToPath(new URL("../drill/", import.meta.resolve("@johndfowler/burgee-core")));
}

const loadCases = (dir: string): DrillCase[] =>
  readdirSync(dir).filter((f) => f.endsWith(".json")).sort().flatMap((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as DrillCase[]);

/* drill/*.json, then the declared-plan cases in drill/plans/, the same order `pnpm drill` uses. */
export const coreCorpus = (dir = drillDir()): DrillCase[] => [...loadCases(dir), ...loadCases(join(dir, "plans"))];

/* The framework maps that ship with the core package, by id. */
export function knownFrameworks(dir = drillDir()): string[] {
  return readdirSync(join(dir, "frameworks")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
}

export const loadFramework = (id: string, dir = drillDir()): FrameworkMap => JSON.parse(readFileSync(join(dir, "frameworks", `${id}.json`), "utf8")) as FrameworkMap;

/* Each case with a signed intent token, verified and claimed the way the gate does, in a fresh temporary record. */
export async function intentsFor(cases: readonly DrillCase[], dir = drillDir()): Promise<Map<string, DrillIntent>> {
  const intents = new Map<string, DrillIntent>();
  if (!cases.some((c) => c.config?.intentToken)) return intents;
  const fixtures = JSON.parse(readFileSync(join(dir, "fixtures", "intent-tokens.json"), "utf8")) as DrillTokenFixtures;
  const scratch = mkdtempSync(join(tmpdir(), "burgee-drill-replay-"));
  try {
    for (const c of cases) if (c.config?.intentToken) intents.set(c.id, await drillIntent(c.config, fixtures, scratch) as DrillIntent);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  return intents;
}

/* The cases a framework record runs: the core corpus, plus the map's own drill folder when it names one. */
export function casesFor(map: FrameworkMap | undefined, dir = drillDir()): DrillCase[] {
  const all = coreCorpus(dir);
  if (map?.corpus) all.push(...loadCases(join(dir, map.corpus)));
  return all;
}

export async function drillMain(args: readonly string[], io: DrillIo): Promise<number> {
  const opt = (name: string) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1] ?? ""; };
  const known = new Set(["--framework", "--case", "--verbose", "--check"]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!known.has(a)) { io.err(`burgee drill: unknown option "${a}". ${USAGE}\n`); return 2; }
    if (a === "--check" && (args[i + 1] === undefined || args[i + 1]!.startsWith("--"))) continue;
    if (a !== "--verbose") i++;
  }
  if (args.includes("--check")) {
    if (args.includes("--framework") || args.includes("--case")) { io.err("burgee drill: --check runs the frameworks burgee.json lists; leave out --framework and --case\n"); return 2; }
    const next = args[args.indexOf("--check") + 1];
    return checkMain(next === undefined || next.startsWith("--") ? "burgee.json" : next, io);
  }
  const dir = drillDir();
  if (!existsSync(dir)) { io.err(`burgee drill: the drill corpus is missing (${dir}); reinstall @johndfowler/burgee-core\n`); return 2; }
  const framework = opt("--framework"), only = opt("--case"), verbose = args.includes("--verbose");
  const frameworks = knownFrameworks(dir);
  if (framework !== undefined && !frameworks.includes(framework)) { io.err(`burgee drill: unknown framework "${framework}". Known: ${frameworks.join(", ")}\n`); return 2; }
  if (framework !== undefined && only !== undefined) { io.err("burgee drill: --framework runs every case; leave out --case\n"); return 2; }
  const map = framework !== undefined ? loadFramework(framework, dir) : undefined;
  const all = casesFor(map, dir);
  if (!map && only?.startsWith("attack-")) all.push(...loadCases(join(dir, "attack-enterprise")));
  const cases = only !== undefined ? all.filter((c) => c.id.startsWith(only)) : all;
  if (only !== undefined && !cases.length) { io.err(`burgee drill: no case id starts with "${only}"\n`); return 2; }
  let intents: Map<string, DrillIntent>;
  try { intents = await intentsFor(cases, dir); }
  catch (e) { io.err(`burgee drill: ${(e as Error).message}\n`); return 2; }
  const report = runDrill(cases, { dial: drillDial, intent: (c) => intents.get(c.id) });
  if (map) {
    const record = runFramework(map, report);
    io.out(formatFrameworkRecord(record, { verbose }));
    return record.ok ? 0 : 1;
  }
  io.out(formatScorecard(report, { verbose }));
  return report.ok ? 0 : 1;
}
