# burgee Nitro Example

> **Example integration** (`example` role in [`../../COVERAGE.md`](../../COVERAGE.md)).

A minimal Nitro (`nitropack`) server using `preset: "vercel"` that scores actions deterministically at `POST /api/score` with `@johndfowler/burgee-core`.

## Run locally

From the repository root, after `pnpm install && pnpm build`:

```sh
pnpm --filter @johndfowler/burgee-example-nitro dev
pnpm --filter @johndfowler/burgee-example-nitro test
```

Then score an action (use the address the dev server prints):

```sh
curl -s -X POST -H 'content-type: application/json' \
  -d '{"kind":"execute","command":"rm -rf ~"}' http://localhost:3000/api/score
```

Leave out `kind` and the action scores as `unknown_kind` (tier 2).
