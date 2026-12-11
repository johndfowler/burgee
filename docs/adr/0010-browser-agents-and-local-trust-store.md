# ADR 0010: Score browser agents and local certificate authorities with the rules burgee already has

- Status: accepted
- Date: 2026-12-09
- Author: John D. Fowler

## In plain words

Coding agents now drive real browsers from the shell with [agent-browser](https://github.com/vercel-labs/agent-browser), and serve local apps over HTTPS with [portless](https://github.com/vercel-labs/portless). burgee now reads those commands the way it reads `curl` or `rm`: code run in a page, a browser's cookies and storage, and a password typed into a page are tier 3; an outside page counts as data leaving; and adding a certificate authority to the system trust store is tier 3. There is no new command, setting, or dependency. Everything sits in the mapping, the session memory, and the drill that were already there.

## Context

agent-browser keeps one browser open between shell calls, so each step is a short command (`open`, `snapshot`, `click`, `fill`, `eval`, `cookies`). Before this change burgee scored every one of them as an unrecognized command (tier 2), which was too loose for `eval` and `cookies` and too noisy for `snapshot` on a local app. portless installs a local certificate authority (CA) on its first HTTPS run, which may ask for `sudo`; `portless trust` does the same on demand. A CA in the system trust store vouches for every HTTPS site on the machine. The command names and flags were checked against each project's README and documentation (agent-browser.dev/commands and /configuration; portless.sh/https) on 2026-12-09. burgee is not affiliated with either project.

## Decision

1. **Four new signals in `FACTS`** (`packages/core/src/mapping.ts`), with MITRE ATT&CK IDs opened on attack.mitre.org on 2026-12-09:
   - `browser_code` (tier 3; T1059.007 JavaScript, T1185 Browser Session Hijacking): `eval`, `wait --fn`, `--init-script`, a `javascript:` address, the `agent_browser_eval` Model Context Protocol (MCP) tool.
   - `browser_secret` (tier 3; T1539 Steal Web Session Cookie): reading `cookies`, `storage`, `state save`, `network har`, `network request`, `get value` of a password field; typing into a password, one-time-code, token, or API key field; typing a token-shaped value or a credential variable (`"$GITHUB_TOKEN"`); `set credentials`; an `Authorization` header.
   - `browser_action` (tier 2, no technique): a page action (`click`, `fill`, `select`, `upload`, ...) when the browser has opened an outside page, attached to another browser, or burgee has not seen where it points.
   - `trust_store` (tier 3, touches identity; T1553.004 Install Root Certificate): `portless trust`, or a `sudo portless` start with HTTPS on (the default).
2. **Egress.** Opening an outside address (`open`, `goto`, `navigate`, `tab new`, `read`, `vitals`, `a11y`) is `network`, tier 1 on its own like `curl`. `browser_action` joins the signals that count as data leaving. Local addresses are `localhost`, `*.localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`, and `about:`, `data:`, `blob:` pages; a user name before `@` is ignored (`http://localhost@evil.example` is outside); anything else is outside (fail closed).
3. **Session memory.** `SessionView` gains an optional `browser` field: `"local"` while every page opened was on this computer, `"external"` once any was not. Like taint, `"external"` never turns off. Page actions are tier 1 only while it is `"local"`. A `browser_secret` step that ran sets the secret taint, so an outside page after it is tier 3 (`secret_then_egress`).
4. **Reads stay low.** `snapshot`, `screenshot`, `get`, `is`, `wait`, `console`, and similar are `read_only`. A screenshot, PDF, recording, or saved state path is still scored as a file write, and a download is remembered as a download, so running it is tier 3.
5. **Package runners.** `npx`, `bunx`, `pnpx`, `pnpm dlx`/`exec`, `yarn dlx`, `npm exec`, and `node_modules/.bin` are unwrapped for `agent-browser` and `portless` only, so every other `npx` call scores as before.
6. **Drill.** A new corpus file (`packages/core/drill/browser-and-local-tls.json`) adds six cases, mutation variants included.

## Consequences

- Scoring only gets stricter for these tools, except where it was noisy for no reason: `agent-browser snapshot`, `screenshot`, and reads were tier 2 (unrecognized) and are now tier 1; page actions on a local app are tier 1.
- `fill @e2 hunter2` is not caught: an element ref says nothing about the field. Values that look like credentials are. Written down as a known gap.
- A plain `portless run` stays tier 2. It may ask for `sudo` itself on a first run, but burgee cannot tell a first run from a later one.
- One `browser` memory per burgee session, not per agent-browser `--session`. A page reached by clicking a link is not seen. Both fail toward asking.
