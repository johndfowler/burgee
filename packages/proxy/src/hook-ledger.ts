/* The hooks' decision ledger (#241, docs/adr/0023): one signed record per pre-action hook call, in the gate's ledger
   format, so --verify-ledger, --anchor, and burgee ledger export work on it.

   A hook call is its own process, and several can run at once, so each takes a lock file (<ledger>.lock), opens the
   ledger, appends one record, and lets go. The gate holds its place in its own file in memory for a whole run, so the
   hooks write a file of their own beside it: decisions.jsonl gives decisions.hooks.jsonl, signed with the same keys.

   The ledger is a record, not a control: a call's answer is made before this runs and never depends on it. When the
   record cannot be written, hookMain says so on stderr. */
import { hostname, userInfo } from "node:os";
import type { GateConfig } from "./config.js";
import { openLedger, receiptIdentity, type LedgerDecision } from "./ledger.js";
import { dropLock, takeLock } from "./locked-file.js";
import { appliedPennants } from "./pennants.js";
import { VERSION } from "./telemetry.js";

/* How long a call waits for another one to finish its record. Short, because a lock left by a killed hook is never
   broken automatically (locked-file.ts), and every call would wait this long until a person removes it. */
export const HOOK_LEDGER_WAIT_MS = 2000;
export const hookLedgerLockOf = (path: string): string => path + ".lock";

export type HookRecord = { paths: { path: string; keyFile: string }; decision: LedgerDecision; params: unknown };

export function appendHookRecord(r: HookRecord, cfg: GateConfig): void {
  const settings = cfg.ledger || undefined;
  const lock = hookLedgerLockOf(r.paths.path);
  const fd = takeLock(lock, HOOK_LEDGER_WAIT_MS);
  try {
    const ledger = openLedger({
      ...r.paths, version: VERSION, checkPrior: false, pennants: appliedPennants(),
      ...(settings?.checkpointEvery ? { checkpointEvery: settings.checkpointEvery } : {}),
      ...(settings?.rotateEvery ? { rotateEvery: settings.rotateEvery } : {}),
    });
    let user = "unknown";
    try { user = userInfo().username; } catch { /* no user name: a fixed label, as in the gate */ }
    ledger.append({
      ...r.decision,
      paramsHash: ledger.hashParams!(r.params),
      ...receiptIdentity({ principal: settings?.principal ?? user, uid: process.getuid?.() ?? "na", host: hostname(), role: { preset: cfg.preset, scopes: cfg.scopes, plan: cfg.plan ?? null } }),
    });
  } finally { dropLock(fd, lock); }
}
