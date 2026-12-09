# ADR 0002: Score by rule, never with a model

- Status: accepted
- Date: 2026-12-08
- Author: John D. Fowler

## In plain words

The same action should always get the same answer, and you should be able to read why. So burgee uses written rules, not an AI model.

## Context

fx's auto mode sends unrecognized actions to a reviewer model (fx.sh/docs/configure-fx/permissions). Each review uses tokens. A model's answer can vary, and a prompt-injected agent and a model reviewer read the same untrusted text.

The blast-radius model (johndfowler.com/scorer) is already deterministic: four questions scored 0 to 3, the worst answer wins, a few checks that can only raise a tier. Its rule: "A model may advise; code decides. A model can raise a score above the floor, never lower one."

## Decision

burgee maps each request to the model's answers with fixed rules (`packages/core/src/mapping.ts`), then scores with the model's code (`packages/core/src/scorer.ts`). No model is called. The optional remote scorer runs the same code and can only raise a tier.

## Consequences

- Decisions are reproducible and testable. Every rule has a test.
- Run fx in ask mode behind burgee and burgee answers instead of the reviewer model. The intent is fewer paid review calls; we don't claim a number.
- Pattern matching can be dodged by a command written to look harmless. Unknown commands go to tier 2 (a person), not tier 1.
