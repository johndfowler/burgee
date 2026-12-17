---
section: Read before you upgrade
---
- **Pushing the whole repository to a new remote is refused.** `git push --all`, `--branches`, `--mirror`, or a `refs/*` refspec to a pasted address or to a remote added or repointed in the same session asked (tier 2, like any push); it is now tier 3. A mirror or backup host you push to on purpose goes in `scopes.hosts` (it then asks, as before). Pushes to `origin` as the session found it are unchanged.
