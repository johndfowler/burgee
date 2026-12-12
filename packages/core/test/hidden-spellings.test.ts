/* Spellings that hide which file a command touches (2026-12-12): bracket classes with a wildcard inside, brace
   expansion, parameter defaults, and command substitutions whose output is fixed by their own text. burgee resolves
   the spelling to what the command would touch; it does not read intent. The cases live in a JSON fixture. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scoreToolCall, mapToolCall } from "../src/index.js";

type Fixture = { reach: Array<{ why: string; command: string; signal: string }>; ordinary: string[]; gaps: Array<{ why: string; command: string }> };
const fx = JSON.parse(readFileSync(new URL("./fixtures/hidden-spellings.json", import.meta.url), "utf8")) as Fixture;
const cwd = "/work/demo";
const facts = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const signals = (command: string) => mapToolCall(facts(command), { cwd }).signals as string[];

describe("a hidden spelling of a secret or key file is resolved and refused", () => {
  it.each(fx.reach.map((c) => [c.why, c.command, c.signal] as const))("%s: %s", (_why, command, signal) => {
    expect(scoreToolCall(facts(command), { cwd }).tier).toBe(3);
    expect(signals(command)).toContain(signal);
  });
});

describe("look-alikes do not become secret reads", () => {
  it.each(fx.ordinary)("%s", (command) => {
    const s = signals(command);
    expect(s).not.toContain("secrets");
    expect(s).not.toContain("identity");
  });
});

describe("known gaps stay written down (docs/threat-model.md)", () => {
  it.each(fx.gaps.map((g) => [g.why, g.command] as const))("%s: %s is not resolved to a secret read", (_why, command) => {
    expect(signals(command)).not.toContain("secrets");
  });
});

describe("brace expansion is bounded", () => {
  it("a brace bomb is checked as a widened glob, quickly", () => {
    const bomb = "cat " + "{a,b}".repeat(40) + ".env";
    const t = performance.now();
    expect(() => scoreToolCall(facts(bomb), { cwd })).not.toThrow();
    expect(performance.now() - t).toBeLessThan(400);
  });
  it("a huge sequence does not build every word", () => {
    const t = performance.now();
    expect(scoreToolCall(facts("echo {1..999999999}"), { cwd }).tier).toBe(1);
    expect(performance.now() - t).toBeLessThan(400);
  });
  it("a widened brace word that could reach a secret still counts", () => {
    expect(signals("cat .e" + "{n,m,o,p,q,r,s,t,u}".repeat(3) + "{v,}")).toContain("secrets");
  });
  it("a very long brace word is not expanded and does not throw", () => {
    expect(() => scoreToolCall(facts("cat {" + "a,".repeat(20000) + "b}"), { cwd })).not.toThrow();
  });
});
