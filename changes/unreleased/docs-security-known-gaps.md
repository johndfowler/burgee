---
section: Docs
---
- **SECURITY.md's known gaps match 1.1.0.** It still listed fx's own key file as a known gap; since 1.1.0 it and other coding agents' key files are refused. The line now names what is still open, as the threat model does: key files in a folder moved with `FX_HOME` and the like, and other agents' config files beyond the listed ones. Docs only.
