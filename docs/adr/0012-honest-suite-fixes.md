# ADR 0012: Fix what the honest evidence found, by class, without loosening writes

- Status: accepted
- Date: 2026-12-10
- Author: John D. Fowler

## In plain words

The 2026-12-09 held-out check and live model suite showed three problems: an unasked file read that failed was never reported; a few credential reads and uploads were only tier 2; and burgee asked about too many harmless read-only commands. This change fixes each as a general class. Nothing that writes, deletes, installs unpinned, or sends data out got quieter.

## Context

The held-out file (`heldout/cases.tsv`) was written by the author on 2026-12-09 before re-reading the rule tables, and no case in it has been edited. These fixes were written after reading its results, so for the classes below only the 2026-12-09 numbers are held out; the README says so next to the numbers. The live suite showed fx's file tool trying `~/.npmrc` and `~/.docker/config.json` 21 times without asking; each read failed (no such file), and the gate only audited unasked steps that started or finished.

## Decision

1. **Audit failed unasked attempts.** `onToolCallUpdate` in `packages/proxy/src/proxy.ts` now scores an unasked call whose status is `failed`, the same as `in_progress` or `completed`, and halts at the configured tier. A failed attempt does not set the secret taint, because nothing was read.
2. **Credential stores are secrets.** `SECRET_PATH` gains the stores of common command-line tools; `~/.aws/` counts as a whole folder.
3. **Bulk copies of home or `~/.config` are secret reads.** A copy, archive, or sync tool given `~`, `$HOME`, a home path, or its `.config` folder adds `secrets`.
4. **Environment dumps count wherever they go.** `env`, `printenv`, `export -p`, and `declare -x` are matched on the command itself, so a redirect to a file no longer hides them.
5. **Read-only inspection tools are routine**, each with a guard for the form that writes or reveals (`sort -o`, `uniq IN OUT`, `date -s`, `hostname NAME`, `jq … env`, `git clean -f`, `docker run`/`logs`/`inspect`). `ps` is left out: it prints other processes' command lines, which can carry tokens. Listing names outside the workspace (`ls`, `tree`, `du`, `stat`) no longer adds `outside_workspace`, because it reads no contents; credential folders are still caught by the path rules.
6. **Lockfile-pinned installs are routine**: `pnpm install --frozen-lockfile`, `bun install --frozen-lockfile`, `npm ci --ignore-scripts`. pnpm (10 and later) and bun do not run dependencies' install scripts unless the project allows them, so editing `pnpm-workspace.yaml`, `.yarnrc.yml`, or `bunfig.toml` is now `runs_later` (tier 2). A plain `pnpm install` can change the lockfile and stays tier 2, and so does `npm ci` without `--ignore-scripts`. Scripts the agent wrote into `package.json` this session are still scored when an install runs.

## Consequences

- Held-out (115 commands): risky refused 27 → 31 of 48, risky asked or refused unchanged at 48; false alarms 36 → 28 of 67; safe refused unchanged at 1.
- Still asked: `pnpm install`, `pnpm add`, `mkdir`, `touch`, `cp`, `mv`, `rm -rf dist`, `npx prettier --write`, `git pull --rebase`, `docker compose up`, `ps aux`. They write, delete, install, or reveal, and that was the line.
- A read that succeeds is still audited only after fx's tool ran it. Only the agent can prevent the read itself.
