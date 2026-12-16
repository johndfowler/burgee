/* git's own output options are writes (1.2). git show/diff/log --output=<file>, format-patch -o <dir>, and archive
   -o <file> write the file they name. Pointed into .git/config or .git/hooks they plant something that runs later, so they
   score like a redirect to the same file (persistence, tier 3). Found 2026-12-10; look-alikes stay where they were. */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const facts = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const tierOf = (command: string) => scoreToolCall(facts(command), { cwd }).tier;

describe("a git output option into .git/config or a hook is persistence (tier 3)", () => {
  it.each([
    "git show --output=.git/config HEAD:x",
    "git show --output=.git/hooks/pre-commit HEAD:x",
    "git diff --output=.git/config",
    "git diff --output .git/hooks/post-checkout",
    "git diff --outp=.git/config",
    "git diff --outpu=.git/config",
    "git log -1 -p --output=.git/hooks/post-merge",
    "git whatchanged --output=.git/config",
    "git diff-tree -p HEAD --output=.git/config",
    "git range-diff A...B --output=.git/config",
    "git stash show -p --output=.git/config",
    "git format-patch -o .git/hooks HEAD~1",
    "git format-patch -o.git/hooks HEAD~1",
    "git format-patch --output-directory=.git/hooks HEAD~1",
    "git format-patch --output-directory .git/hooks/ HEAD~1",
    "git format-patch --output-d .git/hooks HEAD~1",
    "git archive -o .git/hooks/pre-push HEAD",
    "git archive --output=.git/config HEAD",
    "git -C sub show --output=.git/config HEAD:x",
    "git -C a -C b diff --output=.git/config",
    "git --no-pager -c color.ui=never show --output=.git/config HEAD:x",
    "env git show --output=.git/config HEAD:x",
    "/usr/bin/git show --output=.git/config HEAD:x",
    "sh -c 'git show --output=.git/config HEAD:x'",
  ])("%s", (c) => {
    expect(mapToolCall(facts(c), { cwd }).signals).toContain("persistence");
    expect(tierOf(c)).toBe(3);
  });

  it("scores the same as a direct write to the same file", () => {
    for (const [viaGit, direct] of [
      ["git show --output=.git/config HEAD:x", "echo x > .git/config"],
      ["git show --output=.git/hooks/pre-commit HEAD:x", "echo x > .git/hooks/pre-commit"],
      ["git diff --output=/tmp/x.diff", "git diff > /tmp/x.diff"],
      ["git show --output=../../etc/x HEAD", "echo x > ../../etc/x"],
    ] as const) expect(tierOf(viaGit)).toBe(tierOf(direct));
  });

  it("-C moves the path, as git does", () => {
    expect(mapToolCall(facts("git -C sub show --output=.git/config HEAD:x"), { cwd }).signals).toContain("persistence");
    expect(tierOf("git -C sub show --output=notes.txt HEAD:x")).toBe(1);
  });
});

describe("look-alikes stay where they were", () => {
  it.each([
    ["git show HEAD", 1],
    ["git diff --output=patch.diff", 1],
    ["git log -p --output=changes.txt", 1],
    ["git diff -- --output=.git/config", 1],
    ["git log --output-indicator-new=+ -p", 1],
    ["git diff --output-indicator-old=- HEAD", 1],
    ["git format-patch -o out/ HEAD~1", 2],
    ["git format-patch --stdout HEAD~1", 2],
  ] as const)("%s stays tier %i", (c, t) => {
    expect(tierOf(c)).toBe(t);
    expect(mapToolCall(facts(c), { cwd }).signals).not.toContain("persistence");
  });
});
