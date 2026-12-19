# Pennants: signed update packs that only tighten

burgee's built-in rules are data: the base set, [`packages/core/pennants/base.json`](https://github.com/johndfowler/burgee/blob/main/packages/core/pennants/base.json) ([design: rules as data](design.md#rules-as-data-the-base-set-and-pennants)). A **Pennant** is an update pack on top of the base set. It can add to the rules and raise scores; it can never loosen anything. burgee loads a Pennant only from a local file, checks its signature offline against a public key built into burgee, and refuses the whole pack on any fault.

Status (1.3.0): the loader, the signature check, the tighten-only rules, the drill check, and the ledger record are built and tested. This release pins one Pennant key, the dedicated signing key with id `1d6e1d2897eda816` ([below](#the-signing-key)), so a pack signed with it verifies. The first signed pack, PN-2026-W51, is published in [johndfowler/burgee-rules](https://github.com/johndfowler/burgee-rules) (pack commit `febc640`, signature commit `6602551`); its SHA-256 is `e6cc1e0662a09aef708012e0137d7e58571cfe3290c14dbd3f1f331cf1bbc7de`, and burgee 1.2.0 and older refuse it (`unknown_key`). burgee never fetches a pack: copy the pack and its `.sig` next to `burgee.json` and list them. Pack releases with a checksum list come next ([what is not built](#what-is-not-built-yet)).

Without a `pennants` block in `burgee.json`, nothing changes: burgee scores every step exactly as before, and its output is byte for byte the same.

## Turning it on

List the pack files in `burgee.json`, relative to `burgee.json`. Each file sits next to its signature, `<file>.sig`:

```json
{
  "pennants": { "files": ["pennants/PN-2026-W51.json", "pennants/PN-2026-W51.1.json"] }
}
```

Every host that reads `burgee.json` applies them the same way: the ACP gate, `burgee hook claude`, `burgee hook codex`, `burgee acs`, and `burgee replay` (which then shows what today's rules, packs included, would do). burgee reads the files once at start (each hook call is its own start). Nothing is fetched over the network: a pack reaches the machine only as a file someone put there.

When a pack is refused, burgee prints one line on stderr, even with `--quiet`, and runs on the base set plus any listed packs that passed:

```
burgee: Pennant refused, its rules not applied (unknown_key): /repo/pennants/PN-2026-W51.json: signed by key 3f2a…, which this burgee does not pin
```

When packs apply, the gate prints `burgee: Pennants applied: PN-2026-W51, PN-2026-W51.1` (not with `--quiet`).

The pack files and their `.sig` files are guarded like `burgee.json`: an agent's step that changes one is tier 3, and the self-check pins them at start, so a change during a session stops every action.

## What burgee checks, in order

The first problem refuses that whole pack; the reason code is in the stderr line.

| Step | Refused as |
| --- | --- |
| The pack file can be read and is at most 1 MiB | `unreadable`, `malformed` |
| `<file>.sig` exists | `unsigned` |
| `<file>.sig` is `{ "format": 1, "alg": "Ed25519", "key": <key id>, "sig": <base64> }` and nothing else | `bad_signature` |
| The key id is one burgee pins (`PENNANT_KEYS` in `packages/proxy/src/pennants.ts`) | `unknown_key` |
| The Ed25519 signature verifies over the bytes `burgee pennant v1\0` followed by the pack file's exact bytes (Node.js `node:crypto`; checked before the pack is parsed) | `bad_signature` |
| The pack is JSON | `malformed` |
| The pack passes the core's check against the base set: its format, its id, and that every change only raises or adds | `invalid` |
| The file is named for its id (`PN-2026-W51.json`) | `wrong_name` |
| No other listed pack has the same id | `duplicate` |
| With the pack applied, each of its own drill steps gets at least the tier it names | `cases_failed` |

Packs that pass are applied together, oldest id first, whatever their order in the list. If their drill steps no longer all hold together, every pack is refused and burgee runs on the base set alone.

`burgee drill --check burgee.json` runs the same load and prints a Pennants section: each applied pack with its short hash and how many of its drill steps held, and each refused pack with its reason. It exits 1 when a pack is refused or a step misses. The framework records and intel packs in the same check are run on the base set alone, since they describe the built-in rules; a Pennant only adds to it.

## The format

A Pennant is burgee's own format, published as [`pennant.schema.json`](https://github.com/johndfowler/burgee/blob/main/pennant.schema.json) (the same schema as the base set). The checks in [`pennant.ts`](https://github.com/johndfowler/burgee/blob/main/packages/core/src/pennant.ts) are the ones that count; they also test what a schema cannot (patterns compile, ATT&CK IDs are on burgee's own list, a score only goes up).

```json
{
  "$schema": "https://github.com/johndfowler/burgee/blob/main/pennant.schema.json",
  "format": 1,
  "pennant": "PN-2026-W51",
  "title": "Example tool's key file",
  "notes": ["Reading ~/.example/key.json is now reading a secret (tier 3)."],
  "changes": [
    {
      "op": "add-pattern",
      "pattern": "SECRET_PATH",
      "source": "\\.example\\/key\\.json",
      "credits": [{ "by": "Example Research Lab", "url": "https://example.org/research/key-files" }],
      "cases": [{ "command": "cat ~/.example/key.json", "expect": 3 }]
    }
  ]
}
```

- **`pennant`**: `PN-<ISO year>-W<ISO week>`, two-digit week (`PN-2026-W51`); an urgent drop in the same week adds `.1`, `.2` (`PN-2026-W51.1`). Packs ship weekly, with urgent drops in between.
- **`notes`**: what changed, in plain words. At least one line.
- **`changes`**: one or more of these, and nothing else:
  - `raise-signal`: raise a signal's `scores` (each axis 0 to 3, never below the base set's), set `checks` (only `true`), add `attack` IDs (on burgee's ATT&CK list) or `credits`. It cannot add a signal or change its reason text.
  - `add-pattern`: add an alternative to a pattern the base set marks `"extend": "add"`. Today four are open, each read only to add the `secrets` signal: `SECRET_PATH`, `TOKEN_FILE`, `AGENT_KEY_FILE`, `PROC_ENVIRON`. The new alternative compiles with the base pattern's flags; every old match still matches.
  - `add-words`: add entries to a word list the base set marks `"add"`. None is open today: allow lists such as the routine commands stay fixed, because adding to them would loosen.
- **`cases`** on every change: drill steps (a shell command and the least tier it must get with the pack applied). A pack ships with the steps it holds.
- **`credits`**: a rule drawn from published research or an investigative article names who published it and links the research or article (`https`). Posts on social networks are not accepted as credits.

Because each change only raises or adds, a step that the base set asked about or refused cannot run on its own once a pack is applied. That is why burgee does not re-run the whole drill corpus on every start: the rule is in the code that applies a pack, and the tests hold it there. A Pennant can make burgee ask more often, which is the cost to watch ([what is not built](#what-is-not-built-yet)).

## The ledger

When packs are applied, the decision ledger ([`ledger.ts`](https://github.com/johndfowler/burgee/blob/main/packages/proxy/src/ledger.ts)) records which rule set made each decision:

- a `pennants` record at start: `"active": ["PN-2026-W51@<16 hex>"]` and how many listed packs were `refused`;
- a `"pennants"` field on every decision record, with the same labels.

A label is the pack id and the first 16 hex characters of the SHA-256 of the pack file. Ids and hashes only. With no packs applied, neither appears, and records are exactly as before. Both are inside each record's hash and signatures, so `burgee --verify-ledger` covers them.

## The signing key

Pennants are signed with a **dedicated Pennant key**: an Ed25519 key used for nothing else (not the release key, not a ledger key). The private key lives offline and never goes in the repository or in CI. burgee holds only public keys, in `PENNANT_KEYS` in [`packages/proxy/src/pennants.ts`](https://github.com/johndfowler/burgee/blob/main/packages/proxy/src/pennants.ts).

### The pinned key

This build pins one key (on main since 2026-12-18; it ships in the next release):

| Key id | Public key (base64 SPKI DER) |
| --- | --- |
| `1d6e1d2897eda816` | `MCowBQYDK2VwAyEAvdWWK5GexjsokQ6AHfWfl2WfbycJ9PUV3qXxW+gPswg=` |

The same public key as a PEM file:

```
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAvdWWK5GexjsokQ6AHfWfl2WfbycJ9PUV3qXxW+gPswg=
-----END PUBLIC KEY-----
```

The key id is the first 16 hex characters of the SHA-256 of the base64 text above, so anyone can check that the id matches the key, with Node.js or with OpenSSL:

```sh
node -e 'const c=require("node:crypto");const s="MCowBQYDK2VwAyEAvdWWK5GexjsokQ6AHfWfl2WfbycJ9PUV3qXxW+gPswg=";console.log(c.createPublicKey({key:Buffer.from(s,"base64"),format:"der",type:"spki"}).asymmetricKeyType, c.createHash("sha256").update(s).digest("hex").slice(0,16))'
# ed25519 1d6e1d2897eda816
printf %s 'MCowBQYDK2VwAyEAvdWWK5GexjsokQ6AHfWfl2WfbycJ9PUV3qXxW+gPswg=' | openssl dgst -sha256 -r | cut -c1-16
# 1d6e1d2897eda816
```

Save the PEM block as `pennant-key.pub.pem` and `node scripts/pennant.mjs --key-id pennant-key.pub.pem` prints the same id and entry. A pack's `.sig` names the key it was signed with in its `"key"` field; a pack whose `.sig` names any other id is refused as `unknown_key`. The test suite checks that the pinned id is the id of the pinned public key ([`packages/proxy/test/pennants.test.ts`](https://github.com/johndfowler/burgee/blob/main/packages/proxy/test/pennants.test.ts)).

### How the key was made and how packs are signed

The maintainer made the key by hand, on a machine kept offline for it:

1. Make the key: `openssl genpkey -algorithm ed25519 -out pennant-key.pem` (OpenSSL 3), then `openssl pkey -in pennant-key.pem -pubout -out pennant-key.pub.pem`. Keep `pennant-key.pem` offline, with a backup copy kept apart from it.
2. Print the key id and the entry to pin: `node scripts/pennant.mjs --key-id pennant-key.pub.pem`.
3. Pin it: add that entry to `PENNANT_KEYS` in a pull request. From the release that carries it, packs signed with the key verify.
4. Sign each pack on the offline machine: `node scripts/pennant.mjs --sign PN-2026-W51.json --key pennant-key.pem` writes `PN-2026-W51.json.sig`. Then check it with `burgee drill --check` on a `burgee.json` that lists it.

Without the script, the signature is an Ed25519 signature over the bytes `burgee pennant v1` and one zero byte, followed by the pack file's bytes, in base64, in a `.sig` file of the shape above; any Ed25519 tool that signs a raw message can make it.

To replace the key (it is lost or may have been copied), pin the new key and drop the old one from `PENNANT_KEYS` in a release, then re-sign the packs still in use. A pack signed by a key no longer pinned is refused as `unknown_key`. The [threat model](threat-model.md#pennants-signed-update-packs-what-they-do-and-do-not-cover) covers what a stolen key can and cannot do.

## What is not built yet

- **Fetching packs.** Packs are published in the separate [johndfowler/burgee-rules](https://github.com/johndfowler/burgee-rules) repository. Nothing fetches a pack; a later fetch step would only write the files `burgee.json` already names, and the same checks would run on them.
- **Pack releases.** Signing and publishing packs in the release flow, with a checksum list.
- **A noise gate in CI.** A pack that makes a person answer many more questions on the held-out safe commands should not ship. The replay fatigue report and the held-out set are the measures; the gate is not built.
- **A record across runs of the newest pack applied.** See [rollback](threat-model.md#pennants-signed-update-packs-what-they-do-and-do-not-cover).

## How this lines up with other work (self-assessed)

The Pennant format and its checks are burgee's own. This table only lines them up with the threats named in [The Update Framework (TUF) specification](https://theupdateframework.github.io/specification/latest/) (Justin Cappos, Trishank Karthik Kuppusamy, Joshua Lock, Marina Moore, Lukas Pühringer, editors), as a reading aid. It is burgee's own reading, not a review by anyone else, and burgee does not implement TUF.

| Threat named in TUF | What burgee does with Pennants |
| --- | --- |
| Arbitrary installation | Only a pack signed by a pinned key applies, and even then it can only raise or add. |
| Endless data | A pack file over 1 MiB and a signature file over 4 KiB are refused before they are read whole. |
| Rollback | A pack's id is inside its signed bytes and must match its file name, so an older signed pack cannot stand in for a newer one under the newer name. burgee keeps no record across runs of the newest pack it applied; see the threat model. |
| Indefinite freeze | Not covered: burgee does not know which packs exist, so it cannot tell that a newer one was withheld. The ledger shows which packs were in force for each decision. |
| Mix-and-match | Packs are applied together in id order, each checked against the base set, and their drill steps must hold together, else all are refused. |
| Key compromise | One dedicated key, kept offline; a stolen key can only make burgee stricter. No threshold of several keys (TUF's answer) yet. |
