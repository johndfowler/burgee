# Releasing burgee: the install channels

A version tag (`vX.Y.Z`, on `main`) runs [`.github/workflows/release.yml`](https://github.com/johndfowler/burgee/blob/main/.github/workflows/release.yml). How a release is made, step by step, is in [CONTRIBUTING.md](https://github.com/johndfowler/burgee/blob/main/CONTRIBUTING.md#how-a-release-is-made); how anyone checks what it produced is in [VERIFY.md](VERIFY.md). This page covers the three install channels the workflow feeds and the one-time setup each one needs outside this repository. No channel uses a stored secret, deploy key, or personal access token.

| Channel | What the tag does | Needs once |
| --- | --- | --- |
| GitHub Release | Tarballs, SBOMs, `burgee.rb`, and `SHA256SUMS`, with a build provenance attestation, on a draft release. | Nothing. |
| Container (`ghcr.io/johndfowler/burgee`) | Pushes `ghcr.io/johndfowler/burgee:X.Y.Z` with a build provenance attestation in GitHub's attestation store and beside the image in the registry. For 0.5.0 the attestation is in GitHub's attestation store only. | Check the package is public after the first push (done for 0.5.0: public). |
| npm (`@johndfowler/burgee`, `@johndfowler/burgee-core`) | Publishes both tarballs with `npm publish --provenance --access public` through npm trusted publishing. Skipped until switched on. | Set up trusted publishing on npm, then switch it on. |
| Homebrew (`johndfowler/tap`) | Writes `burgee.rb` for the release's tarballs and attaches it to the release. | Done 2026-12-14: the tap repository exists and its scheduled workflow copies the formula in after each release is published. |

## Container image

The read-only build job makes the image (a `pnpm deploy` of `@johndfowler/burgee` from the lockfile, then `docker build --network none` on base images pinned by digest) and runs it once with no network. A second job, with `packages: write` and no checkout or install, re-checks the saved image's SHA-256, pushes it with `skopeo` using the job's own `GITHUB_TOKEN`, attests the digest it pushed (the registry login stays valid until the attest step has pushed the attestation beside the image), then logs out. Every pull request builds and runs the image too (the `image` job in [`ci.yml`](https://github.com/johndfowler/burgee/blob/main/.github/workflows/ci.yml)), without pushing.

**Once, after the first tag:** GitHub creates the `burgee` package under the `johndfowler` account on the first push, linked to this repository by the image's `org.opencontainers.image.source` label. Open it at github.com/users/johndfowler/packages/container/package/burgee and, if it shows as private, change its visibility to public (Package settings, Danger zone). Later pushes keep that setting.

Only `X.Y.Z` is pushed; there is no `latest` tag. Pin a version or a digest.

## npm

The `npm` job holds only `id-token: write`. It takes the tarballs the build job packed (the same bytes attached to the release), re-checks `SHA256SUMS`, and runs `npm publish <tarball> --provenance --access public` for the core and then the gate, with the npm CLI bundled with Node.js 24 (trusted publishing needs npm 11.5.1 or newer; the job checks). npm exchanges the job's OIDC token for a short-lived publish credential, so there is no `NPM_TOKEN`. A version npm already has is skipped, so a rerun finishes a half-done publish.

The job runs only when the repository variable `BURGEE_NPM_TRUSTED_PUBLISHING` is `true`. Until then it shows as skipped and nothing reaches npm.

**Once, to turn it on** (the maintainer, on npmjs.com and in this repository's settings):

1. npm attaches a trusted publisher to a package that already exists, so publish each package once by hand: after the first release with tarballs is out and its files pass [VERIFY.md](VERIFY.md), run `npm publish johndfowler-burgee-core-X.Y.Z.tgz --access public`, then the same for `johndfowler-burgee-X.Y.Z.tgz`, from your own machine with two-factor authentication. Those two versions have no npm provenance; their release tarballs still have the GitHub attestation.
2. On npmjs.com, for each of `@johndfowler/burgee-core` and `@johndfowler/burgee`: Settings, Trusted publishing, GitHub Actions, with owner `johndfowler`, repository `burgee`, workflow file `release.yml`, and no environment.
3. Optional and recommended, on the same page: set publishing access to require two-factor authentication and disallow tokens, so only the trusted publisher and you (with 2FA) can publish.
4. In this repository: Settings, Secrets and variables, Actions, Variables, add `BURGEE_NPM_TRUSTED_PUBLISHING` with the value `true`. It is a plain variable, not a secret.

Once step 4 is done, every later tag's `npm` job publishes with provenance. Never publish under the unscoped name `burgee`; it belongs to an unrelated project.

## Homebrew

`packaging/homebrew/gen-formula.mjs` fills [`burgee.rb.template`](https://github.com/johndfowler/burgee/blob/main/packaging/homebrew/burgee.rb.template) with the version and the SHA-256 of the two release tarballs. The formula depends on Homebrew's `node` and installs both tarballs in one `npm install --global` into its own prefix, with install scripts off. The release attaches `burgee.rb`, listed in `SHA256SUMS` and covered by the attestation.

Writing the formula into a second repository from the release workflow would need a token that can push there, and this repository keeps no stored token. So the tap pulls instead: its own scheduled workflow ([`packaging/homebrew/tap/update-formula.yml`](https://github.com/johndfowler/burgee/blob/main/packaging/homebrew/tap/update-formula.yml)) downloads `burgee.rb` from the latest published release, checks it with `gh attestation verify` (signed by this repository's `release.yml` on that tag) and against `SHA256SUMS`, and commits it with the tap's own `GITHUB_TOKEN`. No secret in either repository.

**Once (done 2026-12-14):** create the public repository `johndfowler/homebrew-tap` (MIT license) and copy in the files listed in [`packaging/homebrew/tap/README.md`](https://github.com/johndfowler/burgee/blob/main/packaging/homebrew/tap/README.md) (the workflow and the tap's README), then run the workflow once from its Actions tab. Homebrew maps `brew install johndfowler/tap/burgee` to `github.com/johndfowler/homebrew-tap`, file `Formula/burgee.rb`.

**By hand, if the tap's workflow is not set up yet** (each release, after it is published) (a draft's files cannot be downloaded by the public, so the formula's URLs only work once it is published):

```sh
gh release download vX.Y.Z --repo johndfowler/burgee --pattern burgee.rb --pattern SHA256SUMS --dir /tmp/burgee-formula
(cd /tmp/burgee-formula && grep ' burgee.rb$' SHA256SUMS | sha256sum -c -)
cp /tmp/burgee-formula/burgee.rb <your clone of homebrew-tap>/Formula/burgee.rb
# commit "burgee X.Y.Z", push, then check it:
brew install johndfowler/tap/burgee && burgee --version
```

## Docs site

[`docs/_config.yml`](https://github.com/johndfowler/burgee/blob/main/docs/_config.yml) lets GitHub Pages publish this folder as a static site with its built-in Jekyll: free, no workflow, no added dependency. `docs/README.md` is the home page, and links between `.md` files become links between pages. Links that leave `docs/` (to the repository's README, CHANGELOG, or source files) are written as full github.com links, so they work both on the site and on GitHub; a relative `../` link would point outside the site and fail there. The site on `main` describes the latest 1.x release; each release tag keeps the docs it shipped with. GitHub Pages has no built-in search; the site points to GitHub's code search for that.

**Once, to publish** (the maintainer, in this repository's settings; done 2026-12-15, the site is [johndfowler.github.io/burgee](https://johndfowler.github.io/burgee/)): Settings, Pages, Source "Deploy from a branch", branch `main`, folder `/docs`. For a custom domain such as `docs.burgee.dev`: verify the domain for the account first (account Settings, Pages, Add a domain), so no other GitHub account can claim it, then add a `CNAME` record at the DNS host pointing at `johndfowler.github.io`, enter the domain under the repository's Settings, Pages, Custom domain, and turn on Enforce HTTPS once the certificate is issued.

