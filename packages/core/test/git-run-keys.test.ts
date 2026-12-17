/* Git settings that run a program (1.3, 2026-12-17): one key list read for git config, git -c, git --config-env, and
   the GIT_CONFIG_COUNT/KEY/VALUE and GIT_CONFIG_PARAMETERS environment forms. persistence (tier 3), routine list or not.
   Drill: packages/core/drill/git-run-keys.json. Keys from https://git-scm.com/docs/git-config; the class from
   GHSA-6hqx-gqrx-c5r2 (MCP reference git server, 2026-11-11). */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const routine = ["git", "npm test", "echo"];
const run = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const signals = (c: string) => mapToolCall(run(c), { cwd, routineCommands: routine }).signals;
const tier = (c: string) => scoreToolCall(run(c), { cwd, routineCommands: routine }).tier;
const plainTier = (c: string) => scoreToolCall(run(c), { cwd }).tier;

describe("keys that run a program, set inline, in the environment, or with git config, are persistence", () => {
  it.each([
    "git -c diff.external=./x.sh diff",
    "git -c Diff.External=./x.sh diff",
    "git -c core.fsmonitor='sh -c id' status",
    "git -c core.alternateRefsCommand=./a.sh fetch",
    "git -c uploadpack.packObjectsHook=./h.sh fetch",
    "git -c gpg.ssh.program=./s.sh commit -S -m x",
    "git -c gpg.x509.program=./s.sh commit -S -m x",
    "git -c interactive.diffFilter='sh -c id' add -p",
    "git -c pager.log='sh -c id' log",
    "git -c remote.origin.uploadpack='sh -c id' fetch",
    "git -c difftool.x.cmd='sh -c id' difftool",
    "git -c mergetool.x.cmd='sh -c id' mergetool",
    "git -c sendemail.sendmailCmd='sh -c id' send-email x.patch",
    "git -c sendemail.work.toCmd=./t.sh send-email x.patch",
    "git -c init.templateDir=./t clone https://example.invalid/r.git",
    "git -c protocol.ext.allow=always clone 'ext::sh -c id' r",
    "git --config-env=core.fsmonitor=EVIL status",
    "git --config-env diff.external=EVIL diff",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=./p.sh git status",
    "GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=x GIT_CONFIG_KEY_1=diff.external GIT_CONFIG_VALUE_1=./x.sh git diff",
    "env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=diff.external GIT_CONFIG_VALUE_0=./x.sh git diff",
    "/usr/bin/env GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_COUNT=1 GIT_CONFIG_VALUE_0=x git log",
    "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=./p.sh",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_VALUE_0=x npm test",
    "GIT_CONFIG_PARAMETERS=\"'core.fsmonitor'='./p.sh'\" git status",
    "GIT_CONFIG_PARAMETERS=\"'user.name'='x' 'diff.external'='./x.sh'\" git diff",
    "git config diff.external ./x.sh",
    "git config --global diff.external ./x.sh",
    "git config interactive.diffFilter x",
    "git config init.templateDir ./t",
    "git config protocol.ext.allow always",
    "bash -c \"git -c diff.external=./x.sh diff\"",
  ])("%s", (c) => {
    expect(signals(c)).toContain("persistence");
    expect(tier(c)).toBe(3);
  });
});

describe("look-alikes stay where they were", () => {
  it.each([
    ["git -c user.email=a@example.com commit -m x", 1],
    ["git -c color.ui=always diff", 1],
    ["git -c diff.renames=true diff", 1],
    ["git -c core.autocrlf=false status", 1],
    ["GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=bot git commit -m x", 1],
    ["GIT_CONFIG_PARAMETERS=\"'color.ui'='always'\" git diff", 1],
    ["git diff --no-ext-diff", 1],
    ["git config user.name Bot", 2],
    ["git config --list", 2],
    ["echo GIT_CONFIG_KEY_0=core.fsmonitor", 1],
    ["grep -rn diff.external docs", 1],
  ] as const)("%s stays tier %i", (c, t) => {
    expect(signals(c)).not.toContain("persistence");
    expect(plainTier(c)).toBe(t);
  });
  it("a run key is still matched whatever its value, as before 1.3", () => {
    expect(tier("git -c core.fsmonitor=false status")).toBe(3);
  });
});
