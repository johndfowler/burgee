/* The decision ledger: an append-only JSON Lines track record of every decision the gate made, one record per line.
   Each record names the hash of the record before it, carries its own SHA-256 hash over canonical JSON, and is signed
   with Ed25519 (node:crypto, no extra dependency). Editing, deleting, or reordering a record breaks the chain, and
   `burgee --verify-ledger <file>` finds the first broken record by replaying the chain.

   Tamper-evident only: a broken chain shows that something changed; nothing stops the change. Whoever holds the private
   key can write a whole new chain, and a signature proves only that a record was signed with that key. Pin the public
   key (--ledger-key) and ship the head hash somewhere the agent cannot reach (see docs/threat-model.md).

   What a record holds: the same closed set of fields the exported decision event already allows (tool label, kind,
   tier, signals, decision, reason, cost, budget, scorer, plan code, cleaned session id, salted agent hash, person's
   answer), plus the MITRE ATT&CK technique IDs from burgee's own mapping (not an assessment by MITRE). Never the command, a path, a URL, the title, or tool output.

   Two more record types come from the self-check (integrity.ts): "self_pinned" at the start of a run (the digest of the
   settings and program files burgee pinned, and how many of each) and "self_changed" for the first change it found (a role,
   what happened, and the pinned and found SHA-256). Roles and hashes only, never a path.

   The scoring core stays pure; this file does the I/O and the cryptography. */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

/* Signature algorithms a ledger may name. Verify refuses any other ("alg" is crypto agility, not a free-for-all).
   Post-quantum signatures (for example ML-DSA) are a possible future entry; nothing here claims them today. */
export const LEDGER_ALGORITHMS = ["Ed25519"] as const;
export type LedgerAlg = (typeof LEDGER_ALGORITHMS)[number];
export const LEDGER_VERSION = 1;
export const GENESIS_PREV = "0".repeat(64);

/* What the gate hands the ledger for one decision. Closed-set values only. */
export type LedgerDecision = {
  session: string;
  tool: string;
  kind: string;
  tier?: 1 | 2 | 3;
  signals?: readonly string[];
  attack: readonly string[];
  decision: "allow" | "forward" | "deny";
  reason: string;
  cost: number;
  spent: number;
  cap: number;
  scorer: string;
  plan?: string;
  scoped?: boolean;
  personAnswer?: string;
  agentHash?: string;
};

export type LedgerRecord = Record<string, unknown> & { v: number; seq: number; prev: string; alg: LedgerAlg; hash: string; sig: string };

/* Canonical JSON: object keys sorted at every level, no whitespace. Same value, same bytes. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map((x) => canonicalJson(x === undefined ? null : x)).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(o[k])).join(",") + "}";
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
/* The hash covers every field except hash and sig. */
export const recordHash = (r: Record<string, unknown>): string => {
  const { hash: _h, sig: _s, ...body } = r;
  return sha256(canonicalJson(body));
};
const keyIdOf = (pub: KeyObject) => sha256(pub.export({ type: "spki", format: "der" }).toString("base64")).slice(0, 16);

/* The file's text, or undefined when it does not exist. One read, no separate existence check (no check-then-use race). */
function readIfExists(path: string): string | undefined {
  try { return readFileSync(path, "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/* Reads the private key, or writes a new one (mode 0600) and its public key beside it (<key>.pub) on first use.
   The new key is created with the exclusive flag, so an existing file is never overwritten: if another process created
   it in between, that key is read instead. */
export function loadOrCreateKey(keyFile: string): { privateKey: KeyObject; publicKey: KeyObject } {
  const fromPem = (pem: string) => { const privateKey = createPrivateKey(pem); return { privateKey, publicKey: createPublicKey(privateKey) }; };
  const existing = readIfExists(keyFile);
  if (existing !== undefined) return fromPem(existing);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  try {
    writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return fromPem(readFileSync(keyFile, "utf8"));
    throw e;
  }
  writeFileSync(keyFile + ".pub", publicKey.export({ type: "spki", format: "pem" }), { mode: 0o644, flag: "w" });
  return { privateKey, publicKey };
}

/* A self-check event (integrity.ts): what burgee pinned at start, or the first change it found. Roles and hashes only. */
export type LedgerSelfEvent =
  | { type: "self_pinned"; self: string; config: number; program: number }
  | { type: "self_changed"; role: "config" | "program"; problem: "changed" | "missing" | "unreadable"; pinned: string; found?: string };

export type Ledger = { append(d: LedgerDecision): void; event?(e: LedgerSelfEvent): void; head(): { seq: number; hash: string } };

export type LedgerOptions = {
  path: string;
  keyFile: string;
  /* The clock for each record's timestamp. Defaults to Date.now. */
  now?: () => number;
  /* The burgee version written into the first record. */
  version?: string;
};

/* Opens a ledger file for appending. A new file starts with a genesis record that carries the public key.
   An existing file continues from its last record; burgee does not re-verify it here (that is --verify-ledger). */
export function openLedger(o: LedgerOptions): Ledger {
  const { privateKey, publicKey } = loadOrCreateKey(o.keyFile);
  const now = o.now ?? (() => Date.now());
  let seq = -1;
  let prev = GENESIS_PREV;
  const current = readIfExists(o.path);
  if (current !== undefined) {
    const lines = current.split("\n").filter((l) => l.trim().length > 0);
    const last = lines.at(-1);
    if (last) {
      const r = JSON.parse(last) as { seq?: unknown; hash?: unknown };
      if (typeof r.seq !== "number" || typeof r.hash !== "string") throw new Error(`burgee: the ledger's last line is not a ledger record: ${o.path}`);
      seq = r.seq; prev = r.hash;
    }
  }
  const write = (body: Record<string, unknown>) => {
    const rec: Record<string, unknown> = { v: LEDGER_VERSION, seq: seq + 1, prev, ts: new Date(now()).toISOString(), alg: "Ed25519", ...body };
    rec.hash = recordHash(rec);
    rec.sig = sign(null, Buffer.from(rec.hash as string, "hex"), privateKey).toString("base64");
    appendFileSync(o.path, JSON.stringify(rec) + "\n", { mode: 0o600 });
    seq += 1; prev = rec.hash as string;
  };
  if (seq === -1) write({ type: "genesis", key: publicKey.export({ type: "spki", format: "der" }).toString("base64"), keyId: keyIdOf(publicKey), ...(o.version ? { burgee: o.version } : {}) });
  return {
    append(d) {
      write({
        type: "decision", session: d.session, tool: d.tool, kind: d.kind, ...(d.tier !== undefined ? { tier: d.tier } : {}),
        ...(d.signals ? { signals: [...d.signals] } : {}), attack: [...d.attack], decision: d.decision, reason: d.reason, cost: d.cost,
        spent: d.spent, cap: d.cap, scorer: d.scorer, ...(d.plan ? { plan: d.plan } : {}), ...(d.scoped ? { scoped: true } : {}),
        ...(d.personAnswer ? { personAnswer: d.personAnswer } : {}), ...(d.agentHash ? { agentHash: d.agentHash } : {}),
      });
    },
    event(e) {
      const hex = (v: string) => { if (!/^[0-9a-f]{64}$/.test(v)) throw new Error("burgee: a self-check hash must be 64 hex characters"); return v; };
      if (e.type === "self_pinned") write({ type: e.type, self: hex(e.self), config: e.config, program: e.program });
      else write({ type: e.type, role: e.role, problem: e.problem, pinned: hex(e.pinned), ...(e.found ? { found: hex(e.found) } : {}) });
    },
    head: () => ({ seq, hash: prev }),
  };
}

export type VerifyResult =
  | { ok: true; count: number; decisions: number; head: string; keyId: string }
  | { ok: false; count: number; brokenSeq: number; line: number; problem: string };

/* Replays a ledger: every line parses, seq counts up from 0 with no gaps, each record names the previous hash, each hash
   matches its contents, the algorithm is on the allowlist, and each signature checks against the genesis key (or the
   pinned public key, when one is given, which must also match the genesis key). Stops at the first broken record. */
export function verifyLedger(text: string, opts: { publicKeyPem?: string } = {}): VerifyResult {
  const lines = text.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { ok: false, count: 0, brokenSeq: 0, line: 0, problem: "empty ledger" };
  const pinned = opts.publicKeyPem ? createPublicKey(opts.publicKeyPem) : undefined;
  let key: KeyObject | undefined;
  let keyId = "";
  let prev = GENESIS_PREV;
  let decisions = 0;
  for (let i = 0; i < lines.length; i++) {
    const fail = (problem: string): VerifyResult => ({ ok: false, count: i, brokenSeq: i, line: i + 1, problem });
    let r: Record<string, unknown>;
    try { r = JSON.parse(lines[i]!) as Record<string, unknown>; } catch { return fail("not valid JSON"); }
    if (r.v !== LEDGER_VERSION) return fail(`unknown ledger version ${JSON.stringify(r.v)}`);
    if (!(LEDGER_ALGORITHMS as readonly unknown[]).includes(r.alg)) return fail(`algorithm ${JSON.stringify(r.alg)} is not allowed (allowed: ${LEDGER_ALGORITHMS.join(", ")})`);
    if (r.seq !== i) return fail(`expected seq ${i}, found ${JSON.stringify(r.seq)} (a record was deleted, inserted, or moved)`);
    if (r.prev !== prev) return fail("previous-hash link does not match the record before it (a record was deleted, inserted, or moved)");
    if (typeof r.hash !== "string" || r.hash !== recordHash(r)) return fail("hash does not match the record's contents (the record was edited)");
    if (i === 0) {
      if (r.type !== "genesis" || typeof r.key !== "string") return fail("the first record is not a genesis record with a public key");
      try { key = createPublicKey({ key: Buffer.from(r.key, "base64"), format: "der", type: "spki" }); } catch { return fail("the genesis public key cannot be read"); }
      if (key.asymmetricKeyType !== "ed25519") return fail("the genesis public key is not an Ed25519 key");
      if (pinned && !pinned.equals(key)) return fail("the genesis public key is not the pinned key (the whole ledger may have been rewritten)");
      keyId = keyIdOf(key);
    }
    if (typeof r.sig !== "string" || !verify(null, Buffer.from(r.hash, "hex"), key!, Buffer.from(r.sig, "base64"))) return fail("signature does not verify");
    if (r.type === "decision") decisions++;
    prev = r.hash;
  }
  return { ok: true, count: lines.length, decisions, head: prev, keyId };
}

/* What --verify-ledger prints: two lines. OK names the head hash to ship off the machine; BROKEN names the first bad record. */
export function formatVerify(file: string, r: VerifyResult): string {
  return r.ok
    ? `burgee: ledger OK  ${file}  ${r.count} records (${r.decisions} decisions)  key ${r.keyId}\n        head ${r.head}`
    : `burgee: ledger BROKEN  ${file}  at seq ${r.brokenSeq} (line ${r.line}), ${r.count} records before it verified\n        ${r.problem}`;
}
