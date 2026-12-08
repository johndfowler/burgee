# Security

burgee is a permission gate. If you find a way to get an action past it that the rules say should stop, that's a security bug, and I'd like to hear about it.

## Report a problem

Please don't open a public issue for a security problem. Use GitHub's private reporting instead: **Security → Report a vulnerability** on this repository ([direct link](https://github.com/johndfowler/burgee/security/advisories/new)).

Include, if you can:

- the burgee version (`burgee --version`) and the agent and its version (for example fx 0.0.19)
- the permission request burgee received (remove anything private first), or the command that should have scored higher
- what burgee decided, and what you expected

I'll reply as soon as I can, and credit you in the fix unless you'd rather I didn't.

## In scope

- An action that scores a lower tier than the rules in README.md say it should (for example, a way to delete outside the workspace that lands in tier 1).
- A way to make burgee answer "allow" when it should refuse or ask: a malformed request, an odd option list, a race between two requests, a lost budget.
- A way for the remote scorer, or anyone between you and it, to lower a tier.
- Anything private in burgee's spans or logs: a command, a path, an argument, a key.

## Not in scope

These are known limits, written down in README.md ("Limits and threat model"):

- burgee isn't a sandbox. An allowed command runs with the agent's full rights.
- fx in full-access mode never asks, so burgee never sees anything.
- Actions the agent runs without asking (fx's own allow rules, reads inside the workspace).
- A person saying yes to a tier 2 question they shouldn't have.

## Supported versions

Only the latest release gets fixes.
