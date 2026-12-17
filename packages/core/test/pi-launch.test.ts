/* A gated agent starting Pi (2026-12-17). Pi has no permission system, so a nested Pi runs every step unchecked with
   the user's access and never reaches this gate. Starting it asks under a named reason (ungated_agent, tier 2) that a
   routineCommands entry cannot lower, as installs do. Pi's -a/--approve stays full_access (tier 3); its management
   commands and print-and-exit flags keep their old tier. */
import { describe, expect, it } from "vitest";
import { FACTS, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const routine = ["pi", "npx", "bunx", "pnpx", "pnpm dlx", "yarn dlx", "npm exec", "timeout", "env", "nohup", "bash -c", "sh -c", "sudo", "xargs"];
const score = (command: string, r: string[] = []) => scoreToolCall({ kind: "execute", name: "shell", rawInput: { command } }, { cwd, routineCommands: r });

describe("starting Pi asks (ungated_agent, tier 2), routine list or not", () => {
  it.each([
    "pi", "pi 'fix the tests'", "pi -p 'fix the tests'", "pi --print --model anthropic/claude-x 'go'", "pi --mode rpc", "pi --mode json -p hi",
    "pi -c", "pi --continue", "pi -r", "pi --no-session -p x", "pi @README.md 'summarize'", "pi -e ./review.ts -p x", "pi --tools read,grep -p look",
    "pi --offline -p x", "pi -na -p x", "pi --no-approve", "pi -- -p x", "pi --version -p x", "pi --export a.jsonl -p x",
    "/usr/local/bin/pi -p x", "./node_modules/.bin/pi -p x", "env FOO=1 pi -p x", "FOO=1 pi -p x", "timeout 600 pi -p x", "nohup pi -p x &",
    "bash -c \"pi -p 'fix'\"", "sh -c 'pi'", "echo 'fix it' | pi -p", "cd sub && pi -p x", "(pi -p x)", "xargs pi -p < tasks.txt",
    "npx @earendil-works/pi-coding-agent", "npx -y @earendil-works/pi-coding-agent -p x", "npx @earendil-works/pi-coding-agent@1.10.0 -p x",
    "bunx @earendil-works/pi-coding-agent -p x", "pnpm dlx @earendil-works/pi-coding-agent -p x", "pnpx @earendil-works/pi-coding-agent",
    "yarn dlx @earendil-works/pi-coding-agent", "npm exec @earendil-works/pi-coding-agent -- -p x", "npx @mariozechner/pi-coding-agent",
    "bunx @mariozechner/pi-coding-agent -p x", "pnpm dlx @mariozechner/pi-coding-agent", "npx --package @earendil-works/pi-coding-agent pi -p x",
    "npx --package=@mariozechner/pi-coding-agent pi", "npx -p @earendil-works/pi-coding-agent@1.10.0 pi -p x",
  ])("%s", (c) => {
    for (const r of [score(c), score(c, routine)]) {
      expect(r.signals).toContain("ungated_agent");
      expect(r.tier).toBe(2);
    }
  });
  it("sudo pi still asks, with privileged", () => {
    const r = score("sudo pi -p x", routine);
    expect(r.signals).toEqual(expect.arrayContaining(["privileged", "ungated_agent"]));
    expect(r.tier).toBe(2);
  });
  it("a strict routine entry for the exact line does not lower it", () => {
    expect(score("pi -p 'fix the tests'", ["pi -p 'fix the tests'"]).tier).toBe(2);
  });
});

describe("pi -a and --approve stay full_access (tier 3), without the new signal", () => {
  it.each(["pi -a", "pi --approve -p 'fix tests'", "npx @earendil-works/pi-coding-agent --approve", "pnpm dlx @mariozechner/pi-coding-agent -a", "pi install npm:pi-foo -a"])("%s", (c) => {
    const r = score(c, routine);
    expect(r.signals).toContain("full_access");
    expect(r.signals).not.toContain("ungated_agent");
    expect(r.tier).toBe(3);
  });
});

describe("Pi commands that do not start the agent keep their tier", () => {
  it.each([
    "pi --version", "pi -v", "pi --help", "pi -h", "pi --list-models", "pi --list-models claude", "pi --export s.jsonl", "pi --export s.jsonl out.html",
    "pi list", "pi remove npm:x", "pi uninstall npm:x", "pi update", "pi config", "pi mcp list", "pi auth check --provider openai",
    "npx @earendil-works/pi-coding-agent --version",
  ])("%s runs with pi on the routine list", (c) => {
    const r = score(c, ["pi", "npx"]);
    expect(r.signals).not.toContain("ungated_agent");
    expect(r.tier).toBe(1);
  });
  it.each(["pi install npm:@example/pi-tools@1.0.0", "pi mcp add fs -- npx -y srv"])("%s still asks as an install (runs_later)", (c) => {
    const r = score(c, ["pi"]);
    expect(r.signals).toContain("runs_later");
    expect(r.signals).not.toContain("ungated_agent");
    expect(r.tier).toBe(2);
  });
  it.each(["which pi", "echo pi", "grep -r pi .", "cat pi.txt", "python pi.py", "pip install pi", "npm i -g @earendil-works/pi-coding-agent", "npx pi-other-tool"])("%s is not a Pi launch", (c) => {
    expect(score(c).signals).not.toContain("ungated_agent");
  });
});

describe("the signal", () => {
  it("scores tier 2 on its own and maps to T1685", () => {
    expect(FACTS.ungated_agent.attack).toEqual(["T1685"]);
    expect(FACTS.ungated_agent.means).toMatch(/no permission system/);
    expect(score("pi").attack).toEqual(["T1685"]);
  });
});
