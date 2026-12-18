---
section: Docs
---
- **When to turn on the strict network switches.** docs/team-setup.md now says when a team should turn on the three Claude Code settings the team preset leaves off on purpose: `sandbox.network.strictAllowlist` and `sandbox.network.allowManagedDomainsOnly` once the network allowlist holds every host the work needs, and `sandbox.failIfUnavailable` once every machine can run the sandbox. Each is cited to Anthropic's settings reference, with the Codex equivalent (`managed_allowed_domains_only` under `[network_proxy]`, one switch for both allowlist settings) and the gap (Codex documents nothing like `failIfUnavailable`). The preset still leaves all three off.
