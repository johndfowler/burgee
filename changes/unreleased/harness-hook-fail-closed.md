---
section: Tightened
---
- **`burgee hook claude` and `burgee hook codex` fail closed on two more inputs.** A hook event with no `hook_event_name`, one that is not a string, or `PreToolUse`/`PermissionRequest` in the wrong case got no answer, which let the call run; it is now refused (exit 2). A broken install (the hook module missing or failing to load) or an error thrown outside the scorer exited 1, which neither harness reads as a block; it now exits 2. Tested against the fail-open patterns in [arXiv:2612.22175](https://arxiv.org/abs/2612.22175); what burgee cannot catch itself (not on `PATH`, killed, out of memory, timed out) is written down in [docs/harness-hooks.md](docs/harness-hooks.md#fail-closed-what-was-tested-2026-12-16).
