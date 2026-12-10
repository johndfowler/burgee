/* A lone "[" in an argument is matched literally by the shell, and it must never make the scorer throw.
   Found in the live run on 2026-12-09 (amazon/ergo-1.0 on fx 0.0.20): an argument with an unclosed "[" made
   new RegExp throw inside the glob check, and the gate process exited mid-session. */
import { describe, expect, it } from "vitest";
import { scoreToolCall, emptySession, learnToolCall } from "../src/index.js";

const cwd = "/work/demo";
const facts = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });

describe("unclosed brackets in glob words do not throw", () => {
  it.each(["ls [abc", "echo [", "cat [", "ls ./[x", "find . -name '[abc'", "find . -iname '[*'", "cat .e[", "ls ~/.ssh/[", "grep -c '[' README.md"])("%s", (c) => {
    expect(() => scoreToolCall(facts(c), { cwd })).not.toThrow();
    expect(() => learnToolCall(emptySession(), facts(c), { cwd })).not.toThrow();
  });

  it("still catches a secret glob that uses a closed class", () => {
    expect(scoreToolCall(facts("cat .[e]nv"), { cwd }).tier).toBe(3);
    expect(scoreToolCall(facts("cat ~/.ssh/id_[r]sa"), { cwd }).tier).toBe(3);
  });

  it("a literal bracket word is not a secret read by itself", () => {
    expect(scoreToolCall(facts("ls [abc"), { cwd }).tier).toBeLessThan(3);
  });
});
