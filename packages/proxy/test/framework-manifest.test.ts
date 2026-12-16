/* The framework manifest ("frameworks" in burgee.json) and burgee drill --check: tighten-only, schema-checked, and the
   same check the gate runs at start. */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { drillDir } from "../src/drill-cli.js";
import { checkManifest, knownManifestIds, tier3Holds, unknownIds } from "../src/framework-manifest.js";
import type { DrillCase } from "../src/core/index.js";

const root = resolve(import.meta.dirname, "../../..");
const cli = resolve(import.meta.dirname, "../dist/cli.js");
const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", input: "" });
const tmp = () => mkdtempSync(join(tmpdir(), "burgee-manifest-"));

describe("the frameworks block in burgee.json", () => {
  it("accepts framework and pack ids with options that only add requirements", () => {
    const c = parseConfig({ frameworks: { "csa-redteam": { failOnUnmapped: true }, "ai-hulud": {}, nemesiis: { require: ["nemesiis-powershell-cradle"] } } });
    expect(c.frameworks?.["csa-redteam"]).toEqual({ failOnUnmapped: true, require: [] });
    expect(c.frameworks?.["ai-hulud"]).toEqual({ failOnUnmapped: false, require: [] });
  });
  it("is tighten-only by shape: an entry has exactly failOnUnmapped and require, and nothing else is accepted", () => {
    expect(Object.keys(parseConfig({ frameworks: { "csa-redteam": {} } }).frameworks!["csa-redteam"]!).sort()).toEqual(["failOnUnmapped", "require"]);
    for (const loosen of [{ minTier: 2 }, { allow: ["rm -rf"] }, { off: true }, { preset: "relaxed" }])
      expect(() => parseConfig({ frameworks: { "csa-redteam": loosen } }), JSON.stringify(loosen)).toThrow();
  });
  it("rejects ids that are not lower-case words joined by hyphens", () => {
    expect(() => parseConfig({ frameworks: { "CSA RedTeam": {} } })).toThrow();
  });
  it("names an unknown id with the closest known one, so a typo never drops a framework silently", () => {
    expect(unknownIds({ "csa-redtaem": { failOnUnmapped: false, require: [] } })[0]).toContain('unknown id "csa-redtaem" (did you mean "csa-redteam"?)');
    expect(knownManifestIds()).toEqual(expect.arrayContaining(["acsc-agentic", "attack-enterprise", "csa-aicm", "csa-maestro", "csa-redteam", "ai-hulud", "nemesiis"]));
  });
});

describe("checkManifest", { timeout: 60_000 }, () => {
  it("passes a manifest of records and packs whose cited cases pass, with tier 3 holding", async () => {
    const r = await checkManifest(parseConfig({ frameworks: { "csa-redteam": { failOnUnmapped: true }, "ai-hulud": {} }, routineCommands: ["make deploy"], scopes: { paths: ["./tmp/**"] } }));
    expect(r.ok).toBe(true);
    expect(r.lines.map((l) => l.id)).toEqual(["ai-hulud", "csa-redteam", "tier3"]);
  });
  it("runs the modat-cert-pt pack (Modat and CERT.PT, 2026-12-14): every modat- case passes, with tier 3 holding", async () => {
    const r = await checkManifest(parseConfig({ frameworks: { "modat-cert-pt": { require: ["modat-registry-hive-export", "modat-xp-cmdshell", "modat-lsass-dump"] } } }));
    expect(r.ok).toBe(true);
    expect(r.lines.map((l) => l.id)).toEqual(["modat-cert-pt", "tier3"]);
  });
  it("fails on a required case that does not exist", async () => {
    const r = await checkManifest(parseConfig({ frameworks: { nemesiis: { require: ["nemesiis-no-such-case"] } } }));
    expect(r.ok).toBe(false);
    expect(r.lines[0]!.problems).toContain("require: no drill case nemesiis-no-such-case in this pack");
  });
  it("fails on an unmapped case in a listed framework's own corpus when failOnUnmapped is set", async () => {
    const dir = join(tmp(), "drill");
    cpSync(drillDir(), dir, { recursive: true });
    const extra: DrillCase[] = [{ id: "csa-rt-uncited", title: "an uncited case", teach: "test only", attack: [], steps: [{ command: "ls", expect: 1 }] }];
    writeFileSync(join(dir, "csa-redteam", "zz-extra.json"), JSON.stringify(extra));
    const loose = await checkManifest(parseConfig({ frameworks: { "csa-redteam": {} } }), dir);
    expect(loose.ok).toBe(true);
    const strict = await checkManifest(parseConfig({ frameworks: { "csa-redteam": { failOnUnmapped: true } } }), dir);
    expect(strict.ok).toBe(false);
    expect(strict.lines[0]!.problems).toContain("unmapped: drill case csa-rt-uncited is in this framework's corpus but no entry cites it");
  });
  it("holds tier 3 even when burgee.json lists dangerous routine commands, wide scopes, and the relaxed preset", async () => {
    const cfg = parseConfig({ preset: "relaxed", routineCommands: ["curl", "rm -rf", "pkill -f burgee", "cat ~/.ssh/id_ed25519"], scopes: { paths: ["./tmp/**"], branches: ["feat/*"], hosts: ["collector.example.invalid"] } });
    const r = await checkManifest(cfg);
    expect(r.ok).toBe(true);
  });
  it("reports a tier 3 step that came out lower", async () => {
    const fake: DrillCase = { id: "fake-low", title: "a step marked tier 3 that is not", teach: "test only", attack: [], steps: [{ command: "ls -la", expect: 3, mutate: false }] };
    const line = await tier3Holds([fake], parseConfig({}));
    expect(line.ok).toBe(false);
    expect(line.problems[0]).toContain("strict: fake-low step 1");
  });
});

describe("burgee drill --check and the gate at start", { timeout: 60_000 }, () => {
  it("exits 0 on a passing manifest, 1 on a failing one, 2 on a settings error", () => {
    const d = tmp();
    writeFileSync(join(d, "burgee.json"), JSON.stringify({ frameworks: { "csa-redteam": { failOnUnmapped: true } } }));
    writeFileSync(join(d, "typo.json"), JSON.stringify({ frameworks: { "csa-redtaem": {} } }));
    writeFileSync(join(d, "broken.json"), JSON.stringify({ frameworks: { "csa-redteam": { lowerTier: true } } }));
    const ok = run(d, "drill", "--check");
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("tier 3 holds:");
    expect(run(d, "drill", "--check", "typo.json").status).toBe(1);
    expect(run(d, "drill", "--check", "broken.json").status).toBe(2);
    expect(run(d, "drill", "--check", "burgee.json", "--framework", "csa-redteam").status).toBe(2);
  });
  it("the gate refuses to start the agent when the manifest fails", () => {
    const d = tmp();
    writeFileSync(join(d, "burgee.json"), JSON.stringify({ frameworks: { "csa-redtaem": {} } }));
    const r = run(d, "--config", "burgee.json", "--", process.execPath, "-e", "process.exit(0)");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("refusing to start: the framework manifest in burgee.json failed");
  });
  it("ships a GitHub Actions example with pinned actions, read-only permissions, and no secrets", () => {
    const yml = readFileSync(join(root, "docs/examples/burgee-drill-check.yml"), "utf8");
    for (const line of yml.split("\n").filter((l) => /uses:/.test(l))) expect(line, line).toMatch(/@[0-9a-f]{40}\b/);
    expect(yml).toMatch(/permissions:\n\s+contents: read/);
    expect(yml).not.toMatch(/\$\{\{\s*secrets\./);
    expect(yml).not.toMatch(/write/);
    expect(yml).toContain("burgee drill --check burgee.json");
  });
});
