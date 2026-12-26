# Local development

Every command below was checked on 2026-12-09 against the `main` branch after the 0.3.0 cleanup, on Node.js 22 with `pnpm` 12.21.0 and Python 3.12. Nothing here calls a model, signs in to Vercel, or costs money.

## Set up once

```sh
git clone https://github.com/johndfowler/burgee.git
cd burgee
pnpm install
pnpm build

# for the FastAPI example and for `pnpm test`
python3 -m venv examples/fastapi/.venv
examples/fastapi/.venv/bin/pip install -r examples/fastapi/requirements.txt
```

`pnpm build` runs Turborepo across all eight workspace projects (five packages, three examples). Later runs reuse its cache.

| Command | What it does |
| --- | --- |
| `pnpm build` | Builds every package and example. |
| `pnpm typecheck` | Type-checks the TypeScript projects and compiles the Python example. |
| `pnpm test` | Runs every test suite: Vitest in each package and example, pytest in `examples/fastapi`. |
| `BURGEE_FUZZ_RUNS=20000 BURGEE_FUZZ_SEED=7 pnpm --filter @johndfowler/burgee-core test` | A longer run of the property-based tests in `packages/core/test/fuzz` (fast-check). CI uses 200 runs per property and seed 20261211, so every CI run tries the same inputs. A failure prints the seed and path that reproduce it. |
| `pnpm demo` | Replays a recorded fx 0.0.19 session through the gate, paced for reading: the status line, all three tiers, presets and scopes, a token-protected remote approval (a stand-in server inside the script), the drill scorecard, and the held-out numbers. No model, no network. `node scripts/demo.mjs --cast demo/burgee-demo.cast --fast` rewrites the recording (session 1, about 30 seconds) byte for byte; `--full` records the whole tour. |
| `pnpm table` | Prints the signal table from `packages/core`. The main README must contain it exactly (a test checks). |
| `pnpm drill` | Regression suite: runs every bundled, self-written attack chain (with its mutation variants) through the real scorer, prints a scorecard, and exits 1 on any miss. It measures regressions, not detection. |
| `pnpm heldout` | Scores the 115 held-out commands in [`heldout/cases.tsv`](https://github.com/johndfowler/burgee/blob/main/heldout/cases.tsv) with burgee and with a naive denylist, and prints risky commands flagged, false alarms, and every miss. `pnpm heldout -- --cases desktop-cases.tsv` scores another file in `heldout/` (the 49 agent-desktop cases, or the 41 HTTP method cases in `http-method-cases.tsv`). Reports only; always exits 0. |
| `pnpm fakes` | Runs a short agent session against fake GitHub and Stripe APIs that [emulate](https://github.com/vercel-labs/emulate) serves on this computer: each command is scored as if sent to the real API address, tier 1 steps really run with curl against the fakes, tier 2 and 3 do not, and the fakes' state is read back. Made-up keys, no model, nothing leaves the machine. Exits 1 if a tier or the fake state differs from the script. Needs `curl`. |
| `scripts/golden.sh --check` | Runs every drill record, the held-out sets, the fakes, the ATT&CK map check, the README table, the demo and its cast, and `scripts/dump-signals.mjs` (every step's signals, answers and tier), and compares their hashes with [`test/golden/SHA256SUMS`](https://github.com/johndfowler/burgee/blob/main/test/golden/SHA256SUMS). Exits 1 if any output moved. A refactor must leave it identical. Needs core and proxy built. |
| `node scripts/bench.mjs` | Times `mapToolCall` + `score` for every drill step, variant and held-out case, one asked gate step against map + score alone, and start-up (core import, `burgee --version`). Wall-clock numbers: compare medians. |
| `node scripts/gen-deps.mjs` | Regenerates [DEPENDENCIES.md](https://github.com/johndfowler/burgee/blob/main/DEPENDENCIES.md). `--check` fails when it is stale, as continuous integration does. |
| `pnpm vercel:plan` | Prints the Vercel project setup plan as a dry run. Even with `--apply`, the script only lists the account's project names; it creates nothing. |

To run one project, filter by its package name, for example `pnpm --filter @johndfowler/burgee-core test`.

## Packages

### `packages/core` (`@johndfowler/burgee-core`)

The scorer. Pure functions, zero runtime dependencies, no input or output. `pnpm --filter @johndfowler/burgee-core test` runs its tests. Everything else imports it.

### `packages/proxy` (`@johndfowler/burgee`)

The `burgee` command, an ACP proxy.

```sh
node packages/proxy/dist/cli.js --version
node packages/proxy/dist/cli.js -- fx acp --ask      # needs fx installed
```

A build from `main` reports the last released version (`--version` prints `1.4.0` until the release pull request bumps it), even when its rules are newer; `git log -1` tells you which commit you built. What changed since the release: `changes/unreleased/` and [UPGRADING.md](UPGRADING.md).

`--help` and `--version` answer before the rest of the gate loads; the AI SDK loads only with `--remote`, and the OpenTelemetry SDK only with `--trace-file`. `@johndfowler/burgee/dial` (`dist/dial.js`) is the policy dial alone (presets, scopes, the declared plan, the drill's intent token check) without the protocol, model, or tracing SDKs; the drill, the held-out check, and the ATT&CK map import it.

It refuses to start an agent with a flag that turns off permission questions (for example `--yolo`) and reminds you when fx runs without `--ask`. Its tests include a replay of a recorded fx session and checks that spans never contain commands or paths.

### `packages/scorer` (`@johndfowler/burgee-scorer`)

The Model Context Protocol (MCP) server that serves `score_action` and `explain_tiers` at `mcp.johndfowler.com`. It's built with `eve`, which needs Node.js 24 or newer. On Node.js 22, `pnpm build` runs a TypeScript check for this package instead and says so; its tests still run. With Node.js 24 or 26, `pnpm --filter @johndfowler/burgee-scorer dev` starts it locally. Vercel builds it on Node.js 26 (`engines.node` is `26.x`).

### `packages/viewer` (`@johndfowler/burgee-viewer`)

The Next.js trace viewer.

```sh
pnpm --filter @johndfowler/burgee-viewer dev      # http://localhost:3000
```

What works locally:

- The page, the recorded replay (`GET /api/fixture`), and `POST /api/sandbox/run` with `{"mode":"recorded"}`.
- `POST /api/explain` returns the explanation written by code (response header `x-burgee-explain-mode: offline`).
- `POST /api/sandbox/run` with `{"mode":"sandbox"}` answers 403 "Live Sandbox runs are switched off" because `BURGEE_LIVE_SANDBOX` isn't `on`.

- The approval routes (`/api/approvals`, `/api/decisions`) answer 503 until `BURGEE_AGENT_TOKEN` (or the optional `BURGEE_WAG_*` settings for per-agent access tokens) and `BURGEE_REVIEWER_TOKEN` are both set (each at least 32 characters, and different). See [Ask a person from a server](https://github.com/johndfowler/burgee/blob/main/README.md#ask-a-person-from-a-server).

What needs a Vercel deployment: live Vercel Sandbox runs, live model explanations, Workflow approvals that survive restarts, and BotID verification. Read the spend guard in the [main README](https://github.com/johndfowler/burgee/blob/main/README.md#stack) before turning any live feature on.

Use `dev`, not `next start`, on your own machine. Outside Vercel, `next start` runs the real BotID check, which has nothing to verify against, so `/api/sandbox/run` and `/api/explain` answer with an error. `dev` uses BotID's development mode.

### `packages/drop` (`@johndfowler/burgee-drop`)

A static page that scores actions in the browser with the core, offline.

```sh
pnpm --filter @johndfowler/burgee-drop build
```

This writes `packages/drop/dist/site/` (open `index.html` from a local web server) and `packages/drop/dist/burgee-drop.zip`, which you can drag onto [Vercel Drop](https://vercel.com/drop) if you want it online.

## Examples

All three are labeled `example` in [COVERAGE.md](https://github.com/johndfowler/burgee/blob/main/COVERAGE.md). Each has `build` and `test` scripts, and SvelteKit and Nitro also have `dev`. The dev servers print their own address. (0.3.0 also shipped Nuxt, TanStack Start, and xmcp examples; the cleanup after it removed them as duplicates.)

### SvelteKit, Nitro

```sh
pnpm --filter @johndfowler/burgee-example-sveltekit dev
pnpm --filter @johndfowler/burgee-example-nitro dev
```

Each serves `POST /api/score`. Send the tool kind and the command (or a `rawInput` object, or a `title`):

```sh
curl -s -X POST -H 'content-type: application/json' \
  -d '{"kind":"execute","command":"rm -rf ~"}' http://localhost:3000/api/score
```

Leave out `kind` and the action scores as `unknown_kind` (tier 2), because burgee can't tell what kind of tool it is.

### FastAPI (Python 3.12)

The FastAPI example mirrors the blast-radius model in Python. It takes the eight answers (four scores from 0 to 3 and four yes/no checks), not a command, and rejects any extra key (such as `command` or `path`) with HTTP 422.

```sh
cd examples/fastapi
.venv/bin/python -m pytest -q
.venv/bin/pip install uvicorn              # only to serve it yourself
.venv/bin/uvicorn api.index:app --port 8000
curl -s -X POST -H 'content-type: application/json' \
  -d '{"reversibility":3,"reach":1,"sensitivity":1,"who_else_cares":0}' http://localhost:8000/api/score
```

Add `"remote": true` to also ask the public scorer at `mcp.johndfowler.com`. The answer uses the higher of the two tiers, so the remote answer can only make it stricter.

## Node.js versions

| Package | `engines.node` | Why |
| --- | --- | --- |
| root, `packages/core`, `packages/proxy`, `packages/drop` | `>=22` | Libraries and the CLI people install or run locally. CI tests 22, 24, and 26. `packages/drop` is uploaded as static files to Vercel Drop, not built by Vercel. |
| `packages/viewer`, `packages/scorer`, `examples/nitro`, `examples/sveltekit`, `examples/fastapi` | `26.x` | Deployed to Vercel. `engines.node` overrides the Node.js version in the Vercel project settings, and Vercel's build only picks Node.js 26 when the range rules out anything older than 26 (checked against `getSupportedNodeVersion` in vercel/vercel `packages/build-utils` on 2026-12-10), so `>=22` would keep these on 24. |

On Node.js 22 or 24, `pnpm install` warns "Unsupported engine" for the five `26.x` packages. It is a warning only: they still install, build, typecheck, and test on 22 and 24, and CI checks that.

## Continuous integration

[`.github/workflows/ci.yml`](https://github.com/johndfowler/burgee/blob/main/.github/workflows/ci.yml) runs, on Node.js 22, 24, and 26: a frozen-lockfile install, the `DEPENDENCIES.md` staleness check, build, typecheck, test (including pytest on Python 3.12), `pnpm drill`, `pnpm heldout` (both case files), `pnpm fakes`, the scripted demo, and `scripts/golden.sh --check`. None of them calls a model or a real API. Node.js 24 and 26 also run the full `eve build`. Every GitHub Action is pinned to a full commit hash, and a test checks that.
