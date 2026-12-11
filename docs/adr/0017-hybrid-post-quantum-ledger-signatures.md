# ADR 0017: Hybrid post-quantum signatures on the decision ledger

- Status: accepted
- Date: 2026-12-11
- Author: John D. Fowler

## In plain words

A new decision ledger signs every record twice, with Ed25519 and with ML-DSA-65 (NIST FIPS 204), and verify needs both. A ledger is kept for years, and a future quantum computer could forge Ed25519 signatures from the public key in the ledger's first record; it would also have to forge ML-DSA-65. Old ledgers still verify. The full reasoning, and what is upstream and not burgee's, is in [docs/post-quantum.md](../post-quantum.md).

## Context

The ledger (`packages/proxy/src/ledger.ts`) signed each record's SHA-256 hash with Ed25519 and named its algorithm in `alg`, with an allowlist of one, so a second algorithm could be added without guesswork. NIST published FIPS 204 on 2024-08-13, and the final NIST IR 8547 (2026-10-27) lists EdDSA as deprecated after 2030 and disallowed after 2035. CI runs Node.js 22, 24, and 26. `node:crypto` has ML-DSA-65 on 24 and 26 (OpenSSL 3.5) and not on 22. burgee never hand-rolls cryptography.

## Decision

1. **A hybrid algorithm, `Ed25519+ML-DSA-65`, the default for a new ledger.** Each record's hash is signed with Ed25519 (`sig`) and ML-DSA-65 (`pqSig`, pure ML-DSA, empty context, randomized signing). The genesis record adds `pqKey` (the raw 1,952-byte public key) and `pqKeyId`. The record hash leaves out `hash`, `sig`, and `pqSig`, and covers `alg` and `v`.
2. **A new record version.** The record shape changed, so `LEDGER_VERSION` is 2. Version 1 means Ed25519 only; version 2 means hybrid. Verify accepts both, requires each record's `v` to go with its `alg`, and requires every record to have its genesis record's `alg`. A ledger never mixes them: an existing version 1 ledger keeps getting version 1 records.
3. **Fail closed.** On a hybrid ledger, a missing or empty `sig` or `pqSig`, or either signature failing, fails the record. A version 1 record that carries `pqSig` fails too.
4. **Implementation.** `node:crypto` when it has ML-DSA-65 (detected once by generating a key), else `@noble/post-quantum`, pinned to an exact version (0.7.1). Both use the same key and signature bytes. Keys are JSON Web Keys of type `AKP`: `<key>.mldsa` (mode 0600, the 32-byte seed and the public key) and `<key>.mldsa.pub`. No new key format of burgee's own.
5. **Pinning.** `--ledger-pq-key <file>` pins the ML-DSA-65 public key and requires the ledger to be hybrid, so an Ed25519-only rewrite (a downgrade) fails. `--ledger-key` still pins the Ed25519 key.

## Alternatives considered

- **ML-DSA-65 alone.** Rejected for now: the hybrid keeps Ed25519's long track record as a hedge against a flaw in new ML-DSA code, at about 100 extra bytes per record.
- **SLH-DSA (FIPS 205).** Hash-based and conservative, but its signatures are larger and much slower to make than ML-DSA's, for a record written on every decision.
- **`@noble/post-quantum` on every runtime.** One code path, but it would ignore the OpenSSL implementation the runtime already ships on 24 and 26, which is faster and makes a constant-time effort the pure-JavaScript code does not claim.
- **Upgrading an existing ledger in place** (a record that adds a second key mid-chain). Rejected: the earlier records stay Ed25519 only either way, and two formats in one file make every verify rule harder to state. Start a new file.

## Consequences

- Records grow from about 0.5 KB to about 5 KB. Signing takes about 1 to 2 ms per record on Node.js 24 and 26 and about 9 to 11 ms on Node.js 22 (measured on this change).
- `@johndfowler/burgee` gains one runtime dependency, with three of its own from the same author (`@noble/hashes`, `@noble/curves`, `@noble/ciphers`). `packages/core` still has none.
- `--verify-ledger` prints the algorithm on its OK line.
- The demo recording shows the ML-DSA-65 signature by its length, because randomized signing would otherwise change the recording on every run.
- Release provenance (Sigstore) and TLS are not changed by this; they are upstream (docs/post-quantum.md).
