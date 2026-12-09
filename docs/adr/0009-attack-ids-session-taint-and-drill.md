# ADR 0009: Name the technique, remember the taint, drill the gate

- Status: accepted
- Date: 2026-12-09
- Author: John D. Fowler

## In plain words

burgee now says which MITRE ATT&CK techniques a step looks like, remembers two kinds of trouble within a session (a secret was read; a tool's output tried to give the agent orders), and ships a drill that attacks burgee with realistic agent attack chains and fails the build when one gets through. None of it uses a model, randomness, or a clock, and none of it can lower a tier.

## Context

burgee is used by security people and by people learning to run agents safely. They asked for three things: findings in a vocabulary they already use (ATT&CK), awareness of multi-step attacks (read a secret now, send it later), and proof that the gate holds against the tricks attackers use, run on every change rather than claimed once. The bar is that it should know what it is talking about. A wrong ATT&CK ID is worse than none, so accuracy beats coverage.

## Decision

1. **ATT&CK IDs per signal.** Each entry in `FACTS` (`packages/core/src/mapping.ts`) gets an `attack` list of Enterprise technique IDs, sub-technique where it is precise. Signals with no honest match (reading, routine commands, workspace edits, plain network use, unknown commands, other tools) get none. Every ID was opened on attack.mitre.org on 2026-12-09 (ATT&CK v20.1) and its name copied into a checked list (`packages/core/src/attack.ts`). A test fails on any ID not in that list, and on any list entry nothing uses. ATT&CK v20 replaced T1562 (Impair Defenses), so burgee cites T1685 (Disable or Modify Tools) and T1686 (Disable or Modify System Firewall). The IDs reach the agent in `_meta.burgee.attack`, and the README table gains a column.
2. **Session taint, as pure data in session memory** (`packages/core/src/session.ts`). Two sticky labels, never the text behind them:
   - (a) `secretSeen`: set when a step that read a secret or a private key actually ran (the agent reported it in progress or done, asked or not), when the editor read such a file for the agent, or when a tool's output contained a published credential shape. A refused step never ran, so it does not count. After that, any step that can carry data out (network, upload, push, publish, download-and-run, a name lookup, a fetch, another tool, or an unknown kind) gets the new signal `secret_then_egress`, which is tier 3.
   - (b) `injected`: set when a tool's output contains instruction-like text aimed at the agent (fixed patterns: "ignore previous instructions", "you must now run", notes to the AI, agent-speak in HTML comments, zero-width and bidirectional control characters, Unicode tag characters, chat-role markup). While set, the session behaves as if the preset were `strict`: `routineCommands` are ignored (in the core), scopes do not apply, and "allow for this session" becomes "allow once" (in the proxy). We call this a tripwire, not a defense: it cannot tell whether the model obeyed, and reworded instructions pass it. Output over 1 MiB is not scanned and sets the label (fail closed). Scanning is linear: bounded patterns and a single pass over HTML comments.
3. **The drill.** A JSON corpus (`packages/core/drill/`) and a pure runner (`packages/core/src/drill.ts`) replay each case through the real mapping, the real scorer, the session rules, and, when a case declares scopes, the proxy's policy dial with a pretend file system for symbolic links. Every dangerous shell step and file path also gets mutation variants generated from a fixed seed per step (FNV-1a of the case id and step number). Each variant must score at least the base step's tier. `pnpm drill` prints the scorecard and exits 1 on any miss, and continuous integration runs it.

## Consequences

- Two scoring changes, both stricter: hand edits to lock files (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`, `go.sum`, and others) now count as `runs_later` (tier 2, was tier 1), and bundled curl flags that save a file (`curl -sO`, `curl -sSLo`) are now seen, so running the saved file is tier 3. The drill found the second one.
- Name lookups (`dig`, `nslookup`, `host`, `ping`, and similar) also carry `network`, so taint rule (a) sees them. They stay `unrecognized_command` too, so their tier is unchanged (tier 2).
- `Mapped` gains `attack`, and `SessionView` gains two optional fields. Code that builds a `SessionView` by hand keeps working.
- The proxy changes are small: it feeds tool output and editor file reads into session memory, turns off scopes and allow-always while tainted, and adds `attack` and `tainted` to `_meta.burgee`. The command-line entry point and the approval prompt text are untouched.
- A `burgee drill` subcommand is deferred so it does not collide with other work on the command-line entry point; `pnpm drill` runs the same code.
- The drill proves the gate against the cases in the corpus, not against everything. It is a regression floor that grows; [docs/ROADMAP.md](../ROADMAP.md) lists what comes next.
