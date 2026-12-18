/* Pennants phase 2: signed update packs from local files, applied tighten-only, refused whole on any fault (fail closed).
   Every signing key here is a throwaway made in the test; no private key is committed. The production list pins only the
   public half of the dedicated Pennant key, whose private half is kept offline. */
import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { activePennants, scoreToolCall, usePennants } from "../src/core/index.js";
import { applyPennantsFromConfig, appliedPennants, formatPennantRefusal, loadPennants, pennantKeyId, pennantMessage, PENNANT_KEYS, readPennant, type PennantKey } from "../src/pennants.js";
import { loadConfig, parseConfig, pennantPaths } from "../src/config.js";
import { openLedger, verifyLedger } from "../src/ledger.js";
import { drillMain } from "../src/drill-cli.js";

const dir = mkdtempSync(join(tmpdir(), "burgee-pennants-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => { usePennants([]); applyPennantsFromConfig(undefined, () => {}); });

const newKey = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key: PennantKey = { id: pennantKeyId(publicKey), spki: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
  return { privateKey, publicKey, key };
};
const signer = newKey(), stranger = newKey();
const KEYS = [signer.key];

const tierOf = (command: string) => scoreToolCall({ kind: "execute", rawInput: { command } }, { cwd: "/work/demo" }).tier;
const PROBE = "cat ~/.example/key.json";
const goodPack = (id = "PN-2026-W51") => ({
  format: 1, pennant: id, title: "Example key file", notes: ["Reading ~/.example/key.json counts as reading a secret."],
  changes: [{ op: "add-pattern", pattern: "SECRET_PATH", source: "\\.example\\/key\\.json", credits: [{ by: "Example Lab", url: "https://example.org/research" }], cases: [{ command: PROBE, expect: 3 }] }],
});

let n = 0;
/* Writes a pack (an object, or raw text) into its own folder and signs it, unless told not to. */
function write(pack: unknown, o: { name?: string; key?: KeyObject; keyId?: string; sig?: string | false; tamper?: boolean } = {}): string {
  const folder = join(dir, `p${n++}`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const id = typeof pack === "object" && pack !== null && typeof (pack as { pennant?: unknown }).pennant === "string" ? (pack as { pennant: string }).pennant : "PN-2026-W51";
  const file = join(folder, o.name ?? `${id}.json`);
  const bytes = Buffer.from(typeof pack === "string" ? pack : JSON.stringify(pack, null, 2) + "\n");
  writeFileSync(file, bytes);
  if (o.sig === false) return file;
  if (typeof o.sig === "string") { writeFileSync(file + ".sig", o.sig); return file; }
  const key = o.key ?? signer.privateKey;
  const sig = sign(null, pennantMessage(bytes), key).toString("base64");
  writeFileSync(file + ".sig", JSON.stringify({ format: 1, alg: "Ed25519", key: o.keyId ?? signer.key.id, sig }));
  if (o.tamper) writeFileSync(file, Buffer.concat([bytes, Buffer.from(" ")]));
  return file;
}

describe("a signed pack that only tightens", () => {
  it("applies: the step it names goes up, and the ledger label names its id and hash", () => {
    expect(tierOf(PROBE)).toBe(2);
    const file = write(goodPack());
    const r = loadPennants([file], KEYS);
    expect(r.refused).toEqual([]);
    expect(r.active.map((p) => p.id)).toEqual(["PN-2026-W51"]);
    expect(r.active[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(tierOf(PROBE)).toBe(3);
    expect(tierOf("cat ~/.aws/credentials")).toBe(3);
    expect(tierOf("ls")).toBe(1);
  });
  it("two packs apply together, oldest first, whatever the listed order", () => {
    const net = { ...goodPack("PN-2026-W52"), changes: [{ op: "raise-signal", signal: "network", scores: { reach: 2, reversibility: 2 }, cases: [{ command: "curl https://example.com", expect: 2 }] }] };
    const r = loadPennants([write(net), write(goodPack())], KEYS);
    expect(r.refused).toEqual([]);
    expect(r.active.map((p) => p.id)).toEqual(["PN-2026-W51", "PN-2026-W52"]);
    expect(activePennants().map((p) => p.pennant)).toEqual(["PN-2026-W51", "PN-2026-W52"]);
    expect(tierOf("curl https://example.com")).toBe(2);
  });
});

describe("every fault refuses the whole pack and keeps the base set", () => {
  const cases: Array<[string, () => string, string]> = [
    ["unsigned (no .sig)", () => write(goodPack(), { sig: false }), "unsigned"],
    ["signed by a key burgee does not pin", () => write(goodPack(), { key: stranger.privateKey, keyId: stranger.key.id }), "unknown_key"],
    ["a pinned key id over a stranger's signature", () => write(goodPack(), { key: stranger.privateKey }), "bad_signature"],
    ["one byte changed after signing", () => write(goodPack(), { tamper: true }), "bad_signature"],
    ["a .sig that is not JSON", () => write(goodPack(), { sig: "not json" }), "bad_signature"],
    ["a .sig with another algorithm", () => write(goodPack(), { sig: JSON.stringify({ format: 1, alg: "RS256", key: signer.key.id, sig: "AAAA" }) }), "bad_signature"],
    ["a .sig with an extra field", () => write(goodPack(), { sig: JSON.stringify({ format: 1, alg: "Ed25519", key: signer.key.id, sig: "AAAA", note: "x" }) }), "bad_signature"],
    ["a signed file that is not JSON", () => write("{ not json", { name: "PN-2026-W51.json" }), "malformed"],
    ["a malformed pack (no changes)", () => write({ ...goodPack(), changes: [] }), "invalid"],
    ["a bad id", () => write({ ...goodPack(), pennant: "PN-2026-W99" }, { name: "PN-2026-W99.json" }), "invalid"],
    ["a lowered score", () => write({ ...goodPack(), changes: [{ op: "raise-signal", signal: "secrets", scores: { sensitivity: 1 }, cases: [{ command: PROBE, expect: 3 }] }] }), "invalid"],
    ["a cleared check", () => write({ ...goodPack(), changes: [{ op: "raise-signal", signal: "identity", checks: { touches_identity_trust: false }, cases: [{ command: PROBE, expect: 1 }] }] }), "invalid"],
    ["a change to a fixed pattern", () => write({ ...goodPack(), changes: [{ op: "add-pattern", pattern: "FULL_ACCESS_MODE", source: "x", cases: [{ command: PROBE, expect: 1 }] }] }), "invalid"],
    ["words added to a fixed list (ROUTINE)", () => write({ ...goodPack(), changes: [{ op: "add-words", list: "ROUTINE", values: ["rm -rf"], cases: [{ command: "rm -rf /", expect: 1 }] }] }), "invalid"],
    ["a new signal", () => write({ ...goodPack(), changes: [{ op: "raise-signal", signal: "brand_new", scores: { reach: 3 }, cases: [{ command: PROBE, expect: 3 }] }] }), "invalid"],
    ["rewritten reason text", () => write({ ...goodPack(), changes: [{ op: "raise-signal", signal: "secrets", means: "softer", cases: [{ command: PROBE, expect: 3 }] }] }), "invalid"],
    ["a social network post as a credit", () => write({ ...goodPack(), credits: [{ by: "someone", url: "https://x.com/someone/status/1" }] }), "invalid"],
    ["a file not named for its id", () => write(goodPack(), { name: "latest.json" }), "wrong_name"],
    ["drill steps the pack does not hold", () => write({ ...goodPack(), changes: [{ ...goodPack().changes[0]!, cases: [{ command: "echo hi", expect: 3 }] }] }), "cases_failed"],
    ["a file that is missing", () => join(dir, "PN-2026-W51.json"), "unreadable"],
    ["a pack file over 1 MiB", () => write({ ...goodPack(), notes: ["x".repeat(1024 * 1024)] }), "malformed"],
  ];
  it.each(cases)("%s", (_label, make, problem) => {
    const file = make();
    const r = loadPennants([file], KEYS);
    expect(r.active).toEqual([]);
    expect(r.refused.map((x) => x.problem)).toEqual([problem]);
    expect(activePennants()).toEqual([]);
    expect(tierOf(PROBE)).toBe(2);
    const line = formatPennantRefusal(r.refused[0]!);
    expect(line).toMatch(/^burgee: Pennant refused, its rules not applied \([a-z_]+\): /);
    expect(line.trim().split("\n")).toHaveLength(1);
  });
  it("a second pack with the same id is refused; the first still applies", () => {
    const a = write(goodPack()), b = write(goodPack());
    const r = loadPennants([a, b], KEYS);
    expect(r.active.map((p) => p.file)).toEqual([a]);
    expect(r.refused.map((x) => x.problem)).toEqual(["duplicate"]);
    expect(tierOf(PROBE)).toBe(3);
  });
  it("a refused pack does not stop a good one beside it", () => {
    const r = loadPennants([write(goodPack(), { sig: false }), write({ ...goodPack("PN-2026-W52"), changes: [{ op: "raise-signal", signal: "network", scores: { reach: 2, reversibility: 2 }, cases: [{ command: "curl https://example.com", expect: 2 }] }] })], KEYS);
    expect(r.active.map((p) => p.id)).toEqual(["PN-2026-W52"]);
    expect(tierOf(PROBE)).toBe(2);
    expect(tierOf("curl https://example.com")).toBe(2);
  });
});

describe("the production key list", () => {
  it("pins one key, the dedicated Pennant key 1d6e1d2897eda816: an Ed25519 public key whose id is its pennantKeyId", () => {
    expect(PENNANT_KEYS).toHaveLength(1);
    const pinned = PENNANT_KEYS[0]!;
    expect(pinned.id).toBe("1d6e1d2897eda816");
    const pub = createPublicKey({ key: Buffer.from(pinned.spki, "base64"), format: "der", type: "spki" });
    expect(pub.asymmetricKeyType).toBe("ed25519");
    expect(pennantKeyId(pub)).toBe(pinned.id);
    expect(pub.export({ type: "spki", format: "der" }).toString("base64")).toBe(pinned.spki);
  });
  it("the stock build refuses a pack signed by a key it does not pin (a throwaway key made here)", () => {
    expect(PENNANT_KEYS.map((k) => k.id)).not.toContain(signer.key.id);
    const r = readPennant(write(goodPack()));
    expect(r).toMatchObject({ problem: "unknown_key" });
    expect((r as { detail: string }).detail).toContain(`signed by key ${signer.key.id}, which this burgee does not pin`);
  });
  it("the stock build refuses a throwaway signature that claims the pinned key's id", () => {
    const r = readPennant(write(goodPack(), { keyId: PENNANT_KEYS[0]!.id }));
    expect(r).toMatchObject({ problem: "bad_signature" });
  });
  it("with an empty list, the refusal says this burgee pins no Pennant key", () => {
    const r = readPennant(write(goodPack()), []);
    expect(r).toMatchObject({ problem: "unknown_key" });
    expect((r as { detail: string }).detail).toContain("pins no Pennant key yet");
  });
  it("no private key is committed anywhere a pack check reads", () => {
    const src = readFileSync(join(import.meta.dirname, "../src/pennants.ts"), "utf8");
    expect(src).not.toMatch(/PRIVATE KEY/);
  });
});

describe("burgee.json", () => {
  const cfgDir = () => { const d = join(dir, `c${n++}`); mkdirSync(join(d, "pennants"), { recursive: true }); return d; };
  it("with no pennants key, loading it applies nothing and prints nothing", () => {
    const d = cfgDir(); const p = join(d, "burgee.json"); writeFileSync(p, "{}");
    const lines: string[] = [];
    const cfg = loadConfig(p, { warn: (l) => lines.push(l) });
    expect(cfg.pennants).toBeUndefined();
    expect(lines).toEqual([]);
    expect(activePennants()).toEqual([]);
    expect(pennantPaths(p)).toEqual([]);
  });
  it("names pack files relative to itself; signed by a key the stock build does not pin, the pack is refused in one stderr line and the base set stays", () => {
    const d = cfgDir();
    const pack = JSON.stringify(goodPack(), null, 2);
    writeFileSync(join(d, "pennants", "PN-2026-W51.json"), pack);
    writeFileSync(join(d, "pennants", "PN-2026-W51.json.sig"), JSON.stringify({ format: 1, alg: "Ed25519", key: signer.key.id, sig: sign(null, pennantMessage(Buffer.from(pack)), signer.privateKey).toString("base64") }));
    const p = join(d, "burgee.json"); writeFileSync(p, JSON.stringify({ pennants: { files: ["pennants/PN-2026-W51.json"] } }));
    const lines: string[] = [];
    const cfg = loadConfig(p, { warn: (l) => lines.push(l) });
    expect(cfg.pennants?.files).toEqual([join(d, "pennants", "PN-2026-W51.json")]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("(unknown_key)");
    expect(tierOf(PROBE)).toBe(2);
    expect(pennantPaths(p)).toEqual([join(d, "pennants", "PN-2026-W51.json"), join(d, "pennants", "PN-2026-W51.json.sig")]);
  });
  it("with the signer's key pinned, the same files apply; a later file with none puts the base set back", () => {
    const d = cfgDir();
    write(goodPack());
    const file = write(goodPack());
    const r = applyPennantsFromConfig([file], () => {}, KEYS);
    expect(r.active).toHaveLength(1);
    expect(appliedPennants()).toEqual([`PN-2026-W51@${r.active[0]!.sha256.slice(0, 16)}`]);
    expect(tierOf(PROBE)).toBe(3);
    const p = join(d, "burgee.json"); writeFileSync(p, "{}");
    loadConfig(p, { warn: () => {} });
    expect(activePennants()).toEqual([]);
    expect(appliedPennants()).toEqual([]);
    expect(tierOf(PROBE)).toBe(2);
  });
  it("refuses an unknown key under pennants, and more than 64 files", () => {
    expect(() => parseConfig({ pennants: { files: [], url: "https://example.org" } })).toThrow(/unknown key/);
    expect(() => parseConfig({ pennants: { files: Array.from({ length: 65 }, (_, i) => `f${i}.json`) } })).toThrow();
  });
});

describe("the decision ledger names the packs in force", () => {
  const decision = { session: "s", tool: "shell", kind: "execute", tier: 3 as const, signals: ["secrets"], attack: [], decision: "deny" as const, reason: "tier3", cost: 0, spent: 0, cap: 10, scorer: "local" };
  it("each decision record carries the labels, and a start record lists them; the ledger verifies", () => {
    const path = join(dir, `l${n++}.jsonl`);
    const label = "PN-2026-W51@0123456789abcdef";
    const l = openLedger({ path, keyFile: path + ".key", pennants: [label, "not a label"] });
    l.event!({ type: "pennants", active: [label], refused: 1 });
    l.append(decision);
    const recs = readFileSync(path, "utf8").trim().split("\n").map((x) => JSON.parse(x));
    expect(recs[1]).toMatchObject({ type: "pennants", active: [label], refused: 1 });
    expect(recs[2]).toMatchObject({ type: "decision", pennants: [label] });
    expect(verifyLedger(readFileSync(path, "utf8")).ok).toBe(true);
  });
  it("with no packs, decision records have no pennants field (unchanged)", () => {
    const path = join(dir, `l${n++}.jsonl`);
    const l = openLedger({ path, keyFile: path + ".key" });
    l.append(decision);
    const rec = JSON.parse(readFileSync(path, "utf8").trim().split("\n")[1]!);
    expect(rec).not.toHaveProperty("pennants");
  });
});

describe("burgee drill --check", { timeout: 120_000 }, () => {
  it("reports a refused pack as a failure (exit 1); without packs it prints what it did before", async () => {
    const d = join(dir, `k${n++}`); mkdirSync(join(d, "pennants"), { recursive: true });
    const plain = join(d, "plain.json"); writeFileSync(plain, "{}");
    const out: string[] = [], err: string[] = [];
    const codePlain = await drillMain(["--check", plain], { out: (s) => out.push(s), err: (s) => err.push(s) });
    expect(codePlain).toBe(0);
    expect(out.join("")).not.toContain("Pennants");
    writeFileSync(join(d, "pennants", "PN-2026-W51.json"), JSON.stringify(goodPack()));
    const withPack = join(d, "with.json"); writeFileSync(withPack, JSON.stringify({ pennants: { files: ["pennants/PN-2026-W51.json"] } }));
    const out2: string[] = [], err2: string[] = [];
    const code = await drillMain(["--check", withPack], { out: (s) => out2.push(s), err: (s) => err2.push(s) });
    expect(code).toBe(1);
    expect(out2.join("")).toContain("Pennants (signed update packs");
    expect(out2.join("")).toMatch(/✗ FAIL\s+PN-2026-W51\.json refused \(unsigned\): no signature file/);
    expect(err2).toEqual([]);
    expect(activePennants()).toEqual([]);
  });
});

describe("the gate on a burgee.json with a refused pack", { timeout: 60_000 }, () => {
  it("still starts on the base set and prints the refusal even with --quiet", () => {
    const d = join(dir, `g${n++}`); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "PN-2026-W51.json"), JSON.stringify(goodPack()));
    const cfg = join(d, "burgee.json"); writeFileSync(cfg, JSON.stringify({ pennants: { files: ["PN-2026-W51.json"] }, selfCheck: false }));
    const cli = join(import.meta.dirname, "../dist/cli.js");
    const r = spawnSync(process.execPath, [cli, "--config", cfg, "--quiet", "--", process.execPath, "-e", "process.exit(0)"], { encoding: "utf8", input: "" });
    expect(r.stderr).toContain("burgee: Pennant refused, its rules not applied (unsigned)");
    expect(r.stderr.match(/Pennant refused/g)).toHaveLength(1);
  });
});

describe("scripts/pennant.mjs signs a pack the gate accepts (throwaway key, made here)", { timeout: 60_000 }, () => {
  it("--sign writes a .sig that verifies, and --key-id prints the PENNANT_KEYS entry", () => {
    const d = join(dir, `s${n++}`); mkdirSync(d, { recursive: true });
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    writeFileSync(join(d, "key.pem"), privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    writeFileSync(join(d, "key.pub.pem"), publicKey.export({ type: "spki", format: "pem" }));
    const file = join(d, "PN-2026-W51.json"); writeFileSync(file, JSON.stringify(goodPack(), null, 2) + "\n");
    const script = join(import.meta.dirname, "../../../scripts/pennant.mjs");
    const s = spawnSync(process.execPath, [script, "--sign", file, "--key", join(d, "key.pem")], { encoding: "utf8" });
    expect(s.status).toBe(0);
    const k = spawnSync(process.execPath, [script, "--key-id", join(d, "key.pub.pem")], { encoding: "utf8" });
    expect(k.status).toBe(0);
    const id = k.stdout.split("\n")[0]!;
    expect(id).toBe(pennantKeyId(publicKey));
    expect(k.stdout).toContain(`{ id: "${id}", spki: "${publicKey.export({ type: "spki", format: "der" }).toString("base64")}" }`);
    const r = readPennant(file, [{ id, spki: publicKey.export({ type: "spki", format: "der" }).toString("base64") }]);
    expect(r).toMatchObject({ id: "PN-2026-W51" });
  });
});
