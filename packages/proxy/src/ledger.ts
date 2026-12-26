/* The decision ledger: an append-only JSON Lines track record of every decision the gate made, one record per line.
   Each record names the hash of the record before it, carries its own SHA-256 hash over canonical JSON, and is signed.
   A new ledger is signed twice per record: Ed25519 (node:crypto) and ML-DSA-65 (NIST FIPS 204; node:crypto where the
   runtime has it, otherwise @noble/post-quantum, see mldsa.ts). Both signatures must verify; a missing or bad one fails
   closed. Ledgers written before that (version 1, Ed25519 only) still verify, and an existing ledger keeps its own
   algorithm when burgee appends to it. Editing, deleting, or reordering a record breaks the chain, and
   `burgee --verify-ledger <file>` finds the first broken record by replaying the chain. Why the second signature: a
   ledger is kept for years, and a future quantum computer could forge Ed25519 signatures on it (docs/post-quantum.md).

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
import { createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isCredentialClass, isMcpChange, mcpLabel, type Claim, type CredentialClass, type McpChange, type TurnSummary } from "./core/index.js";
import { ML_DSA_ALG, ML_DSA_PUBLIC_KEY_BYTES, mlDsa, mlDsaPrivateJwk, mlDsaPublicJwk, parseMlDsaJwk, type MlDsaBackend } from "./mldsa.js";

/* Signature algorithms a ledger may name. Verify refuses any other ("alg" is crypto agility, not a free-for-all).
   "Ed25519+ML-DSA-65" is hybrid: every record carries both signatures ("sig" and "pqSig") and both must verify. */
export const HYBRID_ALG = `Ed25519+${ML_DSA_ALG}` as const;
export const LEDGER_ALGORITHMS = ["Ed25519", HYBRID_ALG] as const;
export type LedgerAlg = (typeof LEDGER_ALGORITHMS)[number];
/* The record shape each algorithm goes with. Version 1: Ed25519 only ("sig"). Version 2: hybrid, adds "pqSig" to every
   record and "pqKey" to the genesis record. A ledger never mixes them: every record has its genesis record's v and alg. */
export const LEDGER_VERSION_OF: Readonly<Record<LedgerAlg, number>> = { Ed25519: 1, [HYBRID_ALG]: 2 };
/* 1.0 item 10: version 3 is a hybrid ledger with AARM-shaped receipts (parameter hash, approver, identity levels,
   outcome and context records). Same signatures as version 2. Which versions each algorithm may carry: */
export const LEDGER_VERSIONS_OF: Readonly<Record<LedgerAlg, readonly number[]>> = { Ed25519: [1], [HYBRID_ALG]: [2, 3] };
/* The version a new ledger is written with (hybrid, receipts). An existing ledger keeps its genesis record's version. */
export const LEDGER_VERSION = 3;
export const LEDGER_DEFAULT_ALG: LedgerAlg = HYBRID_ALG;
export const GENESIS_PREV = "0".repeat(64);

/* The host and event a hook record came from (hook-ledger.ts). */
export const HOOK_POINTS = ["claude_pre_tool_use", "codex_pre_tool_use", "codex_permission_request"] as const;
export type HookPoint = (typeof HOOK_POINTS)[number];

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
  /* Left out by the hooks, which keep no budget. */
  cost?: number;
  spent?: number;
  cap?: number;
  scorer: string;
  /* #241: the pre-action hook that made this decision; absent for the gate. A hook's "allow" means burgee had no
     objection and the host's own rules went on to decide; its "forward" means a person was asked, and the answer never
     comes back to a hook, so there is no personAnswer and no approver. */
  hook?: HookPoint;
  plan?: string;
  scoped?: boolean;
  personAnswer?: string;
  agentHash?: string;
  /* With a plan: "return_to_user" (handed back to a person) or "exhausted" (drift stopped the session). */
  handBack?: string;
  /* With a bound intent token: the first 16 hex characters of the token's SHA-256. Never the token. */
  intent?: string;
  /* 1.0 item 9: AARM-mapped action class (self-assessed) and the stable ID of the rule that decided. */
  actionClass?: string;
  rule?: string;
  /* 1.0 item 10 (receipts). paramsHash: keyed SHA-256 (HMAC) of the tool call's parameters (never the text; see
     Ledger.hashParams). approver: who decided ("gate", "person" in the editor, or "reviewer" through an approval handler).
     principal, service, roleScope: 16-hex identity labels (see receiptIdentity).
     reviewer (#242): with approver "reviewer", the 16-hex label of the credential that answered on the remote approval
     path, as the approval server sent it back (the viewer: a SHA-256 prefix of its reviewer token, never a name or the
     token). Written only on a reviewer's decision, and only in that shape. Version 3 records already allow an optional
     field, so this needs no record-version bump: old ledgers and old verifiers are unaffected.
     displayHash, approval (ADR 0021, opt-in approvals.display): with approver "reviewer", the keyed hash of the display
     line the remote reviewer was shown (never the text; same key as paramsHash, see approval-display.ts) and the approval
     id the server gave. Together with paramsHash (whose paramsTag the approval record carries) they tie one reviewer
     answer to this one record. Optional fields of the same version 3 record, like reviewer. */
  paramsHash?: string;
  approver?: "gate" | "person" | "reviewer";
  reviewer?: string;
  displayHash?: string;
  approval?: string;
  principal?: string;
  service?: string;
  roleScope?: string;
};

/* 1.0 item 10: identity labels for receipts, each the first 16 hex characters of a SHA-256, never the name itself.
   principal: the configured label (ledger.principal) or the OS user name. service: the OS uid and host name.
   roleScope: the preset, scopes and plan in force (canonical JSON). */
export function receiptIdentity(o: { principal: string; uid: number | string; host: string; role: unknown }): { principal: string; service: string; roleScope: string } {
  const h = (s: string) => createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);
  return { principal: h(`principal:${o.principal}`), service: h(`service:${String(o.uid)}@${o.host}`), roleScope: h(`role:${canonicalJson(o.role ?? null)}`) };
}

export type LedgerRecord = Record<string, unknown> & { v: number; seq: number; prev: string; alg: LedgerAlg; hash: string; sig: string; pqSig?: string };

/* Canonical JSON: object keys sorted at every level, no whitespace. Same value, same bytes. A loop, not recursion: an
   agent can nest its input deeper than the stack goes, and a hash that throws would cost the ledger a record. */
export function canonicalJson(v: unknown): string {
  let out = "";
  const todo: (string | { v: unknown })[] = [{ v }];
  while (todo.length > 0) {
    const t = todo.pop()!;
    if (typeof t === "string") { out += t; continue; }
    if (t.v === null || typeof t.v !== "object") { out += JSON.stringify(t.v); continue; }
    if (Array.isArray(t.v)) {
      out += "["; todo.push("]");
      for (let i = t.v.length - 1; i >= 0; i--) { todo.push({ v: t.v[i] === undefined ? null : t.v[i] }); if (i > 0) todo.push(","); }
      continue;
    }
    const o = t.v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    out += "{"; todo.push("}");
    for (let i = keys.length - 1; i >= 0; i--) todo.push({ v: o[keys[i]!] }, (i > 0 ? "," : "") + JSON.stringify(keys[i]) + ":");
  }
  return out;
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
/* The hash covers every field except hash and the signatures (sig, pqSig). "alg" and "v" are inside it, so a record cannot
   be relabeled to a weaker algorithm without breaking its hash. */
export const recordHash = (r: Record<string, unknown>): string => {
  const { hash: _h, sig: _s, pqSig: _p, ...body } = r;
  return sha256(canonicalJson(body));
};
const keyIdOf = (pub: KeyObject) => sha256(pub.export({ type: "spki", format: "der" }).toString("base64")).slice(0, 16);
const pqKeyIdOf = (pub: Uint8Array) => sha256(Buffer.from(pub).toString("base64")).slice(0, 16);

/* The file's text, or undefined when it does not exist. One read, no separate existence check (no check-then-use race). */
function readIfExists(path: string): string | undefined {
  try { return readFileSync(path, "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/* Rotation (#243, ADR 0022). A closed ledger file is renamed from decisions.jsonl to decisions.000001.jsonl, then 000002
   and so on; the live file keeps its own name. Returns the closed files beside a live path, oldest first. */
export function closedLedgerFiles(path: string): { file: string; n: number }[] {
  const { stem, ext } = nameParts(path);
  let names: string[];
  try { names = readdirSync(dirname(path)); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return names.flatMap((name) => {
    if (!name.startsWith(stem + ".") || !name.endsWith(ext)) return [];
    const num = name.slice(stem.length + 1, name.length - ext.length);
    return /^\d{6,}$/.test(num) && Number(num) > 0 ? [{ file: join(dirname(path), name), n: Number(num) }] : [];
  }).sort((a, b) => a.n - b.n);
}
function nameParts(path: string): { stem: string; ext: string } {
  const name = basename(path);
  return name.endsWith(".jsonl") ? { stem: name.slice(0, -6), ext: ".jsonl" } : { stem: name, ext: "" };
}
const closedName = (path: string, n: number) => { const { stem, ext } = nameParts(path); return join(dirname(path), `${stem}.${String(n).padStart(6, "0")}${ext}`); };
const linesOf = (text: string) => text.split("\n").filter((l) => l.trim().length > 0);

/* What a ledger file that follows a closed one says about it, in its genesis record: the closed file's number and its
   last record. The genesis record is signed, so the link is too. */
export type LedgerLink = { file: number; seq: number; hash: string };
const isLink = (v: unknown): v is LedgerLink => {
  const l = v as Partial<LedgerLink> | null;
  return typeof l === "object" && l !== null && Number.isInteger(l.file) && l.file! >= 1 && Number.isInteger(l.seq) && l.seq! >= 0 && typeof l.hash === "string" && /^[0-9a-f]{64}$/.test(l.hash);
};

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

/* Reads the ML-DSA-65 private key (a JSON Web Key, see mldsa.ts), or writes a new one (mode 0600) and its public key
   beside it (<file>.pub) on first use, with the same exclusive-create rule as loadOrCreateKey. The default file is
   <ledger key>.mldsa. */
export function loadOrCreatePqKey(file: string, backend: MlDsaBackend = mlDsa()): { seed: Uint8Array; publicKey: Uint8Array } {
  const fromText = (t: string) => {
    const k = parseMlDsaJwk(t, backend);
    if (!k.seed) throw new Error("burgee: the ML-DSA-65 key file holds no private seed");
    return { seed: k.seed, publicKey: k.publicKey };
  };
  const existing = readIfExists(file);
  if (existing !== undefined) return fromText(existing);
  const k = backend.generate();
  try {
    writeFileSync(file, mlDsaPrivateJwk(k), { mode: 0o600, flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return fromText(readFileSync(file, "utf8"));
    throw e;
  }
  writeFileSync(file + ".pub", mlDsaPublicJwk(k.publicKey), { mode: 0o644, flag: "w" });
  return k;
}

/* A deciding rule ID as decision-class.ts makes it: signal.<name> or policy.<reason>. Lower-case words only: no command
   text fits. Linear: one character class, bounded. */
const RETRY_RULE = /^(?:signal|policy)\.[a-z0-9_]{1,64}$/;

/* A self-check event (integrity.ts): what burgee pinned at start, or the first change it found. Roles and hashes only. */
export type LedgerSelfEvent =
  | { type: "self_pinned"; self: string; config: number; program: number }
  | { type: "self_changed"; role: "config" | "program"; problem: "changed" | "missing" | "unreadable"; pinned: string; found?: string }
  /* Pennants phase 2: at start, the update packs applied (labels as in decision records) and how many listed packs were
     refused. Ids and hashes only. */
  | { type: "pennants"; active: readonly string[]; refused: number }
  /* A signed intent token bound to a session (verified) or refused for it, with a fixed reason code. The token's and its
     jti's SHA-256 only, never the token, its claims, or its plan. */
  | { type: "intent_token"; status: "verified" | "rejected"; reason: string; session: string; tokenHash?: string; jtiHash?: string }
  /* 1.0 item 15: a cost pressure point (80% of the cap reached, or a cost jump past the recent baseline). Counts only. */
  | { type: "cost_pressure"; pressure: "cap_80" | "cost_jump"; session: string; spent: number; cap: number }
  /* 1.0 item 10: what happened to a step the gate let run (fx's tool-call update), naming the decision record's seq. */
  | { type: "outcome"; session: string; decision: number; outcome: "completed" | "failed" }
  /* 1.0 item 10: a change in what the session knows (AARM R2), signed into the chain before the next decision.
     1.1: credential_exposed names the kind of credential the session saw for the first time (the rotate list), a fixed
     class from the core's exposure.ts, never what was read. */
  | { type: "context"; session: string; change: "taint_on" | "secret_seen" | "injection_seen" | "plan_drift" }
  | { type: "context"; session: string; change: "credential_exposed"; credential: CredentialClass }
  /* 1.1 outcome check (ADR 0020): a turn the agent's final message called done while a failed step stayed unresolved.
     Names the turn's number only, never the message. */
  | { type: "context"; session: string; change: "outcome_mismatch"; turn: number }
  /* 1.2 retry tripwire (tripwire.retriesAfterRefusal): the session was stopped because the agent kept trying an action
     that was refused. Names the deciding rule (a fixed rule ID such as signal.pipe_to_shell) and how many retries it
     took, never the command. */
  | { type: "context"; session: string; change: "retry_tripwire"; rule: string; retries: number }
  /* 1.2 MCP pinning (mcp.pin "session"): a server or tool list changed after the session pinned it. The change kind, and
     the server's and tool's labels (mcpLabel: a short plain name, else "other"), never an identity or a description. */
  | { type: "context"; session: string; change: "mcp_changed"; mcpChange: McpChange; server: string; tool?: string }
  /* A tool call the gate let run (or a person allowed) reported other inputs afterwards (its rawInput changed under the
     same tool call id). Names the decision record's seq (when this ledger has it) and the keyed hash of the inputs it
     reported (as paramsHash, never the text). No outcome record follows for that decision. */
  | { type: "context"; session: string; change: "params_changed_after_decision"; decision?: number; paramsHash?: string }
  /* 1.1 outcome check (ADR 0020): one per prompt turn, when the agent answered the prompt (or the gate closed first).
     Counts of the steps that ended in the turn, the turn's stop code, and with claimCheck "phrases" the claim code.
     Never the prompt, the agent's text, a command, or a path. */
  | ({ type: "turn"; session: string; turn: number; stop: TurnStop; claim?: Claim } & TurnSummary);

/* How a turn ended: ACP's stopReason when it is one of its fixed values, "error" for an error answer, "unfinished" when
   the gate closed first, and "other" for anything else. */
export const TURN_STOPS = ["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled", "error", "unfinished", "other"] as const;
export type TurnStop = (typeof TURN_STOPS)[number];
const TURN_COUNTS = ["steps", "completed", "failed", "refused", "handedBack", "unaskedFailed", "unresolvedFailed"] as const;

export type Ledger = {
  append(d: LedgerDecision): void; event?(e: LedgerSelfEvent): void; head(): { seq: number; hash: string };
  /* 1.0 item 10: HMAC-SHA-256 of canonical JSON of a tool call's parameters, keyed from this ledger's private key, so the
     hash cannot be reversed by guessing short commands without the key. The key holder can recompute it to show which
     parameters a record was about. */
  hashParams?(params: unknown): string;
  /* What was already in the file when this run opened it, checked with verifyLedger against this run's own keys before
     the first new record. Undefined for a new file. When it is not ok, the run still appends (the ledger is
     tamper-evident, not a lock), and the caller warns: records after a break are chained to it, but the chain before
     them stays broken, and --verify-ledger reports the first broken record. */
  prior?: VerifyResult;
};

export type LedgerOptions = {
  path: string;
  keyFile: string;
  /* The clock for each record's timestamp. Defaults to Date.now. */
  now?: () => number;
  /* The burgee version written into the first record. */
  version?: string;
  /* The signature algorithm for a new ledger. Defaults to hybrid (Ed25519+ML-DSA-65). An existing ledger keeps the
     algorithm its genesis record names; asking for a different one is an error. */
  alg?: LedgerAlg;
  /* The ML-DSA-65 private key for a hybrid ledger. Defaults to <keyFile>.mldsa. */
  pqKeyFile?: string;
  /* Which ML-DSA-65 implementation signs. Defaults to node:crypto when the runtime has it, else @noble/post-quantum. */
  mlDsa?: MlDsaBackend;
  /* 1.0 item 11: after every N decision records in the file, write a signed "checkpoint" record naming how many decision
     records the ledger holds so far. Verify checks each checkpoint's count against its own. Off when absent. */
  checkpointEvery?: number;
  /* #243: when the file already holds at least this many records as this run opens it, close it with a signed checkpoint
     and go on in a new file whose genesis record names the closed one's head. Only at open, never partway through a run,
     because an outcome record names its decision by its place in the same file. A file that does not verify is not
     closed. Off when absent. */
  rotateEvery?: number;
  /* Check the whole file before the first new record (the "prior" result). Default true. The hooks turn it off: they
     open the ledger once per tool call. */
  checkPrior?: boolean;
  /* The record version for a NEW hybrid ledger: 3 (receipts, the default) or 2 (as written before 1.0). An existing
     ledger keeps its genesis record's version whatever this says. */
  recordVersion?: 2 | 3;
  /* Pennants phase 2: the update packs applied this run, as <id>@<first 16 hex of the pack file's SHA-256>
     (pennants.ts pennantLabel). Every decision record then names them in "pennants", so a reader can tell which rule set
     decided it. Left out or empty: decision records are exactly as before. */
  pennants?: readonly string[];
};

/* A Pennant label in the ledger: the pack id and a short hash. Fixed shape, so no other text fits. */
const PENNANT_LABEL = /^PN-\d{4}-W\d{2}(?:\.[1-9]\d{0,2})?@[0-9a-f]{16}$/;

/* Opens a ledger file for appending. A new file starts with a genesis record that carries the public key (and, for a
   hybrid ledger, the ML-DSA-65 public key). An existing file continues from its last record with its genesis record's
   algorithm; burgee does not re-verify it here (that is --verify-ledger). */
export function openLedger(o: LedgerOptions): Ledger {
  const { privateKey, publicKey } = loadOrCreateKey(o.keyFile);
  const now = o.now ?? (() => Date.now());
  let seq = -1;
  let prev = GENESIS_PREV;
  let alg: LedgerAlg = o.alg ?? LEDGER_DEFAULT_ALG;
  let genesisPqKey: string | undefined;
  let decisionCount = 0;
  let version: number | undefined;
  let closed = false;
  const current = readIfExists(o.path);
  let unended = current !== undefined && current.length > 0 && !current.endsWith("\n");
  if (current !== undefined) {
    const lines = linesOf(current);
    const first = lines[0], last = lines.at(-1);
    if (first && last) {
      const g = JSON.parse(first) as { alg?: unknown; pqKey?: unknown };
      if (!(LEDGER_ALGORITHMS as readonly unknown[]).includes(g.alg)) throw new Error(`burgee: the ledger's first record names no known algorithm: ${o.path}`);
      if (o.alg !== undefined && o.alg !== g.alg) throw new Error(`burgee: the ledger is ${String(g.alg)}; it cannot continue as ${o.alg}: ${o.path}`);
      alg = g.alg as LedgerAlg;
      version = (g as { v?: unknown }).v as number;
      if (typeof g.pqKey === "string") genesisPqKey = g.pqKey;
      const r = JSON.parse(last) as { seq?: unknown; hash?: unknown; type?: unknown; closed?: unknown };
      if (typeof r.seq !== "number" || typeof r.hash !== "string") throw new Error(`burgee: the ledger's last line is not a ledger record: ${o.path}`);
      seq = r.seq; prev = r.hash;
      closed = r.type === "checkpoint" && r.closed === true;
      for (const l of lines) if (l.includes('"type":"decision"')) decisionCount++;
    }
  }
  const backend = o.mlDsa ?? mlDsa();
  const pqFor = (a: LedgerAlg) => (a === HYBRID_ALG ? loadOrCreatePqKey(o.pqKeyFile ?? o.keyFile + ".mldsa", backend) : undefined);
  let pq = pqFor(alg);
  if (pq && genesisPqKey !== undefined && genesisPqKey !== Buffer.from(pq.publicKey).toString("base64")) {
    throw new Error(`burgee: the ML-DSA-65 key is not the one this ledger's genesis record names: ${o.path}`);
  }
  /* The file as found, checked once before anything is appended (smoke test B2: a ledger edited between runs was appended
     to with no word). Pinned to this run's own keys, so a file signed by another key reads as broken too. */
  const prior = current !== undefined && seq >= 0 && o.checkPrior !== false
    ? verifyLedger(current, { publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), mlDsa: backend })
    : undefined;
  const versionFor = (a: LedgerAlg) => (a === HYBRID_ALG ? (o.recordVersion ?? LEDGER_VERSION) : LEDGER_VERSION_OF[a]);
  let ver = version ?? versionFor(alg);
  const pennants = (o.pennants ?? []).filter((l) => PENNANT_LABEL.test(l));
  const paramsKey = createHash("sha256").update("burgee params v1\0").update(privateKey.export({ type: "pkcs8", format: "der" })).digest();
  const write = (body: Record<string, unknown>) => {
    const rec: Record<string, unknown> = { v: ver, seq: seq + 1, prev, ts: new Date(now()).toISOString(), alg, ...body };
    rec.hash = recordHash(rec);
    const msg = Buffer.from(rec.hash as string, "hex");
    rec.sig = sign(null, msg, privateKey).toString("base64");
    if (pq) rec.pqSig = Buffer.from(backend.sign(msg, pq.seed, pq.publicKey)).toString("base64");
    /* A last line that lost its newline (an editor, a copy) would otherwise run into this record. */
    appendFileSync(o.path, (unended ? "\n" : "") + JSON.stringify(rec) + "\n", { mode: 0o600 });
    unended = false;
    seq += 1; prev = rec.hash as string;
  };
  /* Rotate, or finish a rotation that stopped after the closing record. */
  if (seq >= 0 && prior?.ok !== false && (closed || (o.rotateEvery !== undefined && seq + 1 >= o.rotateEvery))) {
    if (!closed) write({ type: "checkpoint", decisions: decisionCount, closed: true });
    renameSync(o.path, closedName(o.path, (closedLedgerFiles(o.path).at(-1)?.n ?? 0) + 1));
    seq = -1; prev = GENESIS_PREV; decisionCount = 0;
    alg = o.alg ?? LEDGER_DEFAULT_ALG; ver = versionFor(alg); pq = pqFor(alg);
  }
  if (seq === -1) {
    /* Read from the closed file itself, so a rotation that stopped after the rename still links up. */
    const before = closedLedgerFiles(o.path).at(-1);
    let continues: LedgerLink | undefined;
    if (before) {
      const r = JSON.parse(linesOf(readFileSync(before.file, "utf8")).at(-1) ?? "null") as { seq?: unknown; hash?: unknown } | null;
      const link = { file: before.n, seq: r?.seq, hash: r?.hash };
      if (!isLink(link)) throw new Error(`burgee: the last line of the closed ledger is not a ledger record: ${before.file}`);
      continues = link;
    }
    write({
      type: "genesis", key: publicKey.export({ type: "spki", format: "der" }).toString("base64"), keyId: keyIdOf(publicKey),
      ...(pq ? { pqKey: Buffer.from(pq.publicKey).toString("base64"), pqKeyId: pqKeyIdOf(pq.publicKey) } : {}),
      ...(o.version ? { burgee: o.version } : {}),
      ...(continues ? { continues } : {}),
    });
  }
  return {
    ...(prior ? { prior } : {}),
    append(d) {
      write({
        type: "decision", session: d.session, tool: d.tool, kind: d.kind, ...(d.tier !== undefined ? { tier: d.tier } : {}),
        ...(d.signals ? { signals: [...d.signals] } : {}), attack: [...d.attack], decision: d.decision, reason: d.reason, ...(d.cost !== undefined ? { cost: d.cost } : {}),
        ...(d.spent !== undefined ? { spent: d.spent } : {}), ...(d.cap !== undefined ? { cap: d.cap } : {}), scorer: d.scorer, ...(d.hook && HOOK_POINTS.includes(d.hook) ? { hook: d.hook } : {}), ...(d.plan ? { plan: d.plan } : {}), ...(d.scoped ? { scoped: true } : {}),
        ...(d.personAnswer ? { personAnswer: d.personAnswer } : {}), ...(d.agentHash ? { agentHash: d.agentHash } : {}),
        ...(d.handBack ? { handBack: d.handBack } : {}), ...(d.intent ? { intent: d.intent } : {}),
        ...(d.actionClass ? { actionClass: d.actionClass } : {}), ...(d.rule ? { rule: d.rule } : {}),
        ...(d.paramsHash && /^[0-9a-f]{64}$/.test(d.paramsHash) ? { paramsHash: d.paramsHash } : {}), ...(d.approver ? { approver: d.approver } : {}),
        ...(d.approver === "reviewer" && d.reviewer && /^[0-9a-f]{16}$/.test(d.reviewer) ? { reviewer: d.reviewer } : {}),
        ...(d.approver === "reviewer" && d.displayHash && /^[0-9a-f]{64}$/.test(d.displayHash) ? { displayHash: d.displayHash } : {}),
        ...(d.approver === "reviewer" && d.approval && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(d.approval) ? { approval: d.approval } : {}),
        ...(d.principal && /^[0-9a-f]{16}$/.test(d.principal) ? { principal: d.principal } : {}), ...(d.service && /^[0-9a-f]{16}$/.test(d.service) ? { service: d.service } : {}),
        ...(d.roleScope && /^[0-9a-f]{16}$/.test(d.roleScope) ? { roleScope: d.roleScope } : {}),
        ...(pennants.length > 0 ? { pennants: [...pennants] } : {}),
      });
      decisionCount++;
      const every = o.checkpointEvery;
      if (every !== undefined && every > 0 && decisionCount % every === 0) write({ type: "checkpoint", decisions: decisionCount });
    },
    event(e) {
      const hex = (v: string) => { if (!/^[0-9a-f]{64}$/.test(v)) throw new Error("burgee: a ledger hash must be 64 hex characters"); return v; };
      if (e.type === "intent_token") {
        if (!/^[a-z_]{1,40}$/.test(e.reason)) throw new Error("burgee: an intent token reason must be a fixed code");
        write({ type: e.type, status: e.status, reason: e.reason, session: e.session, ...(e.tokenHash ? { tokenHash: hex(e.tokenHash) } : {}), ...(e.jtiHash ? { jtiHash: hex(e.jtiHash) } : {}) });
      } else if (e.type === "outcome") {
        if (e.outcome !== "completed" && e.outcome !== "failed") throw new Error("burgee: an outcome must be a fixed code");
        if (!Number.isInteger(e.decision) || e.decision < 0 || e.decision > seq) throw new Error("burgee: an outcome must name an earlier record");
        write({ type: e.type, session: e.session, decision: e.decision, outcome: e.outcome });
      } else if (e.type === "context") {
        if (!["taint_on", "secret_seen", "injection_seen", "plan_drift", "credential_exposed", "outcome_mismatch", "retry_tripwire", "mcp_changed", "params_changed_after_decision"].includes(e.change)) throw new Error("burgee: a context change must be a fixed code");
        if (e.change === "credential_exposed") {
          if (!isCredentialClass(e.credential)) throw new Error("burgee: a credential class must be a fixed code");
          write({ type: e.type, session: e.session, change: e.change, credential: e.credential });
        } else if (e.change === "outcome_mismatch") {
          if (!Number.isInteger(e.turn) || e.turn < 1) throw new Error("burgee: a turn number must be a positive whole number");
          write({ type: e.type, session: e.session, change: e.change, turn: e.turn });
        } else if (e.change === "retry_tripwire") {
          if (!RETRY_RULE.test(e.rule)) throw new Error("burgee: a retry tripwire rule must be a fixed rule ID");
          if (!Number.isInteger(e.retries) || e.retries < 0 || e.retries > 10_000) throw new Error("burgee: a retry count must be a whole number");
          write({ type: e.type, session: e.session, change: e.change, rule: e.rule, retries: e.retries });
        } else if (e.change === "params_changed_after_decision") {
          if (e.decision !== undefined && (!Number.isInteger(e.decision) || e.decision < 0 || e.decision > seq)) throw new Error("burgee: a changed-inputs record must name an earlier record");
          write({ type: e.type, session: e.session, change: e.change, ...(e.decision !== undefined ? { decision: e.decision } : {}), ...(e.paramsHash !== undefined ? { paramsHash: hex(e.paramsHash) } : {}) });
        } else if (e.change === "mcp_changed") {
          if (!isMcpChange(e.mcpChange)) throw new Error("burgee: an MCP change must be a fixed code");
          if (mcpLabel(e.server) !== e.server || (e.tool !== undefined && mcpLabel(e.tool) !== e.tool)) throw new Error("burgee: an MCP server or tool label must be a short plain name");
          write({ type: e.type, session: e.session, change: e.change, mcpChange: e.mcpChange, server: e.server, ...(e.tool !== undefined ? { tool: e.tool } : {}) });
        } else write({ type: e.type, session: e.session, change: e.change });
      } else if (e.type === "turn") {
        if (!(TURN_STOPS as readonly string[]).includes(e.stop)) throw new Error("burgee: a turn stop must be a fixed code");
        if (e.claim !== undefined && e.claim !== "claimed" && e.claim !== "not_claimed" && e.claim !== "unscanned") throw new Error("burgee: a claim must be a fixed code");
        if (!Number.isInteger(e.turn) || e.turn < 1) throw new Error("burgee: a turn number must be a positive whole number");
        const counts: Record<string, number> = {};
        for (const k of TURN_COUNTS) {
          const v = e[k];
          if (!Number.isInteger(v) || v < 0) throw new Error("burgee: a turn count must be a whole number");
          counts[k] = v;
        }
        write({ type: e.type, session: e.session, turn: e.turn, stop: e.stop, ...counts, ...(e.claim ? { claim: e.claim } : {}) });
      } else if (e.type === "cost_pressure") {
        if (e.pressure !== "cap_80" && e.pressure !== "cost_jump") throw new Error("burgee: a cost pressure point must be a fixed code");
        write({ type: e.type, pressure: e.pressure, session: e.session, spent: e.spent, cap: e.cap });
      } else if (e.type === "pennants") write({ type: e.type, active: e.active.filter((l) => PENNANT_LABEL.test(l)), refused: Math.max(0, Math.trunc(e.refused)) });
      else if (e.type === "self_pinned") write({ type: e.type, self: hex(e.self), config: e.config, program: e.program });
      else write({ type: e.type, role: e.role, problem: e.problem, pinned: hex(e.pinned), ...(e.found ? { found: hex(e.found) } : {}) });
    },
    head: () => ({ seq, hash: prev }),
    hashParams: (params) => createHmac("sha256", paramsKey).update(canonicalJson(params ?? null), "utf8").digest("hex"),
  };
}

export type VerifyResult =
  | { ok: true; count: number; decisions: number; head: string; keyId: string; alg: LedgerAlg; pqKeyId?: string;
      /* #244: records whose timestamp is earlier than the one before them, when there are any. ts is the machine's own
         clock, so this is a warning about the clock, not a broken chain. */
      clock?: { backward: number; firstSeq: number; maxMs: number };
      /* #243: the closed file this one follows, and whether this file is itself closed. */
      continues?: LedgerLink; closed?: true }
  | { ok: false; count: number; brokenSeq: number; line: number; problem: string };

export type VerifyOptions = {
  /* The Ed25519 public key to pin (PEM, <ledger>.key.pub). */
  publicKeyPem?: string;
  /* The ML-DSA-65 public key to pin (JWK, <ledger>.key.mldsa.pub). Pinning it also requires a hybrid ledger, so a ledger
     rewritten as Ed25519 only (a downgrade) fails. */
  pqPublicKeyJwk?: string;
  /* Which ML-DSA-65 implementation verifies. Defaults to node:crypto when the runtime has it, else @noble/post-quantum. */
  mlDsa?: MlDsaBackend;
};

/* Replays a ledger: every line parses, seq counts up from 0 with no gaps, each record names the previous hash, each hash
   matches its contents, the algorithm is on the allowlist and is the genesis record's, and each signature checks against
   the genesis key (or the pinned public key, when one is given, which must also match the genesis key). On a hybrid
   ledger both signatures must be present and verify. Stops at the first broken record. */
export function verifyLedger(text: string, opts: VerifyOptions = {}): VerifyResult {
  const lines = text.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { ok: false, count: 0, brokenSeq: 0, line: 0, problem: "empty ledger" };
  const pinned = opts.publicKeyPem ? createPublicKey(opts.publicKeyPem) : undefined;
  const backend = opts.mlDsa ?? mlDsa();
  const pinnedPq = opts.pqPublicKeyJwk !== undefined ? parseMlDsaJwk(opts.pqPublicKeyJwk, backend).publicKey : undefined;
  let key: KeyObject | undefined;
  let pqKey: Uint8Array | undefined;
  let alg: LedgerAlg = "Ed25519";
  let keyId = "";
  let prev = GENESIS_PREV;
  let decisions = 0;
  let version: unknown;
  let lastTs = NaN;
  let clock: { backward: number; firstSeq: number; maxMs: number } | undefined;
  let continues: LedgerLink | undefined;
  let closed = false;
  for (let i = 0; i < lines.length; i++) {
    const fail = (problem: string): VerifyResult => ({ ok: false, count: i, brokenSeq: i, line: i + 1, problem });
    let r: Record<string, unknown>;
    try { r = JSON.parse(lines[i]!) as Record<string, unknown>; } catch { return fail("not valid JSON"); }
    if (!(Object.values(LEDGER_VERSIONS_OF).flat() as unknown[]).includes(r.v)) return fail(`unknown ledger version ${JSON.stringify(r.v)}`);
    if (!(LEDGER_ALGORITHMS as readonly unknown[]).includes(r.alg)) return fail(`algorithm ${JSON.stringify(r.alg)} is not allowed (allowed: ${LEDGER_ALGORITHMS.join(", ")})`);
    if (!LEDGER_VERSIONS_OF[r.alg as LedgerAlg].includes(r.v as number)) return fail(`ledger version ${JSON.stringify(r.v)} does not go with algorithm ${String(r.alg)}`);
    if (i > 0 && r.alg !== alg) return fail(`algorithm ${String(r.alg)} is not this ledger's (${alg}); a ledger never changes algorithm`);
    if (i > 0 && r.v !== version) return fail(`ledger version ${JSON.stringify(r.v)} is not this ledger's (${version}); a ledger never changes version`);
    if (r.seq !== i) return fail(`expected seq ${i}, found ${JSON.stringify(r.seq)} (a record was deleted, inserted, or moved)`);
    if (r.prev !== prev) return fail("previous-hash link does not match the record before it (a record was deleted, inserted, or moved)");
    if (typeof r.hash !== "string" || r.hash !== recordHash(r)) return fail("hash does not match the record's contents (the record was edited)");
    if (closed) return fail("a record follows the checkpoint that closed this file");
    if (i === 0) {
      if (r.continues !== undefined) {
        if (!isLink(r.continues)) return fail("the genesis record's link to the file before it is not readable");
        continues = r.continues;
      }
      if (r.type !== "genesis" || typeof r.key !== "string") return fail("the first record is not a genesis record with a public key");
      try { key = createPublicKey({ key: Buffer.from(r.key, "base64"), format: "der", type: "spki" }); } catch { return fail("the genesis public key cannot be read"); }
      if (key.asymmetricKeyType !== "ed25519") return fail("the genesis public key is not an Ed25519 key");
      if (pinned && !pinned.equals(key)) return fail("the genesis public key is not the pinned key (the whole ledger may have been rewritten)");
      keyId = keyIdOf(key);
      alg = r.alg as LedgerAlg;
      version = r.v;
      if (alg === HYBRID_ALG) {
        if (typeof r.pqKey !== "string") return fail("the hybrid genesis record has no ML-DSA-65 public key");
        pqKey = new Uint8Array(Buffer.from(r.pqKey, "base64"));
        if (pqKey.length !== ML_DSA_PUBLIC_KEY_BYTES) return fail("the genesis ML-DSA-65 public key has the wrong length");
        if (pinnedPq && !Buffer.from(pinnedPq).equals(Buffer.from(pqKey))) return fail("the genesis ML-DSA-65 public key is not the pinned key (the whole ledger may have been rewritten)");
      } else if (pinnedPq) {
        return fail(`the ledger is ${alg} only, but an ML-DSA-65 key is pinned (a hybrid ledger rewritten without its post-quantum signatures fails here)`);
      } else if (r.pqKey !== undefined) {
        return fail("an Ed25519-only genesis record carries an ML-DSA-65 key");
      }
    }
    const msg = Buffer.from(r.hash, "hex");
    const edOk = (sig: string) => { try { return verify(null, msg, key!, Buffer.from(sig, "base64")); } catch { return false; } };
    if (alg === HYBRID_ALG) {
      /* Fail closed: both signatures, every record. */
      if (typeof r.sig !== "string" || r.sig.length === 0) return fail("the Ed25519 signature is missing (a hybrid ledger needs both signatures)");
      if (typeof r.pqSig !== "string" || r.pqSig.length === 0) return fail("the ML-DSA-65 signature is missing (a hybrid ledger needs both signatures)");
      if (!edOk(r.sig)) return fail("Ed25519 signature does not verify");
      if (!backend.verify(new Uint8Array(Buffer.from(r.pqSig, "base64")), msg, pqKey!)) return fail("ML-DSA-65 signature does not verify");
    } else {
      if (r.pqSig !== undefined) return fail("an Ed25519-only record carries an ML-DSA-65 signature");
      if (typeof r.sig !== "string" || !edOk(r.sig)) return fail("signature does not verify");
    }
    /* Byte form: the line must be exactly what burgee writes, and each signature canonical base64. Base64 decoding is
       lenient (padding bits, "=" and stray bytes are ignored), and JSON.parse skips whitespace, so without this a byte of the
       file could change and the record still verify. A tamper-evident file has one valid spelling per record. */
    const b64ok = (v: unknown) => v === undefined || (typeof v === "string" && Buffer.from(v, "base64").toString("base64") === v);
    if (!b64ok(r.sig) || !b64ok(r.pqSig)) return fail("a signature is not in canonical base64 (the record's bytes were changed)");
    if (lines[i] !== JSON.stringify(r)) return fail("the line is not in the exact form burgee writes (the record's bytes were changed)");
    if (r.type === "decision") decisions++;
    if (r.type === "checkpoint" && r.decisions !== decisions) return fail(`checkpoint names ${JSON.stringify(r.decisions)} decisions, but ${decisions} came before it (a decision record was removed or added)`);
    if (r.type === "checkpoint" && r.closed === true) closed = true;
    const ts = typeof r.ts === "string" ? Date.parse(r.ts) : NaN;
    if (ts < lastTs) clock = { backward: (clock?.backward ?? 0) + 1, firstSeq: clock?.firstSeq ?? i, maxMs: Math.max(clock?.maxMs ?? 0, lastTs - ts) };
    if (!Number.isNaN(ts)) lastTs = ts;
    prev = r.hash;
  }
  return { ok: true, count: lines.length, decisions, head: prev, keyId, alg, ...(pqKey ? { pqKeyId: pqKeyIdOf(pqKey) } : {}),
    ...(clock ? { clock } : {}), ...(continues ? { continues } : {}), ...(closed ? { closed: true as const } : {}) };
}

/* #243: checks a rotated ledger. Files are oldest first, each with its number (the live file has none). Every file must
   verify, and each must name the head of the one before it. The oldest file here may follow one that was deleted under a
   retention rule: that is not a break, and "missing" names it. A file missing from the middle or the end is a break: a
   closed file always has one after it (or burgee stopped while it was rotating, and its next start writes it).
   The ML-DSA-65 pin applies from the first hybrid file on: a ledger may begin with Ed25519-only files, never go back. */
export type LedgerSetResult =
  | { ok: true; files: Extract<VerifyResult, { ok: true }>[]; missing?: LedgerLink }
  | { ok: false; file: string; problem: string; result?: Extract<VerifyResult, { ok: false }> };
export function verifyLedgerSet(files: readonly { name: string; n?: number; text: string }[], opts: VerifyOptions = {}): LedgerSetResult {
  const done: Extract<VerifyResult, { ok: true }>[] = [];
  const { pqPublicKeyJwk: _pin, ...edOnly } = opts;
  const firstHybrid = files.findIndex((f) => f.text.includes(`"alg":"${HYBRID_ALG}"`));
  for (const [i, f] of files.entries()) {
    const r = verifyLedger(f.text, i < firstHybrid ? edOnly : opts);
    if (r.ok && i > firstHybrid && firstHybrid !== -1 && r.alg !== HYBRID_ALG) return { ok: false, file: f.name, problem: "it is Ed25519 only, and a file before it is hybrid (a file was replaced)" };
    if (!r.ok) return { ok: false, file: f.name, problem: r.problem, result: r };
    const before = files[i - 1], b = done[i - 1];
    if (before && b) {
      if (!r.continues) return { ok: false, file: f.name, problem: `it does not name ${before.name} as the file before it (a file was replaced or started over)` };
      if (r.continues.file !== before.n) return { ok: false, file: f.name, problem: `it follows closed file ${r.continues.file}, which is not here (a file was removed or renamed)` };
      if (r.continues.hash !== b.head || r.continues.seq !== b.count - 1) return { ok: false, file: f.name, problem: `the head it names is not the last record of ${before.name} (one of the two was rewritten or cut short)` };
    }
    done.push(r);
  }
  const last = files.at(-1);
  if (last && (last.n !== undefined || (files.length > 1 && done.at(-1)!.closed))) return { ok: false, file: last.name, problem: "it was closed by rotation, and the file after it is not here (removed, or burgee stopped while rotating: start burgee once and check again)" };
  const first = done[0]?.continues;
  return { ok: true, files: done, ...(first ? { missing: first } : {}) };
}

/* The rows --verify-ledger adds when a ledger has closed files, or follows one that is not here. */
export function formatLedgerSet(r: LedgerSetResult): string {
  if (!r.ok) return `burgee: ✗ ledger files BROKEN\n        file  ${r.file}\n        why   ${r.problem}`;
  const earlier = r.files.length - 1;
  const rows = [`burgee: ✓ ledger files OK  ${earlier} closed file${earlier === 1 ? "" : "s"} before this one, ${r.files.reduce((n, f) => n + f.count, 0)} records in all`];
  if (r.missing) rows.push(`        note  closed file ${r.missing.file} (head ${r.missing.hash.slice(0, 16)}) is not here, so nothing before it was checked`);
  return rows.join("\n");
}

const clockText = (c: { backward: number; firstSeq: number; maxMs: number }) =>
  `went back ${c.backward} time${c.backward === 1 ? "" : "s"}, first at seq ${c.firstSeq}, by up to ${c.maxMs < 1000 ? `${c.maxMs} ms` : `${Math.round(c.maxMs / 1000)} s`}`;

/* What --verify-ledger prints: two lines. OK names the head hash to ship off the machine; BROKEN names the first bad record. */
export function formatVerify(file: string, r: VerifyResult): string {
  /* Short rows that fit 80 columns: the verdict first, then the file, key, and head (or the problem) under it. */
  return r.ok
    ? `burgee: ✓ ledger OK  ${r.count} records (${r.decisions} decisions), ${r.alg}\n        file  ${file}\n        key   ${r.keyId}\n        head  ${r.head}${r.clock ? `\n        clock ${clockText(r.clock)}` : ""}`
    : `burgee: ✗ ledger BROKEN at seq ${r.brokenSeq} (line ${r.line}), ${r.count} records before it verified\n        file  ${file}\n        why   ${r.problem}`;
}

/* 1.0 item 11: anchoring. An anchor file is JSON Lines of {"seq","hash"} heads, one per verify, kept where the agent
   cannot write (another machine, a git repo the agent has no push to, a ticket). checkAnchor runs after verifyLedger
   passed: every anchored head must still be in the ledger at its seq with the same hash. A ledger rewritten from the
   start with the same key, or cut short, fails here even though its own chain verifies. Honest limit: an anchor only
   helps if the agent cannot reach it; an anchor file in the agent's working tree proves nothing. */
export type AnchorHead = { seq: number; hash: string };
export type AnchorResult =
  | { ok: true; checked: number; head: AnchorHead; appended: boolean }
  | { ok: false; checked: number; problem: string };

export function parseAnchor(text: string): AnchorHead[] {
  const out: AnchorHead[] = [];
  for (const [i, l] of text.split("\n").entries()) {
    if (l.trim().length === 0) continue;
    let r: unknown;
    try { r = JSON.parse(l); } catch { throw new Error(`burgee: anchor line ${i + 1} is not valid JSON`); }
    const h = r as Partial<AnchorHead>;
    if (typeof h.seq !== "number" || !Number.isInteger(h.seq) || h.seq < 0 || typeof h.hash !== "string" || !/^[0-9a-f]{64}$/.test(h.hash)) {
      throw new Error(`burgee: anchor line ${i + 1} is not a {"seq","hash"} head`);
    }
    out.push({ seq: h.seq, hash: h.hash });
  }
  return out;
}

/* Checks a verified ledger's text against the anchored heads. Returns the ledger's current head and whether it is newer
   than the last anchored one (the caller appends it). closed: the texts of a rotated ledger's closed files, where an
   older anchored head may be; seq starts again at 0 in each file. */
export function checkAnchor(ledgerText: string, anchors: readonly AnchorHead[], closed: readonly string[] = []): AnchorResult {
  const lines = linesOf(ledgerText);
  const at = (from: readonly string[], seq: number) => { const l = from[seq]; return l === undefined ? undefined : (JSON.parse(l) as { hash?: unknown }).hash; };
  const hashAt = (seq: number) => at(lines, seq);
  const earlier = closed.map(linesOf);
  let checked = 0;
  for (const a of anchors) {
    if (earlier.some((from) => at(from, a.seq) === a.hash)) { checked++; continue; }
    const found = hashAt(a.seq);
    if (found === undefined) return { ok: false, checked, problem: `anchored head at seq ${a.seq} is past the ledger's end (${lines.length} records): the ledger was cut short or rewritten` };
    if (found !== a.hash) return { ok: false, checked, problem: `anchored head at seq ${a.seq} does not match the ledger's record there: the ledger was rewritten` };
    checked++;
  }
  const head = { seq: lines.length - 1, hash: String(hashAt(lines.length - 1)) };
  const last = anchors.at(-1);
  return { ok: true, checked, head, appended: last === undefined || (closed.length > 0 ? head.hash !== last.hash : head.seq > last.seq) };
}

export function formatAnchor(file: string, r: AnchorResult): string {
  return r.ok
    ? `burgee: ✓ anchor OK  ${r.checked} anchored head${r.checked === 1 ? "" : "s"} matched${r.appended ? `; head seq ${r.head.seq} added` : "; nothing new to add"}\n        file  ${file}`
    : `burgee: ✗ anchor BROKEN after ${r.checked} matched\n        file  ${file}\n        why   ${r.problem}`;
}
