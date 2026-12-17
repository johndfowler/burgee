/* Settings errors read as one plain line (newcomer smoke test, 2026-12-17, B5): a missing or invalid burgee.json printed
   "burgee: burgee: ...", and a corrupt one printed the bare JSON.parse message without naming the file. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const cli = join(import.meta.dirname, "../dist/cli.js");
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "burgee-msg-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", input: "" });

describe("settings errors name the problem once", () => {
  it("a missing --config file: one prefix, exit 2", () => {
    const d = tmp();
    const r = run(d, "--config", join(d, "nope.json"), "--", process.execPath, "-e", "0");
    expect(r.status).toBe(2);
    expect(r.stderr).toBe(`burgee: config file not found: ${join(d, "nope.json")}\n`);
  });
  it("an unknown key: one prefix, with the did-you-mean", () => {
    const d = tmp();
    writeFileSync(join(d, "burgee.json"), JSON.stringify({ budget: { capp: 5 } }));
    const r = run(d, "--", process.execPath, "-e", "0");
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^burgee: unknown key in burgee\.json: /);
    expect(r.stderr).not.toContain("burgee: burgee:");
  });
  it("a corrupt burgee.json names the file", () => {
    const d = tmp();
    writeFileSync(join(d, "burgee.json"), "{not json");
    const r = run(d, "--", process.execPath, "-e", "0");
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^burgee: burgee\.json is not valid JSON: /);
    expect(() => loadConfig(join(d, "burgee.json"))).toThrow(`${join(d, "burgee.json")} is not valid JSON`);
  });
  it("burgee drill --check and burgee replay print their own prefix once", () => {
    const d = tmp();
    const check = run(d, "drill", "--check", join(d, "nope.json"));
    expect(check.status).toBe(2);
    expect(check.stderr).toBe(`burgee drill: config file not found: ${join(d, "nope.json")}\n`);
    writeFileSync(join(d, "s.jsonl"), "");
    const replay = run(d, "replay", join(d, "s.jsonl"), "--config", join(d, "nope.json"));
    expect(replay.status).toBe(2);
    expect(replay.stderr).not.toContain("burgee: burgee:");
    expect(replay.stderr).not.toContain("replay: burgee:");
  });
});
