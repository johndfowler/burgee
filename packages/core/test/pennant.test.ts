/* Pennants (rules as data), phase 1: the base set is the rules the mapping reads, it passes its own check, the module
   and the published schema match the JSON, and the seam for later packs only ever adds or raises. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FACTS } from "../src/index.js";
import { BASE } from "../src/pennant-base.js";
import { applyPack, compileRules, isoWeeksInYear, isPennantId, pennantJsonSchema, validateBase, validatePack, type PennantBase } from "../src/pennant.js";

const repo = join(import.meta.dirname, "../../..");
const baseJson = JSON.parse(readFileSync(join(repo, "packages/core/pennants/base.json"), "utf8"));
const kase = [{ command: "cat ~/.example/key.json", expect: 3 as const }];
const pack = (changes: unknown[], extra: Record<string, unknown> = {}) => ({ format: 1, pennant: "PN-2026-W51", title: "test", notes: ["test pack"], changes, ...extra });

describe("the base set", () => {
  it("passes its own check", () => {
    expect(validateBase(baseJson)).toEqual([]);
    expect(validateBase(BASE)).toEqual([]);
  });
  it("the module core reads is the JSON file, field for field", () => {
    const { $schema, ...rest } = baseJson;
    expect($schema).toBe("../../../pennant.schema.json");
    expect(BASE).toEqual(rest);
  });
  it("the published schema is current", () => {
    expect(JSON.parse(readFileSync(join(repo, "pennant.schema.json"), "utf8"))).toEqual(pennantJsonSchema());
  });
  it("FACTS is the base set's signals, in order, without credits", () => {
    expect(Object.keys(FACTS)).toEqual(Object.keys(BASE.signals));
    for (const [name, s] of Object.entries(BASE.signals)) {
      const { credits, ...fact } = s;
      expect(FACTS[name as keyof typeof FACTS]).toEqual(fact);
    }
  });
  it("is the base set, not a dated pack", () => {
    expect(BASE.pennant).toBe("base");
    expect(validatePack(BASE, BASE).length).toBeGreaterThan(0);
  });
  it("credits name who published the research and link it", () => {
    const all = [...(BASE.credits ?? []), ...Object.values(BASE.patterns).flatMap((p) => p.credits ?? []), ...Object.values(BASE.lists).flatMap((l) => l.credits ?? [])];
    expect(all.length).toBeGreaterThan(0);
    for (const c of all) { expect(c.by.length).toBeGreaterThan(0); expect(c.url).toMatch(/^https:\/\//); }
  });
});

describe("compileRules fails closed", () => {
  it("throws on an unsound set, so the mapping cannot load half a rule set", () => {
    const bad = structuredClone(BASE) as PennantBase;
    bad.patterns.SECRET_PATH!.source = "(";
    expect(() => compileRules(bad)).toThrow(/failed their check/);
    expect(() => compileRules({ ...BASE, signals: {} })).toThrow();
  });
  it("throws on a name it does not have, or the wrong shape", () => {
    const r = compileRules(BASE);
    expect(() => r.pattern("NO_SUCH_PATTERN")).toThrow();
    expect(() => r.words("STOLEN_TOKEN_MARK")).toThrow();
    expect(() => r.signalFacts(["read_only"])).toThrow();
  });
  it("hands out word lists as copies", () => {
    const r = compileRules(BASE);
    r.words("ROUTINE").push("rm -rf /");
    expect(r.words("ROUTINE")).not.toContain("rm -rf /");
  });
});

describe("Pennant ids", () => {
  it("are PN-<ISO year>-W<ISO week>, with .<n> for an urgent drop", () => {
    for (const ok of ["PN-2026-W51", "PN-2026-W51.1", "PN-2026-W53", "PN-2027-W01", "PN-2027-W52.12"]) expect(isPennantId(ok), ok).toBe(true);
    for (const no of ["PN-2027-W53", "PN-2026-W54", "PN-2026-W00", "PN-2026-W5", "PN-2026-W51.0", "pn-2026-w51", "PN-2025-W10", "base", "PN-2026-51"]) expect(isPennantId(no), no).toBe(false);
  });
  it("count ISO weeks right", () => {
    expect([2026, 2027, 2028, 2032, 2037].map(isoWeeksInYear)).toEqual([53, 52, 52, 53, 53]);
  });
});

describe("a pack can only tighten (the phase 2 seam; nothing loads packs yet)", () => {
  it("raises a signal's scores, sets a check, adds an ATT&CK ID and a credit", () => {
    const out = applyPack(BASE, pack([{ op: "raise-signal", signal: "network", scores: { reach: 2 }, checks: { agent_unsure: true }, attack: ["T1048"], credits: [{ by: "Example Lab", url: "https://example.org/research" }], cases: kase }]));
    expect(out.signals.network!.scores.reach).toBe(2);
    expect(out.signals.network!.checks).toEqual({ agent_unsure: true });
    expect(out.signals.network!.attack).toContain("T1048");
    expect(BASE.signals.network!.scores.reach).toBe(1);
  });
  it("adds an alternative to a pattern marked add, and the old matches still match", () => {
    const out = applyPack(BASE, pack([{ op: "add-pattern", pattern: "SECRET_PATH", source: "\\.example\\/key\\.json", cases: kase }]));
    const r = compileRules(out), b = compileRules(BASE);
    expect(r.pattern("SECRET_PATH").test(" ~/.example/key.json")).toBe(true);
    expect(b.pattern("SECRET_PATH").test(" ~/.example/key.json")).toBe(false);
    expect(r.pattern("SECRET_PATH").test(" ~/.aws/credentials")).toBe(true);
  });
  it("refuses a lower score, a cleared check, a fixed entry, a new signal, an unknown op, and a pack with no cases", () => {
    const refused = [
      [{ op: "raise-signal", signal: "secrets", scores: { sensitivity: 2 }, cases: kase }, /only raises/],
      [{ op: "raise-signal", signal: "identity", checks: { touches_identity_trust: false }, cases: kase }, /never clear/],
      [{ op: "add-pattern", pattern: "FULL_ACCESS_MODE", source: "x", cases: kase }, /fixed/],
      [{ op: "add-words", list: "ROUTINE", values: ["rm -rf /"], cases: kase }, /fixed/],
      [{ op: "raise-signal", signal: "brand_new", scores: { reach: 3 }, cases: kase }, /cannot add a signal/],
      [{ op: "remove-pattern", pattern: "SECRET_PATH", cases: kase }, /op/],
      [{ op: "raise-signal", signal: "network", scores: { reach: 2 }, cases: [] }, /drill step/],
      [{ op: "raise-signal", signal: "network", attack: ["T9999"], cases: kase }, /ATT&CK/],
      [{ op: "add-pattern", pattern: "SECRET_PATH", source: "(", cases: kase }, /compiles/],
      [{ op: "raise-signal", signal: "network", means: "softer words", cases: kase }, /unknown field "means"/],
    ] as const;
    for (const [change, why] of refused) {
      expect(validatePack(pack([change]), BASE).join("; ")).toMatch(why);
      expect(() => applyPack(BASE, pack([change]))).toThrow(/Pennant refused/);
    }
  });
  it("refuses a bad id, missing notes, and a social network post as a credit", () => {
    const ok = [{ op: "raise-signal", signal: "network", scores: { reach: 2 }, cases: kase }];
    expect(validatePack(pack(ok, { pennant: "PN-2027-W53" }), BASE).join()).toMatch(/pack.pennant/);
    expect(validatePack(pack(ok, { notes: [] }), BASE).join()).toMatch(/notes/);
    expect(validatePack(pack(ok, { credits: [{ by: "someone", url: "https://x.com/someone/status/1" }] }), BASE).join()).toMatch(/social network/);
    expect(validatePack(pack(ok, { credits: [{ by: "someone", url: "http://example.org/a" }] }), BASE).join()).toMatch(/https/);
    expect(validatePack(pack(ok), BASE)).toEqual([]);
  });
  it("applying a pack never lowers a score on any signal", () => {
    const out = applyPack(BASE, pack([{ op: "raise-signal", signal: "network", scores: { reach: 2 }, cases: kase }]));
    for (const [name, s] of Object.entries(BASE.signals)) {
      for (const axis of ["reversibility", "reach", "sensitivity", "who_else_cares"] as const) expect(out.signals[name]!.scores[axis] ?? 0).toBeGreaterThanOrEqual(s.scores[axis] ?? 0);
    }
  });
});
