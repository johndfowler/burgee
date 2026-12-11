import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// pnpm's supply-chain settings in pnpm-workspace.yaml, pinned so that loosening one is a visible, reviewed change:
// the release-age delay, the trust policy and its exact-version exceptions, and the packages allowed to run install
// scripts. Read as text (no YAML dependency).

const root = resolve(import.meta.dirname, "../../..");
const ws = readFileSync(resolve(root, "pnpm-workspace.yaml"), "utf8");

/** Top-level scalar value of a key, or undefined. */
function scalar(key: string): string | undefined {
  return new RegExp(`^${key}:\\s*(\\S+)\\s*$`, "m").exec(ws)?.[1];
}

/** The indented lines under a top-level key, up to the next top-level line. */
function block(key: string): string[] {
  const lines = ws.split("\n");
  const at = lines.findIndex((l) => new RegExp(`^${key}:\\s*$`).test(l));
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (/^\S/.test(l)) break;
    if (l.trim() && !l.trim().startsWith("#")) out.push(l.trim());
  }
  return out;
}

const unquote = (s: string) => s.replace(/^['"]|['"]$/g, "");

/** The packages allowed to run install scripts, reviewed 2026-12-11. A change here must be made on purpose. */
const REVIEWED_ALLOW_BUILDS = ["@swc/core", "cbor-extract", "esbuild"];

describe("pnpm supply-chain settings", () => {
  it("delays new versions by at least a day, set explicitly so it is strict", () => {
    expect(Number(scalar("minimumReleaseAge"))).toBeGreaterThanOrEqual(1440);
    expect(scalar("minimumReleaseAgeStrict")).not.toBe("false");
    expect(block("minimumReleaseAgeExclude")).toEqual([]);
  });

  it("refuses trust downgrades, with exceptions only for exact versions", () => {
    expect(scalar("trustPolicy")).toBe("no-downgrade");
    expect(scalar("trustPolicyIgnoreAfter")).toBeUndefined();
    expect(scalar("trustLockfile")).not.toBe("true");
    const excluded = block("trustPolicyExclude").map((l) => unquote(l.replace(/^-\s*/, "")));
    for (const e of excluded) {
      expect(e, `trustPolicyExclude entry "${e}" must be one exact name@version`).toMatch(/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+@\d+\.\d+\.\d+$/);
    }
  });

  it("names every exact-version trust exception that is still in the lockfile", () => {
    const lock = readFileSync(resolve(root, "pnpm-lock.yaml"), "utf8");
    for (const l of block("trustPolicyExclude")) {
      const e = unquote(l.replace(/^-\s*/, ""));
      expect(lock.includes(`\n  ${e}:`) || lock.includes(`\n  '${e}':`), `${e} is no longer in pnpm-lock.yaml; remove it`).toBe(true);
    }
  });

  it("lets only the reviewed packages run install scripts", () => {
    const allowed = block("allowBuilds").map((l) => {
      const m = /^'?([^':]+)'?:\s*(\S+)$/.exec(l);
      expect(m, l).not.toBeNull();
      expect(m![2], `${m![1]} in allowBuilds`).toBe("true");
      return m![1]!;
    });
    expect(allowed.sort()).toEqual(REVIEWED_ALLOW_BUILDS);
    expect(scalar("dangerouslyAllowAllBuilds")).not.toBe("true");
  });

  it("does not let transitive dependencies come from git or tarball URLs", () => {
    expect(scalar("blockExoticSubdeps")).not.toBe("false");
  });
});
