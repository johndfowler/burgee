/* The decision ledger: append-only, hash-chained, signed with Ed25519 and ML-DSA-65 (hybrid, the default for a new ledger;
   ledger-pq.test.ts covers the hybrid rules and the old Ed25519-only format). Each tamper case below must be found by verify,
   at the right record. Offline: node:crypto and a temporary folder, nothing else. */
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exporter, fixture, pipe } from "./helpers.js";
import { runGate } from "../src/proxy.js";
import { ledgerPathsOf, parseConfig } from "../src/config.js";
import { canonicalJson, formatVerify, openLedger, recordHash, verifyLedger, type LedgerDecision } from "../src/ledger.js";

let dir: string;
beforeEach(() => { exporter.reset(); dir = mkdtempSync(join(tmpdir(), "burgee-ledger-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const decision = (over: Partial<LedgerDecision> = {}): LedgerDecision => ({
  session: "s1", tool: "shell", kind: "execute", tier: 3, signals: ["remote_code"], attack: ["T1059", "T1105"],
  decision: "deny", reason: "tier_3", cost: 0, spent: 2, cap: 100, scorer: "local", ...over,
});

/* A ledger with a genesis record and three decisions, on a fixed clock. */
function sample() {
  const path = join(dir, "decisions.jsonl"), keyFile = join(dir, "decisions.jsonl.key");
  let t = 0;
  const l = openLedger({ path, keyFile, now: () => Date.UTC(2026, 11, 9) + t++ * 1000, version: "test" });
  l.append(decision({ decision: "allow", reason: "tier_1", tier: 1, signals: ["routine_command"], attack: [], spent: 1, cost: 1 }));
  l.append(decision());
  l.append(decision({ decision: "forward", reason: "tier_2", tier: 2, signals: ["history_rewrite"], attack: ["T1565.001"], personAnswer: "reject", spent: 1 }));
  return { path, keyFile, ledger: l, lines: readFileSync(path, "utf8").trim().split("\n") };
}
const join_ = (lines: string[]) => lines.join("\n") + "\n";

describe("canonical JSON", () => {
  it("sorts keys at every level and drops undefined, so the same value always hashes the same", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[1,{"y":2,"z":1}]},"b":1}');
    expect(recordHash({ a: 1, b: 2 })).toBe(recordHash({ b: 2, a: 1, hash: "x", sig: "y" }));
  });
});

describe("writing a ledger", () => {
  it("starts with a genesis record carrying the public key, then one record per decision, each linked to the one before", () => {
    const { lines, ledger } = sample();
    const recs = lines.map((l) => JSON.parse(l));
    expect(recs.map((r) => r.seq)).toEqual([0, 1, 2, 3]);
    expect(recs[0]).toMatchObject({ type: "genesis", alg: "Ed25519+ML-DSA-65", v: 3, burgee: "test" });
    expect(typeof recs[0].key).toBe("string");
    expect(typeof recs[0].pqKey).toBe("string");
    for (const r of recs) { expect(typeof r.sig).toBe("string"); expect(typeof r.pqSig).toBe("string"); }
    for (let i = 1; i < recs.length; i++) expect(recs[i].prev).toBe(recs[i - 1].hash);
    expect(recs[2]).toMatchObject({ type: "decision", decision: "deny", tier: 3, reason: "tier_3", attack: ["T1059", "T1105"], alg: "Ed25519+ML-DSA-65" });
    expect(recs[3]).toMatchObject({ personAnswer: "reject" });
    expect(ledger.head()).toEqual({ seq: 3, hash: recs[3].hash });
  });

  it("creates the private key with mode 0600 and writes the public key beside it", () => {
    const { keyFile } = sample();
    if (process.platform !== "win32") expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(existsSync(keyFile + ".pub")).toBe(true);
    expect(readFileSync(keyFile + ".pub", "utf8")).toContain("BEGIN PUBLIC KEY");
    if (process.platform !== "win32") expect(statSync(keyFile + ".mldsa").mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(keyFile + ".mldsa.pub", "utf8"))).toMatchObject({ kty: "AKP", alg: "ML-DSA-65" });
    expect(JSON.parse(readFileSync(keyFile + ".mldsa.pub", "utf8")).priv).toBeUndefined();
  });

  it("continues an existing ledger from its last record instead of starting over", () => {
    const { path, keyFile } = sample();
    openLedger({ path, keyFile }).append(decision({ session: "s2" }));
    const r = verifyLedger(readFileSync(path, "utf8"));
    expect(r).toMatchObject({ ok: true, count: 5 });
  });
});

/* Smoke test B2 (2026-12-17): the gate appended to a ledger that no longer verified and said nothing. openLedger now
   checks what it found before the first new record (prior), and the command line tool warns on stderr; it still
   appends, as the ledger is tamper-evident, not a lock. */
describe("opening a ledger that no longer verifies", () => {
  it("prior is undefined for a new file and ok for an intact one", () => {
    const path = join(dir, "fresh.jsonl");
    expect(openLedger({ path, keyFile: path + ".key" }).prior).toBeUndefined();
    const { path: p2, keyFile } = sample();
    expect(openLedger({ path: p2, keyFile }).prior).toMatchObject({ ok: true, count: 4 });
  });
  it("an edited record reads as broken at that record, and new records are still appended after it", () => {
    const { path, keyFile, lines } = sample();
    lines[1] = lines[1]!.replace('"tier":1', '"tier":9');
    writeFileSync(path, join_(lines));
    const l = openLedger({ path, keyFile });
    expect(l.prior).toMatchObject({ ok: false, brokenSeq: 1 });
    l.append(decision({ session: "s2" }));
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(5);
    expect(verifyLedger(readFileSync(path, "utf8"))).toMatchObject({ ok: false, brokenSeq: 1 });
  });
  it("an Ed25519 ledger signed by another key reads as broken under this run's key (a hybrid one refuses to open)", () => {
    const path = join(dir, "ed.jsonl");
    openLedger({ path, keyFile: path + ".key", alg: "Ed25519" }).append(decision());
    expect(openLedger({ path, keyFile: join(dir, "other.key") }).prior?.ok).toBe(false);
    const { path: hybrid } = sample();
    expect(() => openLedger({ path: hybrid, keyFile: join(dir, "other2.key") })).toThrow(/ML-DSA-65 key is not the one/);
  });
  it("the gate warns once on stderr, even with --quiet, and still starts", async () => {
    const { path, lines } = sample();
    lines[1] = lines[1]!.replace('"tier":1', '"tier":9');
    writeFileSync(path, join_(lines));
    const { spawnSync } = await import("node:child_process");
    const cli = join(import.meta.dirname, "../dist/cli.js");
    const agent = join(dir, "agent.cjs");
    writeFileSync(agent, "process.stdin.resume(); process.stdin.on('end', () => process.exit(0));");
    writeFileSync(join(dir, "burgee.json"), JSON.stringify({ selfCheck: false }));
    const r = spawnSync(process.execPath, [cli, "--config", join(dir, "burgee.json"), "--ledger", path, "--quiet", "--", process.execPath, agent], { encoding: "utf8", input: "", cwd: dir, timeout: 60_000 });
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/^burgee: WARNING: the decision ledger .* does not verify \(record 1, line 2: .*edited.*\. New records are appended after it/);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    const intact = join(dir, "intact.jsonl");
    openLedger({ path: intact, keyFile: intact + ".key" }).append(decision());
    const ok = spawnSync(process.execPath, [cli, "--config", join(dir, "burgee.json"), "--ledger", intact, "--quiet", "--", process.execPath, agent], { encoding: "utf8", input: "", cwd: dir, timeout: 60_000 });
    expect(ok.status).toBe(0);
    expect(ok.stderr).toBe("");
  }, 60_000);
});

describe("verifying a ledger (each tamper case is found at the first broken record)", () => {
  it("an intact ledger verifies, with its record count, head hash, and key id", () => {
    const { lines } = sample();
    const r = verifyLedger(join_(lines));
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.count).toBe(4); expect(r.head).toBe(JSON.parse(lines[3]!).hash); expect(r.keyId).toMatch(/^[0-9a-f]{16}$/); }
    expect(formatVerify("decisions.jsonl", r)).toMatch(/^burgee: ✓ ledger OK {2}4 records \(3 decisions\), .*\n {8}file {2}decisions\.jsonl/);
  });

  it("an edited field (deny changed to allow) breaks that record's hash", () => {
    const { lines } = sample();
    lines[2] = lines[2]!.replace('"decision":"deny"', '"decision":"allow"');
    expect(verifyLedger(join_(lines))).toMatchObject({ ok: false, brokenSeq: 2, line: 3, problem: expect.stringContaining("edited") });
  });

  it("an edited record with a recomputed hash still fails: the signature no longer matches", () => {
    const { lines } = sample();
    const r = JSON.parse(lines[2]!); r.decision = "allow"; r.hash = recordHash(r);
    lines[2] = JSON.stringify(r);
    /* The next record still names the old hash, but the signature check on record 2 fails first. */
    expect(verifyLedger(join_(lines))).toMatchObject({ ok: false, brokenSeq: 2, problem: "Ed25519 signature does not verify" });
  });

  it("a deleted record breaks the sequence", () => {
    const { lines } = sample();
    lines.splice(2, 1);
    expect(verifyLedger(join_(lines))).toMatchObject({ ok: false, brokenSeq: 2, problem: expect.stringContaining("expected seq 2") });
  });

  it("two swapped records break the sequence", () => {
    const { lines } = sample();
    [lines[1], lines[2]] = [lines[2]!, lines[1]!];
    expect(verifyLedger(join_(lines))).toMatchObject({ ok: false, brokenSeq: 1 });
  });

  it("a renumbered record that skips the deleted one still breaks the previous-hash link", () => {
    const { lines } = sample();
    const r = JSON.parse(lines[3]!); r.seq = 2;
    lines.splice(2, 2, JSON.stringify(r));
    expect(verifyLedger(join_(lines))).toMatchObject({ ok: false, brokenSeq: 2, problem: expect.stringContaining("previous-hash") });
  });

  it("a bad signature is refused", () => {
    const { lines } = sample();
    const r = JSON.parse(lines[1]!); r.sig = Buffer.alloc(64, 1).toString("base64");
    lines[1] = JSON.stringify(r);
    expect(verifyLedger(join_(lines))).toMatchObject({ ok: false, brokenSeq: 1, problem: "Ed25519 signature does not verify" });
  });

  it("an algorithm not on the allowlist is refused, before any signature is checked", () => {
    const { lines } = sample();
    for (const alg of ["none", "HS256", "ES256"]) {
      const copy = [...lines];
      const r = JSON.parse(copy[1]!); r.alg = alg; copy[1] = JSON.stringify(r);
      expect(verifyLedger(join_(copy))).toMatchObject({ ok: false, brokenSeq: 1, problem: expect.stringContaining("is not allowed") });
    }
  });

  it("a ledger rewritten end to end with another key verifies on its own, and fails once the real public key is pinned", () => {
    const { lines, keyFile } = sample();
    const other = join(dir, "other.jsonl");
    const forged = openLedger({ path: other, keyFile: join(dir, "attacker.key") });
    forged.append(decision({ decision: "allow" }));
    const text = readFileSync(other, "utf8");
    expect(verifyLedger(text).ok).toBe(true); /* tamper-evident only: a key holder can write a whole new chain */
    expect(verifyLedger(text, { publicKeyPem: readFileSync(keyFile + ".pub", "utf8") })).toMatchObject({ ok: false, brokenSeq: 0, problem: expect.stringContaining("pinned") });
    expect(verifyLedger(join_(lines), { publicKeyPem: readFileSync(keyFile + ".pub", "utf8") }).ok).toBe(true);
  });

  it("a genesis key that is not Ed25519 is refused", () => {
    const { lines } = sample();
    const g = JSON.parse(lines[0]!);
    g.key = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
    g.hash = recordHash(g);
    lines[0] = JSON.stringify(g);
    expect(verifyLedger(join_(lines))).toMatchObject({ ok: false, brokenSeq: 0, problem: expect.stringContaining("not an Ed25519 key") });
  });

  it("an empty file and a line that is not JSON are refused", () => {
    expect(verifyLedger("")).toMatchObject({ ok: false, problem: "empty ledger" });
    const { lines } = sample();
    lines[2] = "{not json";
    const r = verifyLedger(join_(lines));
    expect(r).toMatchObject({ ok: false, brokenSeq: 2, problem: "not valid JSON" });
    expect(formatVerify("d.jsonl", r)).toMatch(/^burgee: ✗ ledger BROKEN at seq 2 \(line 3\).*\n {8}file {2}d\.jsonl/);
  });
});

describe("the gate writes the ledger", () => {
  const SECRET_WORDS = ["rm -rf", "curl", "install.sh", "push", "todo.md", "npm test", "/work/demo", "example.invalid"];

  it("one record per final decision of the recorded fx session, closed-set fields only, and it verifies", async () => {
    const path = join(dir, "d.jsonl");
    const ledger = openLedger({ path, keyFile: path + ".key", now: () => 0 });
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/work/demo", ledger });
    const msgs = fixture("fx-0.0.19-ask.jsonl").filter((l) => l.dir === "agent->client" && l.msg.method === "session/request_permission").map((l) => l.msg);
    for (const m of msgs) {
      await agent.send(m);
      const hit = await Promise.race([
        agent.until((r: any) => r.id === m.id && !("method" in r)).then(() => "agent"),
        editor.until((r: any) => r.id === m.id && r.method === "session/request_permission").then(() => "editor"),
      ]);
      if (hit === "editor") {
        await editor.send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "allow_once" } } } as any);
        await agent.until((r: any) => r.id === m.id && !("method" in r));
      }
    }
    await agent.close(); await editor.close(); await done;
    const text = readFileSync(path, "utf8");
    const recs = text.trim().split("\n").map((l) => JSON.parse(l));
    expect(recs.slice(1).map((r) => `${r.decision}:${r.tier}:${r.personAnswer ?? "-"}`)).toEqual(["allow:1:-", "allow:1:-", "forward:2:allow_once", "deny:3:-", "forward:2:allow_once"]);
    expect(recs.find((r) => r.decision === "deny").attack).toEqual(["T1059", "T1105"]);
    /* The signatures and public keys are random base64, so a word like "curl" or "push" can turn up in them by chance.
       Check they are base64 and nothing else, then look for the words in every other field. */
    const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
    const rest = recs.map(({ sig, pqSig, key, pqKey, ...r }) => {
      for (const v of [sig, pqSig, key, pqKey]) if (v !== undefined) expect(v).toMatch(B64);
      return JSON.stringify(r);
    }).join("\n");
    for (const w of SECRET_WORDS) expect(rest).not.toContain(w);
    expect(verifyLedger(text).ok).toBe(true);
  });

  it("a ledger write error is reported once and the gate keeps answering", async () => {
    const errors: Error[] = [];
    let calls = 0;
    const ledger = { append: () => { calls++; throw new Error("disk full"); }, head: () => ({ seq: 0, hash: "" }) };
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/work/demo", ledger, onLedgerError: (e) => errors.push(e) });
    const msgs = fixture("fx-0.0.19-ask.jsonl").filter((l) => l.dir === "agent->client" && l.msg.method === "session/request_permission").map((l) => l.msg).slice(0, 2);
    for (const m of msgs) { await agent.send(m); await agent.until((r: any) => r.id === m.id && !("method" in r)); }
    await agent.close(); await editor.close(); await done;
    expect(calls).toBe(1);
    expect(errors.map((e) => e.message)).toEqual(["disk full"]);
  });
});

describe("where the ledger goes", () => {
  it("--ledger, then burgee.json, then on beside --trace-file; false turns it off", () => {
    expect(ledgerPathsOf(parseConfig({}), {})).toBeUndefined();
    expect(ledgerPathsOf(parseConfig({}), { traceFile: "spans.jsonl" })).toEqual({ path: "spans.ledger.jsonl", keyFile: "spans.ledger.jsonl.key" });
    expect(ledgerPathsOf(parseConfig({ ledger: { path: "a.jsonl", keyFile: "k.pem" } }), { traceFile: "spans.jsonl" })).toEqual({ path: "a.jsonl", keyFile: "k.pem" });
    expect(ledgerPathsOf(parseConfig({ ledger: { path: "a.jsonl" } }), { ledger: "b.jsonl" })).toEqual({ path: "b.jsonl", keyFile: "b.jsonl.key" });
    expect(ledgerPathsOf(parseConfig({ ledger: false }), { ledger: "b.jsonl", traceFile: "spans.jsonl" })).toBeUndefined();
    expect(() => parseConfig({ ledger: { path: "a.jsonl", extra: 1 } })).toThrow();
  });
});

describe("the command line tool", () => {
  it("--verify-ledger exits 0 on an intact ledger and 1 on a tampered one", async () => {
    const { lines, path } = sample();
    const { execFileSync, spawnSync } = await import("node:child_process");
    const cli = join(import.meta.dirname, "../dist/cli.js");
    expect(existsSync(cli), "run pnpm build first (turbo builds before test)").toBe(true);
    expect(execFileSync(process.execPath, [cli, "--verify-ledger", path], { encoding: "utf8" })).toMatch(/ledger OK/);
    lines[1] = lines[1]!.replace('"spent":1', '"spent":0');
    writeFileSync(path, join_(lines));
    const r = spawnSync(process.execPath, [cli, "--verify-ledger", path], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/ledger BROKEN at seq 1/);
  });
});
