# Homebrew tap for burgee (files to copy into johndfowler/homebrew-tap)

These files are the starting contents of the public tap repository `johndfowler/homebrew-tap`. They are kept here so
the tap's workflow is reviewed with burgee's code; nothing in this folder runs from the burgee repository.

| File here | Path in the tap |
|---|---|
| [`update-formula.yml`](update-formula.yml) | `.github/workflows/update-formula.yml` |
| [`tap-README.md`](tap-README.md) | `README.md` |

How it works: once a day (or on demand), the tap's own workflow downloads `burgee.rb` and `SHA256SUMS` from burgee's
latest GitHub release, checks the formula's build provenance with `gh attestation verify` (it must be signed by
burgee's `release.yml` on the release's own tag) and its line in `SHA256SUMS`, and commits `Formula/burgee.rb` with the
tap's own `GITHUB_TOKEN` when it changed. burgee holds no token for the tap, and the tap holds no secret.

Then: `brew install johndfowler/tap/burgee`.
