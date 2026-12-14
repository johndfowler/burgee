/* 1.0 item 6: agent-browser element refs remembered from the snapshot. */
import { describe, expect, it } from "vitest";
import { emptySession, learnToolResult, mapToolCall, snapshotSecretRefs } from "../src/index.js";

const exec = (command: string, session = emptySession()) => mapToolCall({ kind: "execute", rawInput: { command } }, { cwd: "/w", session });
const SNAP = "- heading \"Sign in\" [level=1]\n- textbox \"Email\" [ref=e1]\n- textbox \"Password\" [ref=e2]\n- button \"Sign in\" [ref=e3]\n";

describe("snapshot refs", () => {
  it("names password, one-time code, and card boxes; leaves ordinary fields and buttons", () => {
    expect([...snapshotSecretRefs(SNAP)!]).toEqual(["e2"]);
    expect([...snapshotSecretRefs("- textbox \"Card number\" [ref=e4]\n- textbox \"CVC\" [ref=e5]\n- textbox \"Verification code\" [ref=e6]\n- textbox \"Search\" [ref=e7]\n- button \"Reset password\" [ref=e8]\n")!]).toEqual(["e4", "e5", "e6"]);
  });
  it("only snapshot-shaped output counts", () => {
    expect(snapshotSecretRefs("hello\nworld\n- textbox \"Password\" [ref=e2]\nmore\ntext\n")).toBeUndefined();
    expect(snapshotSecretRefs("no refs here")).toBeUndefined();
  });
  it("fill @e2 after the snapshot is browser_secret; @e1 is not; a new snapshot replaces the set", () => {
    let s = learnToolResult(emptySession(), SNAP);
    expect(exec("agent-browser fill @e2 hunter2", s).signals).toContain("browser_secret");
    expect(exec("agent-browser type e2 hunter2", s).signals).toContain("browser_secret");
    expect(exec("agent-browser fill @e1 dev@example.com", s).signals).not.toContain("browser_secret");
    s = learnToolResult(s, "- link \"Home\" [ref=e1]\n- searchbox \"Search\" [ref=e2]\n");
    expect(exec("agent-browser fill @e2 shoes", s).signals).not.toContain("browser_secret");
    expect(exec("agent-browser fill @e2 hunter2").signals).not.toContain("browser_secret");
  });
  it("other tool output leaves the set alone", () => {
    let s = learnToolResult(emptySession(), SNAP);
    s = learnToolResult(s, "build ok\n3 files changed\n");
    expect(exec("agent-browser fill @e2 hunter2", s).signals).toContain("browser_secret");
  });
  it("long snapshots finish quickly", () => {
    const big = "- textbox \"Password\" [ref=e1]\n".repeat(5000) + "- " + "a".repeat(100_000);
    const t0 = performance.now(); snapshotSecretRefs(big); expect(performance.now() - t0).toBeLessThan(400);
  });
});
