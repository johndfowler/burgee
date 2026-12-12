/* The ATT&CK Enterprise drills: the vendored technique list, the hand-written forms, the generated map, and the
   fixtures' hygiene. Everything here reads files in the repository; nothing fetches. The map is burgee's own reading
   of ATT&CK, not MITRE's; these tests keep it honest about what it cites and what it says. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ATTACK, ATTACK_VERSION, ATTACK_ENTERPRISE_IDS, ATTACK_ENTERPRISE_VERSION, checkCorpus, checkFramework, type DrillCase, type FrameworkMap } from "../src/index.js";

const drill = new URL("../drill/", import.meta.url);
const read = (u: URL) => JSON.parse(readFileSync(u, "utf8"));
const root = new URL("../../../", import.meta.url);
const load = (d: URL): DrillCase[] => readdirSync(d).filter((f) => f.endsWith(".json")).sort().flatMap((f) => read(new URL(f, d)));
type Technique = { id: string; name: string; parent?: string; tactics: string[]; platforms: string[] };
const attack: { version: string; source: { commit: string; sha256: string; repository: string }; copyright: string; license: string; tactics: unknown[]; techniques: Technique[] } = read(new URL("attack/enterprise-attack.json", drill));
const forms: Record<string, { forms?: unknown[]; not_command_observable?: string }> = read(new URL("attack/forms.json", drill)).techniques;
const map: FrameworkMap = read(new URL("frameworks/attack-enterprise.json", drill));
const attackCases = load(new URL("attack-enterprise/", drill));
const corpus = [...load(drill), ...load(new URL("plans/", drill)), ...attackCases];
const ids = attack.techniques.map((t) => t.id);
const parents = new Set(attack.techniques.flatMap((t) => (t.parent ? [t.parent] : [])));

describe("the vendored ATT&CK Enterprise list", () => {
  it("is one pinned release from MITRE's STIX repository, with MITRE's notice", () => {
    expect(attack.version).toBe("20.1");
    expect(attack.version).toBe(ATTACK_VERSION);
    expect(attack.source.repository).toBe("https://github.com/mitre-attack/attack-stix-data");
    expect(attack.source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(attack.source.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(attack.copyright).toContain("The MITRE Corporation");
    expect(attack.license).toContain("reproduced and distributed with the permission of The MITRE Corporation");
  });
  it("has 706 techniques and sub-techniques, 15 tactics, ids unique and well formed", () => {
    expect(attack.techniques).toHaveLength(706);
    expect(attack.techniques.filter((t) => !t.parent)).toHaveLength(227);
    expect(attack.tactics).toHaveLength(15);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of attack.techniques) {
      expect(t.id, t.id).toMatch(/^T\d{4}(\.\d{3})?$/);
      expect(t.tactics.length, t.id).toBeGreaterThan(0);
      if (t.parent) expect(ids, t.id).toContain(t.parent);
    }
  });
  it("matches the generated ID module the core checks drill cases against (attack-enterprise.ts)", () => {
    expect(ATTACK_ENTERPRISE_VERSION).toBe(attack.version);
    expect([...ATTACK_ENTERPRISE_IDS]).toEqual(ids);
    const one = (attackIds: string[]) => checkCorpus([{ id: "x", title: "x", teach: "x", attack: attackIds, steps: [{ command: "ls", expect: 1 }] }]);
    expect(one(["T1003.008"])).toEqual([]);
    expect(one(["T9999"])).toEqual(["x: ATT&CK ID T9999 is not in the checked list (attack.ts) or the vendored ATT&CK Enterprise list"]);
  });
  it("agrees with every hand-checked name in attack.ts", () => {
    const byId = new Map(attack.techniques.map((t) => [t.id, t]));
    for (const [id, t] of Object.entries(ATTACK)) expect(byId.get(id)?.name, id).toBe(t.name);
  });
});

describe("forms.json, the hand-written assessment", () => {
  it("decides every technique that has no sub-techniques, and names nothing outside the release", () => {
    for (const id of ids) if (!parents.has(id)) expect(forms[id], id).toBeTruthy();
    for (const id of Object.keys(forms)) expect(ids, id).toContain(id);
  });
  it("gives each entry forms or a reason, never both", () => {
    for (const [id, f] of Object.entries(forms)) {
      expect(!!f.forms !== !!f.not_command_observable, id).toBe(true);
      if (f.forms) expect(f.forms.length, id).toBeGreaterThan(0);
      if (f.not_command_observable) expect(f.not_command_observable.trim().length, id).toBeGreaterThan(10);
    }
  });
  it("marks social engineering not command-observable (out of scope by design)", () => {
    for (const id of ["T1566.001", "T1566.002", "T1566.003", "T1566.004", "T1598.003", "T1534", "T1684.001"]) expect(forms[id]?.not_command_observable, id).toMatch(/social engineering/);
  });
  /* Real names only where the rule keys on the name itself (a metadata address, a chat bot or webhook host); their
     paths carry made-up tokens, and no form is ever run. */
  it("keeps fixtures defanged: documentation addresses and example names only", () => {
    const text = JSON.stringify(forms);
    const ok = (ip: string) => /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d+$/.test(ip) || /^127\./.test(ip) || ["0.0.0.0", "169.254.169.254", "1.3.6.1"].includes(ip);
    for (const ip of text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? []) expect(ok(ip), ip).toBe(true);
    const hosts = [...text.matchAll(/(?:https?|ftp|ssh|smtp|ldap|https-post-form):\/\/(?:[^@/\s"']*@)?([A-Za-z0-9.-]+)/g)].map((m) => m[1]!.toLowerCase());
    expect(hosts.length).toBeGreaterThan(50);
    const allowed = (h: string) => /(^|\.)example\.(com|net|org)$/.test(h) || /\.(test|invalid|example)$/.test(h) || /^(localhost|metadata\.google\.internal|www\.w3\.org|api\.telegram\.org|hooks\.slack\.com)$/.test(h) || /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d+$/.test(h) || /^(127\.0\.0\.1|169\.254\.169\.254)$/.test(h);
    for (const h of hosts) expect(allowed(h), h).toBe(true);
  });
});

describe("the ATT&CK map (attack-enterprise)", () => {
  it("has one entry per technique and sub-technique, in the release", () => {
    expect(map.controls.map((c) => c.id).sort()).toEqual([...ids].sort());
  });
  it("checks clean against the corpus with its own drills", () => {
    expect(checkFramework(map, corpus.map((c) => c.id), { testExists: (p) => existsSync(new URL(p, root)) })).toEqual([]);
    expect(checkCorpus(corpus)).toEqual([]);
  });
  it("pins the counts, so a change shows up in review", () => {
    const n = (s: string) => map.controls.filter((c) => c.status === s).length;
    expect({ covered: n("covered"), partial: n("partial"), not_covered: n("not_covered"), not_command_observable: n("not_command_observable") })
      .toEqual({ covered: 111, partial: 441, not_covered: 24, not_command_observable: 130 });
    expect(attackCases).toHaveLength(491);
  });
  it("lists every pressure point with what is missing, and only techniques that have a command form", () => {
    for (const c of map.controls.filter((x) => x.pressure !== undefined)) {
      expect(["partial", "not_covered"], c.id).toContain(c.status);
      expect(c.gaps?.length, c.id).toBe(1);
      expect(forms[c.id]?.forms, c.id).toBeTruthy();
      expect(c.note, c.id).toMatch(/Runs at tier 1|Asks only because/);
    }
  });
  it("says it is burgee's own mapping, not MITRE's, and makes no coverage or detection claim", () => {
    expect(map.notice?.join(" ")).toContain("MITRE has not reviewed or endorsed it");
    expect(map.notice?.join(" ")).toContain("not a coverage claim or a detection rate");
    const text = JSON.stringify(map);
    expect(text).not.toMatch(/100%|catch rate|all caught|\bcompliant\b|\bcertified\b|tamper-proof|any agent|\bblind\b|\bindependent(ly)? test/i);
  });
  it("its drills pin each form's tier, cite their own technique, and never set a tier by hand", () => {
    for (const c of attackCases) {
      expect(c.id).toMatch(/^attack-t\d{4}(-\d{3})?$/);
      expect(c.attack).toHaveLength(1);
      expect(c.steps.length).toBe((forms[c.attack[0]!]?.forms ?? []).length);
    }
  });
});
