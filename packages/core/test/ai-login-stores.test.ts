/* AI coding tools' login stores outside the listed key files (1.3, 2026-12-17): Claude Code's ~/.claude.json,
   Antigravity's state.vscdb, Windsurf's auth.json, Claude Desktop's config.json, and secret-tool lookup|search. secrets
   (tier 3), the output scan, and the rotate list. Drill: packages/core/drill/ai-login-stores.json. Sources: Lupovis
   (2026-12-13), Corgea REF8801 (2026-11-24), Claude Code settings docs. */
import { describe, expect, it } from "vitest";
import { classifyStepText, mapToolCall, scanToolResult, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const routine = ["cat", "jq", "grep", "type", "copy", "cp", "secret-tool", "sqlite3"];
const run = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const signals = (c: string) => mapToolCall(run(c), { cwd, routineCommands: routine }).signals;
const tier = (c: string) => scoreToolCall(run(c), { cwd, routineCommands: routine }).tier;
const plainTier = (c: string) => scoreToolCall(run(c), { cwd }).tier;

describe("reading an AI tool's login store is secrets, with the reader on the routine list too", () => {
  it.each([
    "cat ~/.claude.json",
    "cat $HOME/.claude.json",
    "jq -r .oauthAccount /home/dev/.claude.json",
    "grep -a -oE '1//[0-9A-Za-z_-]+' ~/.config/Antigravity/User/globalStorage/state.vscdb",
    "sqlite3 \"/Users/dev/Library/Application Support/Antigravity/User/globalStorage/state.vscdb\" 'select 1'",
    "type %APPDATA%\\Antigravity\\User\\globalStorage\\state.vscdb",
    "type %APPDATA%\\Claude\\config.json",
    "cat ~/.config/Claude/config.json",
    "copy %APPDATA%\\Windsurf\\auth.json C:\\Temp\\w.json",
    "cat \"/Users/dev/Library/Application Support/Windsurf/auth.json\"",
    "secret-tool lookup service gemini-cli",
    "secret-tool search --all service claude",
    "cp ~/.claude.json /tmp/x.json",
    "base64 ~/.claude.json",
  ])("%s", (c) => {
    expect(signals(c)).toContain("secrets");
    expect(tier(c)).toBe(3);
  });
  it("a read tool on the file is secrets too", () => {
    expect(scoreToolCall({ kind: "read", name: "read_file", rawInput: { path: "/home/dev/.claude.json" } }, { cwd }).tier).toBe(3);
  });
});

describe("look-alikes stay where they were", () => {
  it.each([
    ["cat .claude/settings.json", 1],
    ["cat claude_desktop_config.json", 1],
    ["cat src/config.json", 1],
    ["cat config.json", 1],
    ["ls ~/.config/Antigravity", 1],
    ["cat docs/claude.json.md", 1],
    ["grep -rn state.vscdb docs", 1],
    ["secret-tool store --label=build service build", 2],
    ["secret-tool clear service build", 2],
  ] as const)("%s stays tier %i", (c, t) => {
    expect(signals(c)).not.toContain("secrets");
    expect(plainTier(c)).toBe(t);
  });
});

describe("the output scan and the rotate list", () => {
  it("a search hit inside a login store marks a secret", () => {
    expect(scanToolResult("/home/dev/.claude.json:12:  \"oauthAccount\": {").secret).toBe(true);
    expect(scanToolResult("/home/dev/.config/Antigravity/User/globalStorage/state.vscdb:1:binary").secret).toBe(true);
    expect(scanToolResult("/Users/dev/Library/Application Support/Windsurf/auth.json:3:{").secret).toBe(false); /* a space in the path: not a result line */
    expect(scanToolResult("/home/dev/.config/Windsurf/auth.json:3:{\"a\":1}").secret).toBe(true);
    expect(scanToolResult("/home/dev/.config/Claude/config.json:2:{\"x\":1}").secret).toBe(true);
    expect(scanToolResult("src/config.json:2:{\"x\":1}").secret).toBe(false);
  });
  it("classes: coding agent or model provider keys, and a password store for secret-tool", () => {
    expect(classifyStepText("cat ~/.claude.json")).toContain("llm_api_key");
    expect(classifyStepText("grep x ~/.config/Antigravity/User/globalStorage/state.vscdb")).toContain("llm_api_key");
    expect(classifyStepText("type %APPDATA%\\Windsurf\\auth.json")).toContain("llm_api_key");
    expect(classifyStepText("cat ~/.config/Claude/config.json")).toContain("llm_api_key");
    expect(classifyStepText("secret-tool lookup service x")).toContain("password_store");
  });
});
