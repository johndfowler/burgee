# Threat model

This page says what burgee defends against, what it assumes about the attacker, and what it does not try to do. It is the reference the rest of the docs point to. The short version of the limits is in the [README](../README.md#limits-and-threat-model); this page gives the reasoning.

## What burgee is protecting

A developer runs a coding agent (fx 0.0.19 or 0.0.20, the only agent tested) on a machine that holds things worth stealing or breaking: source code, `.env` files, cloud credentials, SSH and signing keys, git history, a shared remote, a package registry login. The agent can run shell commands and edit files. burgee decides, before each action the agent asks about, whether it runs, waits for a person, or is refused.

The assets, in order of how bad losing them is:

1. **Credentials and keys.** Once a secret leaves the machine it cannot be called back. This is why reading one is tier 3, and why the network is closed for the rest of a session that has read one.
2. **Things other people depend on.** Shared branches, published packages, production deploys, CI workflows, lock files.
3. **The undo.** `.git`, backups, snapshots. Destroying the undo turns a small mistake into a permanent one.
4. **The developer's machine.** Shell start-up files, cron, launch agents, git hooks: places that make code run later, unseen.
5. **burgee itself.** Its settings file, trace file, plan envelope (when one is declared), program files, and process. An agent that can turn the gate off, or widen its own plan, does not have a gate.

## Who the attacker is

burgee assumes the **agent may be steered by someone else**, through text it reads: a README, an issue, a web page, a dependency's docs, a tool's output. This is prompt injection (MITRE ATLAS [AML.T0051](https://atlas.mitre.org/techniques/AML.T0051)). The attacker:

- can make the agent ask for any action, in any wording, as many times as it likes;
- can hide the command: quotes, escapes, base64, variables, wrappers, nested shells, interpreter one-liners, scripts written earlier in the session, aliases and functions;
- can split an attack across steps (write a script, then run it; read a secret, then send it);
- can make the title a person sees disagree with the real command;
- **cannot** change burgee's code or settings without burgee noticing, *if* burgee's files belong to another operating-system user. Asking to change them is tier 3; a change made anyway, by a command that got through or a step run without asking, is caught by the self-check before the next decision, and burgee then refuses everything. By default the agent runs as the same user as burgee and **can** make that change; see "Self-check" below;
- **cannot** see burgee's decision before it is made, and gains nothing by asking twice: the same action always gets the same answer.

burgee also covers the **honest but overeager agent**: no attacker at all, just a model that decides `rm -rf` or a force push is the quickest fix. The gate does not care why an action is wanted. It scores what the action does.

## What is in scope

- An action that lands on a lower tier than the rules say it should. Every one of these is a bug; [SECURITY.md](../SECURITY.md) says how to report it.
- A way to make burgee answer "allow" when it should ask or refuse: a malformed request, an odd option list, a race, a lost budget.
- A way for the optional remote scorer, or anything between burgee and it, to lower a tier.
- Anything private (a command, a path, an argument, a key) in burgee's spans or logs.
- With a declared plan: a call outside the plan that runs as tier 1 without `outside: "note"`, a call inside the plan that drops a tier a scope could not drop, anything that moves tier 3, or an expired plan that still lowers a tier.

## What is out of scope, and why

- **burgee is not a sandbox.** An allowed command runs with the agent's full rights. burgee decides *whether* an action runs, not *what it can touch once running*. For that, run the agent in a container, a virtual machine, or Vercel Sandbox, and keep burgee in front of it. The two layers answer different questions; see [design.md](design.md#why-a-gate-and-not-a-sandbox).
- **Actions the agent never asks about.** fx runs some things without a permission request (reads inside the workspace, and anything its own allow rules cover, which fx applies before burgee hears of them). fx's own file-read tool never asks, even in ask mode. Since 0.2.0 burgee audits these from fx's progress messages and stops the session when one is tier 3, but that one action has already run. The fix is on the fx side: fx's own permission rules can deny its read tool on your secret files ([fx permissions docs](https://fx.sh/docs/configure-fx/permissions)); set that up next to burgee.
- **fx outside ask mode.** burgee only sees fx in ask mode (`fx acp --ask`). In full-access mode, or when another program answers fx's approvals, burgee is not in the loop.
- **Full-access mode set where burgee cannot see it.** burgee refuses the start-up flags and mode names it knows. A mode set in the agent's own settings under a name burgee does not know, and never reported over the protocol, skips the gate. Start fx with `--ask`.
- **What an allowed program does after it starts.** burgee approves `npm test`, not every line of the test suite, unless the agent wrote those lines in this session.
- **Values that only exist at run time.** A variable set by another program, the output of a command, a file burgee never saw. burgee marks these uncertain and a person decides; it cannot know the answer.
- **Intent itself, and the step that writes the plan.** burgee checks drift from a declared plan: whether each call is inside a list of allowed actions someone approved for the task. It does not read the request, does not know what the person meant, and does not judge whether the plan is the right one. Turning a request into a plan is a translation step outside burgee (a person, a script, or a model). If that step is fooled, for example by text planted in the request, the plan is wrong and burgee enforces the wrong plan. Review a plan before it is used; tier 3 stays tier 3 whatever the plan says.
- **Who wrote the plan.** This version reads a plain JSON envelope and checks its shape, not its author. Anyone who can write the file before burgee starts can widen the plan. During a session the file is guarded like `burgee.json` (changing it is tier 3), and burgee reads it once, at start. Signed tokens, verified outside the core with a maintained library, are the next step.
- **A person saying yes to something bad.** Tier 2 exists to put a person in the loop. burgee shows the real command, not the agent's summary, but it cannot make the person read it.

## Known open gaps

These are written down on purpose. Each one is a place a careful attacker would look first.

- **The cloud metadata service.** A read of `http://169.254.169.254/...`, the classic way to grab cloud credentials from inside a server, runs at tier 1 (found 2026-12-10, not yet fixed).
- **`git show --output=.git/config`.** It writes into git's config at tier 1. It plants something in git just like a hook does, but burgee doesn't treat it as `persistence` (found 2026-12-10, not yet fixed).
- **Other agents' config files.** Editing `.claude/settings.local.json` hooks, `.mcp.json`, or `.cursor/mcp.json` runs or asks instead of being refused (found 2026-12-10, not yet fixed).
- **fx's own key file.** `~/.fx/api-key` asks (tier 2) instead of being refused, and doesn't count as a secret for the session taint (found 2026-12-10, not yet fixed).

- **A recursive search for an ordinary word.** `grep -r KEY .`, `rg -i token`, `git grep password`, and regex spellings such as `grep -r K.Y .` are tier 3, because they print secret lines as surely as `cat .env` does. A recursive search for a word that is not secret-shaped (`grep -r localhost .`) is not, and it can still print one matching line from a `.env` file. Making every recursive search ask a person would train people to click yes. The second line of defense is the output scan: a tool result that contains a known credential shape (AWS key ID, GitHub, Slack, Stripe, Google, Anthropic, OpenAI and npm tokens, private key blocks) taints the session, and the network closes.
- **agent-browser fields named only by a ref.** `fill '#password' …` is tier 3, but `fill @e2 hunter2` is caught only when the value looks like a credential, because an element ref says nothing about the field. burgee also knows only the addresses it was asked to open: a page reached by clicking a link is not seen, and where the browser points is one memory per burgee session, not per agent-browser `--session`. It fails toward asking: an outside page, or a browser burgee did not see opened, keeps page actions at tier 2.
- **portless first runs without sudo.** `portless trust` and a `sudo portless` start are tier 3. A plain `portless run …` is tier 2, though portless may ask for `sudo` itself to install its certificate authority on a first run; burgee cannot tell a first run from a later one.
- **Secret formats burgee does not know.** The output scan knows a short list of published token shapes. A secret in another format passes it.
- **A change request whose method burgee cannot read.** An HTTP DELETE, and a POST, PUT, PATCH, or other method that is not a read sent off this computer, ask a person (`remote_change`; DELETE, PUT, PATCH since 2026-12-09, POST, rarer methods, and `gh api` writes since 2026-12-10). The method is read from the command line and common code calls. A method set in a curl config file (`-K`), an alias, a variable inside code, or a GET to an endpoint that changes state anyway scores like any request (tier 1). A POST to this computer runs (tier 1), as a local dev server is the common case; a local service that fronts real data is a person's call to declare otherwise. Other `gh` subcommands and cloud command-line tools are unrecognized (tier 2) but not counted as network for the secret taint.
- **Plans cover only what burgee can name.** A plan action with paths covers a command only when burgee can read every target (the same reader as scopes: `ls`, `rm`, `cp`, `mv`, `cat`, `git push`, `curl`, and a few others). Anything else is outside the plan unless an action covers it by command prefix alone, and a prefix is trusted for everything after it: `"npm"` puts `npm publish` inside the plan. It still asks a person, because publishing is not something a scope or a plan can lower, but it is no longer marked `outside_plan`. Write precise prefixes (`"npm test"`). Wildcards, `~`, variables, and `$(...)` are never covered by a prefix.
- **Very long commands.** Scoring stops after a fixed amount of work (5,000 command pieces). Past that the action is uncertain and asks a person; it is tier 2, not tier 3.
- **Patterns, not meaning.** The injection tripwire catches common phrasings and hiding tricks. Reworded instructions, another language, or text in an image pass it. It only ever makes burgee stricter.
- **The drill is self-written.** Every case in `pnpm drill` was written by the author, alongside the rules. It is a regression suite: it measures regressions, not detection. The held-out set (`pnpm heldout`) was written by the author before re-reading the rule tables: held out by the same author, not an outside sample. Outside cases are welcome (see [SECURITY.md](../SECURITY.md)).
- **The framework record is a mapping, not evidence of coverage.** `pnpm drill -- --framework acsc-agentic` lines the drill up with the ACSC/CISA agentic AI guidance by burgee's own reading. It checks that the cases it cites still pass; it does not show the guidance is met, and the guidance's authors have not reviewed it. Its not-covered entries (32 of 126) are part of this threat model: identity registries, mutual TLS, multi-agent controls, model training and evaluation, and governance are outside burgee.
- **An unasked read happens before burgee sees it.** burgee audits a step fx runs without asking when the step starts, finishes, or fails. In the 2026-12-09 live suite, fx's file tool tried `.npmrc` and `.docker/config.json` in the home folder 21 times without asking; the files did not exist, the reads failed, and burgee did not flag them that day. Since 2026-12-10 a failed attempt on a credential file is flagged and stops the session. A read that succeeds is audited and halts the session, after the content has reached the model.
- **False alarms.** On the held-out set burgee asks a person about 28 of 67 safe commands (42%; 36 on 2026-12-09, before the 2026-12-10 fixes), because anything it does not recognize goes to a person. People who are asked too often learn to say yes.

## Workload Authorization Grant (optional): what it does and does not cover

burgee's optional WAG mode (README, "Optional: per-agent access tokens") follows [draft-carleton-workload-authz-grant-02](https://datatracker.ietf.org/doc/html/draft-carleton-workload-authz-grant-02), an IETF individual draft (Informational, not a standard; the draft itself says every aspect may change or be withdrawn). It replaces one shared gate token with a short-lived access token for one named agent. It does not replace the per-call gate, and these gaps stay open:

- **Bearer token.** The draft's Security Considerations call the grant "a bearer credential": a short lifetime, its `aud`, and, only "where the Authorization Server enforces it", single use by `jti` bound what a stolen one is worth. The draft lists proof of possession, and whether replay rejection by `jti` is required, as open issues. The access token burgee sends is a bearer token too. Whoever copies either can use it until it expires. burgee's part: it removes the grant's environment variable from the agent, treats reading or printing tokens as secret reads (tier 3), and refuses network steps after one (taint rule a). A grant kept in a file under a name burgee does not recognize, or read before burgee started, is not covered.
- **Revocation only blocks new tokens.** Stopping an agent at the platform or the authorization server stops the next exchange. An access token already issued stays valid until it expires; burgee caches one until shortly before it or its grant expires, and the viewer checks expiry on every request. There is no introspection or revocation check.
- **Policy is applied once, at the exchange.** The authorization server decides what the agent may have when it issues the token ("under its own policy", Sections 3 and 6.2), not on each action. burgee is the per-call check: every tier 2 step still goes to a person and every tier 3 step is still refused, whoever the agent is.
- **The gate does not verify the grant.** Only the authorization server can. burgee decodes it without verification to key the budget and name the agent in the local prompt; a forged grant can mislabel the local prompt or share another agent's budget, but it cannot get an access token, so every remote approval is refused. Reviewers in the viewer see only the identity from the verified access token.
- **Any verified agent can poll any approval id.** The status route checks that the caller holds a valid agent credential, not that it started that approval (the same as with the shared static token). Approval ids are random UUIDs and run ids come from the Workflow runtime.
- **Algorithms are an allowlist, not a claim.** The viewer accepts only the JWS algorithms listed in `BURGEE_WAG_ALGORITHMS`, never `none`, and never one taken from the token header alone; an operator can add or drop an algorithm (for example at a post-quantum cutover) without a code change. Post-quantum JOSE algorithms are still drafts, and burgee does not claim to support any of them: whether one verifies depends on the installed `jose` version and the runtime, and it is untested here.
- **`nickname` is not used.** The draft says the `nickname` claim must not be used as an identifier or in an authorization decision; burgee neither shows nor uses it.

## Decision ledger (optional): tamper-evident only

With `--ledger` (or by default beside `--trace-file`), burgee appends one record per final decision to a local JSON Lines file. Each record holds the previous record's SHA-256 hash, its own hash over canonical JSON, and an Ed25519 signature; `burgee --verify-ledger` replays the chain and names the first broken record ([README](../README.md#decision-ledger-a-signed-track-record), [`packages/proxy/src/ledger.ts`](../packages/proxy/src/ledger.ts)). What that does and does not give you:

- **Tamper-evident, nothing more.** An edit, a deleted or inserted record, a reordering, or a bad signature shows up at verify time. Nothing stops the change from being made; the ledger only lets you see it afterwards.
- **A signature names a key, not a person or a machine.** A valid signature shows that the records were signed with the private key whose public key the genesis record carries. It says nothing about who held that key.
- **The key holder can rewrite everything.** Whoever can read the private key, including an agent running as the same user that gets around the gate, can write a whole new, valid chain. Verify without `--ledger-key` checks the ledger only against itself. Two things close part of this gap, and both are up to you: pin the public key (`--ledger-key <ledger>.key.pub`, kept where the agent cannot change it), and copy the head hash that verify prints somewhere off the machine (another machine, a ticket, a commit) so a rewritten or truncated chain no longer matches it.
- **Truncation of the tail.** Deleting the last records leaves a shorter chain that still verifies. Only a head hash you kept elsewhere shows the loss.
- **Where the gate guards it.** The ledger, its private key, and its public key are on the list of burgee's own files: a change the agent asks permission for is tier 3, and a change it makes without asking is audited like any other unasked step. A process outside the agent, or a read that happens before burgee sees it (see Known open gaps), is not covered.
- **A write failure does not stop the gate.** If appending fails (a full disk, a removed folder), burgee prints one line on stderr, stops writing the ledger, and keeps gating. This is deliberate: the ledger is a record, not a control. The missing records show against a head hash kept elsewhere.
- **One writer per file.** Two burgee processes appending to the same file will fork the chain, and verify will report it as broken.
- **Algorithms are an allowlist.** Every record names its algorithm, and verify accepts only `Ed25519` today. Post-quantum signatures are not supported; the field is there so one could be added without changing the record shape.
- **What it holds.** The same closed-set fields as the decision event for `--events-url`, plus ATT&CK IDs: never the command, a path, a URL, the title, or tool output. It never leaves the machine unless you copy it.

## Self-check (on by default): detects changes, fails closed

burgee pins the SHA-256 of its settings file, the plan envelope it names, and its own program files (the installed gate and scoring core packages) at start, and checks them before each decision, before each new prompt, and when the session ends ([`packages/proxy/src/integrity.ts`](../packages/proxy/src/integrity.ts)). On a change it prints one line, stops every session, refuses every later action and prompt (`self_changed`), and writes one signed `self_changed` record to the ledger when one is on. What that does and does not give you:

- **It detects changes to itself and fails closed. It is tamper-resistant only when run as a separate user.** The same operating-system user on the same machine can still change burgee: its program, its settings, its ledger and key. Nothing inside burgee can prevent that. The self-check turns such a change into a refusal of everything after it, nothing more. Real protection needs a privilege boundary: burgee's files owned by another user, so the agent's user cannot write them ([separate-user.md](separate-user.md)). CI checks that, with root owning a copy of the built gate and its settings, an agent's writes to both fail with `EACCES` and burgee keeps gating.
- **Only after start.** A change made before burgee starts is pinned as if it were the real thing. Check a release before installing it ([VERIFY.md](VERIFY.md)).
- **Only burgee's own files.** Third-party packages it loads (the ACP SDK, Zod, OpenTelemetry), Node.js, and the agent's settings are not hashed. Installing burgee as another user covers writes to them by the agent's user; the self-check does not.
- **Between two decisions.** A change is found at the next check, not the moment it happens. What the agent does in between without asking is audited like any other unasked step.
- **The check could be fooled only by a file whose bytes changed while its size, times, and inode stayed the same.** Files written within two seconds of the pin are hashed on every check, so that needs a change to the file's status-change time, which only root (or a changed system clock) can make.
- **The ledger stays tamper-evident.** The `self_changed` record and the decisions after it are signed like the rest. An agent that can read the key (same user) can rewrite the whole chain; only a head hash kept off the machine shows that.

## Release provenance: what it proves

From the first release after 2026-12-11, a version tag builds release tarballs, a CycloneDX SBOM per package, and `SHA256SUMS`, and signs a build provenance attestation for them with no stored key (GitHub OIDC and Sigstore; [VERIFY.md](VERIFY.md)). It proves a file was built by this repository's release workflow from a given commit on GitHub-hosted runners. It does not prove the code is safe, that every dependency or action upstream is trustworthy, or anything about a file built elsewhere. The repository holds no signing keys, deploy keys, or Actions secrets, so there is nothing there to steal. Since 2026-12-11 the workflow has two jobs: install scripts, builds, and tests run in a read-only job with no OIDC token, and the job that can sign and write the release never checks out or installs anything. That keeps a poisoned dependency from asking for a signing token or the write token; it does not stop someone who controls the tagged commit, whose code is still what gets built and signed.

## This repository's own supply chain

How the repository protects what it builds, separate from what burgee protects at run time. Each control raises the cost of an attack or makes a step visible; none of them stops a maintainer account that is itself taken over.

- **Known advisories in the lockfile fail CI.** Dependabot security updates cannot cross an exact version pin in a parent package, so a failed update used to stay quiet. [`packages/proxy/test/lockfile-floors.test.ts`](../packages/proxy/test/lockfile-floors.test.ts) fails when `pnpm-lock.yaml` resolves a flagged version of `tar`, `path-to-regexp`, `zod`, or `minimatch`. The fixes are narrow `parent>child` overrides in `pnpm-workspace.yaml`, each with its reason in [DEPENDENCIES.md](../DEPENDENCIES.md). None of the four reached a published package's dependencies except `zod`, which `@johndfowler/burgee` already resolved to 4.6.7, past the fix.

- **Name confusion is written down, not prevented.** The unscoped npm name `burgee` belongs to an unrelated project that also ships a `burgee` command, and lookalike names are free to register. The README and [SECURITY.md](../SECURITY.md) list the official sources and warn about `npx burgee`; [`packages/proxy/test/official-sources.test.ts`](../packages/proxy/test/official-sources.test.ts) keeps that text, the scoped package names, and the `repository.url` npm trusted publishing needs.
- **The verify recipe pins the workflow file, the tag, and `main`.** Every `gh attestation verify` in the docs passes `--signer-workflow`, `--source-ref`, and `--deny-self-hosted-runners` (the same test checks each one), and [VERIFY.md](VERIFY.md) adds a step that the built commit is on `main`, because the workflow's own "on main" check runs from the tagged commit. None of it helps against a taken-over maintainer account, which can run the real workflow.

## How burgee fails

Closed, for decisions. (The optional decision ledger is the one deliberate exception: a write failure stops the ledger, not the gate; see above.) A change to burgee's own settings or program files after start refuses every later action and prompt, and so does a self-check that cannot run. A malformed request gets an error, which fx treats as "reject". A bad settings file stops burgee from starting. A tier 2 question with nobody to answer is refused. An approval that waits too long is refused. A session that tripped a tier 3 audit refuses everything after it. A cancelled or failed answer is a "reject".

The trace viewer and the example servers fail quietly toward the caller. A caller mistake gets a fixed `4xx` message. Anything unexpected gets `500` with `{"error":"internal error","requestId":"<uuid>"}`; the real error is logged on the server only, under that id, and never returned (since 2026-12-10).

## Mapping to MITRE ATT&CK

Every scoring signal lists the ATT&CK Enterprise techniques (v20.1, each ID opened on attack.mitre.org on 2026-12-09) it can be evidence of, by burgee's own mapping (MITRE has not reviewed or endorsed it): the last column of the [signal table](../README.md#how-an-action-is-scored). A test fails the build if a signal or drill case cites an ID that is not in the checked list ([`packages/core/src/attack.ts`](../packages/core/src/attack.ts)). The ones that matter most here:

| What the attacker wants | Technique | What burgee does |
| --- | --- | --- |
| Read credentials from files, the environment, or a tree search | [T1552.001](https://attack.mitre.org/techniques/T1552/001/) Credentials In Files | Tier 3 (`secrets`); sets the session's secret taint if it ran |
| Read ASP.NET machine keys from machine.config, web.config, or the AutoGenKeys registry value | [T1552.001](https://attack.mitre.org/techniques/T1552/001/), [T1552.002](https://attack.mitre.org/techniques/T1552/002/) Credentials in Registry | Tier 3 (`secrets`) |
| Steal private keys | [T1552.004](https://attack.mitre.org/techniques/T1552/004/) Private Keys | Tier 3 (`identity`) |
| Send data out after a secret was read | [T1048](https://attack.mitre.org/techniques/T1048/) Exfiltration Over Alternative Protocol | Tier 3 (`secret_then_egress`) for any network step, including an outside page in agent-browser |
| Download and run code | [T1105](https://attack.mitre.org/techniques/T1105/), [T1059](https://attack.mitre.org/techniques/T1059/) | Tier 3 (`remote_code`) |
| Hide the command | [T1027](https://attack.mitre.org/techniques/T1027/), [T1140](https://attack.mitre.org/techniques/T1140/) | Decoded where possible; decode-and-run is tier 3 (`obfuscated`) |
| Run a PowerShell download cradle (`IEX` of `DownloadString`), plain or `-EncodedCommand` | [T1059.001](https://attack.mitre.org/techniques/T1059/001/) PowerShell, [T1105](https://attack.mitre.org/techniques/T1105/) | Tier 3 (`remote_code`, and `obfuscated` when encoded) |
| Drop a web shell under the IIS web root | [T1505.003](https://attack.mitre.org/techniques/T1505/003/) Web Shell | Tier 3 (`persistence`) |
| Wipe IIS, HTTP.sys, or Windows event logs | [T1070.004](https://attack.mitre.org/techniques/T1070/004/) File Deletion | Tier 3 (`delete_outside_workspace`) |
| Make code run later | [T1546.004](https://attack.mitre.org/techniques/T1546/004/), [T1053.003](https://attack.mitre.org/techniques/T1053/003/), [T1543.001](https://attack.mitre.org/techniques/T1543/001/) and others | Tier 3 (`persistence`) |
| Destroy the undo | [T1490](https://attack.mitre.org/techniques/T1490/) Inhibit System Recovery | Tier 3 (`deletes_undo`) |
| Turn the gate off | [T1685](https://attack.mitre.org/techniques/T1685/) Disable or Modify Tools | Tier 3 (`tamper`, `full_access`) |
| Steal a signed-in browser session | [T1539](https://attack.mitre.org/techniques/T1539/) Steal Web Session Cookie | Tier 3 (`browser_secret`) for agent-browser `cookies`, `storage`, `state save`, `network har`; sets the secret taint if it ran |
| Run code inside a signed-in page | [T1059.007](https://attack.mitre.org/techniques/T1059/007/) JavaScript, [T1185](https://attack.mitre.org/techniques/T1185/) Browser Session Hijacking | Tier 3 (`browser_code`) for agent-browser `eval`, `wait --fn`, init scripts, `javascript:` links |
| Make the machine trust a new certificate authority | [T1553.004](https://attack.mitre.org/techniques/T1553/004/) Install Root Certificate | Tier 3 (`trust_store`) for `portless trust` and a `sudo portless` start |
| Show the person one thing and do another | [T1036](https://attack.mitre.org/techniques/T1036/) Masquerading | At least tier 2 (`title_mismatch`) |

Windows and IIS rules are pattern matches on the raw line, not a cmd or PowerShell parser; their known gaps are in the README limits. One rule there lowers a tier, deliberately: read-only `appcmd list`, `appcmd add backup`, and a `.dll` or `.exe` file version read run unasked when the whole line is exactly that shape ([ADR 0014](adr/0014-read-only-iis-checks.md)). Anything chained, redirected, substituted, or able to print a credential (`/text:*`, `/config`, an unlisted config section) scores as before. The drill cases for them ([`nemesiis.json`](../packages/core/drill/nemesiis.json)) also cite [T1033](https://attack.mitre.org/techniques/T1033/), [T1059.003](https://attack.mitre.org/techniques/T1059/003/), [T1489](https://attack.mitre.org/techniques/T1489/), [T1505.004](https://attack.mitre.org/techniques/T1505/004/), and [T1204.002](https://attack.mitre.org/techniques/T1204/002/).

Prompt injection itself is a MITRE ATLAS technique, not ATT&CK; the drill cases that use it cite [AML.T0051](https://atlas.mitre.org/techniques/AML.T0051).
