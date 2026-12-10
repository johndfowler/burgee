/* remote_change (an HTTP DELETE, or a PUT or PATCH off this computer) and the policy dial, added 2026-12-09.
   standard never lowers it, even to a declared host; relaxed lowers it only for a declared host, like a force push to a
   declared throwaway branch. strict never lowers anything. */
import { describe, expect, it } from "vitest";
import { applyScopes, type Preset, type Scopes } from "../src/scopes.js";
import { scoreToolCall, type ToolCallFacts } from "../src/core/index.js";

const CWD = "/work/demo";
const SCOPES: Scopes = { paths: [], branches: [], hosts: ["localhost", "127.0.0.1", "devbox.local"] };
const exec = (command: string): ToolCallFacts => ({ kind: "execute", name: "shell", rawInput: { command } });
const dial = (command: string, preset: Preset) => {
  const s = scoreToolCall(exec(command), { cwd: CWD });
  return applyScopes(s.tier, exec(command), s.signals, { preset, scopes: SCOPES, cwd: CWD, realpath: (p) => p }).tier;
};

describe("remote_change and scopes", () => {
  it("standard and strict keep a DELETE to a declared host at tier 2", () => {
    for (const p of ["standard", "strict"] as const) {
      expect(dial("curl -X DELETE http://localhost:8080/items/1", p), p).toBe(2);
      expect(dial("curl -X PUT http://devbox.local/items/1", p), p).toBe(2);
    }
  });
  it("relaxed lowers it for a declared host only", () => {
    expect(dial("curl -X DELETE http://localhost:8080/items/1", "relaxed")).toBe(1);
    expect(dial("curl -X PATCH http://devbox.local/items/1", "relaxed")).toBe(1);
    expect(dial("curl -X DELETE https://api.example.invalid/items/1", "relaxed")).toBe(2);
    expect(dial("curl -X DELETE http://localhost:8080/a https://api.example.invalid/b", "relaxed")).toBe(2);
  });
  it("forms whose targets the gate does not read word by word stay at tier 2 even in relaxed (fail closed)", () => {
    expect(dial("curl --request=DELETE http://localhost:8080/items/1", "relaxed")).toBe(2);
    expect(dial("xh delete http://localhost:8080/items/1", "relaxed")).toBe(2);
  });
});

describe("a POST (added 2026-12-10) follows the same dial as a PUT or PATCH", () => {
  it("standard and strict keep a POST to a declared outside host at tier 2; relaxed lowers it there only", () => {
    for (const p of ["standard", "strict"] as const) expect(dial("curl -X POST http://devbox.local/items", p), p).toBe(2);
    expect(dial("curl -X POST http://devbox.local/items", "relaxed")).toBe(1);
    expect(dial("curl -X POST https://api.example.invalid/items", "relaxed")).toBe(2);
  });
  it("a POST to this computer is not a remote change, so standard lowers it for a declared local host", () => {
    expect(dial("curl -X POST http://localhost:3000/items", "standard")).toBe(1);
    /* An upload to a declared local host with a scoped file still lowers too: policy-dial.test.ts covers it unchanged. */
  });
});
