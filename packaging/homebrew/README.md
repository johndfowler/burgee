# Homebrew formula

`burgee.rb.template` is the formula for `brew install johndfowler/tap/burgee`. `gen-formula.mjs` fills in the version
and the SHA-256 of the two release tarballs it installs (`@johndfowler/burgee` and `@johndfowler/burgee-core`).
The formula depends on Homebrew's `node` and installs both tarballs with npm in one command; the gate's other
dependencies come from the npm registry.

The release workflow runs the generator on the packed tarballs and attaches `burgee.rb` to the GitHub Release, listed
in `SHA256SUMS` and covered by the release's build provenance attestation. How it reaches the tap is in
[docs/RELEASING.md](../../docs/RELEASING.md).

To try the generator on tarballs packed from a clone:

```sh
pnpm --filter @johndfowler/burgee-core --filter @johndfowler/burgee pack --pack-destination ./burgee-pack
node packaging/homebrew/gen-formula.mjs --version "$(node -p "require('./packages/proxy/package.json').version")" --dir ./burgee-pack
```
