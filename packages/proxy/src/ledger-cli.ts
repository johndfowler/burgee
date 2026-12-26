/* burgee ledger export and burgee ledger verify (#243, docs/adr/0022): a folder someone outside the machine can check.

   Export copies the ledger, its closed files, its two public keys, and (when given) the anchor file into a new folder,
   with a manifest naming each file's SHA-256 and each ledger file's head. --ocsf adds the decision records as OCSF API
   Activity events. The records hold labels and hashes only (ledger.ts), so the folder does too. The public keys are read
   and written out again as public keys, so a private key given by mistake is never copied.

   Verify reads such a folder and writes nothing: the manifest's hashes, every signature and chain link, and the anchored
   heads. The manifest itself is not signed, and the keys in the folder only show that the folder agrees with itself: pin
   the keys you got another way with --ledger-key and --ledger-pq-key, and compare the head with one kept elsewhere.
   Offline: Node.js built-ins and burgee's own ledger code. */
import { createHash, createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { ExportedDecisionSchema } from "./event-sink.js";
import { checkAnchor, closedLedgerFiles, formatLedgerSet, HYBRID_ALG, parseAnchor, verifyLedgerSet, type AnchorHead, type LedgerSetResult, type VerifyOptions } from "./ledger.js";
import { mlDsaPublicJwk, parseMlDsaJwk } from "./mldsa.js";
import { toOcsf, type OcsfEvent } from "./ocsf.js";
import { VERSION } from "./telemetry.js";
import { fileErrorText } from "./user-error.js";

export type LedgerIo = { out: (s: string) => void; err: (s: string) => void };
const USAGE = `Usage: burgee ledger export <ledger> --out <new folder> [--anchor <file>] [--ocsf]
                     [--ledger-key <pub>] [--ledger-pq-key <pub>]
       burgee ledger verify <folder> [--ledger-key <pub>] [--ledger-pq-key <pub>]
`;

const MANIFEST = "manifest.json", KEY = "ledger.key.pub", PQ_KEY = "ledger.key.mldsa.pub", ANCHORS = "anchors.jsonl", OCSF = "decisions.ocsf.jsonl";
/* bytes: the file as found. Decoding a damaged file replaces the bytes that are not UTF-8, so copies are made from these. */
type LedgerFile = { name: string; n?: number; text: string; bytes?: Buffer };
type Manifest = {
  type: "burgee-ledger-export"; version: 1; burgee: string; exportedAt: string;
  verified: boolean; problem?: string;
  /* Oldest first; the last one is the live file. closedFile is a closed file's number. */
  ledger: { name: string; closedFile?: number; head?: string }[];
  /* Every file in the folder but this one. */
  sha256: Record<string, string>;
};
const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

/* A rotated ledger's files, oldest first, then the live one. */
export function readLedgerFiles(path: string): LedgerFile[] {
  const read = (file: string) => { const bytes = readFileSync(file); return { name: basename(file), text: bytes.toString("utf8"), bytes }; };
  return [...closedLedgerFiles(path).map(({ file, n }) => ({ ...read(file), n })), read(path)];
}

/* The last record's hash, as written. For a file that does not verify it is only what the file says. */
function headOf(text: string): string | undefined {
  try { const h = (JSON.parse(text.trimEnd().split("\n").at(-1) ?? "") as { hash?: unknown }).hash; return typeof h === "string" ? h : undefined; } catch { return undefined; }
}

/* A decision record as an OCSF event. metadata.uid is the record's hash, so each event leads back to its signed record. */
function ocsfOf(r: Record<string, unknown>): OcsfEvent | undefined {
  /* The hooks keep no budget: the event schema needs the numbers, and the OCSF event then leaves them out. */
  const hook = typeof r.hook === "string" ? r.hook : undefined;
  const pick = (...keys: string[]) => Object.fromEntries(keys.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));
  const parsed = ExportedDecisionSchema.safeParse({
    ...(hook ? { cost: 0, spent: 0, cap: 0 } : {}),
    type: "decision", sessionId: r.session, timestamp: r.ts, ...(Array.isArray(r.signals) ? { signals: r.signals } : {}),
    ...pick("tool", "kind", "tier", "decision", "reason", "cost", "spent", "cap", "scorer", "plan", "personAnswer", "agentHash", "actionClass", "rule"),
  });
  if (!parsed.success) return undefined;
  const e = toOcsf(parsed.data, VERSION);
  const event = { ...e, metadata: { ...(e.metadata as object), uid: r.hash } };
  if (!hook) return event;
  const { cost: _c, spent: _s, cap: _p, ...unmapped } = e.unmapped as Record<string, unknown>;
  return { ...event, api: { ...(e.api as object), service: { name: hook.startsWith("claude") ? "Claude Code hook" : "Codex hook" } }, unmapped: { ...unmapped, hook } };
}

const report = (r: LedgerSetResult) => formatLedgerSet(r) + "\n";

function exportLedger(path: string, v: Flags, io: LedgerIo): number {
  if (!v.out) { io.err(USAGE); return 2; }
  const files = readLedgerFiles(path);
  /* The hooks' ledger is signed with the keys of the gate's ledger beside it. */
  const main = path.replace(/\.hooks\.jsonl$/, "");
  const keys = (main === path ? path : existsSync(`${main}.jsonl.key.pub`) ? `${main}.jsonl` : main) + ".key";
  const pem = createPublicKey(readFileSync(v["ledger-key"] ?? keys + ".pub", "utf8")).export({ type: "spki", format: "pem" }).toString();
  const hybrid = files.some((f) => f.text.includes(`"alg":"${HYBRID_ALG}"`));
  const jwk = hybrid ? mlDsaPublicJwk(parseMlDsaJwk(readFileSync(v["ledger-pq-key"] ?? keys + ".mldsa.pub", "utf8")).publicKey) : undefined;
  const anchors = v.anchor ? readFileSync(v.anchor, "utf8") : undefined;
  if (anchors !== undefined) parseAnchor(anchors);

  const set = verifyLedgerSet(files, { publicKeyPem: pem, ...(jwk ? { pqPublicKeyJwk: jwk } : {}) });
  const out: Record<string, string | Buffer> = { ...Object.fromEntries(files.map((f) => [f.name, f.bytes ?? f.text])), [KEY]: pem, ...(jwk ? { [PQ_KEY]: jwk } : {}), ...(anchors !== undefined ? { [ANCHORS]: anchors } : {}) };
  if (Object.keys(out).length !== files.length + 1 + (jwk ? 1 : 0) + (anchors !== undefined ? 1 : 0) || OCSF in out) throw new Error(`the ledger's file name is one the export uses itself: ${basename(path)}`);
  let skipped = 0;
  if (v.ocsf) {
    const events: string[] = [];
    if (set.ok) for (const f of files) for (const l of f.text.split("\n")) {
      if (l.trim().length === 0) continue;
      const r = JSON.parse(l) as Record<string, unknown>;
      if (r.type !== "decision") continue;
      const e = ocsfOf(r);
      if (e) events.push(JSON.stringify(e)); else skipped++;
    }
    out[OCSF] = events.map((e) => e + "\n").join("");
  }
  const manifest: Manifest = {
    type: "burgee-ledger-export", version: 1, burgee: VERSION, exportedAt: new Date().toISOString(),
    verified: set.ok, ...(set.ok ? {} : { problem: `${set.file}: ${set.problem}` }),
    ledger: files.map((f) => { const head = headOf(f.text); return { name: f.name, ...(f.n !== undefined ? { closedFile: f.n } : {}), ...(head ? { head } : {}) }; }),
    sha256: Object.fromEntries(Object.entries(out).map(([name, text]) => [name, sha256(text)])),
  };
  /* A new folder only: nothing already there is written over. */
  mkdirSync(v.out);
  for (const [name, text] of Object.entries(out)) writeFileSync(join(v.out, name), text, { flag: "wx" });
  writeFileSync(join(v.out, MANIFEST), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  io.out(report(set));
  io.out(`burgee: ledger exported to ${v.out}\n        head  ${manifest.ledger.at(-1)!.head ?? "unreadable"}  (send this another way)\n        check burgee ledger verify ${v.out}\n`);
  if (skipped) io.err(`burgee: ${skipped} decision record${skipped === 1 ? "" : "s"} did not fit the OCSF event shape and ${skipped === 1 ? "is" : "are"} only in the ledger\n`);
  if (!set.ok) io.err("burgee: the ledger does not verify; it was exported as found, and the manifest says so\n");
  return set.ok ? 0 : 1;
}

function verifyExport(dir: string, v: Flags, io: LedgerIo): number {
  const m = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as Partial<Manifest>;
  if (m.type !== "burgee-ledger-export" || m.version !== 1 || !Array.isArray(m.ledger) || m.ledger.length === 0 || typeof m.sha256 !== "object" || m.sha256 === null) throw new Error(`${join(dir, MANIFEST)} is not a burgee ledger export manifest`);
  const broken = (why: string) => { io.out(`burgee: ✗ export BROKEN\n        folder ${dir}\n        why    ${why}\n`); return 1; };
  const text = new Map<string, string>();
  for (const [name, want] of Object.entries(m.sha256)) {
    /* The manifest is input from someone else: it may only name files in its own folder, and a name is printed, so it
       holds no control character. */
    if (!/^[^/\\\p{C}\p{Zl}\p{Zp}]{1,255}$/u.test(name) || name === "." || name === "..") return broken("the manifest names a file outside its folder, or one burgee will not print");
    let t: Buffer;
    try { t = readFileSync(join(dir, name)); } catch (e) { if (isMissing(e)) return broken(`${name} is missing`); throw e; }
    if (sha256(t) !== want) return broken(`${name} does not match its SHA-256 in the manifest`);
    text.set(name, t.toString("utf8"));
  }
  const files: LedgerFile[] = [];
  for (const f of m.ledger) {
    const t = typeof f?.name === "string" ? text.get(f.name) : undefined;
    if (t === undefined) return broken("the manifest lists a ledger file it gives no SHA-256 for");
    if (f.head !== headOf(t)) return broken(`${f.name} does not end at the head in the manifest`);
    files.push({ name: f.name, ...(typeof f.closedFile === "number" ? { n: f.closedFile } : {}), text: t });
  }
  const pem = v["ledger-key"] ? readFileSync(v["ledger-key"], "utf8") : text.get(KEY);
  if (pem === undefined) return broken(`${KEY} is missing`);
  const jwk = v["ledger-pq-key"] ? readFileSync(v["ledger-pq-key"], "utf8") : files.some((f) => f.text.includes(`"alg":"${HYBRID_ALG}"`)) ? text.get(PQ_KEY) : undefined;
  const opts: VerifyOptions = { publicKeyPem: pem, ...(jwk !== undefined ? { pqPublicKeyJwk: jwk } : {}) };
  const set = verifyLedgerSet(files, opts);
  io.out(report(set));
  if (!set.ok) return 1;
  if (set.files.at(-1)!.closed) return broken("the last file was closed by rotation, and the file after it is not in the export");
  const anchorText = text.get(ANCHORS);
  if (anchorText !== undefined) {
    const anchors: AnchorHead[] = parseAnchor(anchorText);
    const a = checkAnchor(files.at(-1)!.text, anchors, files.slice(0, -1).map((f) => f.text));
    if (!a.ok) return broken(a.problem);
    io.out(`burgee: ✓ anchors OK  ${a.checked} matched\n`);
  }
  io.out(`        head  ${set.files.at(-1)!.head}\n`);
  if (!v["ledger-key"]) io.out("        note  checked against the keys in the folder; pin the ones you trust with --ledger-key and --ledger-pq-key\n");
  return 0;
}

const OPTIONS = { out: { type: "string" }, anchor: { type: "string" }, ocsf: { type: "boolean" }, "ledger-key": { type: "string" }, "ledger-pq-key": { type: "string" } } as const;
type Flags = { out?: string; anchor?: string; ocsf?: boolean; "ledger-key"?: string; "ledger-pq-key"?: string };

/* Exit codes, as --verify-ledger: 0 intact, 1 broken, 2 usage or a file that could not be read or written. */
export function ledgerMain(argv: readonly string[], io: LedgerIo): number {
  let values: Flags, positionals: string[];
  try { ({ values, positionals } = parseArgs({ args: [...argv], options: { ...OPTIONS, help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true })); }
  catch { io.err(USAGE); return 2; }
  if ((values as { help?: boolean }).help) { io.out(USAGE); return 0; }
  const [verb, target, ...rest] = positionals;
  if ((verb !== "export" && verb !== "verify") || !target || rest.length > 0) { io.err(USAGE); return 2; }
  try { return verb === "export" ? exportLedger(target, values, io) : verifyExport(target, values, io); }
  catch (e) { io.err(`burgee: ${fileErrorText(e).replace(/^burgee: /, "")}\n`); return 2; }
}
