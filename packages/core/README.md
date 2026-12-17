# @johndfowler/burgee-core

The scoring core of [burgee](https://github.com/johndfowler/burgee#readme): pure, deterministic blast-radius scoring, shell command reading, command mapping, session memory, and authority budget rules. Zero runtime dependencies. It never calls a model or the network, never reads the environment, and never uses the clock or randomness ([purity test](https://github.com/johndfowler/burgee/blob/main/packages/core/test/purity.test.ts)).

Most people want the gate, [`@johndfowler/burgee`](https://github.com/johndfowler/burgee/tree/main/packages/proxy), which depends on this package. Use the core alone to score actions in your own code.

## Install

From 1.1.0 the core is on npm (published by hand, so 1.1.0 has no npm provenance; its SHA-512 matches the release tarball). Node.js 22 or newer.

```sh
npm install @johndfowler/burgee-core
```

Or install it from the release tarball (or one you packed from a clone with `pnpm pack`): `npm install ./johndfowler-burgee-core-X.Y.Z.tgz`.

The gate is on npm too: `npm i -g @johndfowler/burgee` (from 1.2.0). To install both from release tarballs instead, give npm both in one command; see [Install from release tarballs](https://github.com/johndfowler/burgee/blob/main/docs/VERIFY.md#install-from-release-tarballs).

Check a download before you install it: [docs/VERIFY.md](https://github.com/johndfowler/burgee/blob/main/docs/VERIFY.md) (`sha256sum -c SHA256SUMS`, then `gh attestation verify`). That proves where the file was built, not that the code is safe.

## More

Tiers, signals, rules, and limits: the [root README](https://github.com/johndfowler/burgee#readme). License: MIT.
