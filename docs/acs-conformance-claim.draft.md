# ACS conformance claim: burgee acs (UNVERIFIED DRAFT)

> **UNVERIFIED DRAFT. Not a conformance claim.** This page fills in the ACS conformance claim template to record what the `burgee acs` spike does and does not establish. Nobody has verified it, it has not been published as a claim, and burgee's ServerHello accepts no profile (`profiles_accepted: []`). ACS conformance in v0.1.0 is self-declared: there is no registry, no official suite, and no one who checks a claim.
>
> Structure and the quoted passages in section 7 are from the ACS project's conformance claim template (`docs/spec/conformance-claim-template.md`) and conformance page (`docs/spec/conformance.md`) at tag v0.1.6, licensed CC BY-SA 4.0 by the OWASP GenAI Security Project and the ACS contributors. This filled copy is offered under the same license.

## 1. Claim header

| Field | Value |
|---|---|
| Implementation under test | `burgee acs`, spike branch, unreleased (burgee 1.1.0 plus this branch) |
| Specification version claimed against | `v0.1.0` (not claimed; see banner) |
| Release the claim was tested against | `v0.1.6` at `8eae5e395a30fae5ea106406bab9d16c9306b276` |
| Date of claim | 2026-12-16 (draft) |
| Claimant | John D. Fowler (draft, not asserted) |
| Published at | Not published. Draft in the burgee repository |
| SHA-256 of this filled copy, computed with the digest replaced by the literal `<digest>` | Not computed: draft, not published |

## 2. Trust topology

| Field | Value |
|---|---|
| Who operates the Observed Agent | The developer running the agent host (the ACS reference adapters for Claude Code and Codex) |
| Who operates the Guardian | The same developer (`burgee acs` on loopback) |
| Same party operates both | yes |
| If no, which profile carries integrity beyond the shared secret | none (not applicable: same party). HMAC-SHA256 only; a signed decision is attributable to neither side (§8.6) |

## 3. Profile matrix

| Profile | Observed Agent (`profiles_supported`) | Guardian (`profiles_accepted`) |
|---|---|---|
| `acs-core` | NOT ESTABLISHED `out-of-scope` | NOT ESTABLISHED `no-test` |
| `acs-trace` | NOT ESTABLISHED `out-of-scope` | NOT CLAIMED `not-implemented` |
| `acs-inspect` | NOT ESTABLISHED `out-of-scope` | NOT CLAIMED `not-implemented` |
| `acs-inspect-dynamic` | NOT ESTABLISHED `out-of-scope` | NOT CLAIMED `not-implemented` |
| `acs-provenance` | NOT ESTABLISHED `out-of-scope` | NOT CLAIMED `not-implemented` |
| `acs-crypto` | NOT ESTABLISHED `out-of-scope` | NOT CLAIMED `not-implemented` |
| `acs-audit` | NOT ESTABLISHED `out-of-scope` | NOT CLAIMED `not-implemented` |

## 4. Reason codes

Closed vocabulary, from the template. Used above: `out-of-scope` (this draft covers the Guardian only; the Observed Agent is the ACS project's own adapters), `not-implemented`, and `no-test` (no official ACS-Core suite exists, and this run's tests are burgee's own; see section 6).

## 5. ACS-Core decision posture

| Field | Value |
|---|---|
| `on_decision_failure` posture as configured (§6.4) | deny (declared in ServerHello; decision D-036) |
| Startup posture on handshake failure (§4.1) | refuse (the reference adapters' default, set on the Observed Agent side; not configured by burgee) |
| Sessions observed in this run | 3 (recorded fixture sessions: two Claude Code, one Codex) |
| Decision failures recorded, by failure class (`sessionEnd` `summary.decision_failures`) | Claude Code sessions: none reported (empty map). Codex session: not reported (the Codex adapter sends no `sessionEnd`) |
| Sessions started unguarded after handshake failure | 0 in the recorded fixtures (earlier local attempts that failed at the transport, before the fixtures were recorded, are not counted) |
| Where the decision-failure audit events were recorded | Observed Agent: the adapters' `ACS_AUDIT` log. Guardian: `--audit-file` (refusals and internal errors) |

## 6. Limits of this claim

| Field | Value |
|---|---|
| Policy authorship | Human-authored rules (burgee's scoring core), with burgee's default settings plus one test settings file |
| ASK responses during this run | No ASKs were answered: the recorded runs fed masked hook events, and the asks returned were never shown to a person |

What this draft does not cover:

- `acs-core` on the Guardian side is NOT ESTABLISHED. burgee implements the handshake, envelope checks, HMAC signatures with HKDF per-session keys, replay protection, the published chain head, `system/ping`, MODIFY substitution, and a declared deny posture, and its own tests check each against the specification text and the vendored schemas. That is not a conformance test: no official ACS-Core suite exists, and burgee's ServerHello accepts no profile.
- The Observed Agent column is out of scope: the adapters are the ACS project's, and their own documentation states their coverage gaps (for example, Wrapped MCP surfaces other than tool calls are not sent, and the Codex adapter sends tool calls only).
- The test environment does not persist: fixtures were recorded on loopback in a scratch environment on 2026-12-16 with masked events, no live agent, and no model.
- ASK answers are not verified: §9 requires the Guardian to verify the approver's identity, and asks here are answered by the host's own prompt, which ACS does not report back (open question 6 in [acs.md](acs.md)).
- Open specification questions burgee had to choose on are listed in [acs.md](acs.md#open-questions).

## 7. What this page is

Quoted from the ACS project's `docs/spec/conformance.md` (tag v0.1.6), so that it travels with the claim:

> What "ACS-Core conformant" guarantees: the channel is authenticated and the Observed Agent honors the Guardian's decisions on the four MUST-support dispositions (ALLOW, DENY, ASK, DEFER). [...] This clause does NOT assert that a deployment's policies are strict, nor that the audit chain is tamper-evident against a compromised Guardian (that is the ACS-Crypto and ACS-Audit profiles, since the HMAC baseline is symmetric). A permissive Guardian is a conformant but permissive deployment, not a violation.

> Who verifies a conformance claim: nobody, in v0.1.0. `profiles_supported` and `profiles_accepted` are self-declaration on the wire. No registry of conformant implementations exists, and no steward body arbitrates a disputed claim.

This page records what an implementer asserts about itself; this draft asserts nothing yet.
