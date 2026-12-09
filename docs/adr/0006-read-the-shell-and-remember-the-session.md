# ADR 0006: Read the shell like a shell, and remember the session

- Status: accepted
- Date: 2026-12-09
- Author: John D. Fowler

## In plain words

In 0.1.0, burgee scored each command on its own, as plain text. A command dressed up to look harmless (`r''m`, `X=rm; $X`, `base64 -d | sh`), or a script the agent wrote first and ran second, could score lower than it should. 0.2.0 reads commands the way a shell would and remembers what the agent did earlier in the same session. It still never runs anything and never uses a model.

## Decision

- A small shell reader (`packages/core/src/shell.ts`) splits and un-quotes commands. It decodes what can be decoded from the text alone (quotes, escapes, plain base64, variables set in the same line) and marks what can't be seen as uncertain.
- Session memory (`packages/core/src/session.ts`) is plain data passed into the mapping: files the agent wrote, with what it wrote, and aliases or functions it defined. The gate keeps one per session, in memory only. `mapToolCall` and `learnToolCall` stay pure.
- Memory only ever adds to a score. A later harmless rewrite of a file doesn't erase an earlier dangerous one, and an alias never replaces the command it shadows.
- The gate also reads tool-call progress messages and mode changes. A tool call that runs without asking is scored after the fact; a mode that skips permission questions is refused.

## Consequences

- More evasions score as what they are. Each has a test.
- More commands that hide their real action land in tier 2 or 3, so a person sees more of them.
- The reader is not a full shell. Anything only known at run time stays out of reach; burgee marks it uncertain rather than guessing.
- The remote scorer interface is unchanged: it still receives only eight values.
