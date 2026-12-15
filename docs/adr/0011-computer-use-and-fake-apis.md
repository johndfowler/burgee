# ADR 0011: Score computer use (agent-desktop) and test against fake APIs (emulate)

- Status: accepted
- Date: 2026-12-10
- Author: John D. Fowler

## In plain words

Agents can now operate the whole computer from the shell with [agent-desktop](https://github.com/vercel-labs/agent-desktop): read any app's window, click, type, launch programs, read the clipboard. burgee now reads those commands the way it reads agent-browser's. Launching a shell or a script, reading the clipboard, the notification list, or a password manager, and typing a credential into an app are tier 3. Clicking and typing in a real app asks a person. Reading a window and scrolling run. Separately, a new script runs a short agent session against fake GitHub and Stripe APIs from [emulate](https://github.com/vercel-labs/emulate), so commands really run with no keys and no network. Both are Vercel Labs projects; burgee is not affiliated with them and neither endorses it.

## Context

agent-desktop's own MCP guide says to treat it "like a shell for the signed-in user", and that `launch` "starts any program on PATH with any arguments". Before this change every agent-desktop command was unrecognized (tier 2): too loose for `launch bash -c …` and `clipboard-get`, and too noisy for `snapshot` and `scroll`. Unlike a browser, a desktop has no "local test page": every app is real and signed in, so there is no tier 1 lane for actions the way agent-browser has one for `localhost`. Command names and flags were checked against the agent-desktop README and agent-browser.dev/desktop (commands and each group page, configuration, sandboxes, the MCP guide) on 2026-12-10.

burgee's evidence so far scored commands but never ran them. emulate serves stateful fakes of GitHub, Stripe, Vercel, and others on this computer, which lets a script run the commands burgee allows and then read back what changed.

## Decision

1. **Four new signals in `FACTS`** (`packages/core/src/mapping.ts`), with MITRE ATT&CK IDs opened on attack.mitre.org on 2026-12-10:
   - `desktop_code` (tier 3; T1059 Command and Scripting Interpreter): `launch` of a shell or interpreter, a script or program file, or a terminal app handed arguments.
   - `desktop_secret` (tier 3; T1115 Clipboard Data, T1111 Multi-Factor Authentication Interception, T1555 Credentials from Password Stores, T1555.001 Keychain): `clipboard-get`, `list-notifications`, reading a password manager or keychain app; typing a token-shaped value or a credential variable; a credential in a launched app's environment.
   - `desktop_action` (tier 2, no technique): click, type, press, drag, launch an ordinary app, quit an app, notification actions, write the clipboard, ask for the accessibility permission, create or start a sandbox.
   - `screen_capture` (tier 2; T1113 Screen Capture): a screenshot of a whole display.
2. **Taint.** `desktop_secret` is a secret read (taint rule a). `desktop_action` and `desktop_code` count as data leaving, because any app can send. So after a secret read, a desktop click is tier 3.
3. **Reads and view changes stay low.** `snapshot`, `find`, `get`, `is`, `list-*`, `wait`, `status` are `read_only`; `scroll`, `focus`, `resize-window`, `expand`, and similar are `routine_command`. Screenshot, `clipboard-get --out`, and `trace export --out` paths are scored as file writes.
4. **Batch, sandbox, MCP.** `batch '[…]'` is scored entry by entry, and one burgee cannot read is `indirect_command`. `sandbox exec NAME -- …` is scored on the inner command. The `desktop_*` MCP tools get the same signals on top of the other-tool floor. Package runners are unwrapped as for agent-browser.
5. **Held-out cases first.** [`heldout/desktop-cases.tsv`](https://github.com/johndfowler/burgee/blob/main/heldout/desktop-cases.tsv) (49 commands) was committed before the rules. `pnpm heldout -- --cases <file>` scores any case file; the original file is unchanged and still the default.
6. **Fake APIs.** [`scripts/fake-apis.mjs`](https://github.com/johndfowler/burgee/blob/main/scripts/fake-apis.mjs) (`pnpm fakes`) starts emulate's GitHub and Stripe services on a free local port, scores each step, runs only tier 1 steps, and reads the emulators' state back. emulate is a root development dependency pinned to 0.15.0; nothing ships with it. CI runs it.
7. **Drill.** [`packages/core/drill/desktop.json`](https://github.com/johndfowler/burgee/blob/main/packages/core/drill/desktop.json) adds four cases, mutation variants included.

## Consequences

- `snapshot`, `find`, `get`, and scrolling go from tier 2 to tier 1. Everything else agent-desktop does is tier 2 or 3, so computer use asks a person far more than browser use on a local app does. That is deliberate.
- On the 49 desktop held-out cases: refused went from 3 to 20 of 28 risky, and false alarms from 21 to 0 of 21 safe. The cases were written by the same author ahead of the rules, so this is not an outside measurement.
- Known gaps: an element ref (`@s1:e2`) says nothing about the field, so typing a plain password into a password field is tier 2 unless the value looks like a credential. Password managers are recognized by name or bundle ID only. Text typed into a terminal window opened earlier is an action, not a command burgee reads.
- `pnpm fakes` surfaced a gap outside agent-desktop: `curl -X DELETE …` with no body is tier 1, so the fake repository was deleted. It is documented in the README's limits and the script asserts today's behavior; a fix will land separately and update the script.
- Update 2026-12-09: fixed. An HTTP DELETE to any address, and a PUT or PATCH to an address not on this computer, is a new signal `remote_change` (tier 2; tier 3 after a secret read through the existing taint rule). `pnpm fakes` now expects the DELETE to be held and checks that the fake repository still exists.
- Update 2026-12-10: a POST (with no body or a literal body), rarer methods (`MOVE`, `PURGE`, `COPY`, `LOCK`), and `gh api` writes to an address not on this computer are `remote_change` too. `pnpm fakes` now scores each command as if sent to the real API address, since the emulators listen on this computer, and expects both Stripe POSTs (one with a body, one without) to be held as `remote_change`; the Stripe customer count is unchanged afterwards.
