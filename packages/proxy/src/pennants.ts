/* Pennants phase 2: signed update packs, loaded from local files and applied tighten-only (docs/pennants.md).

   burgee.json names the packs: "pennants": { "files": ["pennants/PN-2026-W51.json"] }, each relative to burgee.json,
   each with a detached signature beside it (<file>.sig). Nothing is fetched: a pack reaches the machine only as a file
   someone put there. (Where packs are published is not decided yet; a later fetch step would only write these files.)

   For each file, in this order, and the first problem refuses that whole pack:
     1. read the pack's bytes and its .sig file (a missing .sig: unsigned);
     2. the .sig names a key burgee pins in PENNANT_KEYS below (unknown_key otherwise);
     3. the Ed25519 signature verifies over "burgee pennant v1\0" followed by the pack's exact bytes (node:crypto;
        bad_signature otherwise). The signature is checked before the pack is parsed;
     4. the bytes parse as JSON and the pack passes the core's check against the base set (validatePack: the format, the
        id, and that every change only raises or adds; malformed or invalid otherwise);
     5. the file is named for its id (PN-2026-W51.json), so one signed pack cannot stand in for another under its name;
     6. no other listed pack has the same id;
     7. with the pack applied, each of its own drill steps gets at least the tier it names (cases_failed otherwise).
   The packs that pass are applied together (oldest id first). If their steps no longer all hold together, every pack is
   refused. A refused pack never changes a rule: the gate keeps the base set plus the packs that passed (fail closed),
   and says so in one line on stderr, even with --quiet.

   The signing key is a dedicated Pennant key, not the release key or a ledger key. PENNANT_KEYS pins one key, id
   1d6e1d2897eda816: its public half is below; its private half is kept offline by the maintainer and is never in this
   repository or in CI. docs/pennants.md says how the key was made and how anyone can check the pinned id. */
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { wrapWords } from "./status.js";
import { activePennants, pennantCases, pennantProblems, usePennants, comparePennantIds, type PennantPack } from "./core/index.js";

/* A pinned Pennant public key: its id (the first 16 hex characters of the SHA-256 of the base64 SPKI DER, the same key id
   the decision ledger uses) and the base64 SPKI DER itself. */
export type PennantKey = { id: string; spki: string };

/* The production Pennant keys: the dedicated Pennant key, kept offline (docs/pennants.md, "The signing key"). */
export const PENNANT_KEYS: readonly PennantKey[] = [
  { id: "1d6e1d2897eda816", spki: "MCowBQYDK2VwAyEAvdWWK5GexjsokQ6AHfWfl2WfbycJ9PUV3qXxW+gPswg=" },
];

/* The largest pack file and signature file burgee reads. */
export const MAX_PACK_BYTES = 1024 * 1024;
const MAX_SIG_BYTES = 4096;

/* The bytes in front of a pack's bytes in the signed message, so a Pennant signature means nothing in any other place. */
export const PENNANT_SIGNING_CONTEXT = "burgee pennant v1\0";

export const PENNANT_PROBLEMS = ["unreadable", "unsigned", "unknown_key", "bad_signature", "malformed", "invalid", "wrong_name", "duplicate", "cases_failed"] as const;
export type PennantProblem = (typeof PENNANT_PROBLEMS)[number];

export type LoadedPennant = { file: string; id: string; sha256: string; pack: PennantPack };
export type RefusedPennant = { file: string; id?: string; problem: PennantProblem; detail: string };
export type PennantLoad = { active: LoadedPennant[]; refused: RefusedPennant[] };

const keyIdOf = (spkiDer: Buffer): string => createHash("sha256").update(spkiDer.toString("base64"), "utf8").digest("hex").slice(0, 16);

/* A pinned key as a KeyObject, or undefined when it is not an Ed25519 key whose id matches. */
function keyOf(k: PennantKey): KeyObject | undefined {
  try {
    const der = Buffer.from(k.spki, "base64");
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    return key.asymmetricKeyType === "ed25519" && keyIdOf(der) === k.id ? key : undefined;
  } catch { return undefined; }
}

/* The id a public key gets in a .sig file and in PENNANT_KEYS. */
export const pennantKeyId = (publicKey: KeyObject): string => keyIdOf(publicKey.export({ type: "spki", format: "der" }));

/* The message a Pennant signature covers. */
export const pennantMessage = (bytes: Buffer): Buffer => Buffer.concat([Buffer.from(PENNANT_SIGNING_CONTEXT, "utf8"), bytes]);

/* A file's bytes, read through one open descriptor whose size is checked first. */
function readCapped(path: string, max: number): Buffer | "missing" | "too_large" {
  let fd: number;
  try { fd = openSync(path, "r"); } catch { return "missing"; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return "missing";
    if (st.size > max) return "too_large";
    const bytes = readFileSync(fd);
    return bytes.length > max ? "too_large" : bytes;
  } catch { return "missing"; } finally { closeSync(fd); }
}

const isB64 = (v: unknown): v is string => typeof v === "string" && v.length > 0 && Buffer.from(v, "base64").toString("base64") === v;

/* Checks one pack file up to step 5 (signature, format, tighten-only, name). Pure apart from reading the two files. */
export function readPennant(file: string, keys: readonly PennantKey[] = PENNANT_KEYS): LoadedPennant | RefusedPennant {
  const refuse = (problem: PennantProblem, detail: string, id?: string): RefusedPennant => ({ file, ...(id ? { id } : {}), problem, detail });
  /* Sizes are checked on the open file before it is read whole, so a huge file cannot stall the start (one open, no
     check-then-read race). */
  const bytes = readCapped(file, MAX_PACK_BYTES);
  if (bytes === "missing") return refuse("unreadable", "the pack file cannot be read");
  if (bytes === "too_large") return refuse("malformed", `the pack file is larger than ${MAX_PACK_BYTES / 1024} KiB`);
  const sigBytes = readCapped(file + ".sig", MAX_SIG_BYTES);
  if (sigBytes === "missing") return refuse("unsigned", `no signature file (${basename(file)}.sig)`);
  if (sigBytes === "too_large") return refuse("bad_signature", "the signature file is too large");
  const sigText = sigBytes.toString("utf8");
  let sig: unknown;
  try { sig = JSON.parse(sigText); } catch { return refuse("bad_signature", "the signature file is not JSON"); }
  const s = sig as Record<string, unknown>;
  if (typeof sig !== "object" || sig === null || Array.isArray(sig) || Object.keys(s).sort().join() !== "alg,format,key,sig" || s.format !== 1 || s.alg !== "Ed25519" || typeof s.key !== "string" || !isB64(s.sig))
    return refuse("bad_signature", 'the signature file is not { "format": 1, "alg": "Ed25519", "key": <key id>, "sig": <base64> }');
  const pinned = keys.find((k) => k.id === s.key);
  const key = pinned ? keyOf(pinned) : undefined;
  if (!key) return refuse("unknown_key", keys.length === 0 ? `signed by key ${String(s.key).slice(0, 16)}, and this burgee pins no Pennant key yet` : `signed by key ${String(s.key).slice(0, 16)}, which this burgee does not pin`);
  let ok = false;
  try { ok = verify(null, pennantMessage(bytes), key, Buffer.from(s.sig as string, "base64")); } catch { ok = false; }
  if (!ok) return refuse("bad_signature", `the signature does not verify with key ${pinned!.id}`);
  let pack: unknown;
  try { pack = JSON.parse(bytes.toString("utf8")); } catch { return refuse("malformed", "the pack is not JSON"); }
  const id = typeof (pack as { pennant?: unknown } | null)?.pennant === "string" ? (pack as { pennant: string }).pennant : undefined;
  const problems = pennantProblems(pack);
  if (problems.length > 0) return refuse("invalid", problems.slice(0, 3).join("; ") + (problems.length > 3 ? `; and ${problems.length - 3} more` : ""), id);
  if (basename(file) !== `${id}.json`) return refuse("wrong_name", `the file must be named ${id}.json`, id);
  return { file, id: id!, sha256: createHash("sha256").update(bytes).digest("hex"), pack: pack as PennantPack };
}

const isRefused = (x: LoadedPennant | RefusedPennant): x is RefusedPennant => "problem" in x;

/* Reads, checks, and applies the listed packs (steps 1 to 7 above). Always leaves the rule set in a known state: the base
   set plus the packs in "active" (the base set alone when none passed). */
export function loadPennants(files: readonly string[], keys: readonly PennantKey[] = PENNANT_KEYS): PennantLoad {
  const refused: RefusedPennant[] = [];
  const candidates: LoadedPennant[] = [];
  for (const file of files) {
    const r = readPennant(file, keys);
    if (isRefused(r)) { refused.push(r); continue; }
    if (candidates.some((c) => c.id === r.id)) { refused.push({ file, id: r.id, problem: "duplicate", detail: `another listed pack is also ${r.id}` }); continue; }
    candidates.push(r);
  }
  /* Step 7, one pack at a time on the base set: its own steps must hold with it alone. */
  const passed: LoadedPennant[] = [];
  for (const c of candidates) {
    try {
      usePennants([c.pack]);
      const miss = pennantCases(c.pack).filter((k) => !k.ok);
      if (miss.length === 0) passed.push(c);
      else refused.push({ file: c.file, id: c.id, problem: "cases_failed", detail: `${miss.length} of its drill steps got a lower tier than it names (first: tier ${miss[0]!.tier}, expected ${miss[0]!.expect})` });
    } catch (e) {
      refused.push({ file: c.file, id: c.id, problem: "invalid", detail: (e as Error).message });
    }
  }
  passed.sort((a, b) => comparePennantIds(a.id, b.id));
  try {
    usePennants(passed.map((p) => p.pack));
    /* Together, every passed pack's steps must still hold; if not, refuse them all (the base set alone). */
    const bad = passed.filter((p) => pennantCases(p.pack).some((k) => !k.ok));
    if (bad.length > 0) {
      usePennants([]);
      for (const p of passed) refused.push({ file: p.file, id: p.id, problem: "cases_failed", detail: "its drill steps do not all hold with the other listed packs applied" });
      return { active: [], refused };
    }
  } catch (e) {
    usePennants([]);
    for (const p of passed) refused.push({ file: p.file, id: p.id, problem: "invalid", detail: (e as Error).message });
    return { active: [], refused };
  }
  return { active: passed, refused };
}

/* The one stderr line for a refused pack. */
export const formatPennantRefusal = (r: RefusedPennant): string =>
  `burgee: Pennant refused, its rules not applied (${r.problem}): ${r.file}${r.id ? ` (${r.id})` : ""}: ${r.detail}\n`;

/* How the ledger names an applied pack: its id and the first 16 hex characters of the SHA-256 of its file. */
export const pennantLabel = (p: { id: string; sha256: string }): string => `${p.id}@${p.sha256.slice(0, 16)}`;

/* The last load applyPennantsFromConfig made (loadConfig calls it), for the ledger and burgee drill --check. */
let LAST: PennantLoad = { active: [], refused: [] };
export const lastPennantLoad = (): PennantLoad => LAST;
/* How many listed packs the last load refused. */
export const refusedPennantCount = (): number => LAST.refused.length;
/* The labels of the packs applied now (for the ledger). Empty for the base set. */
export function appliedPennants(): string[] {
  const ids = new Set(activePennants().map((p) => p.pennant));
  return LAST.active.filter((p) => ids.has(p.id)).map(pennantLabel);
}

/* Applies the packs burgee.json lists (absolute paths), and writes one stderr line per refused pack. Returns the load. */
export function applyPennantsFromConfig(files: readonly string[] | undefined, warn: (line: string) => void, keys: readonly PennantKey[] = PENNANT_KEYS): PennantLoad {
  if (!files || files.length === 0) {
    if (activePennants().length > 0) usePennants([]);
    LAST = { active: [], refused: [] };
    return LAST;
  }
  LAST = loadPennants(files, keys);
  for (const x of LAST.refused) warn(formatPennantRefusal(x));
  return LAST;
}

/* burgee drill --check: each listed pack's own drill steps, scored with every applied pack in force. One line per pack,
   then one per step; a refused pack is a failure with its reason. */
export function formatPennantCheck(load: PennantLoad): { text: string; ok: boolean } {
  const lines = ["Pennants (signed update packs; each must pass its own drill steps)"];
  for (const p of load.active) {
    const cases = pennantCases(p.pack);
    const held = cases.filter((c) => c.ok).length;
    lines.push(`  ${held === cases.length ? "✓ ok  " : "✗ FAIL"}  ${p.id}  ${p.sha256.slice(0, 16)}  drill steps held ${held}/${cases.length}`);
  }
  for (const r of load.refused) wrapWords(`${r.id ?? basename(r.file)} refused (${r.problem}): ${r.detail}`, 70).forEach((row, i) => lines.push(`  ${i === 0 ? "✗ FAIL" : "      "}  ${row}`));
  const ok = load.refused.length === 0 && load.active.every((p) => pennantCases(p.pack).every((c) => c.ok));
  return { text: lines.join("\n") + "\n", ok };
}
