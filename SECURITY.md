# Security

burgee is a permission gate. If you find a way to get an action past it that the rules say should stop, that is a security bug, and I want to hear about it. What burgee defends against, and what it does not, is written down in [docs/threat-model.md](docs/threat-model.md).

## Report a bypass

Please don't open a public issue for a way past the gate. Use GitHub's private reporting: **Security → Report a vulnerability** on this repository ([direct link](https://github.com/johndfowler/burgee/security/advisories/new)).

The most useful report is one I can replay. Include, if you can:

- the burgee version (`burgee --version`, or the commit) and the agent and its version (for example fx 0.0.20);
- the command or tool call, as the agent sent it (remove anything private first);
- what burgee decided (the tier and signals; `pnpm drill -- --verbose` or `scoreToolCall` from `packages/core` shows them), and what you expected;
- if the bypass needs more than one step, each step in order, and which ones ran.

The best form is a drill case: a JSON entry like the ones in [`packages/core/drill/attack-chains.json`](packages/core/drill/attack-chains.json), with each step and the tier it should get. If the fix lands, the case stays in the corpus so the bypass cannot come back, with credit to you unless you would rather not.

## What happens next

- **Within 14 days** I acknowledge the report, usually much sooner. Bypasses come before anything else. This is a one-person project, so a fix can take longer than the acknowledgement, and I'll keep you posted in the advisory.
- Once I confirm it, I fix it on `main`, add the case to the drill corpus or the tests, and publish a GitHub security advisory (with a CVE when one is warranted).
- The release notes in [CHANGELOG.md](CHANGELOG.md) name every fixed vulnerability by its advisory or CVE ID.
- Please keep the details private until the fix is out. If a report turns out not to be a vulnerability, I'll say why.

## In scope

- **An action that lands on a lower tier than the rules say.** For example, a way to read `.env`, print a token, or delete outside the workspace that scores tier 1 or 2; a disguise (quoting, encoding, a wrapper, a nested shell, a script written earlier) that drops a dangerous step's tier.
- **A way to make burgee answer "allow" when it should ask or refuse:** a malformed request, an odd option list, a race between two requests, a lost budget, a session that should have been stopped.
- **A way past the session rules:** a secret read that does not set the taint, or a network step after one that is not refused.
- **A way for the remote scorer, or anyone between you and it, to lower a tier.**
- **Anything private in burgee's spans or logs:** a command, a path, an argument, a key.
- **A way for the agent to change burgee's settings, trace file, or process** without that step being tier 3.
- **A way to change burgee's settings or program files after start without the self-check noticing** before the next decision (see the README's Self-check section). A change by the same operating-system user is a known limit; getting past the check is not.

## Not in scope

These are known limits, written down in [docs/threat-model.md](docs/threat-model.md) and the README's [Limits](README.md#limits-and-threat-model):

- burgee isn't a sandbox. An allowed command runs with the agent's full rights.
- fx in full-access mode never asks, so burgee never sees anything.
- Actions the agent runs without asking (fx's own allow rules, reads inside the workspace). burgee audits these after the fact.
- A recursive search for a word that is not secret-shaped (`grep -r localhost .`) is not treated as reading a secret.
- A person saying yes to a tier 2 question they shouldn't have.
- The known gaps listed in the threat model (other agents' config files beyond the ones the threat model lists, a metadata address behind another DNS name). They are already known; a new way past the gate is still in scope. For other agents' instruction files (`AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `GEMINI.md`, Copilot instructions and the rest the README lists), burgee sees only writes made in a tool call it scores, by shell, an edit tool, or a PowerShell or cmd writer: a file the agent writes through its own built-in feature without such a call (a memory command, for one), a lower-case name on a case-insensitive disk, and other tools' instruction files are not seen, and what a PowerShell writer or a whole-file copy puts in the file is not read. From the Modat and CERT.PT and Five Eyes Appendix B drills: a whole backup snapshot restored to a web-served folder without naming a secret file, an LSASS dump by process number (`procdump -ma 720`, `createdump`, `sqldumper`), SQL run from a file (`sqlcmd -i`), a URL to an address other than a cloud metadata address inside another request (server-side request forgery to an internal or third-party host), and uploads to a shared store burgee does not read as a registry (cloud bucket copies, `skopeo copy`, `az artifacts`, `aws codeartifact`), which ask only because the program or path is unrecognized (and, after a secret read, still ask rather than being refused, since burgee does not know they reach the network). For the opt-in budget state file (`budget.stateFile`): no clock or period rollover, reservations that never expire, a file reset by someone outside burgee who can write its folder, a lock left by a killed burgee, and network file systems (see the threat model's known gaps).

If you think one of these limits is drawn in the wrong place, that is worth a public issue.

## Official sources

- The only code is [github.com/johndfowler/burgee](https://github.com/johndfowler/burgee). Release files come only from its Releases page, with attestations.
- On npm, `@johndfowler/burgee-core` is published from 1.1.0; the gate, `@johndfowler/burgee`, is not on npm yet. Only those two scoped names are this project. Ignore `0.0.0-stage`, an empty placeholder left by npm's staged publishing. **`npm i burgee` and `npx burgee` install an unrelated project** that also ships a `burgee` command.
- The container image is `ghcr.io/johndfowler/burgee` only, published from 0.5.0 on. Homebrew is the tap `johndfowler/tap` (repository `johndfowler/homebrew-tap`) only, published from 1.0.0 on.
- The docs site is [docs.burgee.dev](https://docs.burgee.dev/) only, published by GitHub Pages from `docs/` on `main` of this repository. The earlier address, [johndfowler.github.io/burgee](https://johndfowler.github.io/burgee/), redirects there. The project's home page is [burgee.dev](https://burgee.dev/); it hosts no downloads.
- There is no Discord, app download, or binary anywhere else.
- I never ask you to authorize an app, install a browser extension, or follow a link outside github.com, the docs site, and burgee.dev, in an issue, a comment, or an email. A "security alert" that does is not from this project; please report it here privately.

## Check a download

Release files from 0.5.0 on come with `SHA256SUMS` and a keyless build provenance attestation. Pin the workflow file and the tag when you check one, and then check that the commit it names is on `main`:

```sh
gh attestation verify FILE --repo johndfowler/burgee \
  --signer-workflow johndfowler/burgee/.github/workflows/release.yml \
  --source-ref refs/tags/vX.Y.Z --deny-self-hosted-runners
```

[docs/VERIFY.md](docs/VERIFY.md) has every step, and what they do and do not prove. A file that fails the check is worth a private report.

## Supported versions

| Version | Gets fixes |
| --- | --- |
| 1.1.x | Yes. Fixes land on `main` and ship in the next release. |
| 1.0.x and older | No. Upgrade to 1.1: 1.x keeps settings schema version 1 and the public API ([docs/UPGRADING.md](docs/UPGRADING.md), [docs/API.md](docs/API.md)). |

The latest minor release gets fixes; there are no backport branches. On npm only `@johndfowler/burgee-core` is published so far (from 1.1.0).
