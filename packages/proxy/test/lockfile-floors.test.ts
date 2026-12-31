import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Version floors for packages with known advisories. Dependabot security updates cannot cross an exact pin
// in a parent package, so a failed update stays quiet. This test turns a flagged version in pnpm-lock.yaml
// into a red check instead. The overrides that satisfy these floors live in pnpm-workspace.yaml, with their
// reasons in DEPENDENCIES.md.

const root = resolve(import.meta.dirname, "../../..");

type Version = [number, number, number];
type Floor = { name: string; vulnerable: { from: Version; below: Version }; advisories: string[] };

const FLOORS: Floor[] = [
  { name: "tar", vulnerable: { from: [0, 0, 0], below: [8, 2, 1] }, advisories: ["GHSA-4fq2-59rh-c7cw", "GHSA-q375-c72j-q2hj", "GHSA-7c32-79xj-j3jp", "and others"] },
  { name: "path-to-regexp", vulnerable: { from: [4, 0, 0], below: [6, 3, 0] }, advisories: ["GHSA-9wv6-86v2-598j"] },
  { name: "zod", vulnerable: { from: [0, 0, 0], below: [4, 6, 6] }, advisories: ["GHSA-mrhx-c7xc-m3w5"] },
  { name: "minimatch", vulnerable: { from: [7, 0, 0], below: [11, 0, 25] }, advisories: ["GHSA-p9q2-3w37-w9wr", "GHSA-c859-jr93-m5j4", "GHSA-g3hv-75wg-m249"] },
  { name: "ws", vulnerable: { from: [8, 0, 0], below: [8, 23, 2] }, advisories: ["GHSA-rx28-c24h-x234", "GHSA-w7p6-25gg-jppr"] },
];

function parse(v: string): Version | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

function cmp(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

/** Every name@version that pnpm-lock.yaml resolves, read from the keys of its "packages:" section. */
function lockedVersions(lock: string): Map<string, Set<string>> {
  // The file can hold two YAML documents (pnpm's own install first); the workspace's document comes last.
  const doc = lock.slice(lock.lastIndexOf("\n---\n") + 1);
  const section = doc.split(/\npackages:\n/)[1]?.split(/\nsnapshots:\n/)[0] ?? "";
  const out = new Map<string, Set<string>>();
  for (const m of section.matchAll(/^ {2}'?((?:@[^/@\s]+\/)?[^@\s']+)@([^'(:\s]+)/gm)) {
    const set = out.get(m[1]!) ?? new Set<string>();
    set.add(m[2]!);
    out.set(m[1]!, set);
  }
  return out;
}

describe("pnpm-lock.yaml version floors for known advisories", () => {
  const lock = readFileSync(resolve(root, "pnpm-lock.yaml"), "utf8");
  const versions = lockedVersions(lock);

  it("reads the lockfile's resolved packages", () => {
    expect(versions.size).toBeGreaterThan(100);
    expect(versions.get("vitest")?.size ?? 0).toBeGreaterThan(0);
  });

  for (const floor of FLOORS) {
    it(`resolves no ${floor.name} version in the vulnerable range (${floor.advisories.join(", ")})`, () => {
      const found = [...(versions.get(floor.name) ?? [])];
      expect(found.length, `${floor.name} is no longer in the lockfile; drop its floor and override`).toBeGreaterThan(0);
      for (const v of found) {
        const parsed = parse(v);
        expect(parsed, `${floor.name}@${v} is not a plain version`).toBeDefined();
        const inRange = cmp(parsed!, floor.vulnerable.from) >= 0 && cmp(parsed!, floor.vulnerable.below) < 0;
        expect(inRange, `${floor.name}@${v} is below the floor ${floor.vulnerable.below.join(".")}`).toBe(false);
      }
    });
  }

  it("flags a vulnerable version (self-test of the range check)", () => {
    const sample = lockedVersions("lockfileVersion: '9.0'\n\npackages:\n\n  tar@7.5.24:\n    resolution: {}\n\n  '@scope/x@1.0.0':\n    resolution: {}\n\nsnapshots:\n");
    expect([...(sample.get("tar") ?? [])]).toEqual(["7.5.24"]);
    expect([...(sample.get("@scope/x") ?? [])]).toEqual(["1.0.0"]);
    const tar = FLOORS.find((f) => f.name === "tar")!;
    expect(cmp(parse("7.5.24")!, tar.vulnerable.below)).toBeLessThan(0);
    expect(cmp(parse("8.1.7")!, tar.vulnerable.below)).toBeLessThan(0);
    expect(cmp(parse("8.2.3")!, tar.vulnerable.below)).toBeGreaterThanOrEqual(0);
  });
});
