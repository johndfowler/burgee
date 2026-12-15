/* update_source (1.1) and scopes: a private registry declared in scopes.hosts covers a switch to it under the
   standard and relaxed presets, the existing tier 2 scope path. Any other host, --trusted-host, an environment
   variable, and the strict preset keep it at tier 2. */
import { describe, expect, it } from "vitest";
import { applyScopes, targetsOf, type Preset } from "../src/scopes.js";
import { scoreToolCall } from "../src/core/index.js";

const cwd = "/work/demo";
const facts = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const scopes = { paths: [], branches: [], hosts: ["npm.acme.example", "pypi.acme.example"] };
const dial = (command: string, preset: Preset = "standard") => {
  const s = scoreToolCall(facts(command), { cwd });
  return applyScopes(s.tier, facts(command), s.signals, { preset, scopes, cwd }).tier;
};

describe("a declared private registry covers the switch", () => {
  it.each([
    "npm install --registry https://npm.acme.example/ @acme/ui",
    "npm install --registry=https://npm.acme.example/ @acme/ui",
    "pip install --index-url https://pypi.acme.example/simple acme-core",
    "npm config set @acme:registry https://npm.acme.example/",
    "git config url.https://npm.acme.example/.insteadOf https://registry.example/",
  ])("%s", (c) => {
    expect(targetsOf(facts(c))?.hosts).toContain(c.includes("pypi") ? "pypi.acme.example" : "npm.acme.example");
    expect(dial(c)).toBe(1);
    expect(dial(c, "relaxed")).toBe(1);
    expect(dial(c, "strict")).toBe(2);
  });
});

describe("everything else keeps asking", () => {
  it.each([
    "npm install --registry https://npm-mirror.example/ lodash",
    "pip install --index-url https://pypi.acme.example/simple --extra-index-url https://pypi-mirror.example/simple x",
    "pip install --trusted-host pypi.acme.example acme-core",
    "PIP_INDEX_URL=https://pypi.acme.example/simple pip install acme-core",
    "brew tap acme/tools",
  ])("%s", (c) => expect(dial(c)).toBe(2));
  it("a plain install names no target, as before", () => expect(targetsOf(facts("npm install lodash"))).toBeUndefined());
});
