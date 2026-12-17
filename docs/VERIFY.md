# Check that a burgee download is the real one

burgee carries its author's name, so every release can be checked: that the file you downloaded is byte for byte the one the release built, and that it was built by this repository's release workflow from a specific commit. This page says how, and what each check does and does not prove.

## What a release has

From the first release made after 2026-12-11, a version tag (`vX.Y.Z`) runs [`.github/workflows/release.yml`](https://github.com/johndfowler/burgee/blob/main/.github/workflows/release.yml), which attaches these files to the GitHub Release for that tag:

| File | What it is |
| --- | --- |
| `johndfowler-burgee-X.Y.Z.tgz` | The gate (`@johndfowler/burgee`), packed with `pnpm pack`. |
| `johndfowler-burgee-core-X.Y.Z.tgz` | The scoring core (`@johndfowler/burgee-core`), packed the same way. |
| `johndfowler-burgee-X.Y.Z.cdx.json`, `johndfowler-burgee-core-X.Y.Z.cdx.json` | A CycloneDX software bill of materials (SBOM) per package, from `pnpm sbom`: what each one depends on at run time. |
| `johndfowler-burgee-X.Y.Z.spdx.json`, `johndfowler-burgee-core-X.Y.Z.spdx.json` | The same list in SPDX 2.3, also from `pnpm sbom`, for tools that read SPDX. The release build checks that both SBOMs name the package and version and list the same dependencies (`scripts/check-sboms.mjs`). From the first release after 2026-12-14; earlier releases have only the CycloneDX files. |
| `burgee.rb` | The Homebrew formula for this release: the URLs and SHA-256 of the two tarballs above ([Homebrew](#homebrew)). |
| `SHA256SUMS` | The SHA-256 of each file above. |

Each tarball, SBOM, and `burgee.rb` also has a build provenance attestation: a signed statement, in the [SLSA provenance](https://slsa.dev/spec/v1.0/provenance) format, that names the file's SHA-256, this repository, the workflow, and the commit it ran on. It is signed without any stored key ("keyless"): GitHub gives the release workflow's publish job a short-lived identity token (that job never checks out or installs anything; it signs the files the read-only build job made, after re-checking `SHA256SUMS`), [Sigstore](https://www.sigstore.dev/) issues a certificate for that one job, and the signature is recorded in Sigstore's public transparency log. No signing key, token, or secret is kept in this repository, its Actions settings, or anywhere else.

Releases made before then (0.4.0 and earlier) have none of these files. From 0.5.0 on, the same tag also pushes a container image to GHCR. Once npm trusted publishing is switched on, it also publishes to npm. Both are checked below. Homebrew is published from 1.0.0 on. On npm, `@johndfowler/burgee` and `@johndfowler/burgee-core` 1.2.0 are published by hand, without npm provenance. How each channel is fed: [RELEASING.md](RELEASING.md).

## Check a download

You need the [GitHub CLI](https://cli.github.com) (`gh`, 2.49 or newer). Replace `X.Y.Z` with the version.

```sh
gh release download vX.Y.Z --repo johndfowler/burgee --dir burgee-vX.Y.Z
cd burgee-vX.Y.Z

# 1. The files match the checksums the release wrote.
sha256sum -c SHA256SUMS                # macOS: shasum -a 256 -c SHA256SUMS

# 2. Each file was built by this repository's release workflow, from that tag.
#    (Before the SPDX files were added, leave out *.spdx.json.)
for f in *.tgz *.cdx.json *.spdx.json burgee.rb; do
  gh attestation verify "$f" --repo johndfowler/burgee \
    --signer-workflow johndfowler/burgee/.github/workflows/release.yml \
    --source-ref refs/tags/vX.Y.Z --deny-self-hosted-runners
done

# 3. The commit that was built is on main (prints "identical" or "behind").
commit="$(gh attestation verify johndfowler-burgee-X.Y.Z.tgz --repo johndfowler/burgee \
  --signer-workflow johndfowler/burgee/.github/workflows/release.yml \
  --source-ref refs/tags/vX.Y.Z --deny-self-hosted-runners \
  --format json --jq '.[0].verificationResult.signature.certificate.sourceRepositoryDigest')"
gh api "repos/johndfowler/burgee/compare/main...$commit" --jq .status
```

All three must pass. `sha256sum -c` prints `OK` per file; `gh attestation verify` prints `✓ Verification succeeded!` and the commit the workflow ran on; step 3 prints `identical` or `behind`. If any fails (step 3 printing `ahead` or `diverged` means the commit is not on `main`), do not use the file, and please report it ([SECURITY.md](https://github.com/johndfowler/burgee/blob/main/SECURITY.md)).

Pin both flags. `--signer-workflow` alone accepts a file built from any ref by a workflow at that path; `--source-ref` ties it to the tag you asked for. Step 3 matters because the release workflow's own "is the tag on `main`" check runs from the tagged commit, so whoever controls that commit controls that check too.

Step 1 alone only shows the files agree with a `SHA256SUMS` from the same place, so anyone who could replace the files could replace that file too. Step 2 is the check that ties the bytes to this repository.

## Install from release tarballs

Both packages are on npm (1.2.0), but installing from the tarballs keeps you to the bytes you just checked. The gate (`@johndfowler/burgee`) depends on the core (`@johndfowler/burgee-core`). npm could fetch the core from the registry, but giving npm both tarballs in one command keeps both to the checked bytes. You need Node.js 22 or newer.

```sh
# In your project (after the checks above pass):
npm install ./burgee-vX.Y.Z/johndfowler-burgee-core-X.Y.Z.tgz \
            ./burgee-vX.Y.Z/johndfowler-burgee-X.Y.Z.tgz
npx burgee --version     # prints X.Y.Z
npx burgee --help

# Or install the command for your user:
npm install -g ./burgee-vX.Y.Z/johndfowler-burgee-core-X.Y.Z.tgz \
               ./burgee-vX.Y.Z/johndfowler-burgee-X.Y.Z.tgz
burgee --version
```

npm records both as `file:` dependencies in your `package.json` and fetches the gate's other dependencies from the registry as usual. Installing the gate's tarball alone fails (`ENOTCACHED` offline, or a 404 for `@johndfowler/burgee-core` online), because npm then looks for the core on the registry.

No release has these tarballs yet (see above). To try the same steps today, pack them from a clone:

```sh
pnpm install && pnpm --filter @johndfowler/burgee-core --filter @johndfowler/burgee build
pnpm --filter @johndfowler/burgee-core --filter @johndfowler/burgee pack --pack-destination ./burgee-pack
```

`pnpm pack` writes the core's real version in place of `workspace:*`, so the packed gate asks for `@johndfowler/burgee-core` at the same version. Tested on 2026-12-11 with 0.4.0 tarballs packed this way, Node.js 22 and npm 10.9: both the project install and `npm install -g` (into a temporary prefix) installed, and `burgee --version` printed `0.4.0`. A packed tarball you built yourself has no attestation; the checks above apply to release files only. [`packages/proxy/test/packaging.test.ts`](https://github.com/johndfowler/burgee/blob/main/packages/proxy/test/packaging.test.ts) packs both packages in CI and fails if either tarball lacks `README.md` or `LICENSE` or still names a `workspace:` dependency.

## What this proves, and what it does not

**It proves:**

- The file you hold has the same SHA-256 as the file the release workflow built.
- That workflow ran in `johndfowler/burgee`, from the file `.github/workflows/release.yml`, on GitHub-hosted runners, for the tag you named, at the commit `gh attestation verify` prints. You can read that exact commit on GitHub.
- The signature was made while that job ran, and it is in a public transparency log, so it cannot be quietly backdated.

**It does not prove:**

- **That the code is safe, correct, or free of bugs.** Provenance says where a file came from, not what it does. burgee's limits are in the [README](https://github.com/johndfowler/burgee/blob/main/README.md#limits-and-threat-model) and the [threat model](threat-model.md).
- **That the maintainer's account was not taken over.** Someone holding the maintainer's GitHub session or a token with enough scope can push a tag and run this same workflow, and the result verifies like a real release. Provenance proves where a file was built, not who asked for it.
- **That the person you trust wrote every line.** It shows which commit was built. Who wrote that commit, and who reviewed it, is in the repository's history, not in the attestation.
- **That nothing upstream was compromised.** A dependency, a GitHub Action, the runner, GitHub, or Sigstore could in principle be compromised. Every action in the workflow is pinned to a full commit SHA ([DEPENDENCIES.md](https://github.com/johndfowler/burgee/blob/main/DEPENDENCIES.md)), and the SBOM lists the dependencies, but neither one vouches for them.
- **Anything about a file that has no attestation**, including anything built locally from a clone. Build from source when you want to read what you run.

## The container image

Each release tag from 0.5.0 on pushes `ghcr.io/johndfowler/burgee:X.Y.Z` with a build provenance attestation. From 0.5.1 on, the attestation is stored beside the image in the registry as well as in GitHub's attestation store (add `--bundle-from-oci` to check the registry copy). For 0.5.0 it is in GitHub's attestation store only (the release workflow logged out of the registry before the attest step), which is where `gh attestation verify` looks by default, so the command below works for 0.5.0 too. The image is distroless (no shell), runs as the unprivileged user 65532, and needs no network to run. Check it before you run it (`gh` 2.49 or newer, signed in to GitHub):

```sh
gh attestation verify oci://ghcr.io/johndfowler/burgee:X.Y.Z --repo johndfowler/burgee \
  --signer-workflow johndfowler/burgee/.github/workflows/release.yml \
  --source-ref refs/tags/vX.Y.Z --deny-self-hosted-runners

# Then run it by the digest that check printed, so what runs is what was checked:
docker run --rm --network none ghcr.io/johndfowler/burgee@sha256:<digest> --version
```

To check a ledger in the current folder: `docker run --rm --network none -v "$PWD:/work:ro" ghcr.io/johndfowler/burgee@sha256:<digest> --verify-ledger /work/session.ledger.jsonl`. The image holds burgee only, not fx; to gate an agent inside a container, build your own image `FROM` this one with the agent added. Step 3 above (the commit is on `main`) applies to the image too: take `sourceRepositoryDigest` from the same command with `--format json`.

## npm

On npm, `@johndfowler/burgee` and `@johndfowler/burgee-core` 1.2.0 are published (by hand, on 2026-12-16, without npm provenance); install the gate with `npm i -g @johndfowler/burgee`. The core's first version, 1.1.0, was published by hand on 2026-12-15 (its SHA-512 matches the release tarball; no npm provenance). Ignore `0.0.0-stage`, an empty placeholder left by npm's staged publishing. From the first tag after npm trusted publishing is switched on ([RELEASING.md](RELEASING.md#npm)), the release workflow publishes `@johndfowler/burgee-core` and `@johndfowler/burgee` from the same tarballs it attaches to the release, with `npm publish --provenance` and no stored npm token. Only these two scoped names are this project; `npm i burgee` installs an unrelated one.

```sh
npm install @johndfowler/burgee        # or: npm install -g @johndfowler/burgee
npm audit signatures                   # in that project: checks registry signatures and provenance attestations
npm view @johndfowler/burgee@X.Y.Z dist.attestations.provenance
```

`npm audit signatures` should report verified registry signatures and verified attestations for both packages. The package page on npmjs.com also shows a Provenance section naming this repository, `release.yml`, and the commit. The first version of each package on npm is published by hand once (npm needs a package to exist before trusted publishing can be set up), so that version has no npm provenance; its release tarball still has the attestation above.

## Homebrew

Published from 1.0.0 on: `brew install johndfowler/tap/burgee`. The formula comes from the tap repository `johndfowler/homebrew-tap`; each release attaches the same `burgee.rb`, listed in `SHA256SUMS` and attested, so you can compare the tap's copy with it:

```sh
gh release download vX.Y.Z --repo johndfowler/burgee --pattern burgee.rb --dir burgee-formula
diff burgee-formula/burgee.rb "$(brew --repository johndfowler/tap)/Formula/burgee.rb" && echo same
```

The formula pins the SHA-256 of both release tarballs, so Homebrew refuses a tarball that differs from the one the release built. It installs them with Homebrew's `node` and npm (install scripts off); the gate's other dependencies come from the npm registry at install time.

## The commits themselves

Commits and tags in this repository are not signed with a personal GPG or SSH key, on purpose: no long-lived signing key is kept anywhere, so there is none to steal. Changes land on `main` through pull requests, with CI and CodeQL run on each. The release attestation above is the signature that covers what you download.
