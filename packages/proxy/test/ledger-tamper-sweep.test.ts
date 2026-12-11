/* Sweep: change any single byte of a signed ledger file and verify must fail. Every byte position is tried, each with a
   few replacement characters chosen to hit the quiet spots (base64 padding bits, the line end, JSON whitespace).
   Deterministic and offline: a fixed clock, node:crypto, a temporary folder. No extra dependencies. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openLedger, verifyLedger, type LedgerAlg, type LedgerDecision } from "../src/ledger.js";

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "burgee-sweep-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const decision = (over: Partial<LedgerDecision> = {}): LedgerDecision => ({
  session: "s1", tool: "shell", kind: "execute", tier: 3, signals: ["remote_code"], attack: ["T1059", "T1105"],
  decision: "deny", reason: "tier_3", cost: 0, spent: 2, cap: 100, scorer: "local", ...over,
});

let n = 0;
function sample(alg: LedgerAlg): string {
  const path = join(dir, `${alg.replace(/\W/g, "_")}-${n++}.jsonl`);
  let t = 0;
  const l = openLedger({ path, keyFile: path + ".key", alg, now: () => Date.UTC(2026, 11, 11) + t++ * 1000, version: "test" });
  l.append(decision({ decision: "allow", reason: "tier_1", tier: 1, signals: ["routine_command"], attack: [], spent: 1, cost: 1 }));
  l.append(decision());
  return readFileSync(path, "utf8");
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/* Replacements for one byte: its neighbors in the base64 alphabet (which can decode to the same bytes in a padding
   position), a case flip, a space, a carriage return, and a NUL. */
function replacements(c: string): string[] {
  const out = new Set<string>([" ", "\r", "\0", "A", "0"]);
  const k = B64.indexOf(c);
  if (k >= 0) { out.add(B64[(k + 1) % 64]!); out.add(B64[(k + 63) % 64]!); }
  if (c.toLowerCase() !== c.toUpperCase()) out.add(c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase());
  out.delete(c);
  return [...out];
}

function sweep(text: string, positions: Iterable<number>): string[] {
  const missed: string[] = [];
  for (const i of positions) {
    for (const r of replacements(text[i]!)) {
      const t = text.slice(0, i) + r + text.slice(i + 1);
      if (verifyLedger(t).ok) missed.push(`byte ${i} ${JSON.stringify(text[i])} -> ${JSON.stringify(r)}`);
    }
  }
  return missed;
}

describe("any single-byte change to a ledger fails verify", () => {
  it("Ed25519 ledger: every byte position", () => {
    const text = sample("Ed25519");
    expect(verifyLedger(text).ok).toBe(true);
    expect(sweep(text, Array.from(text, (_, i) => i))).toEqual([]);
  }, 120_000);

  it("hybrid ledger (Ed25519 + ML-DSA-65): both signatures' ends, the whole Ed25519 signature, and every line end", () => {
    const text = sample("Ed25519+ML-DSA-65");
    expect(verifyLedger(text).ok).toBe(true);
    /* The Ed25519 sweep above covers the JSON around them. ML-DSA-65 verify is slow, so here: the whole Ed25519 signature,
       the first and last bytes of each ML-DSA-65 signature (its padding), and each new line. */
    const positions = new Set<number>();
    for (const m of text.matchAll(/"(sig|pqSig)":"([^"]*)"/g)) {
      const a = m.index! + m[1]!.length + 5, b = a + m[2]!.length;
      if (m[1] === "sig") for (let i = a; i < b; i++) positions.add(i);
      else for (const i of [a, a + 1, b - 3, b - 2, b - 1]) positions.add(i);
    }
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) positions.add(i);
    expect(positions.size).toBeGreaterThan(100);
    expect(sweep(text, [...positions].sort((x, y) => x - y))).toEqual([]);
  }, 120_000);
});

/* Regressions the sweep found (2026-12-11): verify used to accept these, because base64 decoding ignores padding bits and
   "=" and JSON.parse ignores whitespace. The bytes changed; the record did not, so the old check passed. */
describe("byte-form regressions", () => {
  const text = () => sample("Ed25519");
  const sigAt = (t: string) => { const m = /"sig":"([^"]*)"/.exec(t)!; return { at: m.index + 7, sig: m[1]! }; };

  it("a signature with its unused padding bits changed fails", () => {
    const t = text(), { at, sig } = sigAt(t);
    const k = sig.length - 3; /* the last data character before "==" carries 4 unused bits */
    const next = B64[(B64.indexOf(sig[k]!) ^ 1)]!;
    const r = verifyLedger(t.slice(0, at + k) + next + t.slice(at + k + 1));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toMatch(/canonical base64/);
  });

  it("a signature with its padding replaced fails", () => {
    const t = text(), { at, sig } = sigAt(t);
    const r = verifyLedger(t.slice(0, at + sig.length - 1) + "A" + t.slice(at + sig.length));
    expect(r.ok).toBe(false);
  });

  it("whitespace or a carriage return added to a line fails", () => {
    const t = text(), first = t.indexOf("\n");
    const crlfFirstLine = t.slice(0, first) + "\r" + t.slice(first); /* a carriage return before the first line's new line */
    for (const bad of [t.replace(/\n$/, " "), t.replace(/\n$/, "\r"), crlfFirstLine, " " + t]) {
      const r = verifyLedger(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.problem).toMatch(/exact form/);
    }
  });
});
