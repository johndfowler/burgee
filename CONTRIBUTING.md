# Contributing to burgee

burgee is a permission gate for coding agents: before fx acts, it scores how much damage the step could do, by fixed written rules, and lets it run, asks you, or refuses it. The [README](README.md) explains what it does and where it stops; [docs/threat-model.md](docs/threat-model.md) says what it defends against.

This is a one-person project, and outside help is welcome. Everything below happens in public on GitHub, in English.

Everyone who takes part, in issues, pull requests, and reviews, agrees to follow the [Code of Conduct](CODE_OF_CONDUCT.md) (Contributor Covenant 2.1). Report conduct concerns privately to [conduct@burgee.dev](mailto:conduct@burgee.dev); a way past the gate still goes through [SECURITY.md](SECURITY.md).

## Before you open a pull request

- For anything bigger than a small fix, open an issue first, so we can agree it is wanted before you spend time on it.
- Fill in the pull request template. A pull request without a reason, without tests for new behavior, or that changes many unrelated things at once will be closed with a note. Mass-generated changes (formatting sweeps, typo bots, unrequested rewrites) are not accepted.
- Every change is reviewed by the maintainer ([`.github/CODEOWNERS`](.github/CODEOWNERS)) and needs green checks before it lands.

## Get burgee

To use burgee, install it with npm (`npm install -g @johndfowler/burgee`), Homebrew (`brew install johndfowler/tap/burgee`) or from the release tarballs ([docs/VERIFY.md](docs/VERIFY.md#install-from-release-tarballs)). To work on it, clone the repository and build it:

```sh
git clone https://github.com/johndfowler/burgee.git
cd burgee
pnpm install
pnpm build
```

[docs/local-development.md](docs/local-development.md) covers every package and example. Releases are listed on the [Releases page](https://github.com/johndfowler/burgee/releases) and in [CHANGELOG.md](CHANGELOG.md).

## Report a bug or ask for a feature

Open a [GitHub issue](https://github.com/johndfowler/burgee/issues/new). Issues are public and searchable, so they also serve as the archive of reports and answers.

- **A bug:** say what you ran (the command or tool call, with anything private removed), what burgee decided (the tier and signals; `pnpm drill -- --verbose` or `scoreToolCall` from `packages/core` shows them), what you expected, and the burgee version (`burgee --version` or the commit).
- **A feature or a rule change:** say what you want burgee to do and why. A rule that would lower a tier needs a strong reason; see "What a change must meet" below.
- **A way past the gate is a security bug.** Do not open a public issue for it. Follow [SECURITY.md](SECURITY.md) and use GitHub's private reporting.

I aim to acknowledge every bug report and feature request, even when the answer is "not now".

## Versioning and the public API

From 1.0.0 burgee follows Semantic Versioning. Removing or renaming an export, a CLI flag, a `burgee.json` key, a ledger or event field, a span attribute, or an exit code is breaking and waits for 2.0. A rule that makes burgee stricter ships in a minor release; loosening a tier 3 step never ships. The exported names are frozen by a snapshot test: after an intended change, run `node scripts/api-surface.mjs --write` and say why in the pull request. Details: [docs/API.md](docs/API.md).

## Propose a change

Changes come in as pull requests against `main`:

1. Fork the repository and make a branch.
2. Make the change, with tests (below).
3. Run the checks locally: `pnpm build && pnpm typecheck && pnpm test && pnpm drill && scripts/golden.sh --check`.
4. Open a pull request. Say what changed and why, and link the issue if there is one.

Continuous integration runs the full suite on Node.js 22, 24, and 26 (`.github/workflows/ci.yml`), checks `pnpm-lock.yaml` against CISA's Known Exploited Vulnerabilities catalog (the `kev` job, `scripts/kev-check.mjs`, which needs the network; `.github/workflows/kev-daily.yml` also runs it on `main` once a day), checks every locked version against the OSV advisory database (`.github/workflows/osv.yml`, on every pull request, on push to `main`, and once a day; an advisory that does not apply goes in `osv-scanner.toml` with a reason and an end date), checks every npm package's registry signature and, where there is one, its provenance attestation (the `signatures` job: `pnpm audit signatures` and `npm audit signatures`), CodeQL analyzes every pull request (`.github/workflows/codeql.yml`), and zizmor checks the workflows and Dependabot settings (`.github/workflows/zizmor.yml`). A pull request lands only when CI is green and the maintainer has reviewed it. Pull requests are squash-merged.

## What a change must meet

- **Tests come with new behavior.** Policy: when you add or change functionality, add tests for it to the automated suite in the same pull request. A new or changed scoring rule needs a test in `packages/*/test` that pins the exact tier and signals, and a dangerous shape it should catch belongs in the drill corpus (`packages/core/drill/`) so it cannot regress. A bug fix needs a test that failed before the fix.
- **A refactor moves no output.** `scripts/golden.sh --check` runs every drill record, the held-out sets, the fakes, the ATT&CK map check, the README table, the scripted demo and its cast, and `scripts/dump-signals.mjs` (every drill step, mutation variant and held-out case with its signals, answers and tier), and compares their hashes with [`test/golden/SHA256SUMS`](test/golden/SHA256SUMS). CI runs it. A change meant to move output refreshes that file in the same pull request (`scripts/golden.sh /tmp/g && cp /tmp/g/SHA256SUMS test/golden/`) and says why. `node scripts/bench.mjs` times scoring, one gate step, and start-up, for before-and-after numbers.
- **Tighten only, unless it is said out loud.** A change that lowers any tier must be labeled as a deliberate loosening in the pull request and the CHANGELOG, explain why, and pin the look-alikes that must not loosen with it (see [ADR 0014](docs/adr/0014-read-only-iis-checks.md) for the pattern).
- **Scoring stays deterministic.** No model, no network, and no randomness may choose or lower a tier ([ADR 0002](docs/adr/0002-deterministic-scoring-no-model.md)). `packages/core` keeps zero runtime dependencies.
- **Records hold labels, not content.** Spans, logs, and metrics never contain a command, path, argument, or key ([ADR 0004](docs/adr/0004-telemetry-records-labels-not-content.md)).
- **No warnings.** TypeScript runs in `strict` mode with `noUncheckedIndexedAccess` in every package, and `pnpm typecheck` must finish with no errors. CodeQL findings on a pull request are fixed or explained before it lands, and a zizmor finding fails the check. A workflow change keeps the rules `packages/proxy/test/workflow-shape.test.ts` checks: no `pull_request_target` or other trigger that runs on untrusted input with write access, every action pinned to a full commit SHA with its tag in a comment, explicit permissions, no event data inside `run:`, `persist-credentials: false` on every checkout, and no dependency cache in the release build. There is no separate style linter; match the style of the code around your change.
- **Docs and records move with the code.** Add a changelog fragment, a small file under [`changes/unreleased/`](changes/README.md), instead of editing [CHANGELOG.md](CHANGELOG.md); `node scripts/changelog.mjs --check` checks it. Update the README or the doc your change affects. If you add or change a dependency or a GitHub Action, run `node scripts/gen-deps.mjs` so [DEPENDENCIES.md](DEPENDENCIES.md) lists it with a reason (CI fails when it is stale). Pin every GitHub Action to a full commit SHA. A security fix that has to force a version past a parent's pin goes in `overrides:` in `pnpm-workspace.yaml`, scoped as `parent>child`, with a reason in `scripts/gen-deps.mjs` and a floor in `packages/proxy/test/lockfile-floors.test.ts`; remove it once the parent moves. A new design boundary gets an ADR in [docs/adr/](docs/adr/).
- **No hidden text in files agents read.** No invisible or direction-changing Unicode and no HTML comments in docs, skills, plugin or MCP files, or templates (the pull request template's prompts are the one exception). The MCP URL in `.mcp.json` and `mcp.json` stays `https://mcp.johndfowler.com/mcp`. `packages/proxy/test/agent-docs.test.ts` checks both.
- **pnpm's supply-chain settings only tighten.** `minimumReleaseAge`, `trustPolicy`, `trustPolicyExclude` (exact versions only), and `allowBuilds` in `pnpm-workspace.yaml` are pinned by `packages/proxy/test/pnpm-settings.test.ts`. A new package that needs an install script, or a new trust exception, is a reviewed change to that file and the test, with the reason in the pull request.
- **No secrets, ever.** Never commit a key, token, or `.env` file. A test in `packages/proxy/test/repo-hygiene.test.ts` checks for common key shapes.

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE).

## How a release is made

Versions follow [Semantic Versioning](https://semver.org) (`MAJOR.MINOR.PATCH`; before 1.0.0, a minor bump can change behavior). Each release:

1. Bumps the version in every workspace `package.json`, both plugin manifests, and the version the gate reports, in one pull request named `Release X.Y.Z`.
2. Assembles the fragments in `changes/unreleased/` into `## X.Y.Z (date)` in [CHANGELOG.md](CHANGELOG.md) with `node scripts/changelog.mjs --assemble X.Y.Z --date YYYY-MM-DD`, then edits the result. The release notes are written by hand, not copied from `git log`, and name every publicly known vulnerability the release fixes, with its CVE or GHSA ID.
3. Runs a static analysis scan of the release candidate (CodeQL on the pull request, plus a deepsec scan) and fixes confirmed medium or higher findings before tagging.
4. Lands on `main` with CI green and is tagged `vX.Y.Z`. The tag runs [`.github/workflows/release.yml`](.github/workflows/release.yml): it checks the tag matches the package versions and is on `main`, builds and tests the two publishable packages, packs them, and writes a CycloneDX and an SPDX SBOM per package (checked by `scripts/check-sboms.mjs`) and `SHA256SUMS` in a read-only job (the `release-files` job in `ci.yml` runs the same pack and SBOM step on every pull request, publishing nothing); a second job with no checkout and no install re-checks `SHA256SUMS`, signs a keyless build provenance attestation for them (GitHub OIDC and Sigstore; no stored key or secret), and attaches everything (with the Homebrew formula `burgee.rb`) to a draft GitHub release. Two more jobs, each with no checkout and no install, push the container image to `ghcr.io/johndfowler/burgee` with its own attestation and, once npm trusted publishing is switched on, publish both packages to npm with provenance. The maintainer writes the notes from the CHANGELOG, publishes the release, and copies `burgee.rb` into the tap ([docs/RELEASING.md](docs/RELEASING.md)). How anyone checks the files: [docs/VERIFY.md](docs/VERIFY.md).
5. No signing key, token, deploy key, or Actions secret is ever added to the repository or its settings.

Only the latest commit on `main` receives fixes (see [SECURITY.md](SECURITY.md)).
