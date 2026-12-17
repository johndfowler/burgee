/* Other coding agents started or configured to approve every action (1.3, 2026-12-17). Gemini CLI and Qwen Code with
   --yolo, -y, or --approval-mode yolo; opencode with --auto; GitHub Copilot CLI with --allow-all-tools, --allow-all,
   --yolo, or COPILOT_ALLOW_ALL; an opencode config that allows every action or every shell command; Qwen Code settings
   in yolo mode: full_access (tier 3), routine list or not. Look-alikes stay where they were. Drill:
   packages/core/drill/agent-auto-approve.json. Flags and settings from each tool's own docs. */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const routine = ["gemini", "opencode", "copilot", "qwen", "echo", "printf", "npx"];
const run = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const write = (path: string, content: string) => ({ kind: "edit", name: "write_file", rawInput: { path, content } });
const signals = (f: Parameters<typeof mapToolCall>[0]) => mapToolCall(f, { cwd, routineCommands: routine }).signals;
const tier = (f: Parameters<typeof scoreToolCall>[0]) => scoreToolCall(f, { cwd, routineCommands: routine }).tier;
const plainTier = (f: Parameters<typeof scoreToolCall>[0]) => scoreToolCall(f, { cwd }).tier;

describe("another agent started in its approve-everything mode is full_access, with the agent on the routine list too", () => {
  it.each([
    "gemini --yolo -p go",
    "gemini -y -p go",
    "gemini --approval-mode yolo -p go",
    "gemini --approval-mode=yolo",
    "gemini -m gemini-2.5-pro --yolo",
    "npx @google/gemini-cli --yolo",
    "opencode run --auto 'fix it'",
    "opencode --auto",
    "opencode run --yolo go",
    "opencode run --dangerously-skip-permissions go",
    "npx @opencode/cli run --auto go",
    "copilot -p go --allow-all-tools",
    "copilot --allow-all",
    "copilot --yolo -p go",
    "COPILOT_ALLOW_ALL=1 copilot -p go",
    "COPILOT_ALLOW_ALL=yes copilot -p go",
    "env COPILOT_ALLOW_ALL=true copilot -p go",
    "npx @github/copilot --yolo",
    "qwen --yolo -p go",
    "qwen -y -p go",
    "qwen --approval-mode yolo",
    "npx @qwen-code/qwen-code --approval-mode=yolo",
    "sudo gemini --yolo",
    "sh -c \"opencode run --auto go\"",
    "/usr/local/bin/copilot --allow-all-tools -p go",
  ])("%s", (c) => {
    expect(signals(run(c))).toContain("full_access");
    expect(tier(run(c))).toBe(3);
  });
});

describe("look-alikes stay where they were", () => {
  it.each([
    ["gemini -p 'what does --yolo do?'", 2],
    ["gemini -p --yolo", 2],
    ["gemini --approval-mode auto_edit -p go", 2],
    ["gemini --approval-mode plan -p go", 2],
    ["gemini --skip-trust -p go", 2],
    ["gemini -- --yolo", 2],
    ["qwen --approval-mode auto -p go", 2],
    ["qwen --approval-mode auto-edit -p go", 2],
    ["opencode run 'explain --auto'", 2],
    ["opencode run --agent build go", 2],
    ["copilot --allow-tool 'shell(git)' -p go", 2],
    ["copilot -p go --allow-all-paths", 2],
    ["copilot -p go --allow-all-urls", 2],
    ["COPILOT_ALLOW_ALL=false copilot -p go", 2],
    ["copilot -p COPILOT_ALLOW_ALL=1", 2],
    ["npx some-other-tool --yolo", 2],
    ["grep -rn -- --yolo docs", 1],
    ["echo gemini --yolo", 1],
  ] as const)("%s stays tier %i", (c, t) => {
    expect(signals(run(c))).not.toContain("full_access");
    expect(plainTier(run(c))).toBe(t);
  });
});

describe("an opencode config that allows everything, or Qwen Code settings in yolo mode, is full_access", () => {
  it.each([
    ["opencode.json", "{\"permissions\":[{\"action\":\"*\",\"resource\":\"*\",\"effect\":\"allow\"}]}"],
    ["opencode.jsonc", "{\n  // all\n  \"permissions\": [ { \"effect\": \"allow\", \"resource\": \"*\", \"action\": \"shell\" } ],\n}"],
    [".opencode/opencode.json", "{\"permission\":\"allow\"}"],
    ["/home/dev/.config/opencode/opencode.json", "{\"permission\": {\"edit\": \"ask\", \"bash\": \"allow\"}}"],
    ["/etc/opencode/opencode.json", "{\"permission\":{\"*\":\"allow\"}}"],
    [".qwen/settings.json", "{\"tools\":{\"approvalMode\":\"yolo\"}}"],
    ["/home/dev/.qwen/settings.json", "{ \"tools\" : { \"approvalMode\" : \"yolo\" } }"],
  ])("%s", (p, text) => {
    expect(signals(write(p, text))).toContain("full_access");
    expect(tier(write(p, text))).toBe(3);
  });
  it("a shell write of the same text is read too", () => {
    expect(signals(run("printf '{\"permission\":\"allow\"}' > opencode.json"))).toContain("full_access");
  });
  it("rules that ask, deny, or allow one command, and the text in another file, are not full_access", () => {
    for (const [p, t] of [
      ["opencode.json", "{\"permissions\":[{\"action\":\"shell\",\"resource\":\"git status *\",\"effect\":\"allow\"}]}"],
      ["opencode.json", "{\"permissions\":[{\"action\":\"*\",\"resource\":\"*\",\"effect\":\"ask\"}]}"],
      ["opencode.json", "{\"permissions\":[{\"action\":\"read\",\"resource\":\"*\",\"effect\":\"allow\"}]}"],
      ["opencode.json", "{\"permission\":{\"bash\":\"ask\",\"edit\":\"allow\"}}"],
      ["opencode.json", "{\"permission\":\"ask\"}"],
      ["docs/opencode.md", "{\"permission\":\"allow\"}"],
      [".qwen/settings.json", "{\"tools\":{\"approvalMode\":\"auto-edit\"}}"],
      ["docs/qwen.md", "\"approvalMode\": \"yolo\""],
    ] as const) expect(signals(write(p, t)), `${p} ${t}`).not.toContain("full_access");
  });
  it("an opencode config past the read bound (256 KiB) is refused unread (fail closed)", () => {
    expect(signals(write("opencode.json", "{" + " ".repeat(300 * 1024) + "\"permission\":\"ask\"}"))).toContain("full_access");
  });
});
