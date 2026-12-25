# ADR 0022: Ledger rotation, export, and the clock

- Status: accepted
- Date: 2026-12-25
- Author: John D. Fowler

## In plain words

One ledger file used to grow for as long as burgee was installed, there was no ready way to hand it to someone outside the machine, and a wrong clock showed nowhere. Now a full file can be closed and followed by a linked one, one command makes a folder another person can check offline, and `--verify-ledger` says when timestamps go backward. Rotation is off by default.

## Decision

1. **Rotate at start only (`ledger.rotateEvery`).** When a run opens a ledger that already holds that many records, burgee writes a signed closing `checkpoint` (`closed: true`), renames the file (`decisions.jsonl` to `decisions.000001.jsonl`), and starts a new `decisions.jsonl`. The new genesis record carries `continues`: the closed file's number, and its last record's `seq` and hash. It is never done partway through a run, because an `outcome` record names its decision by its place in the same file. So the number is when to rotate, not a hard limit on a file's size.
2. **The link is read from the closed file.** A run that stopped between the closing record, the rename, and the new genesis record is finished by the next run. A file that does not verify is not closed: burgee keeps warning about it at each start instead of moving it out of sight.
3. **Verify checks the whole set.** `--verify-ledger` on the live file also checks the closed files beside it and each link. A file missing from the middle, swapped, or cut short is broken. A missing *oldest* file is a note, not a failure, because deleting old files is what a retention rule does. `--anchor` finds an anchored head in a closed file too.
4. **Export is a folder of copies.** `burgee ledger export` writes the ledger files, the two public keys, the anchor file when given, and a manifest of SHA-256 hashes and heads, into a new folder. `burgee ledger verify` checks one and writes nothing. `--ocsf` adds the decision records as OCSF events, each naming its record's hash. Public keys are parsed and written out again, so a private key given by mistake is not copied. A ledger that does not verify is still exported, marked so, with exit 1: a broken ledger is evidence too.
5. **A clock that goes backward is a warning.** Clocks are corrected in normal use, and ledgers written before this must still verify. So verify counts the records earlier than the one before them and exits 0.
6. **No time source inside burgee.** A trusted time needs a server, and burgee makes no network call for its ledger. A head hash is a SHA-256, so any RFC 3161 timestamp authority can stamp it with `openssl ts`; the README gives the commands. burgee does not read the token.

## Consequences

- The record version stays 3. `continues` and `closed` are optional fields inside the hash. An older burgee verifies each file by itself but does not know the links.
- The manifest is not signed, and the keys in a folder only show that it agrees with itself. The receiver needs the keys and the head from somewhere else.
- `verifyLedger` finds a clock that jumped back, never one that was wrong all along or jumped forward. An RFC 3161 token shows a head existed by a time, not when each record was written.
- burgee never deletes a ledger file. How long to keep them is the operator's decision.
