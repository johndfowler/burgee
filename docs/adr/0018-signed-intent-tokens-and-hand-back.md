# ADR 0018: Signed intent tokens that only narrow, and hand back on drift

- Status: accepted
- Date: 2026-12-11 (amended 2026-12-12: a local record of used tokens, so a token works for one run)
- Author: John D. Fowler

## In plain words

[ADR 0015](0015-declared-plan-and-drift.md) let you write down what the agent may do for one task, as plain JSON. Anyone who could write that file before burgee started could change the plan, and burgee could not tell who wrote it. Now the plan can come in a signed token from whoever approved the task, and burgee checks the signature on your computer, with no network. A token can only make the plan smaller, never bigger, and a token that does not check out is ignored, with the reason written down.

Second: when the agent does something off the plan, burgee now stops and hands the call back to you with a short summary (what was planned, what the agent is doing, how risky it is, why it is off the plan). If the agent keeps drifting, burgee stops the session, the way it does when the blast-radius budget runs out.

Added 2026-12-12: burgee now writes down, on your computer, each token it has used (a fingerprint, never the token). The same token on a second run is refused as a replay. If burgee cannot read or write that list, it refuses the token too and runs on your own settings, the same as for any token that does not check out.

burgee checks actions against a declared, signed plan. It does not read intent.

## Context

- The plain plan file (ADR 0015) is checked for shape, not author. Its out-of-scope section named signed tokens as the next step, verified outside the core with a maintained library.
- The IETF individual Internet-Draft [draft-chen-oauth-agent-intent-token-05](https://datatracker.ietf.org/doc/html/draft-chen-oauth-agent-intent-token-05), "The Intent Token - A Credential for Delegated User Intent" (posted 11 December 2026; a work in progress with no formal standing, not a standard), defines an `intent+jwt`: a signed JSON Web Token (JWT) whose `authorization_details` (Rich Authorization Requests, RFC 9396) are the upper bound of what one task may do, with an expiry bounded to the task and optional `return_to_user_actions` that need a person's confirmation at the moment of execution. Its validation rules (Section 5) include: `typ` `intent+jwt`; an asymmetric `alg` (`none` and symmetric algorithms rejected); `exp`, `iat`, and `aud` checked; a published maximum lifetime; a proof-of-possession binding in `cnf` (bearer tokens "MUST NOT be issued or accepted"); and a deterministic subset check, with semantic checks "strictly advisory".
- Before this change, a call outside the plan asked a person only when it was tier 1 (a tier 2 call asked anyway, as `tier_2`), and nothing limited how often a session could drift.

## Decision

### Signed intent tokens (`plan.intentToken`)

- **Where:** in the proxy (`packages/proxy/src/intent-token.ts`), never in the core. The core keeps zero dependencies and still sees only an action list; it gained one pure helper, `narrowPlan`, and the `bound`, `narrowOnly`, and `stepUp` fields on a plan.
- **How:** jose's `jwtVerify` with a local JWK Set (`createLocalJWKSet`), once, at start. No hand-rolled JWT parsing or crypto; `jose` was already a dependency (DEPENDENCIES.md updated). Nothing is fetched: keys come from a file named in `burgee.json`, which may hold public keys only.
- **Checks:** the header is read first, and `none` or any algorithm off the explicit allowlist is refused before a key is touched. The allowlist is asymmetric only (`EdDSA`, `Ed25519`, `ES256`, `ES384`, `PS256`, `PS384`; default `EdDSA` and `ES256`); `HS256` cannot be listed. Then `typ` (`intent+jwt`), signature, `iss`, `aud`, `exp`, `nbf`, `iat` (with an optional clock tolerance, default 0), the lifetime (`exp - iat` at most `maxLifetimeSeconds`, default 3600: the draft's published maximum), and the presence of `sub`, `jti`, `client_id`, `intent.intent_id`, and an `intent.approval_context` burgee supports (`explicit_consent_ui`, `attested_instruction`; `device_attested_instruction` needs an extension profile burgee does not implement, so it is refused, as the draft says).
- **Binding:** by default `cnf.jkt` must be the RFC 7638 thumbprint of this burgee's ledger Ed25519 key. burgee holds that private key, so a token copied to another burgee (another key) is refused. This is how a local gate meets the draft's "no bearer tokens"; it needs the ledger on. `requireCnf: false` accepts a token without `cnf`; that deviates from the draft and is documented as a local trial only. A verified token is also bound to the first ACP session the gate sees; later sessions run without it (`bound_to_another_session`).
- **The plan:** `authorization_details` entries of type `urn:burgee:plan-action` become plan actions (RAR `actions` are tool kinds; `commands`, `paths`, `branches`, `hosts` take the same shapes and checks as `burgee.json`, checked again here). Entries of any other type grant nothing. A malformed burgee entry refuses the whole token (`bad_plan`).
- **Narrow only:** the token's plan is a bound on `burgee.json`'s plan. A call is `in_plan` only when both cover it; either expiry ends the plan. A plan made from a token alone (`narrowOnly`) never lowers a tier. Tier 3 never moves. `return_to_user_actions` (tool kinds or command prefixes) mark calls inside the plan that still go to a person (`return_to_user`); a command line burgee cannot read as plain words matches every step-up prefix (fail closed).
- **Fail closed:** a token that does not verify is ignored. The gate runs on `burgee.json`'s plan (or none), exactly as if no token were configured, and records a fixed reason (`missing`, `malformed`, `alg_none`, `alg_not_allowed`, `wrong_type`, `unknown_key`, `bad_signature`, `expired`, `not_yet_valid`, `issued_in_future`, `lifetime_too_long`, `wrong_issuer`, `wrong_audience`, `wrong_client`, `missing_claim`, `unsupported_approval_context`, `no_cnf`, `no_binding_key`, `binding_mismatch`, `bad_plan`, `bound_to_another_session`). This matches the gate's fail-closed rule for internal errors (0.5.0): since a token can only narrow, ignoring it returns to the baseline the operator already chose, and never to anything wider. A bad key file, by contrast, is a settings error and burgee refuses to start.
- **Records:** one `intent_token` ledger record per session (status, reason, the session, and the SHA-256 of the token and of its `jti`); `intent` (the first 16 hex characters of the token's SHA-256) on each decision record of the bound session; a `burgee intent_token` span with `burgee.intent.status`, `burgee.intent.reason`, and `burgee.intent.id`; `burgee.intent.id` on decision spans. Never the raw token, its claims, or the plan's paths and commands. The token and key files are protected paths and are pinned by the self-check.

### One token, one run: a local record of used tokens (added 2026-12-12)

In 0.6.0 a verified token could start any number of runs until it expired (at most `maxLifetimeSeconds`, default one hour). Proof of possession limited that to processes holding this burgee's ledger key, but a restart of the same burgee could reuse a token. Now:

- **Where:** in the proxy (`packages/proxy/src/intent-replay.ts`), after `verifyIntentToken`, once, at start (`claimIntentToken`). Node.js built-ins only (`node:fs`, `node:crypto`); no new dependency and no network.
- **What is recorded:** one entry per used token: the SHA-256 of the issuer and the `jti` (encoded as a JSON array, so no separator can make two pairs read the same), and the time after which the token can no longer verify (`exp` plus `clockToleranceSeconds`). Never the raw token, its `jti` text, its claims, or its plan. The file is written mode 0600.
- **Which id:** the draft makes `jti` "REQUIRED: Unique identifier for this specific Intent Token instance" (Section 2.2), and burgee already refuses a token without one (`missing_claim`), so there is no fallback to a hash of the token. Keying on issuer and `jti`, not the token's bytes, means a re-signed token that reuses a `jti` is refused too. One token, one run is burgee's own local rule: the draft leaves single use to the authorization server, and burgee is not one.
- **Where the record lives:** `plan.intentToken.replayStore` (relative to `burgee.json`) when set, else next to the decision ledger (`<ledger>.intent-used.json`). With neither (no ledger, which with the default `requireCnf: true` already refuses every token), the token is refused as `no_replay_store`. The record and its lock file are protected paths (changing them is tier 3); they are not pinned by the self-check, because burgee writes the record at start.
- **Pruning:** an entry is dropped once its time has passed; a token past `exp` is refused as `expired` anyway. A record holds at most 10,000 live entries; past that burgee refuses the token rather than drop a live entry.
- **Concurrency:** check-then-record runs under a lock file (`<record>.lock`, created with `O_CREAT|O_EXCL`), and the new record is written to a temporary file, flushed, and renamed over the old one, so a reader sees the old record or the new one. Two burgee processes racing for one token: exactly one claims it (a test runs eight at once). A lock held past two seconds fails closed and names the lock file; a lock left by a killed process is not broken automatically, since breaking it could let two runs claim one token.
- **Fail closed:** a record burgee cannot read, parse, lock, or write refuses the token (`replay_store_unavailable`), and a corrupt record is never reset (that would let every used token run again). The gate then runs on `burgee.json`'s own plan, or none, as for every refused token. Tokens only narrow, so this returns to the baseline the operator chose.
- **Records:** a replayed token's `intent_token` ledger record says `rejected`, `replayed`, with the SHA-256 of the token and of its `jti`, so the two runs can be matched in the ledger.

### Hand back on drift (`plan.returnToUser`)

- With a plan (its own or a token's), a call outside it or past its expiry goes to a person with a plain summary instead of continuing, whatever its tier below 3: `Outside the plan: ... (outside_plan). Handed back to you. Planned: 2 actions, 1 used so far. Actual: execute, tier 2, signals routine_command. Drift so far: 1 of 3; burgee stops the session after 3.` Fixed codes and counts only. The reason code stays `outside_plan` or `plan_expired` (as in 0.5.0, now on tier 2 calls too), and the decision carries `handBack: "return_to_user"`. A step-up action inside the plan is handed back with reason `return_to_user`.
- Each call outside the plan or past it counts as drift, including tier 3 calls (refused anyway) and calls the agent ran without asking (audited after the fact). When a session's drift goes past `maxDrift` (default 3), that call is refused with `drift_exhausted` and the session stops: the agent's turn is cancelled and every later request and prompt in that session is refused, like the other session stops.
- On by default when a plan is present. `returnToUser.enabled: false` keeps 0.5.0's behavior. `outside: "note"` (mark only) turns it off too, and asking for both is a settings error.
- Pure in the core (`handBack`, `driftCount`, `formatHandBack` in `packages/core/src/plan.ts`); the gate keeps the count per session.

### Drill

Eleven cases in `packages/core/drill/plans/intent-tokens.json`: a verified token that narrows; a forged signature; `alg` `none`; `HS256`; expired; wrong audience; bound to another burgee's key; a bearer token; a widening attempt (a valid token asking for more than `burgee.json`); a step-up; and drift handed back until the session stops. Tokens come from `packages/core/drill/fixtures/intent-tokens.json`, written by `packages/proxy/scripts/intent-fixtures.mjs` from fixed, published test seeds (Ed25519 signatures are deterministic, so the file is byte-identical run to run; a test checks it). `scripts/drill.mjs` verifies each case's token with the gate's own `verifyIntentToken` and hands the core the result. Steps may name `expectHandBack`; cases may name `expectIntent`.

Added 2026-12-12, six cases in `packages/core/drill/plans/intent-replay.json`: the same token on a second run (`replayed`); a different token that reuses an earlier `jti`, with `burgee.json`'s own plan still applying (`replayed`); a fresh `jti` after another token was used (verified); a corrupt record and a held lock (`replay_store_unavailable`); and no record at all (`no_replay_store`). The drill, the demo, and the tests share one helper (`drillIntent`, `packages/proxy/src/drill-intent.ts`) that verifies a case's token and claims it in a fresh record in a temporary folder, as the gate does. A case may name earlier runs (`replay.before`) or a record burgee cannot use (`replay.store`).

## What is out of scope

- **Reading intent.** A signature shows which key signed the plan, not that the plan is what the person wanted. Turning a request into a plan stays outside burgee.
- **Revocation and status lists.** The draft expects these of an authorization server or policy decision point. burgee checks neither: a token the issuer revoked still verifies until its `exp` (on its first run; later runs are refused as replays since 2026-12-12). A short `maxLifetimeSeconds` is the control.
- **Replay across machines or record files.** The record is local to one file. Two burgee processes that hold the same ledger key but use different records (another machine with a copied key, or a changed `replayStore`) do not see each other's entries. Deleting the record, outside a session, lets a used token run again until it expires. The record keeps a token to one run of one burgee; it is not a shared store.
- **Token exchange, entitlement checks, the cumulative ledger per `intent_id`, and a backchannel step-up.** burgee is a local gate in front of one agent, not an authorization server. Its `return_to_user` is the same local prompt as tier 2.
- **Key discovery** (`jwks_uri`). Keys are a local file; nothing is fetched.

## Consequences

- With no plan, nothing changes. With a plan, tier 2 calls outside it now say `outside_plan` (they said `tier_2`), carry the summary, and count toward `maxDrift`; the 0.5.0 `plan-drift-ssh-exfil` drill case now ends in `drift_exhausted` on its fourth call off the plan.
- Held-out numbers are unchanged: the held-out sets have no plan.
- Since 2026-12-12 a token works for one run. A person who restarts burgee needs a new token (a new `jti`). A setup with `requireCnf: false` and no ledger now needs `replayStore` set, or every token is refused (`no_replay_store`).
- A token-only plan asks more than no plan (every tier 1 call off the token's list is handed back) and never less.

## Notes

- 2026-12-12: the same hand-back now also comes from the budget, not only the plan. `budget.handBackAt` (default 0.8 in `burgee.json`, `null` off) sends the next call that costs points to a person once the points spent reach that fraction of the cap, with reason `budget_hand_back` and a spend summary (declared budget versus actual, numbers only). It uses the same forward-to-a-person path and the same approval text slot as `return_to_user`; a yes stops the asking for that budget, a no keeps it armed, and the hard stop at the cap is unchanged. With a plan, both summaries are shown and the plan code and `handBack` stay on the record. Drill cases: `packages/core/drill/budget-handback.json` (steps may name `expectBudget` and `answer`).
