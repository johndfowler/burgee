# burgee Nitro Example

> **Example integration** (`example` role in [`../../COVERAGE.md`](../../COVERAGE.md)).

A minimal Nitro (`nitropack`) server using `preset: "vercel"` that scores actions deterministically at `POST /api/score` with `@johndfowler/burgee-core`.

## Run locally

```sh
pnpm --filter @johndfowler/burgee-example-nitro build
pnpm --filter @johndfowler/burgee-example-nitro test
```
