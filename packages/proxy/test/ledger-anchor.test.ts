/* 1.0 item 11: ledger anchoring and signed checkpoints. A ledger rewritten from the start with the same key verifies on
   its own; the anchored heads are what show it. Offline: node:crypto and a temporary folder. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { checkAnchor, formatAnchor, openLedger, parseAnchor, verifyLedger, type LedgerDecision } from "../src/ledger.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "burgee-anchor-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const d = (over: Partial<LedgerDecision> = {}): LedgerDecision => ({
  session: "s1", tool: "shell", kind: "execute", tier: 1, signals: ["routine_command"], attack: [],
  decision: "allow", reason: "tier_1", cost: 1, spent: 1, cap: 100, scorer: "local", ...over,
});
const fresh = (name: string, checkpointEvery?: number) => {
  let t = 0;
  return openLedger({ path: join(dir, name), keyFile: join(dir, "k.key"), now: () => Date.UTC(2026, 11, 14) + t++ * 1000, version: "test", ...(checkpointEvery ? { checkpointEvery } : {}) });
};

describe("checkpoints", () => {
  it("writes a signed checkpoint after every N decisions, and verify checks its count", () => {
    const l = fresh("a.jsonl", 2);
    for (let i = 0; i < 5; i++) l.append(d());
    const text = readFileSync(join(dir, "a.jsonl"), "utf8");
    const recs = text.trim().split("\n").map((x) => JSON.parse(x) as { type: string; decisions?: number });
    expect(recs.filter((r) => r.type === "checkpoint").map((r) => r.decisions)).toEqual([2, 4]);
    const v = verifyLedger(text);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.decisions).toBe(5);
  });
  it("keeps counting across a reopen", () => {
    const a = fresh("b.jsonl", 3); a.append(d()); a.append(d());
    const b = fresh("b.jsonl", 3); b.append(d());
    const recs = readFileSync(join(dir, "b.jsonl"), "utf8").trim().split("\n").map((x) => JSON.parse(x) as { type: string; decisions?: number });
    expect(recs.at(-1)).toMatchObject({ type: "checkpoint", decisions: 3 });
    expect(verifyLedger(readFileSync(join(dir, "b.jsonl"), "utf8")).ok).toBe(true);
  });
  it("is off by default", () => {
    const l = fresh("c.jsonl"); for (let i = 0; i < 4; i++) l.append(d());
    expect(readFileSync(join(dir, "c.jsonl"), "utf8")).not.toContain('"checkpoint"');
  });
  it("is a burgee.json setting under ledger, an integer of at least 1", () => {
    expect(parseConfig({ ledger: { path: "x.jsonl", checkpointEvery: 100 } }).ledger).toMatchObject({ checkpointEvery: 100 });
    expect(() => parseConfig({ ledger: { path: "x.jsonl", checkpointEvery: 0 } })).toThrow();
  });
});

describe("anchoring", () => {
  it("accepts the ledger it anchored, and a grown one", () => {
    const l = fresh("a.jsonl"); l.append(d()); l.append(d());
    const t1 = readFileSync(join(dir, "a.jsonl"), "utf8");
    const r1 = checkAnchor(t1, []);
    expect(r1).toMatchObject({ ok: true, checked: 0, appended: true, head: { seq: 2 } });
    const anchor = r1.ok ? [r1.head] : [];
    l.append(d());
    const r2 = checkAnchor(readFileSync(join(dir, "a.jsonl"), "utf8"), anchor);
    expect(r2).toMatchObject({ ok: true, checked: 1, appended: true, head: { seq: 3 } });
    expect(checkAnchor(t1, anchor)).toMatchObject({ ok: true, checked: 1, appended: false });
  });
  it("finds a ledger rewritten from the start with the same key (its own chain verifies)", () => {
    const l = fresh("a.jsonl"); l.append(d({ decision: "deny", reason: "tier_3", tier: 3, signals: ["secrets"] }));
    const r = checkAnchor(readFileSync(join(dir, "a.jsonl"), "utf8"), []);
    const anchor = r.ok ? [r.head] : [];
    rmSync(join(dir, "a.jsonl"));
    const w = fresh("a.jsonl"); w.append(d({ decision: "allow" }));
    const text = readFileSync(join(dir, "a.jsonl"), "utf8");
    expect(verifyLedger(text).ok).toBe(true);
    const bad = checkAnchor(text, anchor);
    expect(bad.ok).toBe(false);
    expect(formatAnchor("anchor.jsonl", bad)).toContain("anchor BROKEN");
  });
  it("finds a ledger cut short", () => {
    const l = fresh("a.jsonl"); l.append(d()); l.append(d());
    const text = readFileSync(join(dir, "a.jsonl"), "utf8");
    const r = checkAnchor(text, []);
    const cut = text.trim().split("\n").slice(0, 2).join("\n") + "\n";
    expect(verifyLedger(cut).ok).toBe(true);
    const bad = checkAnchor(cut, r.ok ? [r.head] : []);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.problem).toContain("past the ledger's end");
  });
  it("refuses an anchor file that is not heads", () => {
    writeFileSync(join(dir, "x"), "{\"seq\":1}\n");
    expect(() => parseAnchor(readFileSync(join(dir, "x"), "utf8"))).toThrow(/anchor line 1/);
    expect(parseAnchor("")).toEqual([]);
  });
});
