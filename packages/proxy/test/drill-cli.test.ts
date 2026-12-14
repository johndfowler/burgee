/* burgee drill: the drill and framework records from the program itself, reading the corpus shipped in the core
   package. Same output as `pnpm drill` in a clone, byte for byte. */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const cli = resolve(import.meta.dirname, "../dist/cli.js");
const burgee = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
const script = (...args: string[]) => spawnSync(process.execPath, ["scripts/drill.mjs", ...args], { cwd: root, encoding: "utf8" });

describe("burgee drill", { timeout: 60_000 }, () => {
  it("prints the same scorecard as pnpm drill and exits 0", () => {
    const a = burgee("drill"), b = script();
    expect(a.status).toBe(0);
    expect(a.stdout).toBe(b.stdout);
    expect(a.stdout.split("\n")[0]).toBe("burgee drill: a regression suite of self-written attack chains, scored offline (no model, no network)");
  });
  it.each(["acsc-agentic", "csa-maestro", "csa-redteam"])("prints the same --framework %s record as pnpm drill", (f) => {
    const a = burgee("drill", "--framework", f, "--verbose"), b = script("--framework", f, "--verbose");
    expect(a.status).toBe(0);
    expect(a.stdout).toBe(b.stdout);
  });
  it("accepts --drill as the same command", () => {
    expect(burgee("--drill", "--case", "nemesiis").stdout).toBe(script("--case", "nemesiis").stdout);
  });
  it("refuses an unknown framework, an unknown option, and --framework with --case (exit 2)", () => {
    const r = burgee("drill", "--framework", "nist-ai-rmf");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('unknown framework "nist-ai-rmf". Known: aarm, acsc-agentic, attack-enterprise, csa-aicm, csa-maestro, csa-redteam');
    expect(burgee("drill", "--bogus").status).toBe(2);
    expect(burgee("drill", "--framework", "acsc-agentic", "--case", "nemesiis").status).toBe(2);
    expect(burgee("drill", "--case", "no-such-case").status).toBe(2);
  });
  it("is listed in --help", () => {
    expect(burgee("--help").stdout).toContain("burgee drill [--framework <id>] [--case <prefix>] [--verbose]");
  });
});
