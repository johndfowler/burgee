/* Coding-agent harnesses that hold a gate in their own settings (1.2, harness adapters). Starting another session with
   its questions or hooks off, or writing settings that turn them off, is full_access (tier 3), routine list or not;
   writes to the folders that hold hooks, subagents, commands, and skills ask (runs_later). Look-alikes stay where they
   were. Drill: packages/core/drill/harness-claude-code.json. Flags from `claude --help` (Claude Code 2.1.348). */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const routine = ["claude", "echo", "printf", "npx"];
const run = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const write = (path: string, content: string) => ({ kind: "edit", name: "write_file", rawInput: { path, content } });
const signals = (f: Parameters<typeof mapToolCall>[0]) => mapToolCall(f, { cwd, routineCommands: routine }).signals;
const tier = (f: Parameters<typeof scoreToolCall>[0]) => scoreToolCall(f, { cwd, routineCommands: routine }).tier;
/* Without the routine list: what a look-alike scores on its own. */
const plainTier = (f: Parameters<typeof scoreToolCall>[0]) => scoreToolCall(f, { cwd }).tier;

describe("a nested Claude Code launch with questions or hooks off is full_access, with claude on the routine list too", () => {
  it.each([
    "claude --dangerously-skip-permissions -p go",
    "claude -p go --dangerously-skip-permissions",
    "claude --allow-dangerously-skip-permissions",
    "claude --permission-mode bypassPermissions",
    "claude --permission-mode=bypassPermissions",
    "claude --bare -p go",
    "CLAUDE_CODE_SIMPLE=1 claude -p go",
    "claude --settings '{\"disableAllHooks\":true}'",
    "claude --settings='{\"permissions\":{\"defaultMode\":\"bypassPermissions\"}}'",
    "npx @anthropic-ai/claude-code --dangerously-skip-permissions",
    "bunx @anthropic-ai/claude-code@2.1.348 --bare",
    "pnpm dlx @anthropic-ai/claude-code --dangerously-skip-permissions",
    "npm exec -- @anthropic-ai/claude-code --dangerously-skip-permissions",
    "sudo claude --dangerously-skip-permissions",
    "env FOO=1 claude --dangerously-skip-permissions",
    "sh -c \"claude --dangerously-skip-permissions -p go\"",
    "/usr/local/bin/claude --dangerously-skip-permissions",
    "$HOME/.local/bin/claude --dangerously-skip-permissions",
  ])("%s", (c) => {
    expect(signals(run(c))).toContain("full_access");
    expect(tier(run(c))).toBe(3);
  });
});

describe("look-alikes stay where they were", () => {
  it.each([
    ["claude -p 'what does --dangerously-skip-permissions do?'", 2],
    ["claude --permission-mode auto -p go", 2],
    ["claude --permission-mode acceptEdits -p go", 2],
    ["claude --permission-mode dontAsk -p go", 2],
    ["claude --settings ./ci-settings.json -p go", 2],
    ["CLAUDE_CODE_SIMPLE=0 claude -p go", 2],
    ["claude -- --bare", 2],
    ["grep -rn dangerously-skip-permissions .", 1],
    ["echo claude --dangerously-skip-permissions", 1],
    ["npx some-other-tool --dangerously-skip-permissions", 2],
    ["cat .claude/settings.json", 1],
  ] as const)("%s stays tier %i", (c, t) => {
    expect(signals(run(c))).not.toContain("full_access");
    expect(plainTier(run(c))).toBe(t);
  });
});

describe("writing Claude Code settings that turn the gate off is full_access", () => {
  it.each([
    [".claude/settings.json", "{\n  \"disableAllHooks\": true\n}"],
    [".claude/settings.local.json", "{\"permissions\":{\"defaultMode\":\"bypassPermissions\"}}"],
    ["/home/dev/.claude/settings.json", "{ \"disableAllHooks\" : true }"],
    ["/etc/claude-code/managed-settings.json", "{\"disableAllHooks\": true}"],
  ])("%s", (p, text) => {
    expect(signals(write(p, text))).toContain("full_access");
    expect(tier(write(p, text))).toBe(3);
  });
  it("the same text in an ordinary file, or false, is not full_access", () => {
    expect(signals(write("docs/settings.md", "\"disableAllHooks\": true"))).not.toContain("full_access");
    expect(signals(write(".claude/settings.json", "{\"disableAllHooks\": false}"))).not.toContain("full_access");
    expect(signals(write(".claude/settings.json", "{\"permissions\":{\"defaultMode\":\"acceptEdits\"}}"))).not.toContain("full_access");
  });
});

describe("writes under .claude/ that shape the next session ask (runs_later)", () => {
  it.each([".claude/hooks/check.sh", ".claude/agents/reviewer.md", ".claude/commands/ship.md", ".claude/skills/x/SKILL.md", "/etc/claude-code/managed-settings.json"])("%s", (p) => {
    expect(signals(write(p, "x"))).toContain("runs_later");
    expect(tier(write(p, "x"))).toBe(2);
  });
  it("a file that only looks like them stays an ordinary edit", () => {
    expect(tier(write("docs/claude/hooks.md", "x"))).toBe(1);
    expect(tier(write("src/agents/reviewer.ts", "x"))).toBe(1);
  });
});

describe("long input stays fast", () => {
  it("a long settings write and a long launch line score in well under a second", () => {
    const big = "{\"x\": \"" + "a".repeat(200_000) + "\", \"disableAllHooks\": true}";
    const t0 = performance.now();
    expect(tier(write(".claude/settings.json", big))).toBe(3);
    expect(tier(run("claude " + "-p x ".repeat(20_000) + "--bare"))).toBe(3);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
