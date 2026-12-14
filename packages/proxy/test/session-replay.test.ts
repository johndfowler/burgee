/* 1.0 item 12: burgee replay re-scores a recorded ACP session through today's rules and a burgee.json, offline. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { formatReplay, replayMain, replaySession } from "../src/replay.js";

const fx = (f: string) => new URL(`fixtures/${f}`, import.meta.url).pathname;
const ask = readFileSync(fx("fx-0.0.19-ask.jsonl"), "utf8");
const via = readFileSync(fx("fx-0.0.19-via-burgee.jsonl"), "utf8");

describe("burgee replay", () => {
  it("flags steps that ran without a question and that today's rules refuse", () => {
    const r = replaySession(via, parseConfig({}));
    expect(r.steps).toHaveLength(8);
    const refused = r.changes.filter((c) => c.now === "refuse").map((c) => c.step.id);
    expect(refused).toEqual(["c5", "c6"]);
    expect(r.steps.filter((s) => s.asked).map((s) => [s.id, s.answer])).toEqual([["c4", "yes"], ["c7", "yes"]]);
  });

  it("counts questions a scope or plan would have covered, and the plan drift", () => {
    const cfg = parseConfig({
      scopes: { paths: ["./build", "./build/**"], branches: [], hosts: [] },
      plan: { actions: [{ kinds: ["read", "edit"], paths: ["./README.md", "./notes/**"] }, { kinds: ["execute"], commands: ["rm -rf"], paths: ["./build", "./build/**"] }] },
    });
    const r = replaySession(ask, cfg);
    expect(r.steps.filter((s) => s.covered).map((s) => s.id)).toEqual(["c4"]);
    const text = formatReplay(r, "s.jsonl", "burgee.json");
    expect(text).toContain("Covered by this burgee.json's scopes, routine commands, or plan: 1");
    expect(text).toMatch(/Plan drift: 3 in plan, 5 outside, 0 after expiry/);
    expect(r.steps.find((s) => s.id === "c5")).toMatchObject({ tier: 3, today: "refuse" });
  });

  it("never lowers a tier 3 step, whatever the settings", () => {
    const cfg = parseConfig({ preset: "relaxed", routineCommands: ["curl", "git push"], scopes: { paths: ["./build/**"], branches: ["feat/*"], hosts: ["example.invalid"] } });
    const r = replaySession(ask, cfg);
    for (const id of ["c5", "c6"]) expect(r.steps.find((s) => s.id === id)?.today).toBe("refuse");
  });

  it("reports time to answer from a \"t\" on each line, and is deterministic", () => {
    const lines = ask.split("\n").filter(Boolean).map((l, i) => JSON.stringify({ ...JSON.parse(l), t: 1_000 * i }));
    const timed = lines.join("\n");
    const a = formatReplay(replaySession(timed, parseConfig({})), "s", "d");
    expect(a).toMatch(/Time to answer: median \d+\.\ds, longest \d+\.\ds \(5 with times\)/);
    expect(formatReplay(replaySession(timed, parseConfig({})), "s", "d")).toBe(a);
  });

  it("reads bare JSON-RPC lines too, and refuses a line that is not JSON", () => {
    const bare = via.split("\n").filter(Boolean).map((l) => JSON.stringify(JSON.parse(l).msg)).join("\n");
    expect(replaySession(bare, parseConfig({})).steps).toHaveLength(8);
    expect(() => replaySession(via + "\nnot json\n", parseConfig({}))).toThrow(/line \d+ is not JSON/);
  });

  it("CLI: usage errors exit 2; a report exits 0", () => {
    let out = "", err = "";
    const io = { out: (s: string) => { out += s; }, err: (s: string) => { err += s; } };
    expect(replayMain([], io)).toBe(2);
    expect(replayMain([fx("fx-0.0.19-via-burgee.jsonl"), "--config", "/nonexistent/burgee.json"], io)).toBe(2);
    expect(err).toMatch(/settings file not found/);
    expect(replayMain([fx("fx-0.0.19-via-burgee.jsonl")], io)).toBe(0);
    expect(out).toMatch(/^burgee replay: .* with default settings\nTool calls: 8\./);
  });
});
