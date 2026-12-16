import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// scripts/kev-check.mjs fails CI when pnpm-lock.yaml resolves a version affected by an entry in CISA's Known Exploited
// Vulnerabilities (KEV) catalog. CI runs it against the network; these tests run it against fixtures only. The CLI
// tests start Node with fetch replaced by a function that throws, so a test that reached for the network would fail.

const root = resolve(import.meta.dirname, "../../..");
const fixtures = resolve(import.meta.dirname, "fixtures/kev");
const fixtureFile = resolve(fixtures, "kev-fixture.json");

type Pkg = { name: string; version: string };
type Finding = { name: string; version: string; cve: string; via: string[]; advisories: string[]; range: string | null };
type Related = { name: string; version: string; ghsa: string; cves: string[]; range: string | null; affected: boolean };
type Report = {
  packages: number;
  skipped: string[];
  kev: { version: string; released: string; entries: number; githubAdvisories: number };
  osvAdvisories: number;
  related: Related[];
  unread: { ghsa: string; repo: string | null; cves: string[] }[];
  findings: Finding[];
};
type KevIndex = { version: string; cves: Map<string, unknown>; advisories: Map<string, { ghsa: string; repo: string | null; cves: string[] }> };
type Fixture = {
  kev: { vulnerabilities: unknown[]; count: number };
  osv: Record<string, string[]>;
  vulns: Record<string, { id: string; aliases?: string[]; withdrawn?: string }>;
  advisories: Record<string, unknown>;
};

const kev = (await import(pathToFileURL(resolve(root, "scripts/lib/kev.mjs")).href)) as {
  lockedPackages: (lock: string) => { packages: Pkg[]; skipped: string[] };
  parseVersion: (v: string) => unknown;
  compareVersions: (a: string, b: string) => number;
  inGithubRange: (version: string, range: string) => boolean;
  readKev: (kev: unknown, opts?: { minEntries?: number }) => KevIndex;
  runKevCheck: (args: {
    lockText: string;
    kev: unknown;
    minKevEntries: number;
    osvQuery: (packages: Pkg[]) => Promise<string[][]>;
    osvRecord: (id: string) => Promise<unknown>;
    githubAdvisory: (a: { ghsa: string; repo: string | null }) => Promise<unknown>;
  }) => Promise<Report>;
  formatReport: (r: Report) => string;
};

const fixture = JSON.parse(readFileSync(fixtureFile, "utf8")) as Fixture;
const lockAffected = readFileSync(resolve(fixtures, "lock-affected.yaml"), "utf8");
const lockClean = readFileSync(resolve(fixtures, "lock-clean.yaml"), "utf8");

function sources(f: Fixture) {
  return {
    osvQuery: async (packages: Pkg[]) => packages.map((p) => f.osv[`${p.name}@${p.version}`] ?? []),
    osvRecord: async (id: string) => {
      const rec = f.vulns[id];
      if (!rec) throw new Error(`no record ${id}`);
      return rec;
    },
    githubAdvisory: async ({ ghsa }: { ghsa: string }) => f.advisories[ghsa] ?? null,
  };
}

function check(lockText: string, f: Fixture = fixture) {
  return kev.runKevCheck({ lockText, kev: f.kev, minKevEntries: 1, ...sources(f) });
}

const noNetwork = `data:text/javascript,${encodeURIComponent('globalThis.fetch = () => { throw new Error("network used in a test"); };')}`;
function cli(args: string[]) {
  return spawnSync(process.execPath, ["--import", noNetwork, resolve(root, "scripts/kev-check.mjs"), ...args], { encoding: "utf8" });
}

describe("KEV lockfile check: reading pnpm-lock.yaml", () => {
  it("reads this repository's lockfile, including the vite version it resolves", () => {
    const { packages } = kev.lockedPackages(readFileSync(resolve(root, "pnpm-lock.yaml"), "utf8"));
    expect(packages.length).toBeGreaterThan(100);
    expect(packages.some((p) => p.name === "vite")).toBe(true);
    expect(packages.every((p) => kev.parseVersion(p.version) !== undefined)).toBe(true);
  });

  it("reads only the workspace document, keeps scoped names, de-duplicates, and skips versions that are not plain", () => {
    const { packages, skipped } = kev.lockedPackages(lockAffected);
    expect(packages.map((p) => `${p.name}@${p.version}`)).toEqual([
      "@fixture/scoped@1.0.0",
      "fixture-alias@1.0.0",
      "fixture-ghsa@2.0.0",
      "fixture-withdrawn@1.0.0",
      "tar@8.1.7",
      "vite@8.1.0",
    ]);
    expect(packages.some((p) => p.name === "pnpm")).toBe(false); // pnpm's own install document comes first
    expect(skipped).toEqual(["fixture-git@https://codeload.github.com/example/fixture-git/tar.gz/0123456789abcdef"]);
  });

  it("refuses a file that is not a version 9 lockfile, or has no packages section", () => {
    expect(() => kev.lockedPackages("lockfileVersion: '6.0'\n\npackages:\n\n  a@1.0.0:\n    resolution: {}\n")).toThrow(/lockfileVersion 9/);
    expect(() => kev.lockedPackages("lockfileVersion: '9.0'\n\nimporters: {}\n")).toThrow(/no packages/);
  });
});

describe("KEV lockfile check: versions and GitHub advisory ranges", () => {
  it("orders versions by Semantic Versioning 2.0.0, prereleases below their release", () => {
    expect(kev.compareVersions("8.4.2", "8.4.10")).toBeLessThan(0);
    expect(kev.compareVersions("8.4.2-beta.1", "8.4.2")).toBeLessThan(0);
    expect(kev.compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBeLessThan(0);
    expect(kev.compareVersions("1.0.0-alpha.beta", "1.0.0-beta")).toBeLessThan(0);
    expect(kev.compareVersions("1.0.0-2", "1.0.0-11")).toBeLessThan(0);
    expect(kev.compareVersions("1.0.0+build.5", "1.0.0")).toBe(0);
    expect(() => kev.compareVersions("latest", "1.0.0")).toThrow(/not a semantic version/);
  });

  it("checks every comparator in a range, with or without spaces", () => {
    expect(kev.inGithubRange("8.1.0", ">=8.0.0,<=8.1.6")).toBe(true);
    expect(kev.inGithubRange("8.1.7", ">=8.0.0,<=8.1.6")).toBe(false);
    expect(kev.inGithubRange("5.0.0", ">= 4.0.0, <= 6.4.5")).toBe(true);
    expect(kev.inGithubRange("7.9.9", "< 8.0.0")).toBe(true);
    expect(kev.inGithubRange("8.0.0", "< 8.0.0")).toBe(false);
    expect(kev.inGithubRange("1.2.3", "= 1.2.3")).toBe(true);
    expect(kev.inGithubRange("1.2.4", "1.2.3")).toBe(false);
    expect(kev.inGithubRange("2.0.1", "> 2.0.0")).toBe(true);
  });

  it("reads the loose spellings a project's own advisory sometimes uses", () => {
    // Next.js GHSA-f82v-jwr5-mffw (CVE-2025-29927), repository copy, as read on 2026-12-16.
    expect(kev.inGithubRange("12.0.0", "=> 11.1.4 < 12.3.5")).toBe(true);
    expect(kev.inGithubRange("12.3.5", "=> 11.1.4 < 12.3.5")).toBe(false);
    expect(kev.inGithubRange("11.1.3", "=> 11.1.4 < 12.3.5")).toBe(false);
    expect(kev.inGithubRange("14.2.24", "=>14.0 <14.2.25")).toBe(true);
    expect(kev.inGithubRange("13.9.9", "=>14.0 <14.2.25")).toBe(false);
    expect(kev.inGithubRange("16.5.1", "=>15.0 <15.2.3")).toBe(false);
    expect(kev.inGithubRange("2.0.0", "=< 2")).toBe(true);
    expect(kev.inGithubRange("2.0.1", "=< 2")).toBe(false);
  });

  it("throws on a range it cannot read instead of guessing", () => {
    expect(() => kev.inGithubRange("1.0.0", "")).toThrow(/empty range/);
    expect(() => kev.inGithubRange("1.0.0", "~> 1.0")).toThrow(/unreadable range/);
    expect(() => kev.inGithubRange("1.0.0", "^1.0.0")).toThrow(/unreadable range/);
    expect(() => kev.inGithubRange("1.0.0", ">= 1.0.0,")).toThrow(/unreadable range/);
    expect(() => kev.inGithubRange("1.0.0", ">= 1.0.0 || < 0.5.0")).toThrow(/unreadable range/);
    expect(() => kev.inGithubRange("1.0.0", ">= 1.x")).toThrow(/unreadable range/);
  });
});

describe("KEV lockfile check: reading the KEV catalog", () => {
  it("collects CVE IDs and the GitHub advisories the notes cite, project and global links both", () => {
    const index = kev.readKev(fixture.kev, { minEntries: 1 });
    expect([...index.cves.keys()].sort()).toEqual(["CVE-2026-140097", "CVE-2099-0001", "CVE-2099-0002"]);
    expect(index.advisories.get("GHSA-p4f5-76q4-ffq7")).toEqual({ ghsa: "GHSA-p4f5-76q4-ffq7", repo: "vitejs/vite", cves: ["CVE-2026-140097"] });
    expect(index.advisories.get("GHSA-2222-3333-4444")).toEqual({ ghsa: "GHSA-2222-3333-4444", repo: null, cves: ["CVE-2099-0002"] });
  });

  it("refuses a catalog that looks wrong or too small, so an empty reply cannot pass", () => {
    expect(() => kev.readKev({}, { minEntries: 1 })).toThrow(/no vulnerabilities array/);
    expect(() => kev.readKev({ count: 2, vulnerabilities: [{ cveID: "CVE-2099-0001" }] }, { minEntries: 1 })).toThrow(/count 2 but 1/);
    expect(() => kev.readKev({ vulnerabilities: [{ cveID: "CVE-2099-0001" }] })).toThrow(/expected at least 1000/);
    expect(() => kev.readKev({ vulnerabilities: [{ cveID: "not-a-cve" }] }, { minEntries: 1 })).toThrow(/bad cveID/);
  });
});

describe("KEV lockfile check: matching", () => {
  it("flags a version through an OSV alias, through a GHSA a KEV entry cites, and through a GitHub advisory range", async () => {
    const r = await check(lockAffected);
    expect(r.findings.map((f) => [`${f.name}@${f.version}`, f.cve, f.via.join("+"), f.advisories.join("+")])).toEqual([
      ["fixture-alias@1.0.0", "CVE-2099-0001", "OSV", "GHSA-xxxx-xxxx-xxx2"],
      ["fixture-ghsa@2.0.0", "CVE-2099-0002", "OSV", "GHSA-2222-3333-4444"],
      ["vite@8.1.0", "CVE-2026-140097", "GitHub advisory", "GHSA-p4f5-76q4-ffq7"],
    ]);
    expect(r.findings.find((f) => f.name === "vite")?.range).toBe(">=8.0.0,<=8.1.6");
  });

  it("ignores an OSV advisory that is not in KEV, and one that was withdrawn", async () => {
    const r = await check(lockAffected);
    expect(r.osvAdvisories).toBe(4);
    expect(r.findings.some((f) => f.name === "tar" || f.name === "fixture-withdrawn")).toBe(false);
  });

  it("passes vite 8.4.2, outside every range in the Vite advisory (CVE-2026-140097), and says so", async () => {
    const r = await check(lockClean);
    expect(r.findings).toEqual([]);
    const vite = r.related.filter((x) => x.name === "vite");
    expect(vite.length).toBe(5);
    expect(vite.every((x) => x.version === "8.4.2" && !x.affected)).toBe(true);
    expect(kev.formatReport(r)).toContain("vite@8.4.2, GHSA-p4f5-76q4-ffq7 (CVE-2026-140097)");
  });

  it("lists a cited advisory it could not read, and still matches through OSV", async () => {
    const r = await check(lockAffected);
    expect(r.unread.map((a) => a.ghsa)).toEqual(["GHSA-2222-3333-4444"]);
    expect(kev.formatReport(r)).toContain("Warning: could not read GHSA-2222-3333-4444");
  });

  it("counts every version as affected when an advisory gives no range", async () => {
    const f = structuredClone(fixture);
    f.advisories["GHSA-p4f5-76q4-ffq7"] = { vulnerabilities: [{ package: { ecosystem: "npm", name: "vite" }, vulnerable_version_range: null }] };
    const r = await check(lockClean, f);
    expect(r.findings.map((x) => `${x.name}@${x.version} ${x.cve}`)).toEqual(["vite@8.4.2 CVE-2026-140097"]);
  });

  it("fails rather than passes when OSV returns the wrong number of results or a record is missing", async () => {
    await expect(kev.runKevCheck({ lockText: lockClean, kev: fixture.kev, minKevEntries: 1, ...sources(fixture), osvQuery: async () => [] })).rejects.toThrow(/results for 5 packages/);
    const f = structuredClone(fixture);
    delete f.vulns["GHSA-xxxx-xxxx-xxx2"];
    await expect(check(lockAffected, f)).rejects.toThrow(/no record GHSA-xxxx-xxxx-xxx2/);
  });
});

describe("KEV lockfile check: the command (fixtures only, no network)", () => {
  it("exits 1 and names each match", () => {
    const run = cli(["--fixture", fixtureFile, "--lockfile", resolve(fixtures, "lock-affected.yaml")]);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("KEV MATCH: vite@8.1.0 is affected by CVE-2026-140097 (GHSA-p4f5-76q4-ffq7; via GitHub advisory; range >=8.0.0,<=8.1.6)");
    expect(run.stdout).toContain("Result: 3 locked versions match a KEV entry.");
  });

  it("exits 0 when nothing matches", () => {
    const run = cli(["--fixture", fixtureFile, "--lockfile", resolve(fixtures, "lock-clean.yaml")]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("Result: no locked version matches a KEV entry");
  });

  it("exits 2 when the check cannot run, including when it would need the network", () => {
    expect(cli(["--fixture", resolve(fixtures, "missing.json")]).status).toBe(2);
    const net = cli(["--lockfile", resolve(fixtures, "lock-clean.yaml")]);
    expect(net.status).toBe(2);
    expect(net.stderr).toContain("network used in a test");
  }, 30_000); // the network attempt is retried three times, 2 and 4 seconds apart, before it gives up
});

describe("KEV lockfile check: where it runs", () => {
  const ci = readFileSync(resolve(root, ".github/workflows/ci.yml"), "utf8");
  const start = ci.indexOf("\n  kev:\n");
  const rest = ci.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  const body = next === -1 ? rest : rest.slice(0, next + 1);

  it("runs as its own CI job with a read-only token and no install", () => {
    expect(start).toBeGreaterThan(-1);
    expect(body).toMatch(/permissions:\n {6}contents: read\n/);
    expect(body).toContain("run: node scripts/kev-check.mjs");
    expect(body).not.toContain("pnpm install");
    expect(body).not.toMatch(/secrets\./);
  });

  it("keeps the check out of the published packages and the scoring core", () => {
    const core = JSON.parse(readFileSync(resolve(root, "packages/core/package.json"), "utf8")) as { dependencies?: object };
    expect(core.dependencies ?? {}).toEqual({});
    for (const pkg of ["core", "proxy"]) {
      const files = (JSON.parse(readFileSync(resolve(root, `packages/${pkg}/package.json`), "utf8")) as { files?: string[] }).files ?? [];
      expect(files.some((f) => f.includes("kev"))).toBe(false);
    }
  });
});
