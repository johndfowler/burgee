---
section: Added
---
- **Rotate the decision ledger (#243).** `ledger.rotateEvery` in `burgee.json` (off by default) closes a file that already holds that many records the next time burgee starts, with a signed closing checkpoint, and goes on in a new file whose first record names the closed one's last record. `--verify-ledger` checks the closed files and each link, and `--anchor` finds a head in a closed file. burgee never deletes a ledger file. [ADR 0022](docs/adr/0022-ledger-rotation-export-and-clock.md).
- **Export a ledger for someone else (#243).** `burgee ledger export <ledger> --out <folder>` copies the ledger, its closed files, and its public keys (never a private key) into a new folder with a manifest, and `burgee ledger verify <folder>` checks it offline. `--anchor` adds the anchored heads and `--ocsf` adds the decisions as OCSF events.
- **`--verify-ledger` says when timestamps go backward (#244).** One row with how many times, where first, and by how much. The exit code stays 0, and every existing ledger still verifies. The README shows how to have an RFC 3161 authority timestamp a head hash with `openssl`; burgee itself makes no network call for the ledger.
