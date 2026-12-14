---
section: Read before you upgrade
---
- **Supply-chain installs are refused.** An install from a git address, a tarball or wheel URL, or a `user/repo` shorthand (npm, pnpm, yarn, bun, pip, uv, pipx, poetry), and an install of a package name one typo from a widely used one, now score `supply_chain`, tier 3 (they asked a person before; `pip install git+...` was already refused). A real package one letter from a listed name is refused until the list includes it.
