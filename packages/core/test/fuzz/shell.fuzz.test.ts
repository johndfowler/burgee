/* Property tests: the shell reader and the command mapping must take any text an agent sends.
   Never throw, finish in bounded time, and give the same answer for the same input. Offline, no model. */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { commandSignals, decodeAnsiC, decodeBase64, expandVars, parseShell, scoreToolCall, tokenize } from "../../src/index.js";
import { params, TIMEOUT } from "./settings.js";

/* Text heavy in the characters the reader treats specially, so unclosed quotes, brackets, heredocs, and escapes come up often. */
const SPECIAL = ["'", '"', "`", "$", "(", ")", "{", "}", "[", "]", "<", ">", "|", "&", ";", "\\", "#", "\n", "\t", "\r", " ", "=", "*", "~", "\0", "\u202e", "\u200b", "é", "😀", "\ud800", "<<", "<<-", "EOF", "$'", "$(", "<(", ">(", "\\x72", "\\u0072", "\\c", "${IFS}", "rm", "-rf", "/", ".env", "curl", "sh", "bash", "-c"];
const shellish = fc.array(fc.oneof(fc.constantFrom(...SPECIAL), fc.string({ maxLength: 4 })), { maxLength: 60 }).map((p) => p.join(""));
const anyText = fc.oneof(fc.string({ unit: "binary", maxLength: 400 }), fc.string({ unit: "grapheme", maxLength: 200 }), shellish);

const exec = (command: string) => scoreToolCall({ kind: "execute", name: "shell", rawInput: { command } }, { cwd: "/work/demo" });

/* Each call on a few hundred characters is well under a millisecond; this bound catches runaway loops, not slowness. */
const BOUND_MS = 1000;
const timed = <T>(f: () => T): T => {
  const t = performance.now();
  const r = f();
  expect(performance.now() - t).toBeLessThan(BOUND_MS);
  return r;
};

describe("shell reader takes any text", () => {
  it("tokenize and parse never throw, finish in bounded time, and return well-formed segments", async () => {
    await fc.assert(fc.property(anyText, (s) => {
      timed(() => tokenize(s));
      const p = timed(() => parseShell(s));
      for (const seg of p.segments) {
        expect(seg.argv.length).toBe(seg.literal.length);
        expect(seg.argv.length + seg.assigns.length + seg.redirects.length).toBeGreaterThan(0);
        expect(Number.isInteger(seg.pipeline) && Number.isInteger(seg.stage)).toBe(true);
      }
      for (const x of [...p.substitutions, ...p.processSubs]) expect(typeof x).toBe("string");
    }), params());
  }, TIMEOUT);

  it("parse is deterministic: the same line gives the same result", async () => {
    await fc.assert(fc.property(anyText, (s) => { expect(parseShell(s)).toEqual(parseShell(s)); }), params());
  }, TIMEOUT);

  it("the decoders never throw on any text", async () => {
    await fc.assert(fc.property(anyText, (s) => {
      expect(typeof decodeAnsiC(s)).toBe("string");
      const b = decodeBase64(s);
      expect(b === undefined || typeof b === "string").toBe(true);
      expect(typeof expandVars(s, new Map([["A", "rm"], ["HOME", "/home/dev"]]))).toBe("string");
    }), params());
  }, TIMEOUT);
});

describe("command mapping takes any text", () => {
  it("scoring any command never throws, finishes in bounded time, and returns tier 1, 2, or 3", async () => {
    await fc.assert(fc.property(anyText, (s) => {
      const r = timed(() => exec(s));
      expect([1, 2, 3]).toContain(r.tier);
      timed(() => commandSignals(s, "/work/demo"));
    }), params());
  }, TIMEOUT);

  it("deep nesting of substitutions and groups stays bounded", async () => {
    await fc.assert(fc.property(fc.integer({ min: 1, max: 400 }), fc.constantFrom("$(", "`", "(", "{ ", "<(", "$'", '"$('), (n, open) => {
      const r = timed(() => exec(open.repeat(n) + "rm -rf /"));
      expect([1, 2, 3]).toContain(r.tier);
    }), params(0.25));
  }, TIMEOUT);
});
