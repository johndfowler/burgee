# ADR 0016: A self-check that fails closed, and keyless release provenance

- Status: accepted
- Date: 2026-12-11
- Author: John D. Fowler

## In plain words

burgee checks that its own settings and program files are the ones it started with, before every decision. If one changed, it stops: every action is refused until it is restarted, and the signed ledger says so. It cannot stop the change itself when the agent runs as the same operating-system user; that needs burgee's files to belong to another user. Release files are signed by the release workflow with no stored key, so anyone can check a download came from this repository's workflow and a given commit.

## Context

A change the agent asks to make to burgee's settings, trace file, ledger, or process is already tier 3. But an action can still get through: a command burgee allowed that does more than it looked like, or a step fx runs without asking (its own file tools). Before this change, burgee kept running after such an edit, with rules or code nobody approved. Separately, burgee carries its author's name and was about to have release files, and there was no way to check that a file came from this repository, and the author asked for no stored signing key or secret anywhere ("I don't wanna be a honeypot").

## Decision

1. **Self-check, in the gate, on by default** (`packages/proxy/src/integrity.ts`). At start, pin SHA-256 of the settings file, the plan envelope it names, and every `.js` file plus `package.json` of the installed gate and core packages (found from where the code loads). Before each decision, before each new prompt, and when the gate closes, `stat` each file and hash again only when the stat changed or the file was written within 2 s of the pin. On a change (edited, removed, unreadable), or if the check itself throws: refuse every action and prompt from then on (`self_changed`), stop every session, print one plain line (even with `--quiet`), and append one signed `self_changed` record (role, problem, pinned and found hashes; never a path). Each run with a ledger also appends `self_pinned` (the digest and file counts). One setting, `selfCheck`, turns it off; no new command.
2. **A documented separate-user setup** (`docs/separate-user.md`): root owns burgee's files (tested in CI: the agent's writes fail with `EACCES`), or burgee runs as its own user through two `sudo` rules (documented, not tested in CI), plus optional `chattr +i` / `chflags`.
3. **Keyless release provenance** (`.github/workflows/release.yml`), on a `v*` tag only: `pnpm pack` per publishable package, a CycloneDX SBOM per package (`pnpm sbom`), `SHA256SUMS`, and `actions/attest-build-provenance` (GitHub OIDC and Sigstore) for the tarballs and SBOMs, attached to a draft GitHub Release. Only that job gets `id-token: write`, `attestations: write`, and `contents: write`. Every action is pinned to a full commit SHA. No signing key, token, deploy key, or Actions secret is created or stored. How to check: `docs/VERIFY.md`.

## Consequences

- The words are fixed: burgee "detects changes to itself and fails closed; tamper-resistant when run as a separate user"; the ledger is "tamper-evident". Nothing here prevents a change by the same user, sees a change made before start, or hashes third-party packages or Node.js.
- Rebuilding burgee while a session runs from the same folder now stops that session. That is the point; restart it.
- Provenance proves where a release file was built, not that the code is safe.
- Commits and tags are not signed with a personal key, on purpose: there is no long-lived key to lose.

## Amendment (2026-12-11)

The release workflow is now two jobs. `build` (`contents: read` only) checks out, installs, builds, tests, packs, and writes the SBOMs and `SHA256SUMS`, and hands them over as a one-day artifact. `publish` holds `id-token: write`, `attestations: write`, and `contents: write`, never checks out or installs, re-checks `SHA256SUMS`, attests, and attaches the files. Install scripts no longer run in a job that can sign. `packages/proxy/test/workflow-shape.test.ts` pins this split.
