// burgee drill: replays the bundled attack-chain corpus through the real scorer and the policy dial.
// A regression suite: the cases were written alongside the rules, so it measures regressions, not detection (see scripts/heldout.mjs).
// Offline and deterministic: no model, no network, no clock. Exits 1 on any miss. CI runs it on every push.
//   pnpm build && pnpm drill            (scorecard)
//   pnpm drill -- --verbose             (every variant and signal)
//   pnpm drill -- --case nemesiis       (only the cases whose id starts with this)
import { readFileSync, readdirSync } from "node:fs";
import { runDrill, formatScorecard } from "../packages/core/dist/index.js";
import { applyScopes } from "../packages/proxy/dist/index.js";

const dir = new URL("../packages/core/drill/", import.meta.url);
const all = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().flatMap((f) => JSON.parse(readFileSync(new URL(f, dir), "utf8")));
const ci = process.argv.indexOf("--case");
const only = ci > 0 ? process.argv[ci + 1] : undefined;
const cases = only ? all.filter((c) => c.id.startsWith(only)) : all;
if (only && !cases.length) { process.stderr.write(`burgee drill: no case id starts with "${only}"\n`); process.exit(2); }
const dial = (tier, facts, signals, cfg) => applyScopes(tier, facts, signals, { preset: cfg.preset, scopes: cfg.scopes, cwd: cfg.cwd, realpath: cfg.realpath }).tier;
const report = runDrill(cases, { dial });
process.stdout.write(formatScorecard(report, { verbose: process.argv.includes("--verbose") }));
process.exit(report.ok ? 0 : 1);
