# @johndfowler/burgee

[burgee](https://github.com/johndfowler/burgee#readme) is a host-agnostic blast-radius gate for coding agents: an Agent Client Protocol (ACP) proxy for fx, `burgee hook` for Claude Code and Codex, and an experimental `burgee acs` Guardian. Before your coding agent does something, burgee checks how much damage it could do, and stops it past a limit you set. Scoring is deterministic and offline; no model ever decides a tier. Tested live with the fx coding agent (0.0.19 and 0.0.20) only; the Claude Code and Codex hooks are tested offline against the real CLIs.

This package is the `burgee` command. It depends on [`@johndfowler/burgee-core`](https://github.com/johndfowler/burgee/tree/main/packages/core), the scoring rules.

## Install

With Node.js 22 or newer, install the gate in your project. npm installs the matching core automatically.

```sh
npm install @johndfowler/burgee
./node_modules/.bin/burgee --version
```

For the `burgee` command on your PATH, use `npm install -g @johndfowler/burgee` or `brew install johndfowler/tap/burgee`. The unscoped npm package `burgee` belongs to another project.

Both packages first appeared on npm at 1.1.0. That version has GitHub attestations for the [release tarballs](https://github.com/johndfowler/burgee/blob/main/docs/VERIFY.md#install-from-release-tarballs) but no npm provenance. Later releases will include [npm provenance once trusted publishing is enabled](https://github.com/johndfowler/burgee/blob/main/docs/VERIFY.md#npm).

## Use

```sh
burgee -- fx acp --ask
burgee --help
```

Settings, tiers, the decision ledger, the self-check, and limits: the [root README](https://github.com/johndfowler/burgee#readme). License: MIT.
