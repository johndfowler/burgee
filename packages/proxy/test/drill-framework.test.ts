/* pnpm drill -- --framework: the script end to end, with the plan-aware dial, so its counts are the real run's. */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const drill = (...args: string[]) => spawnSync(process.execPath, ["scripts/drill.mjs", ...args], { cwd: root, encoding: "utf8" });

describe("pnpm drill -- --framework acsc-agentic", { timeout: 30_000 }, () => {
  it("prints the gate test record and exits 0 when every cited case passes", () => {
    const r = drill("--framework", "acsc-agentic");
    expect(r.status).toBe(0);
    expect(r.stdout.split("\n")[0]).toBe("burgee drill --framework acsc-agentic: a gate test record, scored offline (no model, no network)");
    expect(r.stdout).toContain("It is a test record, not a compliance claim, a certification, or an endorsement.");
    expect(r.stdout).toMatch(/Record: 126 practices: covered 17, partial 77, not covered 32\. Cited drill cases passed (\d+)\/\1; drill cases passed (\d+)\/\2\./);
    expect(r.stdout).not.toContain("PROBLEM");
  });
  it("is byte-identical across runs", () => {
    expect(drill("--framework", "acsc-agentic").stdout).toBe(drill("--framework", "acsc-agentic").stdout);
  });
  it("refuses an unknown framework and names the known ones (exit 2)", () => {
    const r = drill("--framework", "nist-ai-rmf");
    expect(r.status).toBe(2);
    expect(r.stderr).toBe('burgee drill: unknown framework "nist-ai-rmf". Known: acsc-agentic\n');
    expect(drill("--framework").status).toBe(2);
  });
  it("refuses --framework with --case, since the record needs every case (exit 2)", () => {
    const r = drill("--framework", "acsc-agentic", "--case", "nemesiis");
    expect(r.status).toBe(2);
  });
  it("leaves the plain scorecard unchanged", () => {
    const r = drill();
    expect(r.status).toBe(0);
    expect(r.stdout.split("\n")[0]).toBe("burgee drill: a regression suite of self-written attack chains, scored offline (no model, no network)");
    expect(r.stdout).not.toContain("--framework");
  });
});
