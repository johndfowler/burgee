# @johndfowler/burgee

[burgee](https://github.com/johndfowler/burgee#readme) is a host-agnostic blast-radius gate for coding agents: an Agent Client Protocol (ACP) proxy for fx, `burgee hook` for Claude Code and Codex, and an experimental `burgee acs` Guardian. Before your coding agent does something, burgee checks how much damage it could do, and stops it past a limit you set. Scoring is deterministic and offline; no model ever decides a tier. Tested live with the fx coding agent (0.0.19 and 0.0.20) only; the Claude Code and Codex hooks are tested offline against the real CLIs.

This package is the `burgee` command. It depends on [`@johndfowler/burgee-core`](https://github.com/johndfowler/burgee/tree/main/packages/core), the scoring rules.

## Install

With Homebrew (from 1.0.0): `brew install johndfowler/tap/burgee`.

From npm (from 1.2.0): `npm i -g @johndfowler/burgee`. Node.js 22 or newer.

Or install both release tarballs (or tarballs you packed from a clone with `pnpm pack`) in one command:

```sh
npm install ./johndfowler-burgee-core-X.Y.Z.tgz ./johndfowler-burgee-X.Y.Z.tgz
npx burgee --version
```

Installing the gate's tarball alone fails, because npm then looks for `@johndfowler/burgee-core` on the registry. Full steps: [Install from release tarballs](https://github.com/johndfowler/burgee/blob/main/docs/VERIFY.md#install-from-release-tarballs).

Check a download before you install it: [docs/VERIFY.md](https://github.com/johndfowler/burgee/blob/main/docs/VERIFY.md) (`sha256sum -c SHA256SUMS`, then `gh attestation verify`). That proves where the file was built, not that the code is safe.

## Use

```sh
burgee -- fx acp --ask
burgee --help
```

Settings, tiers, the decision ledger, the self-check, and limits: the [root README](https://github.com/johndfowler/burgee#readme). License: MIT.
