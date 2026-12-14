<!-- Thanks for the pull request. Please fill in each part; a pull request without them may be closed with a note. -->

## What changed and why

<!-- One or two sentences. Link the issue: "Closes #123". For anything bigger than a small fix, open an issue first. -->

## Checks

- [ ] `pnpm build && pnpm typecheck && pnpm test && pnpm drill` pass locally.
- [ ] New or changed behavior has a test that fails without the change.
- [ ] No tier goes down, or the pull request says so out loud and explains why (CONTRIBUTING.md, "Tighten only").
- [ ] `changes/unreleased/` has a changelog fragment ([changes/README.md](../changes/README.md)), and the docs this change affects are updated.
- [ ] If a dependency or GitHub Action changed: `node scripts/gen-deps.mjs` was run, and every action is pinned to a full commit SHA.
- [ ] No secrets, keys, tokens, or `.env` files.

<!-- A way past the gate is a security bug: please report it privately (SECURITY.md), not in a pull request. -->
