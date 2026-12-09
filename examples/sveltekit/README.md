# burgee SvelteKit Example

> **Example integration** (`example` role in [`../../COVERAGE.md`](../../COVERAGE.md)).

A SvelteKit application using `@sveltejs/adapter-vercel` whose `/api/score` endpoint scores actions deterministically with `@johndfowler/burgee-core`.

## Run locally

From the repository root, after `pnpm install && pnpm build`:

```sh
pnpm --filter @johndfowler/burgee-example-sveltekit dev
pnpm --filter @johndfowler/burgee-example-sveltekit test
```

Then score an action (use the address the dev server prints):

```sh
curl -s -X POST -H 'content-type: application/json' \
  -d '{"kind":"execute","command":"rm -rf ~"}' http://localhost:3000/api/score
```

Leave out `kind` and the action scores as `unknown_kind` (tier 2).
