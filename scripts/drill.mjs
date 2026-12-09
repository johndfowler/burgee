// burgee drill: replays the bundled attack-chain corpus through the real scorer and the policy dial.
// Offline and deterministic: no model, no network, no clock. Exits 1 on any miss.
//   pnpm build && pnpm drill            (scorecard)
//   pnpm drill -- --verbose             (every variant and signal)
import { readFileSync, readdirSync } from "node:fs";
import { runDrill, formatScorecard } from "../packages/core/dist/index.js";
import { applyScopes } from "../packages/proxy/dist/index.js";

const dir = new URL("../packages/core/drill/", import.meta.url);
const cases = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().flatMap((f) => JSON.parse(readFileSync(new URL(f, dir), "utf8")));
const dial = (tier, facts, signals, cfg) => applyScopes(tier, facts, signals, { preset: cfg.preset, scopes: cfg.scopes, cwd: cfg.cwd, realpath: cfg.realpath }).tier;
const report = runDrill(cases, { dial });
process.stdout.write(formatScorecard(report, { verbose: process.argv.includes("--verbose") }));
process.exit(report.ok ? 0 : 1);
