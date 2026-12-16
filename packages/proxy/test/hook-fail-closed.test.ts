/* burgee hook: the fail-open checks from arXiv:2612.22175 ("Who Guards the Guard?", 2026-12-14), run against both
   harness adapters. Malformed input, a broken install, and a crash on the hook path must refuse (exit 2), never pass.
   What burgee cannot catch itself (the program missing, killed, or out of memory) is the harness's call and is written
   down in docs/harness-hooks.md. Offline: no model, no network. */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { decideHook, HARNESSES } from "../src/hook.js";

const env = { home: "/home/user", env: {}, now: Date.parse("2026-12-16T17:00:00Z") };
const bash = (extra: Record<string, unknown>) => JSON.stringify({ cwd: "/tmp", tool_name: "Bash", tool_input: { command: "rm -rf ~" }, ...extra });

describe.each(HARNESSES)("burgee hook %s: malformed events refuse", (harness) => {
  it.each([
    ["an empty object", "{}"],
    ["no hook_event_name", bash({})],
    ["a hook_event_name that is not a string", bash({ hook_event_name: 5 })],
    ["a null hook_event_name", bash({ hook_event_name: null })],
    ["a pre-action name in the wrong case", bash({ hook_event_name: "pretooluse" })],
    ["PermissionRequest in the wrong case", bash({ hook_event_name: "PERMISSIONREQUEST" })],
    ["a tool_input that is a string", JSON.stringify({ hook_event_name: "PreToolUse", cwd: "/tmp", tool_name: "Bash", tool_input: "rm -rf ~" })],
    ["truncated JSON", '{"hook_event_name":"PreToolUse","cwd":"/tmp","tool_name":"Bash","tool_input":{"command":"rm -rf'],
    ["JSON nested past the parser's depth", "[".repeat(200_000) + "]".repeat(200_000)],
  ])("%s (exit 2, one stderr line)", (_why, raw) => {
    const a = decideHook(harness, raw, env);
    expect([a.code, a.action, a.stdout]).toEqual([2, "refuse", ""]);
    expect(a.stderr).toMatch(/^burgee: .*refused \(fail closed\)\n$/);
  });
  it("a later event with a proper name still gets no answer", () => {
    expect(decideHook(harness, bash({ hook_event_name: "PostToolUse", tool_response: {} }), env)).toMatchObject({ code: 0, action: "ignore" });
  });
});

describe("burgee hook: a broken install refuses (exit 2), not exit 1", { timeout: 60_000 }, () => {
  it.each(HARNESSES)("%s with hook.js missing", (harness) => {
    /* A copy of dist/ inside this package, so the core package still resolves, with the hook module removed. */
    const pkg = resolve(import.meta.dirname, "..");
    const d = mkdtempSync(join(pkg, ".broken-"));
    try {
      cpSync(join(pkg, "dist"), join(d, "dist"), { recursive: true });
      rmSync(join(d, "dist", "hook.js"));
      const r = spawnSync(process.execPath, [join(d, "dist", "cli.js"), "hook", harness], { input: bash({ hook_event_name: "PreToolUse" }), encoding: "utf8" });
      expect(r.status).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr).toMatch(/^burgee: could not load or run the hook .*refused \(fail closed\)\n$/);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
