// The drill corpus and its intent tokens, shared by scripts/drill.mjs, scripts/demo.mjs, and scripts/attack-map.mjs.
// Reads files in this repository only. No model, no network.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drillIntent } from "../../packages/proxy/dist/dial.js";

export const DRILL_DIR = new URL("../../packages/core/drill/", import.meta.url);
/* Every case file in one folder of the corpus, in file-name order. */
export const loadCases = (d) => readdirSync(d).filter((f) => f.endsWith(".json")).sort().flatMap((f) => JSON.parse(readFileSync(new URL(f, d), "utf8")));
/* drill/*.json, then the declared-plan cases in drill/plans/ (they need the plan-aware dial). */
export const coreCases = () => [...loadCases(DRILL_DIR), ...loadCases(new URL("plans/", DRILL_DIR))];

/* Signed intent tokens (drill/plans/intent-tokens.json, intent-replay.json): verified offline against the fixture's
   public key and each case's pretend clock, then claimed in a local record of used token ids, with the same code the
   gate runs (drillIntent). Each case gets a fresh record in a temporary folder, removed before this returns. A case
   that cannot be checked goes to onError when given (the drill reports it and exits 2); otherwise it throws. */
export async function caseIntents(cases, { prefix = "burgee-drill-replay-", onError } = {}) {
  const fixtures = JSON.parse(readFileSync(new URL("fixtures/intent-tokens.json", DRILL_DIR), "utf8"));
  const intents = new Map();
  const scratch = mkdtempSync(join(tmpdir(), prefix));
  try {
    for (const c of cases) {
      if (!c.config?.intentToken) continue;
      try { intents.set(c.id, await drillIntent(c.config, fixtures, scratch)); }
      catch (e) { if (!onError) throw e; onError(c, e); }
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  return intents;
}
