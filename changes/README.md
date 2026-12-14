# Changelog fragments

Each pull request adds one file to `changes/unreleased/` instead of editing `CHANGELOG.md`, so pull requests open at the same time do not collide on one file.

Name the file for the change, in lowercase words joined by hyphens (`supply-chain-rules.md`). Start it with a header naming the section, then one or more list items:

```markdown
---
section: Tightened
---
- **Installs from a git URL ask a person.** Plain-English text: what changed, why, and what a user sees.
```

Sections, in the order a release prints them: Read before you upgrade, Added, Tightened, Changed, Fixed, Scorer server, Continuous integration, Tests, Docs. Any change that can make a step ask or be refused that did not before also gets a "Read before you upgrade" item.

Commands (Node.js built-ins only, no network):

- `node scripts/changelog.mjs --check` checks every fragment. The test suite runs it, so a malformed fragment fails CI.
- `node scripts/changelog.mjs --preview` prints the section the fragments would make.
- `node scripts/changelog.mjs --assemble X.Y.Z --date YYYY-MM-DD [--intro FILE]` writes the `## X.Y.Z (date)` section at the top of `CHANGELOG.md` and removes the fragments. The release pull request runs this, then edits the result by hand.
