---
section: Read before you upgrade
---
- **git output options into git's own folder are refused (tier 1 to tier 3).** `git show --output=.git/config`, `git diff --output=.git/hooks/pre-commit`, `git format-patch -o .git/hooks`, and `git archive -o .git/hooks/pre-push` ran or asked in 1.1.0; now they are `persistence`, tier 3. An output file outside the workspace asks a person (`outside_workspace`), as a redirect there does; one inside the workspace (`git diff --output=patch.diff`) still runs. See [docs/UPGRADING.md](docs/UPGRADING.md).
