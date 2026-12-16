/* Budget v2 (1.2): the session budget in a local state file, restart-safe, with reserve then settle. Opt-in:
   budget.stateFile in burgee.json. Left out or null, the budget stays in memory exactly as before and this file is not
   used.

   What it does: a step that costs points reserves them in the file before it is allowed or sent to a person (under the
   lock, re-checked against the cap there, so two burgee processes on one file cannot both spend the same headroom).
   The reservation is settled when the step's result arrives (tool_call_update completed or failed: the points stay
   spent) and released when the step never ran (a person said no, cancelled, or the answer was an error; or burgee
   closed while the question was still open). A burgee that stops between reserve and settle (killed, crashed, power
   cut) leaves the reservation in the file, and the next run counts it as spent. Reservations never expire: there is no
   clock in this file, and a step whose outcome is unknown is counted as having run. Removing one is a person's job.

   What is kept: one entry per budget key (a session, or an agent named by a Workload Authorization Grant), under the
   SHA-256 of the key, never the key itself: points spent, actions counted, whether a person already said yes to the
   budget hand-back, and the open reservations (an id made of a random per-run prefix and a counter, and its points).
   Never a command, a path, a prompt, a tool name, or a secret. Schema version field: version 1. Mode 0600.

   How it fails: closed. A file burgee cannot read, parse, or lock, one with another version, one it cannot write, one
   that went missing after burgee wrote it, or one with no room for another budget refuses every call that costs points
   (reason budget_state) and tells the person with a fixed code. Never reset to zero silently. At start, the same
   problems stop burgee before the agent starts. Tier 3 is refused either way.

   Concurrency: per update, the exclusive lock file and atomic replace in locked-file.ts (shared with the intent token
   replay record). A lock left by a killed process is not broken automatically: burgee waits briefly, then fails closed
   (code locked) and the message at start names the lock file.

   Node.js built-ins only (node:fs, node:crypto). No network. No new dependency. */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { costOf, fits, newBudget, type BudgetConfig, type BudgetState } from "./core/index.js";
import { dropLock, errnoOf, LockError, takeLock, writeAtomic } from "./locked-file.js";

export const BUDGET_STATE_VERSION = 1;
/* The most budget keys one file holds. Past it a new session's budget cannot be recorded, and burgee fails closed
   (code full) rather than drop a budget. */
export const MAX_BUDGETS = 10_000;
/* The most open reservations one budget holds (steps asked about and not yet settled or released). */
export const MAX_RESERVED = 1_000;
/* How long to wait for another burgee to release the lock before failing closed. */
export const BUDGET_LOCK_WAIT_MS = 2_000;

/* Why the state file could not be used. Fixed codes; the notice and the decision carry these, never the path. */
export type BudgetStateProblem = "unreadable" | "corrupt" | "wrong_version" | "unwritable" | "locked" | "missing" | "full";
export const BUDGET_STATE_PROBLEMS: readonly BudgetStateProblem[] = ["unreadable", "corrupt", "wrong_version", "unwritable", "locked", "missing", "full"];
export const BUDGET_STATE_TEXT: Record<BudgetStateProblem, string> = {
  unreadable: "it could not be read",
  corrupt: "it is not a burgee budget state file",
  wrong_version: "it has a schema version this burgee does not read",
  unwritable: "it could not be written",
  locked: "another burgee holds its lock",
  missing: "it went missing after burgee wrote it",
  full: "it has no room for another budget or reservation",
};

export class BudgetStateError extends Error {
  constructor(readonly problem: BudgetStateProblem, detail?: string) { super(`${BUDGET_STATE_TEXT[problem]}${detail ? ` (${detail})` : ""}`); }
}

export type BudgetEntry = { spent: number; actions: number; handedBack?: true; reserved: Record<string, number> };
export type BudgetFile = { version: 1; budgets: Record<string, BudgetEntry> };

const HEX64 = /^[0-9a-f]{64}$/;
const RES_ID = /^[0-9a-f]{12}-[0-9]{1,15}$/;
const MAX_POINTS = 1_000_000;

/* The id a budget key is kept under: SHA-256 over a fixed label and the key, so the file never holds a session id or an
   agent key. */
export const budgetKeyId = (key: string): string => createHash("sha256").update(JSON.stringify(["burgee budget key v1", key]), "utf8").digest("hex");
export const budgetStateLockOf = (file: string): string => `${file}.lock`;
export const emptyBudgetFile = (): BudgetFile => ({ version: BUDGET_STATE_VERSION, budgets: {} });

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const count = (n: unknown, max: number): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= max;

/* Reads a state file's text. Strict: any shape problem throws (corrupt, or wrong_version for another version), and the
   caller fails closed. */
export function parseBudgetFile(text: string): BudgetFile {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new BudgetStateError("corrupt", "not JSON"); }
  const bad = (why: string) => new BudgetStateError("corrupt", why);
  if (!isObj(raw)) throw bad("not an object");
  if (raw.version !== BUDGET_STATE_VERSION) throw typeof raw.version === "number" ? new BudgetStateError("wrong_version", `version ${raw.version}`) : bad("no version");
  if (Object.keys(raw).some((k) => k !== "version" && k !== "budgets")) throw bad("unknown field");
  if (!isObj(raw.budgets)) throw bad("bad budgets");
  const ids = Object.keys(raw.budgets);
  if (ids.length > MAX_BUDGETS) throw bad("too many budgets");
  const budgets: Record<string, BudgetEntry> = {};
  for (const id of ids) {
    if (!HEX64.test(id)) throw bad("bad budget id");
    const e = raw.budgets[id];
    if (!isObj(e)) throw bad("bad budget");
    if (Object.keys(e).some((k) => k !== "spent" && k !== "actions" && k !== "handedBack" && k !== "reserved")) throw bad("unknown budget field");
    if (!count(e.spent, Number.MAX_SAFE_INTEGER) || !count(e.actions, Number.MAX_SAFE_INTEGER)) throw bad("bad count");
    if (e.handedBack !== undefined && e.handedBack !== true) throw bad("bad handedBack");
    if (!isObj(e.reserved)) throw bad("bad reservations");
    const resIds = Object.keys(e.reserved);
    if (resIds.length > MAX_RESERVED || resIds.length > e.actions) throw bad("too many reservations");
    const reserved: Record<string, number> = {};
    let sum = 0;
    for (const r of resIds) {
      const pts = e.reserved[r];
      if (!RES_ID.test(r) || !count(pts, MAX_POINTS)) throw bad("bad reservation");
      reserved[r] = pts;
      sum += pts;
    }
    if (sum > e.spent) throw bad("reservations above spent");
    budgets[id] = { spent: e.spent, actions: e.actions, ...(e.handedBack ? { handedBack: true as const } : {}), reserved };
  }
  return { version: BUDGET_STATE_VERSION, budgets };
}

export const formatBudgetFile = (f: BudgetFile): string => JSON.stringify(f) + "\n";

/* The budget a key's entry describes, as the policy reads it: spent and actions include open reservations. */
export function stateIn(f: BudgetFile, id: string): BudgetState {
  const e = f.budgets[id];
  if (!e) return newBudget();
  return { spent: e.spent, actions: e.actions, ...(e.handedBack ? { handedBack: true } : {}) };
}

const withEntry = (f: BudgetFile, id: string, e: BudgetEntry | undefined): BudgetFile => {
  const budgets = { ...f.budgets };
  /* An entry with nothing in it is dropped, so a released step leaves no trace of the session. */
  if (!e || (e.spent === 0 && e.actions === 0 && !e.handedBack && Object.keys(e.reserved).length === 0)) delete budgets[id];
  else budgets[id] = e;
  return { version: BUDGET_STATE_VERSION, budgets };
};

/* Reserve a step's points. Pure. "over": it does not fit under the cap with what the file holds now (another burgee
   may have spent it); "full": no room for the budget or the reservation. The cap check is the policy's own (fits). */
export function reserveIn(f: BudgetFile, id: string, resId: string, tier: 1 | 2, cfg: BudgetConfig): { outcome: "reserved" | "over" | "full"; next: BudgetFile; state: BudgetState } {
  const state = stateIn(f, id);
  if (!fits(state, tier, cfg)) return { outcome: "over", next: f, state };
  const e = f.budgets[id];
  if ((!e && Object.keys(f.budgets).length >= MAX_BUDGETS) || (e && Object.keys(e.reserved).length >= MAX_RESERVED)) return { outcome: "full", next: f, state };
  const pts = costOf(tier, cfg);
  const entry: BudgetEntry = { spent: (e?.spent ?? 0) + pts, actions: (e?.actions ?? 0) + 1, ...(e?.handedBack ? { handedBack: true as const } : {}), reserved: { ...(e?.reserved ?? {}), [resId]: pts } };
  const next = withEntry(f, id, entry);
  return { outcome: "reserved", next, state: stateIn(next, id) };
}

/* Settle: the step ran (its result arrived, or its outcome is unknown). Its points stay spent; the reservation goes. */
export function settleIn(f: BudgetFile, id: string, resId: string): BudgetFile {
  const e = f.budgets[id];
  if (!e || !(resId in e.reserved)) return f;
  const { [resId]: _gone, ...reserved } = e.reserved;
  return withEntry(f, id, { ...e, reserved });
}

/* Release: the step never ran. Its points and its action come back. A reservation already settled or released is a
   no-op, so a late or repeated answer cannot give points back twice. */
export function releaseIn(f: BudgetFile, id: string, resId: string): BudgetFile {
  const e = f.budgets[id];
  if (!e || !(resId in e.reserved)) return f;
  const { [resId]: pts, ...reserved } = e.reserved;
  return withEntry(f, id, { spent: Math.max(0, e.spent - (pts ?? 0)), actions: Math.max(0, e.actions - 1), ...(e.handedBack ? { handedBack: true as const } : {}), reserved });
}

/* A person said yes to the budget hand-back for this budget: it does not ask again (as ackHandBack in the core). */
export function ackIn(f: BudgetFile, id: string): BudgetFile {
  const e = f.budgets[id] ?? { spent: 0, actions: 0, reserved: {} };
  if (e.handedBack) return f;
  return withEntry(f, id, { ...e, handedBack: true });
}

/* The gate's handle on one state file. Every method but peek throws BudgetStateError when the file cannot be used. */
export type BudgetStore = {
  readonly file: string;
  /* The per-run prefix of this process's reservation ids. */
  readonly run: string;
  /* Checks the file at start: takes the lock, reads it (no file yet: an empty one), and writes it back (creating it,
     mode 0600). After open, a missing file is a problem (missing), not a fresh start. */
  open(): void;
  /* The key's budget as the file holds it now (other burgee processes included). Not locked: a reader sees a whole file. */
  read(key: string): BudgetState;
  /* The last budget this process read or wrote for the key, for display only. Never throws. */
  peek(key: string): BudgetState;
  /* Under the lock: re-read, check the cap, and reserve. */
  reserve(key: string, tier: 1 | 2, cfg: BudgetConfig): { outcome: "reserved"; id: string; state: BudgetState } | { outcome: "over"; state: BudgetState };
  settle(key: string, id: string): void;
  release(key: string, id: string): void;
  ackHandBack(key: string): void;
};

export function budgetStore(file: string, o: { run?: string; lockWaitMs?: number } = {}): BudgetStore {
  const run = o.run ?? randomBytes(6).toString("hex");
  if (!/^[0-9a-f]{12}$/.test(run)) throw new Error("burgee: a budget state run id is 12 hex characters");
  const lockFile = budgetStateLockOf(file);
  const waitMs = o.lockWaitMs ?? BUDGET_LOCK_WAIT_MS;
  const cache = new Map<string, BudgetState>();
  let known = false;
  let seq = 0;

  const load = (): BudgetFile => {
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch (e) {
      if (errnoOf(e) === "ENOENT") { if (known) throw new BudgetStateError("missing"); return emptyBudgetFile(); }
      throw new BudgetStateError("unreadable", errnoOf(e) ?? "error");
    }
    return parseBudgetFile(text);
  };
  const update = <T>(fn: (f: BudgetFile) => { next: BudgetFile; value: T }, always = false): T => {
    let fd: number;
    try { fd = takeLock(lockFile, waitMs); } catch (e) {
      throw e instanceof LockError && e.held ? new BudgetStateError("locked", `remove ${lockFile} if no burgee is running`) : new BudgetStateError("unwritable", errnoOf(e) ?? (e as Error).message);
    }
    try {
      const f = load();
      const r = fn(f);
      if (always || r.next !== f) {
        try { writeAtomic(file, formatBudgetFile(r.next)); } catch (e) { throw new BudgetStateError("unwritable", errnoOf(e) ?? "error"); }
      }
      known = true;
      return r.value;
    } finally { dropLock(fd, lockFile); }
  };
  const remember = (key: string, f: BudgetFile) => { cache.set(key, stateIn(f, budgetKeyId(key))); };

  return {
    file,
    run,
    open() { update((f) => ({ next: f, value: undefined }), true); },
    read(key) { const f = load(); remember(key, f); return stateIn(f, budgetKeyId(key)); },
    peek(key) { return cache.get(key) ?? newBudget(); },
    reserve(key, tier, cfg) {
      const id = `${run}-${++seq}`;
      return update((f) => {
        const r = reserveIn(f, budgetKeyId(key), id, tier, cfg);
        if (r.outcome === "full") throw new BudgetStateError("full");
        remember(key, r.next);
        return { next: r.next, value: r.outcome === "reserved" ? { outcome: "reserved" as const, id, state: r.state } : { outcome: "over" as const, state: r.state } };
      });
    },
    settle(key, id) { update((f) => { const next = settleIn(f, budgetKeyId(key), id); remember(key, next); return { next, value: undefined }; }); },
    release(key, id) { update((f) => { const next = releaseIn(f, budgetKeyId(key), id); remember(key, next); return { next, value: undefined }; }); },
    ackHandBack(key) { update((f) => { const next = ackIn(f, budgetKeyId(key)); remember(key, next); return { next, value: undefined }; }); },
  };
}
