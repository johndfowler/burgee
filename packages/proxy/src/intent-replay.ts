/* A local record of used intent tokens, so a signed intent token works for one burgee run and is refused after that.

   Why: an intent token is verified once, at start (intent-token.ts). Without a record, the same token could start any
   number of runs until it expired (the default maximum lifetime is one hour). The draft makes jti "REQUIRED: unique
   identifier for this specific Intent Token instance" (draft-chen-oauth-agent-intent-token-05, Section 2.2); a token
   without jti is already refused (missing_claim), so there is no fallback id. One token, one run is burgee's own local
   rule: the draft leaves single use to the authorization server, and burgee is not one.

   What is kept: a small JSON file, by default next to the decision ledger (<ledger>.intent-used.json), holding one entry
   per used token: the SHA-256 of its issuer and jti, and the time after which the token can no longer verify (exp plus
   the clock tolerance). Never the raw token, its claims, or the plan. Entries are pruned once that time has passed: a
   token past exp is refused as expired anyway.

   How it fails: closed. A store that cannot be read, parsed, locked, or written refuses the token with a fixed reason
   (replay_store_unavailable), and the gate runs on burgee.json's own plan, or none. Tokens only narrow, so ignoring one
   returns to the baseline the operator already chose. A corrupt store is never reset silently: that would let every
   recorded token run again.

   Concurrency: a lock file (<store>.lock, created with O_CREAT|O_EXCL) serializes check-then-record across burgee
   processes; the new store is written to a temporary file, flushed, and renamed over the old one, so a reader sees the
   old store or the new one, never half of either. A lock left by a killed process is not broken automatically (that
   could let two runs claim the same token); burgee waits briefly, then fails closed and names the lock file.

   Node.js built-ins only (node:fs, node:crypto). No network. No new dependency. */
import { createHash, randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import type { IntentResult } from "./intent-token.js";

export const REPLAY_STORE_VERSION = 1;
/* The most entries a store may hold after pruning. With the default one-hour lifetime this is far above any real use;
   past it, burgee fails closed rather than drop a live entry. */
export const MAX_USED_ENTRIES = 10_000;
/* How long to wait for another burgee to release the lock before failing closed. */
export const REPLAY_LOCK_WAIT_MS = 2_000;
const LOCK_POLL_MS = 20;

export type UsedEntry = { id: string; until: number };
export type ReplayStore = { version: 1; used: UsedEntry[] };
export type Admission = { outcome: "claimed" | "replayed" | "full"; next: ReplayStore };

/* The id a used token is recorded under: SHA-256 over the issuer and the jti (as a JSON array, so no choice of
   separator can make two pairs read the same), so two issuers' jti values never collide and the store holds no claim
   text. */
export const replayIdOf = (iss: string, jti: string): string => createHash("sha256").update(JSON.stringify(["burgee intent jti v1", iss, jti]), "utf8").digest("hex");

/* The default store: next to the decision ledger. */
export const replayStoreNextTo = (ledgerPath: string): string => `${ledgerPath}.intent-used.json`;
export const replayLockOf = (store: string): string => `${store}.lock`;

/* Reads a store's text. Strict: any shape problem throws, and the caller fails closed. */
export function parseReplayStore(text: string): ReplayStore {
  const raw = JSON.parse(text) as unknown;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not an object");
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "version" && k !== "used")) throw new Error("unknown field");
  if (o.version !== REPLAY_STORE_VERSION) throw new Error("unknown version");
  if (!Array.isArray(o.used) || o.used.length > MAX_USED_ENTRIES) throw new Error("bad entries");
  const used: UsedEntry[] = [];
  for (const e of o.used as unknown[]) {
    if (!e || typeof e !== "object" || Array.isArray(e)) throw new Error("bad entry");
    const r = e as Record<string, unknown>;
    if (Object.keys(r).some((k) => k !== "id" && k !== "until")) throw new Error("unknown entry field");
    if (typeof r.id !== "string" || !/^[0-9a-f]{64}$/.test(r.id)) throw new Error("bad entry id");
    if (typeof r.until !== "number" || !Number.isSafeInteger(r.until) || r.until < 0) throw new Error("bad entry time");
    used.push({ id: r.id, until: r.until });
  }
  return { version: REPLAY_STORE_VERSION, used };
}

export const formatReplayStore = (s: ReplayStore): string => JSON.stringify(s) + "\n";

/* Pure check-then-record: prune entries whose time has passed, refuse an id already there, else add it. nowSeconds is
   the clock in whole seconds since 1970. */
export function admit(store: ReplayStore, entry: UsedEntry, nowSeconds: number): Admission {
  const live = store.used.filter((e) => e.until >= nowSeconds);
  if (live.some((e) => e.id === entry.id)) return { outcome: "replayed", next: { version: REPLAY_STORE_VERSION, used: live } };
  if (live.length >= MAX_USED_ENTRIES) return { outcome: "full", next: { version: REPLAY_STORE_VERSION, used: live } };
  return { outcome: "claimed", next: { version: REPLAY_STORE_VERSION, used: [...live, entry] } };
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;

function lock(file: string, waitMs: number): number {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(file, "wx", 0o600);
      writeSync(fd, `${process.pid}\n`);
      return fd;
    } catch (e) {
      if (code(e) !== "EEXIST" || Date.now() >= deadline) throw new Error(code(e) === "EEXIST" ? `the lock is held (remove ${file} if no burgee is running)` : `could not create the lock (${code(e) ?? "error"})`);
      sleep(LOCK_POLL_MS);
    }
  }
}

function readStore(file: string): ReplayStore {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch (e) {
    if (code(e) === "ENOENT") return { version: REPLAY_STORE_VERSION, used: [] };
    throw new Error(`could not read the store (${code(e) ?? "error"})`);
  }
  try { return parseReplayStore(text); } catch (e) { throw new Error(`the store is not a burgee replay store (${(e as Error).message})`); }
}

function writeStore(file: string, store: ReplayStore): void {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeSync(fd, formatReplayStore(store));
    fsyncSync(fd);
  } catch (e) { closeSync(fd); try { unlinkSync(tmp); } catch { /* already gone */ } throw e; }
  closeSync(fd);
  try { renameSync(tmp, file); } catch (e) { try { unlinkSync(tmp); } catch { /* already gone */ } throw e; }
}

/* Records an id in the store at file, under the lock. Returns claimed, replayed, or full; throws when the store cannot
   be used (the caller fails closed). */
export function recordUse(file: string, entry: UsedEntry, o: { now: number; lockWaitMs?: number }): Admission["outcome"] {
  const lockFile = replayLockOf(file);
  const fd = lock(lockFile, o.lockWaitMs ?? REPLAY_LOCK_WAIT_MS);
  try {
    const a = admit(readStore(file), entry, Math.floor(o.now / 1000));
    if (a.outcome === "claimed") writeStore(file, a.next);
    return a.outcome;
  } finally {
    closeSync(fd);
    try { unlinkSync(lockFile); } catch { /* removed by hand; nothing to undo */ }
  }
}

/* The second half of verification: a verified token is claimed in the store, once. A token already claimed is refused
   as replayed; a store that cannot be used refuses it as replay_store_unavailable; no store at all (no ledger and no
   plan.intentToken.replayStore) refuses it as no_replay_store. A refused token passes through unchanged. Never throws. */
export function claimIntentToken(result: IntentResult, o: { file: string | undefined; now: number; clockToleranceSeconds: number; lockWaitMs?: number; onStoreError?: (message: string) => void }): IntentResult {
  if (result.status !== "verified") return result;
  const no = (reason: "replayed" | "replay_store_unavailable" | "no_replay_store"): IntentResult => ({ status: "rejected", reason, tokenHash: result.tokenHash, jtiHash: result.jtiHash });
  if (!o.file) return no("no_replay_store");
  const until = Math.floor(result.expiresAt / 1000) + o.clockToleranceSeconds;
  try {
    const outcome = recordUse(o.file, { id: result.replayId, until }, { now: o.now, ...(o.lockWaitMs !== undefined ? { lockWaitMs: o.lockWaitMs } : {}) });
    if (outcome === "claimed") return result;
    if (outcome === "replayed") return no("replayed");
    o.onStoreError?.(`the store holds ${MAX_USED_ENTRIES} live entries`);
    return no("replay_store_unavailable");
  } catch (e) {
    o.onStoreError?.((e as Error).message);
    return no("replay_store_unavailable");
  }
}
