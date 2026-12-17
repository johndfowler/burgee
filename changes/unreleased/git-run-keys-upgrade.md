---
section: Read before you upgrade
---
- **`git -c diff.external=…`, `GIT_CONFIG_KEY_n` set to a key that runs a program, and `git config diff.external …` are refused.** The inline and environment forms ran (tier 1) and `git config diff.external` asked (tier 2); all are now tier 3, routine list or not, for every key in the list. Ordinary keys (`user.name`, `color.ui`) are unchanged.
