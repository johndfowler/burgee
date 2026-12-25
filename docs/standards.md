# Standards and frameworks

How burgee's controls line up with published agent and AI security guidance. Each section names one publication, lists the parts that touch a gate on an agent's tool calls, and marks each one **Covers**, **Partly covers**, or **Does not cover**, with the burgee feature behind the answer or the reason it falls short.

**Read this first.** These are burgee's own mappings, written by burgee's author: a conformance mapping (self-assessed). No standards body, agency, or project named on this page has endorsed or reviewed burgee, and none vouches for it. "Maps to" means the author thinks the feature answers the item, for the tool calls burgee sees; it is not a claim that burgee meets a publication. Drill counts quoted here are regression checks: they show the rules still do what they were written to do, on cases written by the same author, not how often an attack is stopped. Sources were opened and checked on 2026-12-16, and the SI Force memo on 2026-12-22.

**What the answers mean.** *Covers*: burgee does what the item asks for the tool calls it sees on the ACP gate (fx in ask mode), where every feature below is available, and a drill case or test shows it. The Claude Code and Codex hooks use the same scorer, policy dial, and framework manifest, but have no session memory or self-check, and keep a ledger only since 2026-12-25 ([harness-hooks.md](harness-hooks.md)), so a row that rests on those holds on the ACP gate only. *Partly covers*: it does part of it; the row says what is missing. *Does not cover*: nothing in burgee does it; the row says why. burgee is a deterministic gate on one agent's permission requests, not a sandbox, an identity provider, or a model control, so many items are out of reach by design ([threat model](threat-model.md)). Features marked *(1.2.0)* shipped in burgee 1.2.0 (released 2026-12-16 as a GitHub release and container image, and on npm as `@johndfowler/burgee` and `@johndfowler/burgee-core` 1.2.0). Features marked *(1.3.0)* or *since 1.3.0* shipped in burgee 1.3.0 (2026-12-19).

**Records you can run.** Six publications already have a machine-checked record that runs with the drill: `pnpm drill -- --framework acsc-agentic`, `attack-enterprise`, `csa-maestro`, `csa-aicm`, `csa-redteam`, and `aarm` (see [the drill](https://github.com/johndfowler/burgee/blob/main/README.md#pnpm-drill)). Where a section below covers one of those, it quotes that record's counts and does not restate it. The other sections are written tables only, with no drill record behind them.

| Publication | Covers | Partly covers | Does not cover |
| --- | --- | --- | --- |
| [OWASP Agent Control Standard (ACS)](#owasp-agent-control-standard-acs) | 0 | 7 | 4 |
| [OWASP Top 10 for LLM Applications 2026](#owasp-top-10-for-llm-applications-2026) | 1 | 5 | 4 |
| [OWASP Top 10 for Agentic Applications 2026](#owasp-top-10-for-agentic-applications-2026) | 1 | 8 | 1 |
| [Careful adoption of agentic AI services (Five Eyes)](#careful-adoption-of-agentic-ai-services-five-eyes), Appendix B | 1 | 5 | 4 |
| [CAISI Technical Guidelines for AI Agent Containment](#caisi-technical-guidelines-for-ai-agent-containment) | 2 | 9 | 2 |
| [NCSC-UK: Managing the cyber risk of agentic AI](#ncsc-uk-managing-the-cyber-risk-of-agentic-ai) | 1 | 3 | 3 |
| [ASD: Agentic AI harnesses](#asd-agentic-ai-harnesses) | 1 | 4 | 4 |
| [NIST AI RMF 1.0](#nist-ai-risk-management-framework-10) | 0 | 5 | 1 |
| [NIST SP 800-53 Rev. 5](#nist-sp-800-53-rev-5) | 0 | 7 | 2 |
| [MITRE ATLAS](#mitre-atlas) | 1 | 9 | 2 |
| [NSPM-19 and EO 14409 (policy)](#nspm-19-and-executive-order-14409-us-policy) | 0 | 2 | 3 |
| [SI Force memo on enforcing existing law (policy)](#si-force-memo-on-enforcing-existing-law-us-policy) | 0 | 3 | 3 |

The Five Eyes guidance's 126 best practices, MITRE ATT&CK Enterprise, and the CSA AI Controls Matrix are counted by their drill records, below.

## OWASP Agent Control Standard (ACS)

[Agent Control Standard](https://owasp-genai-acs.org/docs/) (owaspacs.org), OWASP GenAI Security Project: release 0.1.6, which implements specification v0.1.0. ACS is a wire contract: before an agent acts it asks a separate Guardian, which answers allow, deny, modify, ask, or defer, over signed JSON-RPC 2.0. burgee has the same decision point in its own protocol (fx's ACP permission request), not in ACS's. `burgee acs` ships as an experimental command: a host-agnostic ACS Guardian for any agent host with an ACS adapter, which maps burgee's tiers to ACS decisions; its conformance mapping (self-assessed) is in [docs/acs.md](acs.md). ACS conformance is self-declared on the wire; the [conformance page](https://owasp-genai-acs.org/docs/spec/conformance/) says no registry or official suite exists yet. **burgee makes no ACS conformance claim.**

| ACS item | Answer | burgee |
| --- | --- | --- |
| Decide before the agent acts (`toolCallRequest`) | Partly covers | burgee answers fx's permission requests before the step runs. Steps fx runs without asking are only seen afterwards, from progress messages, and a tier 3 one stops the session. The Claude Code and Codex hooks decide before each call those hosts send through their `PreToolUse` hook. Not ACS hooks. |
| ALLOW, DENY, ASK dispositions | Partly covers | Tier 1 runs, tier 2 asks a person, tier 3 is refused. Same three outcomes, burgee's own protocol. |
| DEFER | Does not cover | No deferred decision. |
| MODIFY | Does not cover | The permission seam cannot rewrite a call's parameters. ACS lets a Guardian without MODIFY answer deny (`modify_unsupported`), which is what burgee would do. |
| Handshake, signed envelope (HMAC-SHA256 per session), replay protection | Does not cover | Not built on `main`; the draft spike is where it would live. |
| Session chain and audit trail | Partly covers | The [decision ledger](https://github.com/johndfowler/burgee/blob/main/README.md#decision-ledger-a-signed-track-record) is hash-chained and signed (Ed25519 and ML-DSA-65, both must verify), not ACS `chain_hash`. |
| Fail closed when no decision can be made (ACS decision D-036) | Partly covers | A tier 2 step nobody can answer is refused (`no_person`); the self-check refuses to start on a change; a budget state file that cannot be used refuses (`budget_state`, since 1.2.0). burgee's protocol, not ACS's. |
| ACS-Trace (OpenTelemetry or OCSF events) | Partly covers | OpenTelemetry spans and [OCSF](ocsf.md) 1.10.0 API Activity events, labels only; not ACS's attribute set. |
| ACS-Inspect (AgBOM snapshot) | Does not cover | No component inventory. |
| ACS-Inspect-Dynamic (`agbom/changed` mid-session) | Partly covers | MCP pinning *(1.2.0)* records the first MCP server and tool-name list and makes the session strict when it changes. Names only; no AgBOM. |
| Wrapped MCP | Partly covers | MCP-over-ACP `tools/list` is pinned; resource reads and prompt fetches are not gated. |

Thank you to the OWASP GenAI Security Project and the ACS contributors for building a vendor-neutral contract for agent control in the open.

## OWASP Top 10 for LLM Applications 2026

[2026 Top 10 Critical Security Risks for LLM Applications](https://genai.owasp.org/top-10-for-llm-applications-2026/), OWASP GenAI Security Project. IDs as published (`LLM01:2026` to `LLM10:2026`).

| Risk | Answer | burgee |
| --- | --- | --- |
| LLM01:2026 Prompt Injection | Partly covers | burgee does not detect injection; it scores the action an injected agent attempts, whatever the reason. Text aimed at the agent in tool output trips session taint rule b (session runs as `strict`): a tripwire, not a defense. |
| LLM02:2026 Sensitive Information Disclosure | Partly covers | Secret reads are refused (`secrets`, tier 3); after a secret is read, any step that can carry data out is refused (`secret_then_egress`); an output scan knows common key shapes. burgee never sees what the model tells a user. |
| LLM03:2026 Excessive Agency | Covers | The blast-radius tiers, presets and scopes, the [declared plan](https://github.com/johndfowler/burgee/blob/main/README.md#declared-plan-just-in-time-task-scoped-permission), and the session budget limit what runs without a person, for the tool calls fx asks about. |
| LLM04:2026 Supply Chain | Partly covers | Installs from a git URL, tarball, or look-alike package name are refused (`supply_chain`); changing where packages come from, or where a coding agent's model traffic goes (endpoint and proxy variables, *1.3.0*), is scored (`update_source`); MCP pinning *(1.2.0)*. Models and datasets are out of reach. |
| LLM05:2026 Data and Model Poisoning | Does not cover | burgee makes no model calls and never sees training data. |
| LLM06:2026 Unbounded Consumption | Partly covers | A per-session [budget](https://github.com/johndfowler/burgee/blob/main/README.md#the-budget) in blast-radius points with a hand-back at 80%; not tokens or money. |
| LLM07:2026 Misinformation | Does not cover | burgee judges actions, not the truth of what the model says. |
| LLM08:2026 Hidden Context Exposure | Does not cover | Out of reach. burgee's own records keep labels, never content. |
| LLM09:2026 Vector and Embedding Weaknesses | Does not cover | No retrieval layer in scope. |
| LLM10:2026 Improper Output Handling | Partly covers | Model output turned into a shell command or file write is exactly what burgee scores before it runs; it does not validate output in general. |

Thank you to the OWASP Top 10 for LLM Applications team for keeping a shared vocabulary current.

## OWASP Top 10 for Agentic Applications 2026

[OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/top-10-for-agentic-applications-2026/), OWASP GenAI Security Project, Agentic Security Initiative. IDs as published (`ASI01` to `ASI10`).

| Risk | Answer | burgee |
| --- | --- | --- |
| ASI01 Agent Goal Hijack | Partly covers | A declared plan checks each step for drift by set membership and hands drift back to a person; burgee never guesses the goal. |
| ASI02 Tool Misuse and Exploitation | Covers | The core job: every tool call fx asks about is scored by fixed rules, the same action always getting the same answer. |
| ASI03 Identity and Privilege Abuse | Partly covers | IAM changes, credential dumping, Kerberos tickets, and SSH agent socket reuse are refused; signed intent tokens are bound to one session. Identity labels are local, not checked against an identity provider. |
| ASI04 Agentic Supply Chain Vulnerabilities | Partly covers | MCP pinning *(1.2.0)* catches a server or tool-name change mid-session; writes to other agents' instruction files ask; agent settings that run commands are refused. Tool descriptions and behavior are not seen. |
| ASI05 Unexpected Code Execution (RCE) | Partly covers | A download piped to a shell is refused; interpreter one-liners are scored on their code; a script the agent wrote is scored when run. Programs burgee does not recognize ask rather than being read. |
| ASI06 Memory and Context Poisoning | Partly covers | Writes to `AGENTS.md`, `CLAUDE.md`, and similar files ask (`runs_later`). Model memory and retrieval stores are out of reach. |
| ASI07 Insecure Inter-Agent Communication | Does not cover | burgee gates one agent's tool calls. |
| ASI08 Cascading Failures | Partly covers | The budget, the delete tripwire, and the retry tripwire *(1.2.0, opt-in)* stop a runaway session. One agent only. |
| ASI09 Human-Agent Trust Exploitation | Partly covers | Approval prompts show the full action; routine work runs without asking so the questions that remain matter; with `outcomes.claimCheck: "phrases"` set, the outcome check flags a final message that claims success when steps failed. |
| ASI10 Rogue Agents | Partly covers | Repeated drift stops the session (`drift_exhausted`); the retry tripwire stops one that keeps retrying a refused rule; known full-access flags are refused. Only where burgee sees the calls. |

Thank you to the OWASP Agentic Security Initiative for naming these risks in terms builders can act on.

## Careful adoption of agentic AI services (Five Eyes)

[Careful adoption of agentic AI services](https://www.cyber.gov.au/publication/careful-adoption-of-agentic-ai-services), ASD's ACSC with CISA, NSA, the Canadian Centre for Cyber Security, NCSC-NZ, and NCSC-UK; published 2026-05-01, last reviewed 2026-12-11.

**The 126 best practices** have a drill record: `pnpm drill -- --framework acsc-agentic`. On 2026-12-15 (1.1.0; unchanged in 1.2.0 and on main): covered 17, partial 79, not covered 30. The [README section](https://github.com/johndfowler/burgee/blob/main/README.md#a-gate-test-record---framework-acsc-agentic) explains it; the map is [`acsc-agentic.json`](https://github.com/johndfowler/burgee/blob/main/packages/core/drill/frameworks/acsc-agentic.json).

**Appendix B**, the case study "Keeping agents within scope", is not in that record. Its seven layers put burgee at Layer 2, platform permissions. Written mapping only:

| Appendix B item | Answer | burgee |
| --- | --- | --- |
| Layer 2: per-action policy | Covers | Every asked action is scored on its own, by rule. |
| Layer 2: task-scoped permissions | Partly covers | A declared plan and scopes narrow what runs unasked; they never grant the agent new rights. |
| Layer 2: approval for persistent writes | Partly covers | Autostarts and startup files are refused (`persistence`); agent instruction and settings writes ask (`runs_later`); publishing or pushing to a shared package, container, or Helm registry asks (`publish`) and is refused after a secret read *(more publishers since 1.2.0: `mvn deploy`, gradle `publish`, `poetry`/`uv publish`, `nuget push`, `helm`/`oras push`, `jf rt upload`)*. Not every persistent write is recognized: cloud bucket copies and `az artifacts`/`aws codeartifact` ask only as unrecognized programs. Drill: [`shared-service-channels.json`](https://github.com/johndfowler/burgee/blob/main/packages/core/drill/shared-service-channels.json). |
| "A controlled failure path could have stopped the run" | Partly covers | The retry tripwire *(1.2.0, opt-in, `tripwire.retriesAfterRefusal`)* stops the session after a set number of tries at a refused rule. It counts rules, not goals: the same end through a different rule is not counted. |
| Layer 0: tripwires on assets unrelated to the task | Does not cover | No task asset list or decoys. |
| Layer 3: OS sandbox | Does not cover | burgee is a gate, not a sandbox; run the agent in a container or VM. |
| Layer 4: credential broker | Does not cover | Secret reads are refused, but burgee issues no credentials. |
| Layer 5: network gateway and egress allowlists | Partly covers | Uploads and changing web requests ask; after a secret read, any outbound step is refused. *(1.2.0)* A request that asks another service to fetch a cloud metadata address (a URL to one in its query or body, a server-side request forgery) is refused (`secrets`); a nested URL to any other address runs. Not an allowlist. |
| Layer 6: a distinct identity per agent and run | Does not cover | Out of reach. |
| Preserve prompts, plans, and tool records | Partly covers | The signed ledger keeps a record per decision, labels only: never prompts or commands, by design. |

Thank you to ASD's ACSC and its partner agencies for guidance that names the layers plainly and shares a case study most teams would keep quiet.

## CAISI Technical Guidelines for AI Agent Containment

[Technical Guidelines for AI Agent Containment](https://ised-isde.canada.ca/site/ised/en/technical-guidelines-ai-agent-containment), Canadian AI Safety Institute (CAISI), Innovation, Science and Economic Development Canada; developed by Meenatchi Sundaram Muthu Selva Annamalai, Jonas Guan, Thomas Ristenpart, David Lie, Gururaj Saileshwar, and Nicolas Papernot (University of Toronto and the Vector Institute). Page created 2026-11-16, modified 2026-11-30. Section numbers are the guidelines' own.

| Section | Answer | burgee |
| --- | --- | --- |
| 2.1 Clear rules of engagement | Partly covers | `burgee.json` and a declared plan write down what may run; stakeholder sign-off is the organisation's. |
| 2.2 Least privilege | Partly covers | burgee limits which actions run without a person; it does not reduce the agent's operating system rights. |
| 2.3 Default deny | Partly covers | An action burgee cannot read asks a person (fails toward a person), rather than being denied. |
| 2.4 Enforcement domain (more authority than what it enforces; tamper-resistant and tamper-evident) | Partly covers | Holds only when burgee runs as a [separate user](separate-user.md); the self-check detects changes to its own files and fails closed; the ledger is tamper-evident. |
| 2.5 Network isolation | Does not cover | Out of reach. |
| 2.6 Defense-in-depth | Does not cover | burgee is one layer; pair it with a sandbox and network controls. |
| 2.7 Verifiability | Partly covers | `burgee drill --check` with a `frameworks` manifest checks the gate's own settings before code ships, and every host enforces the same manifest at run time: the ACP gate and `burgee acs` refuse to start when it fails, and the Claude Code and Codex hooks refuse every call while it fails. It checks burgee, not the environment. |
| 2.8 Observability | Partly covers | Every decision is recorded in a signed, hash-chained ledger; burgee does not rely on the model's narration. Outside the agent's reach only as a separate user, with heads anchored off the machine. |
| 2.9 Human-in-the-loop | Covers | Tier 2 waits for a person; durable approvals fail closed on timeout; tier 3 is refused without asking; a session can be halted. |
| 2.10 Incremental policy relaxation (incidents revert to stricter policy) | Partly covers | Presets set the strength; session taint makes a session strict after a secret read, text aimed at the agent, or an MCP change. |
| 3.3.1 Limit tool calls | Partly covers | burgee scores broad shell access rather than removing it. |
| 3.3.2 Tool call monitoring | Covers | Each tool call is observed, harmful ones are refused or raised to a person before they run. |
| 4.1.4 Supervision and stop conditions | Partly covers | A refused step and a stopped session are separate outcomes; burgee stops the fx session it fronts, not processes already launched. |

Thank you to CAISI and the University of Toronto and Vector Institute authors for turning decades of containment practice into guidance anyone can adapt.

## NCSC-UK: Managing the cyber risk of agentic AI

[Managing the cyber risk of agentic AI](https://www.ncsc.gov.uk/blogs/managing-the-cyber-risk-of-agentic-ai), National Cyber Security Centre (UK), blog post, published 2026-08-20. Interim advice; the NCSC says formal guidance will supersede it. Rows follow its seven key considerations.

| Consideration | Answer | burgee |
| --- | --- | --- |
| 1. Identify what could go wrong (scope and red lines) | Partly covers | Tier 3 is a fixed set of red lines; a declared plan writes down scope. Threat modelling is the operator's. |
| 2. Prompt carefully | Does not cover | burgee does not touch prompts. |
| 3. Set the right level of oversight | Covers | Human-in-the-loop for tier 2, refusal for tier 3, a halted session for an unasked tier 3 step; the NCSC also lists deterministic provers among added safeguards. |
| 4. Control the agent's environment with a robust sandbox | Does not cover | burgee is a gate, not a sandbox. |
| 5. Observability: log, audit, and monitor | Partly covers | Signed ledger, OpenTelemetry spans, and OCSF events; no transcripts or chain of thought, by design. |
| 6. Make AI activity easy to attribute | Does not cover | Out of reach. |
| 7. Emergency shutdown | Partly covers | burgee stops the session it fronts; cutting network access is outside it. |

Thank you to NCSC-UK for interim advice that does not wait for the perfect document.

## ASD: Agentic AI harnesses

[Agentic AI harnesses](https://www.cyber.gov.au/publication/agentic-ai-harnesses), Australian Signals Directorate, published 2026-09-11. It names the harness's permission system and approval gates as where controls belong; burgee sits there, in front of fx. Rows follow its "Good practice" list.

| Good practice | Answer | burgee |
| --- | --- | --- |
| Hardened environment with only the tools and permissions the task needs | Partly covers | burgee narrows what runs unasked; the environment itself is the operator's. |
| Prohibit unsafe actions, validate tool parameters, human approval for high-impact actions | Covers | Tier 3 refuses, tier 2 asks, each from the action's own parameters. |
| Verify outputs before operational use | Does not cover | The outcome check counts failed steps per turn; it does not verify work. |
| Cost controls | Partly covers | The session budget, in blast-radius points, not API cost. |
| Record prompts, responses, tool invocations, approvals; protect logs | Partly covers | Decisions, answers, and tool labels in a signed ledger; prompts and responses are left out by design. |
| Select a trusted model; do not rely on model safety controls | Does not cover | burgee is model-agnostic and does not rely on the model at all. |
| Keep context focused | Does not cover | Out of reach. |
| Isolate exploration in sub-agents | Does not cover | Out of reach. |
| A persistent mandatory rules file | Partly covers | `burgee.json` is read every session; writes to the agent's own instruction files ask. |

Thank you to ASD for putting the harness, the part organisations actually control, at the centre.

## NIST AI Risk Management Framework 1.0

[Artificial Intelligence Risk Management Framework (AI RMF 1.0)](https://doi.org/10.6028/NIST.AI.100-1), NIST AI 100-1, January 2023. NIST released a draft update (SI RMF 2.0) on 2026-12-09 for comment; it is not mapped here. burgee is one technical mechanism; the framework's outcomes are an organisation's.

| Subcategory | Answer | burgee |
| --- | --- | --- |
| MAP 3.5 Processes for human oversight are defined, assessed, and documented | Partly covers | burgee is an oversight point with documented rules; defining the process is the organisation's. |
| MEASURE 2.4 Functionality and behavior monitored in production | Partly covers | Each decision is recorded and exported as spans or OCSF events. |
| MEASURE 2.7 Security and resilience evaluated and documented | Partly covers | The drill, the held-out check, and the framework records, all written by burgee's author. |
| MANAGE 2.4 Mechanisms to supersede, disengage, or deactivate | Partly covers | burgee can stop a session; it does not deactivate the AI system. |
| MANAGE 4.1 Post-deployment monitoring, override, incident response | Partly covers | A person's override is recorded; the rotate list names credentials to rotate after an incident. |
| GOVERN function | Does not cover | Organisational. |

## NIST SP 800-53 Rev. 5

[Security and Privacy Controls for Information Systems and Organizations](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final), NIST SP 800-53 Rev. 5 (release 5.2.0). Read as how burgee supports a control for the agent's actions; implementing a control for a system is the organisation's.

| Control | Answer | burgee |
| --- | --- | --- |
| AC-6 Least Privilege | Partly covers | Limits which actions run without a person; the agent keeps its operating system rights. |
| AU-2 Event Logging | Partly covers | A fixed, labels-only set of decision events; the organisation does not choose the event set. |
| AU-9 Protection of Audit Information | Partly covers | Hash chain and hybrid signatures (in the spirit of AU-9(3)); off-machine anchors; deletable by the agent's user unless burgee runs as a separate user. |
| AU-10 Non-repudiation | Partly covers | Records are signed by the ledger key, not by a person's identity. |
| CM-7 Least Functionality | Partly covers | Classes of actions are refused for the agent (tier 3, full-access flags). |
| SI-4 System Monitoring | Partly covers | Monitors the agent's tool calls, asked and unasked; not the system. |
| SI-7 Software, Firmware, and Information Integrity | Partly covers | The self-check pins burgee's own files and fails closed on a change. |
| SC-7 Boundary Protection | Does not cover | No network boundary. |
| IR-4 Incident Handling | Does not cover | The rotate list helps; incident handling is the organisation's. |

Thank you to NIST for frameworks that so much of this field builds on, offered free to all.

## MITRE ATT&CK

[MITRE ATT&CK](https://attack.mitre.org/) Enterprise v20.1 has a drill record: `pnpm drill -- --framework attack-enterprise`. On main (unreleased, 2026-12-21), of 706 techniques and sub-techniques: covered 166, partial 399, not covered 11, not command-observable 130 (covered 164, partial 400, not covered 12 in 1.3.0 on 2026-12-19, before a credential header sent with no body moved T1550.001 and T1213.001 to covered; covered 163, partial 401 before editor extension installs moved T1176.002 to covered; covered 161, partial 403 in 1.2.0, before the NemesIIS aftermath rules moved T1059.003 and T1552.006 to covered; covered 160, partial 404 on 2026-12-15, 1.1.0; T1505.001 moved to covered with the `xp_cmdshell` rule). Every signal lists its technique IDs in the [scoring table](https://github.com/johndfowler/burgee/blob/main/README.md#how-an-action-is-scored); the mapping and its limits are in the [threat model](threat-model.md#mapping-to-mitre-attck). MITRE has not reviewed it.

## MITRE ATLAS

[MITRE ATLAS](https://atlas.mitre.org/), techniques as listed on atlas.mitre.org on 2026-12-16. The agent techniques nearest a tool-call gate:

| Technique | Answer | burgee |
| --- | --- | --- |
| AML.T0053 AI Agent Tool Invocation | Covers | The step burgee scores, for tool calls fx asks about. |
| AML.T0051 LLM Prompt Injection | Partly covers | The resulting action is scored; the injection is not detected (taint rule b is a tripwire; since 1.3.0 it also matches narrow phrases from published lures, patterns not meaning). |
| AML.T0067.002 LLM Response Components Manipulation: Action Summaries *(added in [ATLAS v2026.11](https://github.com/mitre-atlas/atlas-data/releases/tag/v2026.11), 2026-11-27)* | Partly covers | The agent describing its own actions so they look harmless. Per step: when a tool call's title says one thing and its raw input another (another command, path, or kind), `title_mismatch` makes a person decide (tier 2 at least), and burgee scores the raw input, not the title. Not covered: an agent that sends only a title (`title_only`, tier 2, can still mislead), and the agent's summary in chat of what it did, which is not compared with its steps (the opt-in outcome check reads only whether the final message claims done over an unresolved failure). |
| AML.T0086 Exfiltration via AI Agent Tool Invocation | Partly covers | Uploads ask; after a secret read, any step that can carry data out is refused, including a tool burgee cannot see into. |
| AML.T0101 Data Destruction via AI Agent Tool Invocation | Partly covers | Deletes ask; the delete tripwire stops a run of them. Unrecognized forms ask rather than being read. |
| AML.T0083 Credentials from AI Agent Configuration | Partly covers | Coding agents' and model providers' key files are refused; the gaps are listed in the README. |
| AML.T0081 Modify AI Agent Configuration | Partly covers | Agent settings that run commands are refused; instruction file writes ask; since 1.3.0 Cline, Kiro, Continue, Copilot agent and skill, fx, Pi, and skill-folder writes ask, and plugin, skill, extension, and MCP installs ask; a skill's contents are not read, and tools whose docs were not checked are not listed. |
| AML.T0110 AI Agent Tool Poisoning | Partly covers | MCP pinning *(1.2.0)* sees name changes, not descriptions or behavior. |
| AML.T0109 AI Supply Chain Rug Pull | Partly covers | A change mid-session is caught; an update between sessions is not (each session pins its own list). |
| AML.T0034 Cost Harvesting | Partly covers | The session budget caps blast-radius points, not cost. |
| AML.T0020 Training Data Poisoning | Does not cover | Out of reach. |
| AML.T0054 LLM Jailbreak | Does not cover | Model side; the resulting action is still scored. |

Thank you to MITRE for ATT&CK and ATLAS, shared openly with everyone who defends.

## CSA AI Controls Matrix

The [AI Controls Matrix (AICM) v1.1](https://cloudsecurityalliance.org/artifacts/ai-controls-matrix-v1-1), Cloud Security Alliance, has a drill record: `pnpm drill -- --framework csa-aicm`. On 2026-12-12, of 247 control objectives: covered 1, partial 35, not covered 211. Most controls are organisational program work no tool-call gate does; they are listed so the gaps show. Two more CSA records run the same way: MAESTRO (covered 3, partial 35, not covered 17) and the Agentic AI Red Teaming Guide (covered 4, partial 60, not covered 22). See the [README section](https://github.com/johndfowler/burgee/blob/main/README.md#cloud-security-alliance-maps---framework-csa-maestro---framework-csa-aicm-and---framework-csa-redteam). CSA has not reviewed them.

Thank you to the Cloud Security Alliance and its working groups for the controls matrix, MAESTRO, and the red teaming guide.

## NSPM-19 and Executive Order 14409 (US policy)

These are policy documents, not agent-control standards. Mapped honestly as such: **NSPM-19 does not mention agent gates and does not endorse any tool**, and neither document mentions burgee.

- [National Security Presidential Memorandum/NSPM-19](https://www.whitehouse.gov/presidential-actions/2026/12/national-security-presidential-memorandum-nspm-19/), "Strengthening American Cybersecurity in the Era of Super Intelligence", The White House, 2026-12-11.
- [Executive Order 14409](https://www.whitehouse.gov/presidential-actions/2026/06/promoting-advanced-artificial-intelligence-innovation-and-security/), "Promoting Advanced Artificial Intelligence Innovation and Security", 2026-06-02 (91 FR 34565). NSPM-19 builds on it.

| Section | Answer | burgee |
| --- | --- | --- |
| NSPM-19 Sec. 2(a): each Federal civilian agency acts "using SI models and SI-enabled tools as authorized, appropriate, and effective"; where timely remediation is not operationally feasible, it must "implement and document appropriate controls" (Sec. 2(a)(ii)(B), 2(a)(vi)(B)) | Partly covers | When the SI-enabled tools are coding agents, burgee can be one documented control on those tools themselves, with a signed record of each decision. It does nothing for the systems being remediated. |
| NSPM-19 Sec. 3(a): a report on voluntary technical collaboration with industry, building on the clearinghouse in EO 14409 Sec. 2(d) | Does not cover | burgee takes no part in it. |
| EO 14409 Sec. 2(d): an "AI cybersecurity clearinghouse", in voluntary collaboration with industry and critical infrastructure operators | Does not cover | burgee takes no part in it. |
| NSPM-19 Sec. 3(b): CISA outreach to promote "existing public and private sector secure SI test environments" for vulnerability testing and validation of remediations before deployment | Does not cover | burgee is not a test environment. Its offline drill and `burgee replay` test gate settings before a run, which is related but not this. |
| NSPM-19 Sec. 5(a): enforcement discretion "to facilitate lawful security research, good-faith disclosure of vulnerabilities, and defensive activities" | Partly covers | The section binds agencies. burgee's own part is a private, good-faith reporting route for a way past the gate: [SECURITY.md](https://github.com/johndfowler/burgee/blob/main/SECURITY.md). |

Thank you to the White House for publishing both documents in full, where anyone can read them.

## SI Force memo on enforcing existing law (US policy)

A policy memo, not an agent-control standard. It makes no new rules: it tells agencies to enforce laws already on the books, including when SI (the memo's word for advanced AI) is involved. **It does not mention agent gates, does not endorse any tool, and does not mention burgee.** Nothing here is legal advice, and no record burgee keeps decides what a law requires or whether anyone is liable.

- [Super Intelligence Force, "Coordinating the Enforcement of Federal Law to Protect America and the American People"](https://www.whitehouse.gov/wp-content/uploads/2026/12/SI_Force_Protecting_America.pdf), memorandum to the heads of federal agencies, 18 pages, published on whitehouse.gov 2026-12-22. It cites EO 14409 (above). Opened and checked on 2026-12-22; page numbers are the memo's own.

| Section | Answer | burgee |
| --- | --- | --- |
| p. 2, Responsibilities of SI Developers and SI Users: "when someone deploys SI to violate the law, the user must be held responsible" | Partly covers | burgee works on the user's side: the person or team who runs a coding agent decides, in `burgee.json`, what it may do without asking, what waits for a person, and what is refused. It does not make the agent's use lawful, and it sees only the tool calls the agent asks permission for. |
| p. 2: "Facts and circumstances surrounding the development, deployment, operation, monitoring, safeguarding, and continued use of autonomous systems may be relevant in determining whether individuals, and in some cases their associated companies, knowingly participated in criminal activity or were willfully blind in deliberately avoiding knowledge of such activity." | Partly covers | The [decision ledger](https://github.com/johndfowler/burgee/blob/main/README.md#decision-ledger-a-signed-track-record) keeps a signed record of each decision burgee made on an agent's tool calls: the tier, the rule, who decided (`gate`, `person`, or `reviewer`), and a keyed hash of the parameters, hash-chained and signed with Ed25519 and ML-DSA-65, with checkpoints and off-machine anchors so a removed or changed record shows at `--verify-ledger`. Since 2026-12-21 a step reported with inputs other than the ones decided on is recorded as `params_changed_after_decision`. That is a record of monitoring and safeguarding on those calls; what it shows in any matter is for the people who read it. Since 2026-12-25 the Claude Code and Codex hooks keep one too ([ADR 0023](adr/0023-a-ledger-for-the-hooks.md)), files can be rotated and exported for someone else to check ([ADR 0022](adr/0022-ledger-rotation-export-and-clock.md)), and the gate says at start when no ledger is set. Missing: the ledger is still off unless `--ledger`, `"ledger"`, or `--trace-file` is set; an editor answer names the approver's role, not the person, a remote answer names the reviewer credential, not a person, and a hook record cannot say what the person answered; records hold no command text (by design, [ADR 0004](adr/0004-telemetry-records-labels-not-content.md)); burgee sets no retention period; timestamps come from the local clock, and verify notes only when it goes backward. |
| p. 4, FTC: "Any false, misleading, or unsubstantiated claims about the performance, characteristics, safety, or efficacy of SI Systems" | Partly covers | Applies to how tools like burgee are described. burgee's own wording rules: drill counts are regression checks, never detection rates; this page is a self-assessed mapping; every limit is written next to the feature ([threat model](threat-model.md)). burgee is not an SI system; the rule is followed as good practice, not as a finding that it applies. |
| p. 4, FTC: "Unfair or deceptive privacy or data security practices" | Does not cover | burgee is not a data security program. Its records keep labels, not content ([ADR 0004](adr/0004-telemetry-records-labels-not-content.md)), and its own limits are in the [threat model](threat-model.md). |
| p. 17 to 18, CISA cyber incident reporting (6 U.S.C. §§ 681-681e): a covered entity reports a covered cyber incident "within 72 hours" and a ransom payment "within 24 hours of making the payment" | Does not cover | burgee reports nothing to anyone. The ledger and the [event sink](https://github.com/johndfowler/burgee/blob/main/README.md#event-sink-in-ocsf) (OCSF 1.10.0) give a timeline of an agent's decisions that an incident team can read. |
| p. 16, FCC: the U.S. Cyber Trust Mark, "mandatory for certain federal procurements beginning in January 2027" | Does not cover | The program covers IoT devices. burgee is software and holds no mark. |

The memo's Department of Justice section lists existing criminal statutes (among them 18 U.S.C. § 1030 and § 1343) for intrusions that SI may speed up, including "agent swarms". Those bind people, not tools, so they are not rows here.

Thank you to the Super Intelligence Force for publishing the memo in full, where anyone can read it.
