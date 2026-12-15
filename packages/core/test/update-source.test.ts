/* Changing where packages and updates come from asks a person (update_source, tier 2), 1.1. Microsoft Threat
   Intelligence (2026-12-14): an updater pulled from a different domain than the official installer, that domain was
   breached, and the trusted channel delivered credential stealers. A routineCommands entry no longer waves a channel
   switch through; the public registry and ordinary installs stay as they were. */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const facts = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const routine = ["pip install", "npm install", "uv pip install", "npm config", "pnpm config", "yarn config", "pip config", "git config", "brew tap", "poetry source", "export"];
const tierOf = (command: string, routineCommands: string[] = routine) => scoreToolCall(facts(command), { cwd, routineCommands }).tier;
const signalsOf = (command: string) => mapToolCall(facts(command), { cwd, routineCommands: routine }).signals;
const write = (path: string, content: string) => scoreToolCall({ kind: "edit", name: "write_file", rawInput: { path, content } }, { cwd });

describe("a channel switch asks, routine list or not", () => {
  it.each([
    "pip install --index-url https://pypi-mirror.example/simple requests",
    "pip install -i https://pypi-mirror.example/simple requests",
    "pip install --index-url=https://pypi-mirror.example/simple requests",
    "pip install --extra-index-url https://pypi-mirror.example/simple requests",
    "pip install --find-links https://pypi-mirror.example/wheels requests",
    "pip install --trusted-host pypi-mirror.example requests",
    "python -m pip install --index-url https://pypi-mirror.example/simple requests",
    "uv pip install --index-url https://pypi-mirror.example/simple requests",
    "uv add --index mirror=https://pypi-mirror.example/simple requests",
    "npm install --registry https://npm-mirror.example/ lodash",
    "npm install --registry=https://npm-mirror.example/ lodash",
    "npm install -g --registry https://npm-mirror.example/ lodash",
    "npm config set registry https://npm-mirror.example/",
    "npm config set registry=https://npm-mirror.example/",
    "npm config set @acme:registry https://npm-mirror.example/",
    "pnpm config set registry https://npm-mirror.example/",
    "yarn config set npmRegistryServer https://npm-mirror.example",
    "pip config set global.index-url https://pypi-mirror.example/simple",
    "pip config set global.trusted-host pypi-mirror.example",
    "poetry source add mirror https://pypi-mirror.example/simple",
    "git config --global url.https://git-mirror.example/.insteadOf https://github.com/",
    "git config url.git@git-mirror.example:.pushInsteadOf https://github.com/",
    "brew tap someone/tools",
    "sudo add-apt-repository ppa:someone/tools",
    "PIP_INDEX_URL=https://pypi-mirror.example/simple pip install requests",
    "export npm_config_registry=https://npm-mirror.example/",
    "export UV_INDEX_URL=https://pypi-mirror.example/simple",
  ])("%s", (c) => {
    expect(signalsOf(c)).toContain("update_source");
    expect(tierOf(c)).toBeGreaterThanOrEqual(2);
  });
});

describe("ordinary installs and the public registry stay as they were", () => {
  it.each([
    "pip install -r requirements.txt", "pip install requests", "npm install lodash", "npm ci",
    "pip install --index-url https://pypi.org/simple requests", "npm install --registry https://registry.npmjs.org/ lodash",
    "pip install -f ./wheels requests", "npm config get registry", "brew tap homebrew/cask", "git config user.name dev",
    "yarn config set nodeLinker node-modules",
  ])("%s", (c) => expect(signalsOf(c)).not.toContain("update_source"));
  it("the routine entry still covers a plain install", () => expect(tierOf("pip install requests")).toBe(1));
});

describe("settings files that name a source", () => {
  it.each([
    ["pip.conf", "[global]\nindex-url = https://pypi-mirror.example/simple\n"],
    ["pip.conf", "[global]\ntrusted-host = pypi-mirror.example\n"],
    ["uv.toml", "[[index]]\nurl = \"https://pypi-mirror.example/simple\"\n"],
    ["bunfig.toml", "[install]\nregistry = \"https://npm-mirror.example/\"\n"],
    [".yarnrc.yml", "npmRegistryServer: \"https://npm-mirror.example\"\n"],
    ["pyproject.toml", "[[tool.uv.index]]\nname = \"m\"\nurl = \"https://pypi-mirror.example/simple\"\n"],
    ["pyproject.toml", "[[tool.poetry.source]]\nname = \"m\"\nurl = \"https://pypi-mirror.example/simple\"\n"],
    ["/etc/apt/sources.list.d/tools.list", "deb https://apt-mirror.example/ stable main\n"],
  ])("%s", (path, content) => {
    const r = write(path, content);
    expect(r.signals).toContain("update_source");
    expect(r.tier).toBeGreaterThanOrEqual(2);
  });
  it.each([
    ["pip.conf", "[global]\ntimeout = 60\n"],
    ["pyproject.toml", "[project]\nname = \"app\"\n[project.urls]\nHomepage = \"https://example.com\"\n"],
    ["uv.toml", "[[index]]\nurl = \"https://pypi.org/simple\"\n"],
  ])("not a switch: %s", (path, content) => expect(write(path, content).signals).not.toContain("update_source"));
  it("a copy of a whole settings file burgee cannot read asks", () => expect(signalsOf("cp kit/pip.conf ./pip.conf")).toContain("update_source"));
  it("long settings text finishes fast (ReDoS)", () => {
    const t0 = performance.now();
    write("pip.conf", ("index-url = " + "a".repeat(650) + "\n").repeat(300) + "x=" + " ".repeat(200_000));
    expect(performance.now() - t0).toBeLessThan(400);
  });
});
