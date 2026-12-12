/* The intent token check for one drill case, shared by scripts/drill.mjs, scripts/demo.mjs, and the tests, so all three
   verify a case's token the same way the gate does: verifyIntentToken (jose, offline, the fixture's public key and the
   case's pretend clock), then claimIntentToken in a local record of used token ids. Each case gets a fresh record in
   its own folder under scratch (the caller makes and removes scratch). A case may name earlier runs (replay.before:
   fixture tokens claimed first) or a record burgee cannot use (replay.store: "corrupt", "locked", or "none").
   The token check (jose) loads on the first case that has a token, so the light dial entry stays light. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JSONWebKeySet } from "jose";
import type { IntentAlgorithm, IntentResult } from "./intent-token.js";
import { claimIntentToken, replayLockOf, replayStoreNextTo } from "./intent-replay.js";

export type DrillTokenFixtures = { issuer: string; audience: string; keys: JSONWebKeySet; gateJkt: string; tokens: Record<string, string> };
export type DrillIntentConfig = {
  token: string;
  algorithms?: IntentAlgorithm[];
  requireCnf?: boolean;
  replay?: { before?: string[]; store?: "corrupt" | "locked" | "none" };
};

export async function drillIntent(cfg: { now?: string; plan?: { outside?: "ask" | "note" }; intentToken?: unknown }, fixtures: DrillTokenFixtures, scratch: string): Promise<IntentResult> {
  const t = cfg.intentToken as DrillIntentConfig;
  if (!t || typeof t.token !== "string") throw new Error("intentToken needs a token name");
  const now = Date.parse(cfg.now ?? "");
  if (!Number.isFinite(now)) throw new Error("a case with an intent token needs now");
  const replay = t.replay ?? {};
  if (replay.store !== undefined && !["corrupt", "locked", "none"].includes(replay.store)) throw new Error("replay.store must be corrupt, locked, or none");
  const { DEFAULT_INTENT_ALGORITHMS, verifyIntentToken } = await import("./intent-token.js");
  const verify = (name: string) => {
    const raw = fixtures.tokens[name];
    if (raw === undefined) throw new Error(`no fixture token named "${name}"`);
    return verifyIntentToken(raw, {
      issuer: fixtures.issuer, audience: fixtures.audience, keys: fixtures.keys, algorithms: t.algorithms ?? DEFAULT_INTENT_ALGORITHMS,
      maxLifetimeSeconds: 3600, clockToleranceSeconds: 0, requireCnf: t.requireCnf ?? true, bindingJkt: fixtures.gateJkt, now,
      ...(cfg.plan?.outside ? { outside: cfg.plan.outside } : {}),
    });
  };
  const store = replay.store === "none" ? undefined : replayStoreNextTo(join(mkdtempSync(join(scratch, "case-")), "decisions.jsonl"));
  /* lockWaitMs 0: the drill never waits on a clock. */
  const claim = async (name: string) => claimIntentToken(await verify(name), { file: store, now, clockToleranceSeconds: 0, lockWaitMs: 0 });
  for (const earlier of replay.before ?? []) {
    const r = await claim(earlier);
    if (r.status !== "verified") throw new Error(`earlier run "${earlier}" was not verified (${r.reason})`);
  }
  if (replay.store === "corrupt") writeFileSync(store!, "{ not a replay store");
  if (replay.store === "locked") writeFileSync(replayLockOf(store!), "1\n");
  return claim(t.token);
}
