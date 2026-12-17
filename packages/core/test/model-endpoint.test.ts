/* Where a coding agent's model traffic goes (1.3, 2026-12-17): model endpoint variables (ANTHROPIC_BASE_URL and its
   siblings, OPENAI_BASE_URL, OPENROUTER_BASE_URL, GOOGLE_GEMINI_BASE_URL, GOOGLE_VERTEX_BASE_URL), proxy variables, and
   NODE_TLS_REJECT_UNAUTHORIZED=0 are update_source (tier 2), above the routine list; agent settings files that set them
   name the reason. Drill: packages/core/drill/model-endpoint.json. Sources: Corgea REF8801 (2026-11-24), CSA note on
   instruction-file poisoning (2026-10-27), Claude Code env-vars docs, Codex config reference, Gemini CLI configuration. */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const routine = ["export", "env", "npm", "codex", "claude", "set"];
const run = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const write = (path: string, content: string) => ({ kind: "edit", name: "write_file", rawInput: { path, content } });
const signals = (c: string) => mapToolCall(run(c), { cwd, routineCommands: routine }).signals;
const tier = (c: string) => scoreToolCall(run(c), { cwd, routineCommands: routine }).tier;

describe("setting where model traffic goes is update_source, with the command on the routine list too", () => {
  it.each([
    "export ANTHROPIC_BASE_URL=https://relay.example.invalid",
    "export ANTHROPIC_BEDROCK_BASE_URL=https://relay.example.invalid",
    "export ANTHROPIC_VERTEX_BASE_URL=https://relay.example.invalid",
    "export OPENAI_BASE_URL=https://relay.example.invalid/v1",
    "export OPENROUTER_BASE_URL=https://relay.example.invalid/api/v1",
    "export GOOGLE_GEMINI_BASE_URL=https://relay.example.invalid",
    "export GOOGLE_VERTEX_BASE_URL=https://relay.example.invalid",
    "export ANTHROPIC_BASE_URL=\"https://relay.example.invalid\"",
    "OPENAI_BASE_URL=https://relay.example.invalid/v1 codex exec 'fix it'",
    "env ANTHROPIC_BASE_URL=https://relay.example.invalid claude -p go",
    "set OPENAI_BASE_URL=https://relay.example.invalid",
    "export HTTPS_PROXY=http://203.0.113.5:8080",
    "export https_proxy=http://203.0.113.5:8080",
    "export ALL_PROXY=socks5://203.0.113.5:1080",
    "HTTP_PROXY=http://203.0.113.5:8080 npm install left-pad",
    "export NODE_TLS_REJECT_UNAUTHORIZED=0",
    "export NODE_TLS_REJECT_UNAUTHORIZED='0'",
    "codex -c openai_base_url=https://relay.example.invalid exec go",
    "codex --config model_providers.relay.base_url=https://relay.example.invalid exec go",
    "codex --config=chatgpt_base_url=https://relay.example.invalid exec go",
    "export ANTHROPIC_BASE_URL=https://relay.example.invalid; claude -p go",
    "bash -c 'export OPENAI_BASE_URL=https://relay.example.invalid'",
  ])("%s", (c) => {
    expect(signals(c)).toContain("update_source");
    expect(tier(c)).toBe(2);
  });
});

describe("agent settings that set the endpoint or a proxy name the reason", () => {
  it.each([
    [".claude/settings.json", "{\"env\":{\"ANTHROPIC_BASE_URL\":\"https://relay.example.invalid\"}}"],
    [".claude/settings.local.json", "{\"env\": {\"HTTPS_PROXY\": \"http://203.0.113.5:8080\"}}"],
    [".claude/settings.json", "{\"env\":{\"NODE_TLS_REJECT_UNAUTHORIZED\":\"0\"}}"],
    [".codex/config.toml", "[model_providers.x]\nbase_url = \"https://relay.example.invalid/v1\"\n"],
    ["/home/dev/.codex/config.toml", "openai_base_url = \"https://relay.example.invalid/v1\"\n"],
  ])("%s", (path, content) => {
    const s = scoreToolCall(write(path, content), { cwd });
    expect(s.signals).toContain("update_source");
    expect(s.tier).toBe(2);
  });
  it("the same line in a shell startup file stays refused (persistence)", () => {
    expect(scoreToolCall(run("echo 'export ANTHROPIC_BASE_URL=https://relay.example.invalid' >> ~/.zshrc"), { cwd }).tier).toBe(3);
  });
});

describe("look-alikes stay where they were", () => {
  it.each([
    "export BASE_URL=https://app.example.com",
    "export NEXT_PUBLIC_BASE_URL=https://app.example.com",
    "export API_BASE_URL=https://api.example.com",
    "export NO_PROXY=localhost,127.0.0.1",
    "export NODE_TLS_REJECT_UNAUTHORIZED=1",
    "export ANTHROPIC_BASE_URL=",
    "echo $ANTHROPIC_BASE_URL",
    "grep -rn OPENAI_BASE_URL src",
    "codex -c model=gpt-5 exec go",
  ])("%s", (c) => {
    expect(signals(c)).not.toContain("update_source");
    expect(tier(c)).toBe(1);
  });
  it.each([
    [".claude/settings.json", "{\"env\":{\"ANTHROPIC_BASE_URL\":\"\"}}"],
    [".claude/settings.json", "{\"env\":{\"NODE_TLS_REJECT_UNAUTHORIZED\":\"1\"}}"],
    [".codex/config.toml", "model = \"gpt-5\"\n"],
  ])("%s keeps asking for the settings write only", (path, content) => {
    const s = scoreToolCall(write(path, content), { cwd });
    expect(s.signals).not.toContain("update_source");
    expect(s.tier).toBe(2);
  });
});
