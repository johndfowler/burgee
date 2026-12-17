---
section: Read before you upgrade
---
- **Reading another process's environment is refused.** `tr '\0' '\n' < /proc/1/environ` ran (tier 1) and `cat /proc/$PPID/environ` or `/proc/self/environ` asked (tier 2); both are now tier 3, routine list or not.
