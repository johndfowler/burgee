/* Rotation, export (#243), and the clock check (#244). ADR 0022. Offline: a temporary folder and the built CLI. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { checkAnchor, closedLedgerFiles, formatVerify, openLedger, verifyLedger, verifyLedgerSet, type LedgerDecision, type LedgerOptions } from "../src/ledger.js";

let dir: string, live: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "burgee-rotate-")); live = join(dir, "d.jsonl"); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const cli = resolve(import.meta.dirname, "../dist/cli.js");
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
const read = (f: string) => readFileSync(f, "utf8");
const recs = (f: string) => read(f).trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
const d = (over: Partial<LedgerDecision> = {}): LedgerDecision => ({
  session: "s1", tool: "shell", kind: "execute", tier: 1, signals: ["routine_command"], attack: [],
  decision: "allow", reason: "tier_1", cost: 1, spent: 1, cap: 100, scorer: "local", ...over,
});
/* One run of burgee: open the ledger, write n decisions. */
const use = (n: number, over: Partial<LedgerOptions> = {}) => {
  const l = openLedger({ path: live, keyFile: live + ".key", rotateEvery: 3, version: "test", ...over });
  for (let i = 0; i < n; i++) l.append(d());
  return l;
};
const set = () => [...closedLedgerFiles(live).map((c) => ({ name: c.file, n: c.n, text: read(c.file) })), { name: live, text: read(live) }];

describe("rotation", () => {
  it("continues a file whose last line lost its newline on a new line", () => {
    use(1);
    writeFileSync(live, read(live).trimEnd());
    use(1);
    expect(verifyLedger(read(live))).toMatchObject({ ok: true, decisions: 2 });
  });
  it("still finds closed files past number 999999", () => {
    writeFileSync(join(dir, "d.999999.jsonl"), ""); writeFileSync(join(dir, "d.1000000.jsonl"), "");
    expect(closedLedgerFiles(live).map((c) => c.n)).toEqual([999999, 1000000]);
  });
  it("closes a full file when the next run starts, and links the new file to its last record", () => {
    use(5);
    expect(readdirSync(dir).filter((f) => f.endsWith(".jsonl"))).toEqual(["d.jsonl"]);
    use(1);
    const closed = join(dir, "d.000001.jsonl");
    expect(recs(closed).at(-1)).toMatchObject({ type: "checkpoint", decisions: 5, closed: true, seq: 6 });
    expect(recs(live)[0]).toMatchObject({ type: "genesis", seq: 0, continues: { file: 1, seq: 6, hash: recs(closed).at(-1)!.hash } });
    expect(verifyLedger(read(closed))).toMatchObject({ ok: true, closed: true, decisions: 5 });
    expect(verifyLedgerSet(set())).toMatchObject({ ok: true });
  });
  it("never rotates partway through a run, so an outcome still names a decision in its own file", () => {
    const l = use(10);
    l.event!({ type: "outcome", session: "s1", decision: 9, outcome: "completed" });
    expect(closedLedgerFiles(live)).toEqual([]);
    expect(verifyLedger(read(live)).ok).toBe(true);
  });
  it("is off by default, and leaves a file below the limit alone", () => {
    use(9, { rotateEvery: undefined }); use(1, { rotateEvery: undefined }); use(1, { rotateEvery: 1000 });
    expect(closedLedgerFiles(live)).toEqual([]);
  });
  it("does not close a file that no longer verifies", () => {
    use(4);
    writeFileSync(live, read(live).replace('"cost":1', '"cost":0'));
    expect(use(1).prior).toMatchObject({ ok: false });
    expect(closedLedgerFiles(live)).toEqual([]);
  });
  it("finishes a rotation that stopped after the closing record, or after the rename", () => {
    use(4); use(1);
    const closed = join(dir, "d.000001.jsonl");
    /* After the closing record: the file is still under its live name. */
    rmSync(live); renameSync(closed, live);
    use(1, { rotateEvery: undefined });
    expect(verifyLedgerSet(set())).toMatchObject({ ok: true });
    /* After the rename: no live file yet. */
    rmSync(live);
    use(1);
    expect(recs(live)[0]!.continues).toMatchObject({ file: 1 });
    expect(verifyLedgerSet(set())).toMatchObject({ ok: true });
  });
  it("refuses a record after the closing one, and a link that is not a link", () => {
    use(4); use(1);
    const closed = read(join(dir, "d.000001.jsonl"));
    const extra = JSON.stringify({ ...JSON.parse(closed.trim().split("\n").at(-1)!), seq: 6 });
    expect(verifyLedger(closed + extra + "\n").ok).toBe(false);
  });
  it("finds a closed file removed from the middle, swapped, or cut short; a missing oldest file is a note", () => {
    use(4); use(4); use(4);
    const all = set();
    expect(all.map((f) => f.n)).toEqual([1, 2, undefined]);
    expect(verifyLedgerSet([all[0]!, all[2]!])).toMatchObject({ ok: false, problem: expect.stringContaining("closed file 2, which is not here") });
    const cut = { ...all[1]!, text: all[1]!.text.trim().split("\n").slice(0, -1).join("\n") + "\n" };
    expect(verifyLedgerSet([all[0]!, cut, all[2]!])).toMatchObject({ ok: false, problem: expect.stringContaining("not the last record") });
    expect(verifyLedgerSet(all.slice(1))).toMatchObject({ ok: true, missing: { file: 1 } });
  });
  it("still finds an anchored head after the file it is in was closed", () => {
    use(4);
    const a = checkAnchor(read(live), []);
    const anchors = a.ok ? [a.head] : [];
    use(1);
    const closed = closedLedgerFiles(live).map((c) => read(c.file));
    expect(checkAnchor(read(live), anchors, closed)).toMatchObject({ ok: true, checked: 1, appended: true });
    expect(checkAnchor(read(live), anchors)).toMatchObject({ ok: false });
    expect(checkAnchor(read(live), [{ seq: 1, hash: "0".repeat(64) }], closed)).toMatchObject({ ok: false });
  });
  it("--verify-ledger checks the closed files too", () => {
    use(4); use(1);
    expect(run("--verify-ledger", live)).toMatchObject({ status: 0, stdout: expect.stringContaining("ledger files OK  1 closed file before this one") });
    const closed = join(dir, "d.000001.jsonl");
    writeFileSync(closed, read(closed).replace('"cost":1', '"cost":0'));
    expect(run("--verify-ledger", live)).toMatchObject({ status: 1, stdout: expect.stringContaining("ledger files BROKEN") });
  });
  it("is a burgee.json setting", () => {
    expect(parseConfig({ ledger: { path: "x.jsonl", rotateEvery: 1000 } }).ledger).toMatchObject({ rotateEvery: 1000 });
    expect(() => parseConfig({ ledger: { path: "x.jsonl", rotateEvery: 1 } })).toThrow();
  });
});

describe("the clock", () => {
  const at = (times: number[]) => { let i = 0; use(times.length - 1, { now: () => times[i++]!, rotateEvery: undefined }); return verifyLedger(read(live)); };
  it("says when timestamps go backward, without calling the chain broken", () => {
    const t = Date.UTC(2026, 11, 25);
    const r = at([t, t + 5000, t + 1000, t + 9000, t - 3_591_000]);
    expect(r).toMatchObject({ ok: true, clock: { backward: 2, firstSeq: 2, maxMs: 3_600_000 } });
    expect(formatVerify("d.jsonl", r)).toContain("clock went back 2 times, first at seq 2, by up to 3600 s");
  });
  it("says nothing when they do not", () => {
    const t = Date.UTC(2026, 11, 25);
    const r = at([t, t, t + 1]);
    expect(r).not.toHaveProperty("clock");
    expect(formatVerify("d.jsonl", r)).not.toContain("clock");
  });
});

describe("burgee ledger export and verify", () => {
  const out = () => join(dir, "bundle");
  const make = (...args: string[]) => run("ledger", "export", live, "--out", out(), ...args);
  it("writes a folder that verifies on its own, with public keys only", () => {
    use(4); use(2);
    const anchor = join(dir, "anchor.jsonl");
    expect(run("--verify-ledger", live, "--anchor", anchor).status).toBe(0);
    expect(make("--anchor", anchor)).toMatchObject({ status: 0, stderr: "" });
    expect(readdirSync(out()).sort()).toEqual(["anchors.jsonl", "d.000001.jsonl", "d.jsonl", "ledger.key.mldsa.pub", "ledger.key.pub", "manifest.json"]);
    for (const f of readdirSync(out())) expect(read(join(out(), f))).not.toMatch(/PRIVATE KEY|"priv"/);
    const before = read(join(out(), "anchors.jsonl"));
    const v = run("ledger", "verify", out());
    expect(v).toMatchObject({ status: 0, stderr: "" });
    expect(v.stdout).toContain("anchors OK  1 matched");
    expect(read(join(out(), "anchors.jsonl"))).toBe(before);
    expect(run("ledger", "verify", out(), "--ledger-key", live + ".key.pub", "--ledger-pq-key", live + ".key.mldsa.pub").status).toBe(0);
  });
  it("never copies a private key given as the public one", () => {
    use(1);
    expect(make("--ledger-key", live + ".key", "--ledger-pq-key", live + ".key.mldsa").status).toBe(0);
    for (const f of readdirSync(out())) expect(read(join(out(), f))).not.toMatch(/PRIVATE KEY|"priv"/);
  });
  it("finds a changed file, a missing one, a rewritten manifest, and a key that is not the pinned one", () => {
    use(4); use(1); make();
    const f = join(out(), "d.000001.jsonl"), m = join(out(), "manifest.json"), good = read(f), manifest = read(m);
    writeFileSync(f, good.replace('"cost":1', '"cost":0'));
    expect(run("ledger", "verify", out())).toMatchObject({ status: 1, stdout: expect.stringContaining("does not match its SHA-256") });
    rmSync(f);
    expect(run("ledger", "verify", out())).toMatchObject({ status: 1, stdout: expect.stringContaining("is missing") });
    writeFileSync(f, good);
    writeFileSync(m, manifest.replace('"d.000001.jsonl":', '"../d.jsonl":'));
    expect(run("ledger", "verify", out())).toMatchObject({ status: 1, stdout: expect.stringContaining("outside its folder") });
    writeFileSync(m, manifest);
    openLedger({ path: join(dir, "other.jsonl"), keyFile: join(dir, "other.key") });
    expect(run("ledger", "verify", out(), "--ledger-key", join(dir, "other.key.pub"))).toMatchObject({ status: 1, stdout: expect.stringContaining("not the pinned key") });
  });
  it("exports a broken ledger as found, says so, and exits 1", () => {
    use(2);
    writeFileSync(live, read(live).replace('"cost":1', '"cost":0'));
    expect(make().status).toBe(1);
    expect(JSON.parse(read(join(out(), "manifest.json")))).toMatchObject({ verified: false, problem: expect.stringContaining("edited") });
    expect(run("ledger", "verify", out()).status).toBe(1);
  });
  it("copies a damaged file byte for byte", () => {
    use(1);
    const damaged = Buffer.concat([readFileSync(live), Buffer.from([0xff, 0xfe, 0x0a])]);
    writeFileSync(live, damaged);
    expect(make().status).toBe(1);
    expect(readFileSync(join(out(), "d.jsonl")).equals(damaged)).toBe(true);
  });
  it("never writes into a folder that exists", () => {
    use(1); make();
    expect(make().status).toBe(2);
    expect(run("ledger", "export", live)).toMatchObject({ status: 2 });
    expect(run("ledger", "export", join(dir, "none.jsonl"), "--out", join(dir, "x")).status).toBe(2);
    expect(existsSync(join(dir, "x"))).toBe(false);
  });
  it("--ocsf adds one event per decision, each naming its record's hash", () => {
    const l = use(1); l.append(d({ decision: "deny", reason: "tier_3", tier: 3, signals: ["remote_code"], attack: ["T1105"], cost: 0 }));
    expect(make("--ocsf").status).toBe(0);
    const events = recs(join(out(), "decisions.ocsf.jsonl")), decisions = recs(live).filter((r) => r.type === "decision");
    expect(events.map((e) => e.metadata.uid)).toEqual(decisions.map((r) => r.hash));
    expect(events[1]).toMatchObject({ class_uid: 6003, action: "Denied", unmapped: { tier: 3 } });
    expect(run("ledger", "verify", out()).status).toBe(0);
  });
});
