/* One command reader: the gate's scopes and plan read an execute call's command line with the core's commandOf, the
   same reader the scorer uses, so a dial never judges a different command than the one that was scored. Before this,
   scopes and the plan read only command, cmd, and script, and failed closed on the shapes below. */
import { describe, expect, it } from "vitest";
import { commandOf, scoreToolCall, type ToolCallFacts } from "../src/core/index.js";
import { applyScopes, targetsOf } from "../src/scopes.js";
import { planCallOf } from "../src/plan.js";

const cwd = "/work/demo";
const scopes = { paths: ["tmp/**"], branches: [], hosts: [] };
const dial = (facts: ToolCallFacts) => { const s = scoreToolCall(facts, { cwd }); return { scored: s.tier, ...applyScopes(s.tier, facts, s.signals, { preset: "standard", scopes, cwd }) }; };

describe("scopes and plan read the command the scorer read", () => {
  it("request.command: the scorer, scopes, and plan all see it", () => {
    const facts: ToolCallFacts = { kind: "execute", rawInput: { request: { command: "rm -rf tmp/build" } } };
    expect(commandOf(facts.rawInput)).toBe("rm -rf tmp/build");
    expect(targetsOf(facts)).toEqual({ paths: ["tmp/build"], branches: [], hosts: [] });
    expect(planCallOf(facts)).toMatchObject({ kind: "execute", command: "rm -rf tmp/build" });
    expect(dial(facts)).toMatchObject({ scored: 2, tier: 1, scoped: true });
  });

  it("an argv array: joined with shell quoting, the same line for the scorer, scopes, and plan", () => {
    const facts: ToolCallFacts = { kind: "execute", rawInput: { command: ["rm", "-rf", "tmp/build dir"] } };
    expect(commandOf(facts.rawInput)).toBe("rm -rf 'tmp/build dir'");
    expect(targetsOf(facts)).toEqual({ paths: ["tmp/build dir"], branches: [], hosts: [] });
    expect(planCallOf(facts)).toMatchObject({ command: "rm -rf 'tmp/build dir'" });
    const outside: ToolCallFacts = { kind: "execute", rawInput: { command: ["rm", "-rf", "src"] } };
    expect(dial(outside)).toMatchObject({ scored: 2, tier: 2, scoped: false });
  });

  it("an empty command field is what the scorer read, so scopes do not fall through to cmd (fail closed)", () => {
    const facts: ToolCallFacts = { kind: "execute", rawInput: { command: "", cmd: "rm -rf tmp/build" } };
    expect(commandOf(facts.rawInput)).toBe("");
    expect(targetsOf(facts)).toBeUndefined();
  });
});
