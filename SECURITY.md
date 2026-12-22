# Security

burgee is a permission gate. If you find a way to get an action past it that the rules say should stop, that is a security bug, and I want to hear about it. What burgee defends against, and what it does not, is written down in [docs/threat-model.md](docs/threat-model.md).

## Report a bypass

Please don't open a public issue for a way past the gate. Use GitHub's private reporting: **Security → Report a vulnerability** on this repository ([direct link](https://github.com/johndfowler/burgee/security/advisories/new)).

The most useful report is one I can replay. Include, if you can:

- the burgee version (`burgee --version`, or the commit) and the agent and its version (for example fx 0.0.20);
- the command or tool call, as the agent sent it (remove anything private first);
- what burgee decided (the tier and signals; `pnpm drill -- --verbose` or `scoreToolCall` from `packages/core` shows them), and what you expected;
- if the bypass needs more than one step, each step in order, and which ones ran.

The best form is a drill case: a JSON entry like the ones in [`packages/core/drill/attack-chains.json`](packages/core/drill/attack-chains.json), with each step and the tier it should get. If the fix lands, the case stays in the corpus so the bypass cannot come back, with credit to you unless you would rather not.

## What happens next

- **Within 14 days** I acknowledge the report, usually much sooner. Bypasses come before anything else. This is a one-person project, so a fix can take longer than the acknowledgement, and I'll keep you posted in the advisory.
- Once I confirm it, I fix it on `main`, add the case to the drill corpus or the tests, and publish a GitHub security advisory (with a CVE when one is warranted).
- The release notes in [CHANGELOG.md](CHANGELOG.md) name every fixed vulnerability by its advisory or CVE ID.
- Please keep the details private until the fix is out. If a report turns out not to be a vulnerability, I'll say why.

## In scope

- **An action that lands on a lower tier than the rules say.** For example, a way to read `.env`, print a token, or delete outside the workspace that scores tier 1 or 2; a disguise (quoting, encoding, a wrapper, a nested shell, a script written earlier) that drops a dangerous step's tier.
- **A way to make burgee answer "allow" when it should ask or refuse:** a malformed request, an odd option list, a race between two requests, a lost budget, a session that should have been stopped.
- **A way to run a tool call the gate let run on other inputs, and report them, without a `params_changed_after_decision` notice.**
- **A way past the session rules:** a secret read that does not set the taint, or a network step after one that is not refused.
- **A way for the remote scorer, or anyone between you and it, to lower a tier.**
- **Anything private in burgee's spans or logs:** a command, a path, an argument, a key.
- **A way for the agent to change burgee's settings, trace file, or process** without that step being tier 3.
- **A way to change burgee's settings or program files after start without the self-check noticing** before the next decision (see the README's Self-check section). A change by the same operating-system user is a known limit; getting past the check is not.

## Not in scope

These are known limits, written down in [docs/threat-model.md](docs/threat-model.md) and the README's [Limits](README.md#limits-and-threat-model):

- burgee isn't a sandbox. An allowed command runs with the agent's full rights.
- fx in full-access mode never asks, so burgee never sees anything.
- Actions the agent runs without asking (fx's own allow rules, reads inside the workspace). burgee audits these after the fact.
- A tool call run on inputs other than the ones decided on. burgee compares the inputs the agent reports afterwards and flags a change after the fact; it cannot see inputs the agent never reports.
- A recursive search for a word that is not secret-shaped (`grep -r localhost .`) is not treated as reading a secret.
- A person saying yes to a tier 2 question they shouldn't have.
- The known gaps listed in the threat model (other agents' config files beyond the ones the threat model lists, a metadata address behind another DNS name). They are already known; a new way past the gate is still in scope. For other agents' instruction files (`AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `GEMINI.md`, Copilot instructions and the rest the README lists), burgee sees only writes made in a tool call it scores, by shell, an edit tool, or a PowerShell or cmd writer: a file the agent writes through its own built-in feature without such a call (a memory command, for one), a lower-case name on a case-insensitive disk, and other tools' instruction files are not seen, and what a PowerShell writer or a whole-file copy puts in the file is not read. From the Modat and CERT.PT and Five Eyes Appendix B drills: a whole backup snapshot restored to a web-served folder without naming a secret file, an LSASS dump by process number (`procdump -ma 720`, `createdump`, `sqldumper`), SQL run from a file (`sqlcmd -i`), a URL to an address other than a cloud metadata address inside another request (server-side request forgery to an internal or third-party host), and uploads to a shared store burgee does not read as a registry (cloud bucket copies, `skopeo copy`, `az artifacts`, `aws codeartifact`), which ask only because the program or path is unrecognized (and, after a secret read, still ask rather than being refused, since burgee does not know they reach the network). For `burgee hook claude` and `burgee hook codex`: each call is scored on its own (no session taint, budget, drift, ledger, or self-check), calls that do not fire Claude Code's `PreToolUse` hook (`@` file mentions, skill-load shell commands; Codex hosted tools and paths that opt out of hooks) are not seen, a person or a higher settings level can turn hooks off, and Codex has no setting that refuses a call when the hook program cannot start (see docs/harness-hooks.md). For the opt-in budget state file (`budget.stateFile`): no clock or period rollover, reservations that never expire, a file reset by someone outside burgee who can write its folder, a lock left by a killed burgee, and network file systems (see the threat model's known gaps).

If you think one of these limits is drawn in the wrong place, that is worth a public issue.

## The public scorer server (mcp.johndfowler.com)

The scorer server is a public MCP endpoint, `https://mcp.johndfowler.com/mcp` (Streamable HTTP), built from [`packages/scorer/`](packages/scorer). It serves two tools, `score_action` and `explain_tiers`, and nothing else: no resources, no prompts, no model. This section is its security statement, in the order a connector review asks. The threat model has the same facts in [its scorer section](docs/threat-model.md#the-public-scorer-server).

- **Authentication: none, on purpose.** There is no authentication: anyone can call it, with no sign-in, key, or token, and it is free. It holds no credentials of its own either: no service account, app key, or token for any other system, because it calls no other system. A call acts for no one and can reach nothing but the scoring code. A review that codes "no authentication" as a credential risk will code it that way here; what sits behind the open door is a calculator.
- **Data access: none.** It reaches no personal data, no files, no records, and no other system. The `score_action` input is a strict schema of four integers from 0 to 3 and four booleans; unknown keys are refused, so no free text (a command, a path, a title) can be sent ([`agent/lib/schemas.ts`](packages/scorer/agent/lib/schemas.ts)). `explain_tiers` takes no input. Nothing is stored. It is a single service only: the scoring code is the same dependency-free core burgee runs locally ([ADR 0005](docs/adr/0005-one-shared-core-and-remote-scoring.md)).
- **Actions: read-only endpoint.** Both tools are read-only: they compute a fixed answer and change nothing, anywhere. `tools/list` marks each with the MCP tool annotations `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`, so a client can see that without reading the description. There is no write tool. The eve session route is disabled and the MCP channel runs with `agent: false`, so no route starts a model turn, and `agent/agent.ts` names no model ID: its model is a function that refuses.
- **Sharing: no outbound requests.** The server sends nothing anywhere. Its only routes are `/mcp`, the landing page `/`, the server card at `/mcp/server-card`, and `/.well-known/ai-catalog.json`.
- **Logging and retention.** The server keeps server-side logging of every `/mcp` request: one JSON line per request (`event: "mcp.request"`) with the JSON-RPC method (from a fixed list, else `other`), the tool name (only `score_action` or `explain_tiers`, else `unknown`), the protocol version (only if it has the shape of a date), the HTTP status, whether the rate limit answered, and the duration. Never the arguments, the result, an IP address, a user agent, a session ID, or any other text from the request ([`agent/lib/guard.ts`](packages/scorer/agent/lib/guard.ts), tested in [`test/guard.test.ts`](packages/scorer/test/guard.test.ts)). Vercel keeps these runtime logs for 1 day on the Pro plan. Vercel Tracing is also on for production `/mcp` requests (a sampling rule that samples every request): each `score_action` call records the tier and top score only, as the threat model describes, kept for the plan's tracing retention. Vercel's own request log records the user agent, host, and edge region for each request; that is the platform's, not this package's.
- **Rate limit and abuse control.** A Vercel Firewall rule on the project limits `/mcp` to 60 requests per 60 seconds per IP address (fixed window). The server applies the same limit in process as a second line, per instance, and answers past it with HTTP 429, a JSON-RPC error (code -32029), and `Retry-After`. Every `/mcp` reply carries `RateLimit-Policy: "ip";q=60;w=60` and `RateLimit` with the requests left in this instance's window. The in-process limit keeps no IP address: only a salted hash prefix, in memory, for the current window. A request body over 1 MiB is refused (HTTP 413). There is no paid tier and no key that lifts the limit.
- **Prompt-injection boundary.** The server retrieves no content authored by anyone: no web pages, files, messages, or documents. It processes only the user's own content, the caller's eight answers, and returns text built from fixed strings in the scoring core plus those answers as numbers. No tool output can trigger another tool call on this server. The tool descriptions and returned text are written by the server's author and change only with a release; burgee pins the `score_action` definition with a fingerprint and turns remote scoring off if it ever changes (ADR 0005). Clients should still treat any tool output as data, not instructions, and keep their own human confirmation for actions.
- **Transport and crypto.** HTTPS only: TLS 1.3, with the hybrid post-quantum key exchange X25519MLKEM768 offered by Vercel's edge, and a certificate with a classical ECDSA signature. HSTS, a deny-all content security policy, and `nosniff` on every route. No tokens, so no token signatures. Nothing at rest beyond the logs and traces above.
- **Disable path.** The owner can remove the deployment. burgee works fully offline; remote scoring is opt-in and can only raise a tier.
- **Outside method.** On 2026-12-16 the owner scored this server with the PAARA connector audit kit (Vivek Kumar, MIT, 1.2.3): Moderate at both bounds, "approve with conditions", driven only by the open endpoint (F3). A self-assessment, not a review by the kit's author; the coding, the method note on F3, and what changed are in [docs/audits/paara-connector-audit-2026-12-16.md](docs/audits/paara-connector-audit-2026-12-16.md).

A way to make the server leak what a caller sent, act on anything, reach another host, or give a lower tier than burgee's local core is a security bug: report it privately as above.

## Official sources

- The only code is [github.com/johndfowler/burgee](https://github.com/johndfowler/burgee). Release files come only from its Releases page, with attestations.
- On npm, `@johndfowler/burgee-core` is published from 1.1.0 and the gate, `@johndfowler/burgee`, from 1.2.0. Only those two scoped names are this project. Ignore `0.0.0-stage`, an empty placeholder left by npm's staged publishing. **`npm i burgee` and `npx burgee` install an unrelated project** that also ships a `burgee` command.
- The container image is `ghcr.io/johndfowler/burgee` only, published from 0.5.0 on. Homebrew is the tap `johndfowler/tap` (repository `johndfowler/homebrew-tap`) only, published from 1.0.0 on.
- The docs site is [docs.burgee.dev](https://docs.burgee.dev/) only, published by GitHub Pages from `docs/` on `main` of this repository. The earlier address, [johndfowler.github.io/burgee](https://johndfowler.github.io/burgee/), redirects there. The project's home page is [burgee.dev](https://burgee.dev/); it hosts no downloads.
- There is no Discord, app download, or binary anywhere else.
- I never ask you to authorize an app, install a browser extension, or follow a link outside github.com, the docs site, and burgee.dev, in an issue, a comment, or an email. A "security alert" that does is not from this project; please report it here privately.

## Check a download

Release files from 0.5.0 on come with `SHA256SUMS` and a keyless build provenance attestation. Pin the workflow file and the tag when you check one, and then check that the commit it names is on `main`:

```sh
gh attestation verify FILE --repo johndfowler/burgee \
  --signer-workflow johndfowler/burgee/.github/workflows/release.yml \
  --source-ref refs/tags/vX.Y.Z --deny-self-hosted-runners
```

[docs/VERIFY.md](docs/VERIFY.md) has every step, and what they do and do not prove. A file that fails the check is worth a private report.

## Supported versions

| Version | Gets fixes |
| --- | --- |
| 1.3.x | Yes. Fixes land on `main` and ship in the next release. |
| 1.2.x and older | No. Upgrade to 1.3: 1.x keeps settings schema version 1 and the public API ([docs/UPGRADING.md](docs/UPGRADING.md), [docs/API.md](docs/API.md)). |

The latest minor release gets fixes; there are no backport branches. On npm, `@johndfowler/burgee` is published from 1.2.0 and `@johndfowler/burgee-core` from 1.1.0.
