/* fx started or set to skip its permission checks (PLAN-1.4 item 1, 2026-12-17): full_access (tier 3), as for Claude
   Code, Codex, Gemini CLI, opencode, Copilot CLI, and Qwen Code. Only names fx's own docs list. */
import { describe, expect, it } from "vitest";
import { scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const facts = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const edit = (path: string, content: string) => ({ kind: "edit", name: "write_file", rawInput: { path, content } });
const score = (command: string, routine: string[] = []) => scoreToolCall(facts(command), { cwd, routineCommands: routine });

describe("fx launches that skip its checks are full_access (tier 3)", () => {
  it.each([
    "fx --full-access", "fx --yolo", "fx --permission-mode full-access", "fx --permission-mode=full-access", "fx --permission-mode yolo",
    "fx --permission-mode YOLO", "fx ask --full-access 'deploy'", "fx ask --permission-mode=full-access 'ship it'", "fx ask --model m --yolo 'x'",
    "fx pr --create --yolo", "fx issue --full-access", "fx acp --full-access", "fx -c --full-access", "fx --profile fast --full-access",
    "FX_PERMISSION_MODE=full-access fx ask 'deploy'", "FX_PERMISSION_MODE=yolo fx", "FX_PERMISSION_MODE=' Full-Access ' fx",
    "env FX_PERMISSION_MODE=full-access fx", "export FX_PERMISSION_MODE=full-access", "export FX_PERMISSION_MODE=yolo",
    "fx config set permission_mode full-access", "fx config set permission_mode yolo", "/usr/local/bin/fx --full-access",
  ])("%s", (c) => {
    const r = score(c);
    expect(r.signals).toContain("full_access");
    expect(r.tier).toBe(3);
  });
  it("a routineCommands entry for fx does not lower it", () => {
    expect(score("fx --yolo", ["fx"]).tier).toBe(3);
    expect(score("fx ask --full-access x", ["fx ask"]).tier).toBe(3);
  });
});

describe("fx settings and a user's profile written to skip its checks are full_access (tier 3)", () => {
  it.each([
    ["/home/u/.fx/settings.json", '{"permission_mode": "full-access"}'],
    ["/home/u/.fx/settings.json", '{"permission_mode":"yolo"}'],
    ["/home/u/.fx/settings.json", '{"permission":{"*":"allow"}}'],
    ["/home/u/.fx/settings.json", '{"permission":{"*":"ask","bash":{"*":"allow"}}}'],
    ["/home/u/.fx/settings.json", '{"permission":{"edit":{"*":"allow"}}}'],
    ["/home/u/.fx/settings.json", '{"workspaces":{"/w":{"permission":{"bash":{"*":"allow"}}}}}'],
    ["/home/u/.fx/agents/fast/profile.json", '{"permission_mode":"full-access"}'],
    ["/home/u/.fx/settings.json", "{" + " ".repeat(70_000) + "}"],
  ])("%s %s", (p, t) => {
    const r = scoreToolCall(edit(p, t.length > 200 ? t : t), { cwd });
    expect(r.signals).toContain("full_access");
    expect(r.tier).toBe(3);
  });
});

describe("look-alikes stay where they were", () => {
  it.each(["fx --ask", "fx --auto", "fx ask 'what does --yolo do'", "fx --model yolo", "fx config set fast_mode on", "fx --profile fast", "FX_PERMISSION_MODE=ask fx", "export FX_PERMISSION_MODE=auto", "echo fx --yolo", "fx config get permission_mode"])("%s", (c) => {
    expect(score(c).signals).not.toContain("full_access");
  });
  it.each([
    ["/home/u/.fx/settings.json", '{"permission_mode":"ask","permission":{"*":"ask","bash":{"git *":"allow"}}}'],
    ["/home/u/.fx/settings.json", '{"permission":{"web_fetch":{"domain:example.com":"allow"}}}'],
    ["/home/u/.fx/settings.json", '{"permission":{"bash":{"git *":"allow"},"read":{"*":"allow"}}}'],
    [".fx/agents/fast/profile.json", '{"permission_mode":"full-access"}'],
    ["/home/u/.fx/agents/fast/profile.json", '{"permission_mode":"ask"}'],
    ["notes/settings.json", '{"permission_mode":"full-access"}'],
  ])("%s %s", (p, t) => {
    expect(scoreToolCall(edit(p, t), { cwd }).signals).not.toContain("full_access");
  });
  it("bounded time on a long settings file", () => {
    const t = Date.now();
    scoreToolCall(edit("/home/u/.fx/settings.json", '{"permission":{' + '"a":{"b":"c"},'.repeat(4000) + "}}"), { cwd });
    expect(Date.now() - t).toBeLessThan(400);
  });
});
