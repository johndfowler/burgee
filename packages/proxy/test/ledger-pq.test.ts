/* The hybrid ledger signature: Ed25519 + ML-DSA-65 (NIST FIPS 204) on every record. Both must verify; a missing or bad one
   fails closed. Ledgers written before it (version 1, Ed25519 only) still verify. Offline: node:crypto,
   @noble/post-quantum, and a temporary folder, nothing else. CI runs this on Node.js 22 (no ML-DSA in node:crypto, so
   @noble/post-quantum) and on 24 and 26 (node:crypto), and the fixtures below were signed by each implementation. */
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatVerify, HYBRID_ALG, LEDGER_VERSION, LEDGER_VERSION_OF, openLedger, recordHash, verifyLedger, type LedgerDecision } from "../src/ledger.js";
import { mlDsa, mlDsaKeyFromSeed, mlDsaPrivateJwk, nobleBackend, nodeBackend, nodeHasMlDsa, parseMlDsaJwk, type MlDsaBackend } from "../src/mldsa.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "burgee-ledger-pq-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const fixtures = new URL("./fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, fixtures), "utf8");
const decision = (over: Partial<LedgerDecision> = {}): LedgerDecision => ({
  session: "s1", tool: "shell", kind: "execute", tier: 3, signals: ["remote_code"], attack: ["T1059", "T1105"],
  decision: "deny", reason: "tier_3", cost: 0, spent: 2, cap: 100, scorer: "local", ...over,
});
const lines = (text: string) => text.trim().split("\n");
const join_ = (ls: string[]) => ls.join("\n") + "\n";

/* A hybrid ledger with a genesis record and three decisions, on a fixed clock. */
function hybrid(o: { mlDsa?: MlDsaBackend; name?: string } = {}) {
  const path = join(dir, o.name ?? "decisions.jsonl"), keyFile = path + ".key";
  let t = 0;
  const l = openLedger({ path, keyFile, now: () => Date.UTC(2026, 11, 11) + t++ * 1000, version: "test", ...(o.mlDsa ? { mlDsa: o.mlDsa } : {}) });
  l.append(decision({ decision: "allow", reason: "tier_1", tier: 1, signals: ["routine_command"], attack: [], spent: 1, cost: 1 }));
  l.append(decision());
  l.append(decision({ decision: "forward", reason: "tier_2", tier: 2, signals: ["history_rewrite"], attack: ["T1565.001"], personAnswer: "reject", spent: 1 }));
  return { path, keyFile, text: readFileSync(path, "utf8") };
}
/* Re-sign a record's Ed25519 signature with the ledger's own Ed25519 key: what a forger who can forge Ed25519 (a stolen
   key today, or a quantum computer later) can do. The ML-DSA-65 key stays out of reach. */
const edResign = (r: Record<string, unknown>, keyFile: string) => {
  r.hash = recordHash(r);
  r.sig = sign(null, Buffer.from(r.hash as string, "hex"), createPrivateKey(readFileSync(keyFile, "utf8"))).toString("base64");
  return r;
};

describe("hybrid signatures: the default for a new ledger", () => {
  it("round trip: every record carries both signatures, version 3 (receipts), and verifies", () => {
    const { text, keyFile } = hybrid();
    const recs = lines(text).map((l) => JSON.parse(l));
    expect(LEDGER_VERSION).toBe(3);
    expect(LEDGER_VERSION_OF).toEqual({ Ed25519: 1, "Ed25519+ML-DSA-65": 2 });
    for (const r of recs) {
      expect(r).toMatchObject({ v: 3, alg: HYBRID_ALG });
      expect(Buffer.from(r.sig, "base64")).toHaveLength(64);
      expect(Buffer.from(r.pqSig, "base64")).toHaveLength(3309);
    }
    expect(Buffer.from(recs[0].pqKey, "base64")).toHaveLength(1952);
    const r = verifyLedger(text, { publicKeyPem: readFileSync(keyFile + ".pub", "utf8"), pqPublicKeyJwk: readFileSync(keyFile + ".mldsa.pub", "utf8") });
    expect(r).toMatchObject({ ok: true, count: 4, decisions: 3, alg: HYBRID_ALG, pqKeyId: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(formatVerify("d.jsonl", r)).toMatch(/^burgee: ✓ ledger OK {2}4 records \(3 decisions\), Ed25519\+ML-DSA-65\n {8}file {2}d\.jsonl\n {8}key {3}[0-9a-f]{16}$/m);
  });

  it("an existing hybrid ledger continues as hybrid; a mismatched ML-DSA-65 key or a request to continue as Ed25519 is an error", () => {
    const { path, keyFile } = hybrid();
    openLedger({ path, keyFile }).append(decision({ session: "s2" }));
    expect(verifyLedger(readFileSync(path, "utf8"))).toMatchObject({ ok: true, count: 5, alg: HYBRID_ALG });
    expect(() => openLedger({ path, keyFile, alg: "Ed25519" })).toThrow(/cannot continue as Ed25519/);
    writeFileSync(keyFile + ".other", mlDsaPrivateJwk(mlDsaKeyFromSeed(new Uint8Array(32).fill(3))), { mode: 0o600 });
    expect(() => openLedger({ path, keyFile, pqKeyFile: keyFile + ".other" })).toThrow(/not the one this ledger's genesis record names/);
  });

  it("a key file whose seed does not match its public key is refused", () => {
    const a = mlDsaKeyFromSeed(new Uint8Array(32).fill(1)), b = mlDsaKeyFromSeed(new Uint8Array(32).fill(2));
    const bad = mlDsaPrivateJwk({ seed: a.seed, publicKey: b.publicKey });
    expect(() => parseMlDsaJwk(bad, nobleBackend)).toThrow(/does not match/);
    if (nodeHasMlDsa()) expect(() => parseMlDsaJwk(bad, nodeBackend)).toThrow(/does not match/);
  });
});

describe("hybrid ledger tamper cases (each fails closed at the first broken record)", () => {
  it("a tampered record (deny changed to allow) breaks its hash", () => {
    const ls = lines(hybrid().text);
    ls[2] = ls[2]!.replace('"decision":"deny"', '"decision":"allow"');
    expect(verifyLedger(join_(ls))).toMatchObject({ ok: false, brokenSeq: 2, problem: expect.stringContaining("edited") });
  });

  it("a stripped ML-DSA-65 signature fails: a hybrid ledger needs both", () => {
    const ls = lines(hybrid().text);
    const r = JSON.parse(ls[2]!); delete r.pqSig; ls[2] = JSON.stringify(r);
    expect(verifyLedger(join_(ls))).toMatchObject({ ok: false, brokenSeq: 2, problem: expect.stringContaining("ML-DSA-65 signature is missing") });
    const e = JSON.parse(lines(hybrid({ name: "b.jsonl" }).text)[1]!); e.pqSig = "";
    expect(verifyLedger(join_([lines(readFileSync(join(dir, "b.jsonl"), "utf8"))[0]!, JSON.stringify(e)]))).toMatchObject({ ok: false, brokenSeq: 1, problem: expect.stringContaining("ML-DSA-65 signature is missing") });
  });

  it("a stripped Ed25519 signature fails: a hybrid ledger needs both", () => {
    const ls = lines(hybrid().text);
    const r = JSON.parse(ls[1]!); delete r.sig; ls[1] = JSON.stringify(r);
    expect(verifyLedger(join_(ls))).toMatchObject({ ok: false, brokenSeq: 1, problem: expect.stringContaining("Ed25519 signature is missing") });
  });

  it("a bad ML-DSA-65 signature (one bit flipped, or another record's) fails", () => {
    const ls = lines(hybrid().text);
    const r = JSON.parse(ls[3]!); const sig = Buffer.from(r.pqSig, "base64"); sig[100]! ^= 1; r.pqSig = sig.toString("base64");
    expect(verifyLedger(join_([...ls.slice(0, 3), JSON.stringify(r)]))).toMatchObject({ ok: false, brokenSeq: 3, problem: "ML-DSA-65 signature does not verify" });
    const moved = JSON.parse(ls[3]!); moved.pqSig = JSON.parse(ls[2]!).pqSig;
    expect(verifyLedger(join_([...ls.slice(0, 3), JSON.stringify(moved)]))).toMatchObject({ ok: false, brokenSeq: 3, problem: "ML-DSA-65 signature does not verify" });
  });

  it("a record relabeled Ed25519 (version 1) inside a hybrid ledger fails: a ledger never changes algorithm", () => {
    const { text, keyFile } = hybrid();
    const ls = lines(text);
    const r = JSON.parse(ls[2]!); r.alg = "Ed25519"; r.v = 1; delete r.pqSig;
    ls[2] = JSON.stringify(edResign(r, keyFile));
    expect(verifyLedger(join_(ls))).toMatchObject({ ok: false, brokenSeq: 2, problem: expect.stringContaining("never changes algorithm") });
  });

  it("a version that does not go with its algorithm fails", () => {
    const ls = lines(hybrid().text);
    const g = JSON.parse(ls[0]!); g.v = 1; g.hash = recordHash(g);
    expect(verifyLedger(join_([JSON.stringify(g), ...ls.slice(1)]))).toMatchObject({ ok: false, brokenSeq: 0, problem: expect.stringContaining("does not go with") });
  });
});

/* The forger drill: someone who can forge Ed25519 but not ML-DSA-65 (the threat the hybrid signature is for) tries each
   move. Every move must fail, except the one the docs name as the limit: a full rewrite as an Ed25519-only ledger, which
   verifies on its own and with the Ed25519 key pinned, and fails once the ML-DSA-65 key is pinned. */
describe("drill: an Ed25519 forger against a hybrid ledger", () => {
  type Move = { name: string; forge: (ls: string[], keyFile: string) => string[]; pinPq: boolean; problem: RegExp | null };
  const moves: Move[] = [
    { name: "edit a decision, re-sign Ed25519, keep the old ML-DSA-65 signature", pinPq: false, problem: /ML-DSA-65 signature does not verify/,
      forge: (ls, k) => { const r = JSON.parse(ls[2]!); r.decision = "allow"; ls[2] = JSON.stringify(edResign(r, k)); return ls; } },
    { name: "edit a decision, re-sign Ed25519, drop the ML-DSA-65 signature", pinPq: false, problem: /ML-DSA-65 signature is missing/,
      forge: (ls, k) => { const r = JSON.parse(ls[2]!); r.decision = "allow"; delete r.pqSig; ls[2] = JSON.stringify(edResign(r, k)); return ls; } },
    { name: "downgrade every record after genesis to Ed25519 only", pinPq: false, problem: /never changes algorithm/,
      forge: (ls, k) => {
        let prev = JSON.parse(ls[0]!).hash;
        return [ls[0]!, ...ls.slice(1).map((l) => { const r = JSON.parse(l); r.alg = "Ed25519"; r.v = 1; r.prev = prev; delete r.pqSig; edResign(r, k); prev = r.hash; return JSON.stringify(r); })];
      } },
    { name: "rewrite the whole ledger as Ed25519 only with the same Ed25519 key, no pin", pinPq: false, problem: null,
      forge: (ls, k) => rewriteEd25519Only(ls, k) },
    { name: "the same rewrite, with the ML-DSA-65 key pinned", pinPq: true, problem: /Ed25519 only, but an ML-DSA-65 key is pinned/,
      forge: (ls, k) => rewriteEd25519Only(ls, k) },
    { name: "rewrite as hybrid with the forger's own ML-DSA-65 key, ML-DSA-65 key pinned", pinPq: true, problem: /ML-DSA-65 public key is not the pinned key/,
      forge: (ls, k) => {
        const own = mlDsaKeyFromSeed(new Uint8Array(32).fill(0xee)), b = mlDsa();
        let prev = "0".repeat(64);
        return ls.map((l, i) => {
          const r = JSON.parse(l);
          if (i === 0) { r.pqKey = Buffer.from(own.publicKey).toString("base64"); }
          r.prev = prev; edResign(r, k);
          r.pqSig = Buffer.from(b.sign(Buffer.from(r.hash, "hex"), own.seed, own.publicKey)).toString("base64");
          prev = r.hash; return JSON.stringify(r);
        });
      } },
  ];
  function rewriteEd25519Only(ls: string[], keyFile: string): string[] {
    let prev = "0".repeat(64);
    return ls.map((l, i) => {
      const r = JSON.parse(l);
      r.alg = "Ed25519"; r.v = 1; r.prev = prev; delete r.pqSig;
      if (i === 0) { delete r.pqKey; delete r.pqKeyId; }
      if (r.decision === "deny") r.decision = "allow";
      edResign(r, keyFile); prev = r.hash; return JSON.stringify(r);
    });
  }
  for (const m of moves) {
    it(m.name, () => {
      const { text, keyFile } = hybrid();
      const forged = join_(m.forge(lines(text), keyFile));
      const r = verifyLedger(forged, { publicKeyPem: readFileSync(keyFile + ".pub", "utf8"), ...(m.pinPq ? { pqPublicKeyJwk: readFileSync(keyFile + ".mldsa.pub", "utf8") } : {}) });
      if (m.problem === null) expect(r.ok).toBe(true); /* the documented limit: pin the ML-DSA-65 key too */
      else expect(r).toMatchObject({ ok: false, problem: expect.stringMatching(m.problem) });
    });
  }
});

describe("old ledgers: version 1, Ed25519 only", () => {
  it("a ledger written by burgee 0.4.0 (before hybrid signatures) still verifies, and so does its tamper check", () => {
    const text = fixture("ledger-v1-ed25519.jsonl");
    const r = verifyLedger(text);
    expect(r).toMatchObject({ ok: true, count: 4, decisions: 2, alg: "Ed25519", head: "48abfbf74c81fab2015d99d42c2d076c6277f2dc66b7aa5256fb4a2e05fa8313" });
    expect(formatVerify("old.jsonl", r)).toMatch(/, Ed25519\n {8}file {2}old\.jsonl\n {8}key {3}1969f68acaa4fae3$/m);
    expect(verifyLedger(text.replace('"decision":"deny"', '"decision":"allow"'))).toMatchObject({ ok: false, brokenSeq: 3 });
  });

  it("burgee keeps appending Ed25519-only records to an old ledger, and it still verifies", () => {
    const path = join(dir, "old.jsonl"), keyFile = path + ".key";
    let t = 0;
    const l = openLedger({ path, keyFile, alg: "Ed25519", now: () => t++ });
    l.append(decision());
    openLedger({ path, keyFile }).append(decision({ session: "s2" }));
    const recs = lines(readFileSync(path, "utf8")).map((x) => JSON.parse(x));
    expect(recs.map((r) => `${r.v}:${r.alg}:${"pqSig" in r}`)).toEqual(["1:Ed25519:false", "1:Ed25519:false", "1:Ed25519:false"]);
    expect(verifyLedger(readFileSync(path, "utf8"))).toMatchObject({ ok: true, count: 3, alg: "Ed25519" });
  });

  it("an Ed25519-only record that carries an ML-DSA-65 signature, or an old ledger with a pinned ML-DSA-65 key, is refused", () => {
    const ls = lines(fixture("ledger-v1-ed25519.jsonl"));
    const r = JSON.parse(ls[1]!); r.pqSig = "AAAA"; ls[1] = JSON.stringify(r);
    expect(verifyLedger(join_(ls))).toMatchObject({ ok: false, brokenSeq: 1, problem: expect.stringContaining("carries an ML-DSA-65 signature") });
    const { keyFile } = hybrid();
    expect(verifyLedger(fixture("ledger-v1-ed25519.jsonl"), { pqPublicKeyJwk: readFileSync(keyFile + ".mldsa.pub", "utf8") })).toMatchObject({ ok: false, brokenSeq: 0, problem: expect.stringContaining("Ed25519 only") });
  });
});

describe("cross-runtime: node:crypto and @noble/post-quantum agree", () => {
  const major = Number(process.versions.node.split(".")[0]);
  it("feature detection: node:crypto ML-DSA-65 on Node.js 24 and later (bundled OpenSSL 3.5), @noble/post-quantum otherwise", () => {
    const shared = Boolean((process.config.variables as Record<string, unknown>).node_shared_openssl);
    if (major === 22) expect(nodeHasMlDsa()).toBe(false);
    if (major >= 24 && !shared) expect(nodeHasMlDsa()).toBe(true);
    expect(mlDsa().name).toBe(nodeHasMlDsa() ? "node:crypto" : "@noble/post-quantum");
  });

  it("a hybrid ledger signed with @noble/post-quantum verifies with the runtime's choice, and the other way round", () => {
    const a = hybrid({ mlDsa: nobleBackend, name: "noble.jsonl" });
    expect(verifyLedger(a.text)).toMatchObject({ ok: true, count: 4 });
    expect(verifyLedger(a.text, { mlDsa: nobleBackend })).toMatchObject({ ok: true, count: 4 });
    const b = hybrid({ name: "runtime.jsonl" });
    expect(verifyLedger(b.text, { mlDsa: nobleBackend })).toMatchObject({ ok: true, count: 4 });
    if (nodeHasMlDsa()) {
      expect(verifyLedger(a.text, { mlDsa: nodeBackend })).toMatchObject({ ok: true });
      const c = hybrid({ mlDsa: nodeBackend, name: "node.jsonl" });
      expect(verifyLedger(c.text, { mlDsa: nobleBackend })).toMatchObject({ ok: true, count: 4 });
    }
  });

  /* Signed once on Node.js 24 with node:crypto and once on Node.js 22 with @noble/post-quantum, then committed. Every CI
     runtime verifies both, so a ledger moves between Node.js versions in either direction. */
  for (const name of ["ledger-v2-hybrid-node-crypto.jsonl", "ledger-v2-hybrid-noble.jsonl"]) {
    it(`the committed fixture ${name} verifies here (Node.js ${major}), and a flipped ML-DSA-65 bit in it does not`, () => {
      const text = fixture(name);
      const pinned = { publicKeyPem: fixture(name + ".key.pub"), pqPublicKeyJwk: fixture(name + ".key.mldsa.pub") };
      expect(verifyLedger(text, pinned)).toMatchObject({ ok: true, count: 4, decisions: 2, alg: HYBRID_ALG });
      expect(verifyLedger(text, { ...pinned, mlDsa: nobleBackend }).ok).toBe(true);
      if (nodeHasMlDsa()) expect(verifyLedger(text, { ...pinned, mlDsa: nodeBackend }).ok).toBe(true);
      const ls = lines(text); const r = JSON.parse(ls[3]!); const s = Buffer.from(r.pqSig, "base64"); s[0]! ^= 0x80; r.pqSig = s.toString("base64"); ls[3] = JSON.stringify(r);
      expect(verifyLedger(join_(ls), pinned)).toMatchObject({ ok: false, brokenSeq: 3, problem: "ML-DSA-65 signature does not verify" });
    });
  }

  it("the committed public keys parse, and hold no private seed", () => {
    for (const name of ["ledger-v2-hybrid-node-crypto.jsonl", "ledger-v2-hybrid-noble.jsonl"]) {
      expect(parseMlDsaJwk(fixture(name + ".key.mldsa.pub")).seed).toBeUndefined();
      expect(createPublicKey(fixture(name + ".key.pub")).asymmetricKeyType).toBe("ed25519");
    }
  });
});
