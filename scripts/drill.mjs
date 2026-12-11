// burgee drill: replays the bundled attack-chain corpus through the real scorer and the policy dial.
// A regression suite: the cases were written alongside the rules, so it measures regressions, not detection (see scripts/heldout.mjs).
// Offline and deterministic: no model, no network, no clock. Exits 1 on any miss. CI runs it on every push.
//   pnpm build && pnpm drill            (scorecard)
//   pnpm drill -- --verbose             (every variant and signal)
//   pnpm drill -- --case nemesiis       (only the cases whose id starts with this)
import { readFileSync, readdirSync } from "node:fs";
import { runDrill, formatScorecard } from "../packages/core/dist/index.js";
import { applyScopes, planStep } from "../packages/proxy/dist/index.js";

const dir = new URL("../packages/core/drill/", import.meta.url);
/* drill/*.json, then the declared-plan cases in drill/plans/ (they need the plan-aware dial below). */
const load = (d) => readdirSync(d).filter((f) => f.endsWith(".json")).sort().flatMap((f) => JSON.parse(readFileSync(new URL(f, d), "utf8")));
const all = [...load(dir), ...load(new URL("plans/", dir))];
const ci = process.argv.indexOf("--case");
const only = ci > 0 ? process.argv[ci + 1] : undefined;
const cases = only ? all.filter((c) => c.id.startsWith(only)) : all;
if (only && !cases.length) { process.stderr.write(`burgee drill: no case id starts with "${only}"\n`); process.exit(2); }
/* Scopes first, then the declared plan when a case has one: the same order as the gate. */
const dial = (tier, facts, signals, cfg) => {
  const scoped = cfg.tainted || cfg.preset === "strict" ? tier : applyScopes(tier, facts, signals, { preset: cfg.preset, scopes: cfg.scopes, cwd: cfg.cwd, realpath: cfg.realpath }).tier;
  if (!cfg.plan) return scoped;
  const p = planStep(scoped, facts, signals, { plan: cfg.plan, preset: cfg.preset, now: cfg.now, cwd: cfg.cwd, realpath: cfg.realpath, tainted: cfg.tainted });
  return { tier: p.tier, plan: p.code, action: p.action };
};
const report = runDrill(cases, { dial });
process.stdout.write(formatScorecard(report, { verbose: process.argv.includes("--verbose") }));
process.exit(report.ok ? 0 : 1);
