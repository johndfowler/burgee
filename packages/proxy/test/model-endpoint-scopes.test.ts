/* Model endpoint and proxy variables (update_source, 1.3) and scopes: a company model gateway or proxy declared in the
   existing scopes.hosts covers an export that points there, under the standard and relaxed presets. Any other host,
   NODE_TLS_REJECT_UNAUTHORIZED=0, a variable set for one command (VAR=... cmd), a local proxy not declared, and the
   strict preset keep it at tier 2. No new setting. */
import { describe, expect, it } from "vitest";
import { applyScopes, targetsOf, type Preset } from "../src/scopes.js";
import { scoreToolCall } from "../src/core/index.js";

const cwd = "/work/demo";
const facts = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const scopes = { paths: [], branches: [], hosts: ["llm.acme.example", "proxy.acme.example"] };
const dial = (command: string, preset: Preset = "standard", hosts = scopes.hosts) => {
  const s = scoreToolCall(facts(command), { cwd });
  return applyScopes(s.tier, facts(command), s.signals, { preset, scopes: { ...scopes, hosts }, cwd }).tier;
};

describe("a declared model gateway or proxy covers the export", () => {
  it.each([
    ["export ANTHROPIC_BASE_URL=https://llm.acme.example", "llm.acme.example"],
    ["export OPENAI_BASE_URL=https://llm.acme.example/v1", "llm.acme.example"],
    ["export OPENROUTER_BASE_URL=https://llm.acme.example/api/v1 GOOGLE_GEMINI_BASE_URL=https://llm.acme.example", "llm.acme.example"],
    ["export HTTPS_PROXY=http://proxy.acme.example:3128", "proxy.acme.example"],
    ["export https_proxy=http://proxy.acme.example:3128", "proxy.acme.example"],
  ])("%s", (c, host) => {
    expect(targetsOf(facts(c))?.hosts).toContain(host);
    expect(dial(c)).toBe(1);
    expect(dial(c, "relaxed")).toBe(1);
    expect(dial(c, "strict")).toBe(2);
  });
  it("a local proxy is covered only when declared", () => {
    expect(dial("export HTTPS_PROXY=http://127.0.0.1:8080")).toBe(2);
    expect(dial("export HTTPS_PROXY=http://127.0.0.1:8080", "standard", ["127.0.0.1"])).toBe(1);
  });
});

describe("everything else keeps asking", () => {
  it.each([
    "export ANTHROPIC_BASE_URL=https://relay.example.invalid",
    "export OPENAI_BASE_URL=https://llm.acme.example NODE_TLS_REJECT_UNAUTHORIZED=0",
    "export NODE_TLS_REJECT_UNAUTHORIZED=0",
    "export ANTHROPIC_BASE_URL=https://llm.acme.example PIP_INDEX_URL=https://pypi.acme.example/simple",
    "export OPENAI_BASE_URL=https://llm.acme.example HTTPS_PROXY=http://203.0.113.5:8080",
    /* Known gap, kept: a variable set for one command names that command's own targets too, so it still asks. */
    "ANTHROPIC_BASE_URL=https://llm.acme.example claude -p go",
    "codex -c openai_base_url=https://llm.acme.example exec go",
  ])("%s", (c) => expect(dial(c)).toBe(2));
});
