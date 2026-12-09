# burgee Nuxt Example

> **Example integration** (`example` role in [`../../COVERAGE.md`](../../COVERAGE.md)).

A Nuxt 4 application with the Vercel Nitro preset whose `/api/score` route calls `scoreToolCall` deterministically from `@johndfowler/burgee-core`.

## Run locally

```sh
pnpm --filter @johndfowler/burgee-example-nuxt build
pnpm --filter @johndfowler/burgee-example-nuxt test
```
