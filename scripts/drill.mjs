// burgee drill: replays the bundled attack-chain corpus through the real scorer and the policy dial.
// A regression suite: the cases were written alongside the rules, so it measures regressions, not detection (see scripts/heldout.mjs).
// Offline and deterministic: no model, no network, no clock. Exits 1 on any miss. CI runs it on every push. It writes
// only a temporary folder (the intent token replay records), removed before it prints.
//   pnpm build && pnpm drill            (scorecard)
//   pnpm drill -- --verbose             (every variant and signal)
//   pnpm drill -- --case nemesiis       (only the cases whose id starts with this)
//   pnpm drill -- --framework acsc-agentic   (a gate test record: burgee's own mapping of a published guidance to
//                                             its features and drill cases; not a compliance claim. Maps live in
//                                             packages/core/drill/frameworks/. Runs every case; exits 1 on a miss.)
//   pnpm drill -- --framework attack-enterprise   (burgee's own mapping of every MITRE ATT&CK Enterprise technique and
//                                             sub-technique to a status, plus its drills in drill/attack-enterprise/
//                                             and a ranked list of pressure points. Not MITRE-reviewed; not a coverage
//                                             or detection claim. Reads the vendored, pinned ATT&CK list; never fetches.)
//   pnpm drill -- --framework csa-maestro   (burgee's own mapping of the threats in CSA's MAESTRO agentic AI threat
//                                             modeling framework, seven layers plus cross-layer; not CSA-reviewed)
//   pnpm drill -- --framework csa-aicm      (burgee's own mapping of the 247 controls in CSA's AI Controls Matrix v1.1;
//                                             most are organizational and not covered; not CSA-reviewed)
//   pnpm drill -- --case attack-t1003         (only the ATT&CK drills whose id starts with this)
// Everything here reads files in this repository. No model, no network: a test runs it with fetch and sockets refused.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDrill, formatScorecard, runFramework, formatFrameworkRecord } from "../packages/core/dist/index.js";
import { applyScopes, drillIntent, planStep } from "../packages/proxy/dist/index.js";

const dir = new URL("../packages/core/drill/", import.meta.url);
/* drill/*.json, then the declared-plan cases in drill/plans/ (they need the plan-aware dial below). */
const load = (d) => readdirSync(d).filter((f) => f.endsWith(".json")).sort().flatMap((f) => JSON.parse(readFileSync(new URL(f, d), "utf8")));
const all = [...load(dir), ...load(new URL("plans/", dir))];
const ci = process.argv.indexOf("--case");
const only = ci > 0 ? process.argv[ci + 1] : undefined;
const fi = process.argv.indexOf("--framework");
const framework = fi > 0 ? process.argv[fi + 1] : undefined;
const frameworks = new URL("frameworks/", dir);
const known = readdirSync(frameworks).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
if (fi > 0 && (!framework || !known.includes(framework))) { process.stderr.write(`burgee drill: unknown framework "${framework ?? ""}". Known: ${known.join(", ")}\n`); process.exit(2); }
if (framework && only) { process.stderr.write("burgee drill: --framework runs every case; leave out --case\n"); process.exit(2); }
const map = framework ? JSON.parse(readFileSync(new URL(`${framework}.json`, frameworks), "utf8")) : undefined;
/* A map may add a drill folder of its own (the ATT&CK drills); plain `pnpm drill` stays the core corpus. */
if (map?.corpus) all.push(...load(new URL(`${map.corpus}/`, dir)));
/* --case reaches the ATT&CK drills too: pnpm drill -- --case attack-t1003 */
else if (only?.startsWith("attack-")) all.push(...load(new URL("attack-enterprise/", dir)));
const cases = only ? all.filter((c) => c.id.startsWith(only)) : all;
if (only && !cases.length) { process.stderr.write(`burgee drill: no case id starts with "${only}"\n`); process.exit(2); }
/* Scopes first, then the declared plan when a case has one: the same order as the gate. */
const dial = (tier, facts, signals, cfg) => {
  const scoped = cfg.tainted || cfg.preset === "strict" ? tier : applyScopes(tier, facts, signals, { preset: cfg.preset, scopes: cfg.scopes, cwd: cfg.cwd, realpath: cfg.realpath }).tier;
  if (!cfg.plan) return scoped;
  const p = planStep(scoped, facts, signals, { plan: cfg.plan, preset: cfg.preset, now: cfg.now, cwd: cfg.cwd, realpath: cfg.realpath, tainted: cfg.tainted });
  return { tier: p.tier, plan: p.code, action: p.action, stepUp: p.stepUp };
};
/* Signed intent tokens (drill/plans/intent-tokens.json, intent-replay.json): verified here, offline, against the
   fixture's public key and the case's pretend clock, then claimed in a local record of used token ids, with the same
   code the gate runs (drillIntent: verifyIntentToken with jose, then claimIntentToken). Each case gets a fresh record in
   a temporary folder, removed before the scorecard prints. The core only sees the result. */
const fixtures = JSON.parse(readFileSync(new URL("fixtures/intent-tokens.json", dir), "utf8"));
const intents = new Map();
const scratch = mkdtempSync(join(tmpdir(), "burgee-drill-replay-"));
try {
  for (const c of cases) {
    if (!c.config?.intentToken) continue;
    try { intents.set(c.id, await drillIntent(c.config, fixtures, scratch)); }
    catch (e) { process.stderr.write(`burgee drill: ${c.id}: ${e.message}\n`); process.exitCode = 2; }
  }
} finally { rmSync(scratch, { recursive: true, force: true }); }
if (process.exitCode === 2) process.exit(2);
const report = runDrill(cases, { dial, intent: (c) => intents.get(c.id) });
const verbose = process.argv.includes("--verbose");
const root = new URL("../", import.meta.url);
const record = framework ? runFramework(map, report, { testExists: (p) => existsSync(new URL(p, root)) }) : undefined;
/* exitCode, not exit(): a long record piped to another program (| less, | tail) must be written out in full first. */
if (framework) {
  process.stdout.write(formatFrameworkRecord(record, { verbose }));
  process.exitCode = record.ok ? 0 : 1;
} else {
  process.stdout.write(formatScorecard(report, { verbose }));
  process.exitCode = report.ok ? 0 : 1;
}
