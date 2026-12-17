---
section: Read before you upgrade
---
- **A crashed or killed agent now fails the run.** burgee exits with the agent's exit code, or 128 plus the signal number (137 for `SIGKILL`), or 1 when the agent exits 0 with a prompt still open; it used to exit 0. A CI job running burgee with `--no-person` now sees an agent crash as a failure. An agent that finishes normally still ends burgee with 0.
