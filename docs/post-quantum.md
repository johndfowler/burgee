# Post-quantum readiness

Written 2026-12-11. What a future quantum computer would change for burgee, what burgee does about it, and what is not burgee's to change.

## In short

- **At risk, and now covered:** the decision ledger's signatures. A ledger is kept for years. Ed25519, which signed every record until now, is the kind of signature a large enough quantum computer could forge. So a new ledger now carries **hybrid post-quantum signatures (ML-DSA-65, FIPS 204) on the decision ledger**: every record is signed with Ed25519 and with ML-DSA-65, and both must verify.
- **Not at risk in the same way:** SHA-256, which burgee uses for the ledger's hash chain, the self-check, and `SHA256SUMS`.
- **Upstream, not burgee's:** release signing (Sigstore, through GitHub), npm, and TLS on the hosts that serve burgee's sites (Vercel, Cloudflare). A dated check of what those hosts negotiate today is below.

## What is at risk for burgee: forging a signature later

A quantum computer large enough to run Shor's algorithm could work out an Ed25519 private key from its public key. NIST calls that a "cryptanalytically relevant quantum computer"; none is known to exist today. For burgee that matters in one place: the decision ledger.

The ledger's first record holds the public key. Anyone who can later compute the private key from it can write a whole new ledger, every record re-signed, that verifies against that same pinned key. That is a forge-later risk, not a read-later one: the ledger holds labels and codes, not secrets ([ADR 0004](adr/0004-telemetry-records-labels-not-content.md)), so there is nothing in it to decrypt. The risk is to the ledger's value as evidence of what the gate decided, years after it was written.

What burgee does now:

- **New ledgers are hybrid** (`"alg": "Ed25519+ML-DSA-65"`, record version 3 since 1.0, which adds receipt fields; version 2 before, still verified). Each record's SHA-256 hash is signed twice: Ed25519 in `sig` and ML-DSA-65 in `pqSig`. The genesis record carries both public keys. Verify fails closed: a missing or bad signature of either kind fails the record, and so does a record whose algorithm is not its genesis record's (no relabeling one record to Ed25519 only). Code: [`packages/proxy/src/ledger.ts`](https://github.com/johndfowler/burgee/blob/main/packages/proxy/src/ledger.ts), [`packages/proxy/src/mldsa.ts`](https://github.com/johndfowler/burgee/blob/main/packages/proxy/src/mldsa.ts).
- **Why both, not ML-DSA-65 alone.** ML-DSA is new code in every library that has it. Ed25519 is old and well studied. A forger has to break both. NIST IR 8547 (section 3.2) describes hybrid signatures in these terms: designed to hold as long as at least one of the two algorithms holds, as a hedge against a flaw in either one.
- **Why ML-DSA-65.** It is the middle parameter set of FIPS 204, NIST security category 3 (IR 8547, Table 3). Each signature is 3,309 bytes and the public key 1,952 bytes, so a ledger record grows from about 0.5 KB to about 5 KB. Measured on this change: signing one record takes about 1 to 2 ms on Node.js 24 and 26 and about 9 to 11 ms on Node.js 22.
- **Which code does the math.** Never hand-written. On Node.js 24 and 26, `node:crypto` (OpenSSL 3.5) has ML-DSA-65, and burgee uses it. Node.js 22 does not (checked on 22.23.5 and 22.24.0: `generateKeyPairSync("ml-dsa-65")` is refused), so there burgee uses [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum), pinned to an exact version and listed in [DEPENDENCIES.md](https://github.com/johndfowler/burgee/blob/main/DEPENDENCIES.md). It is the most widely used pure-JavaScript implementation, small, with its own NIST-vector tests. Its README says it has had no outside audit (self-audited at 0.6.1) and makes no constant-time claim, so on Node.js 22 a process on the same machine that can time burgee's signing is a weaker spot than on 24 and 26. Both implementations read and write the same bytes, and the tests check that a ledger signed by one verifies with the other.
- **Pin both keys.** `burgee --verify-ledger decisions.jsonl --ledger-key decisions.jsonl.key.pub --ledger-pq-key decisions.jsonl.key.mldsa.pub`. Pinning the ML-DSA-65 key also requires the ledger to be hybrid. Without it, someone who can forge Ed25519 could rewrite the whole ledger as an old-style Ed25519-only one, and it would verify; the test suite has this exact case in its forger drill.
- **Keep the head hash off the machine.** This was already the advice ([separate-user.md](separate-user.md#keep-the-ledgers-head-off-the-machine)), and it does not depend on any signature: a head hash you kept somewhere else checks the whole chain with SHA-256 alone.

What it does not change:

- **Ledgers written before this** (record version 1, Ed25519 only) still verify, and burgee keeps appending Ed25519-only records to them rather than mixing two formats in one file. Start a new ledger file to get hybrid signatures. An old ledger's protection against a future forger is a head hash you kept elsewhere.
- **Whoever holds the private keys can still write a valid ledger**, exactly as before. The hybrid signature protects against a forger who has only the public keys. Keeping the keys from the agent is still the job of running burgee as a separate user ([separate-user.md](separate-user.md)).
- It is tamper-evident, as before. Nothing here stops a change; verify shows it.

## What is fine: SHA-256

The ledger's hash chain, the self-check's file pins, and the release `SHA256SUMS` use SHA-256. The best known quantum attack on a hash function (Grover's search) gives a square-root speedup, not a break. NIST IR 8547 (Table 8) lists SHA-256 with a post-quantum security category of 2 for collisions and 5 for preimages, and its deprecation tables (Tables 2 and 4) are for public-key algorithms, not hash functions. Nothing to change here.

## What is upstream and not burgee's

These protect burgee's releases and sites, but the cryptography belongs to someone else. burgee does not add a signing key or secret of its own to work around them ([ADR 0016](adr/0016-self-check-and-release-provenance.md)).

- **Release provenance.** Release files are attested keylessly through GitHub OIDC and Sigstore ([VERIFY.md](VERIFY.md)). Those signatures use elliptic-curve keys (ECDSA P-256), which are quantum-vulnerable. When GitHub and Sigstore offer a post-quantum or hybrid attestation, the release workflow can switch to it. `SHA256SUMS` itself is a list of hashes and is fine; what a quantum forger could fake is the signed statement of where the files came from.
- **npm.** `@johndfowler/burgee` and `@johndfowler/burgee-core` are on npm (1.2.0, published by hand, so without npm provenance). Once npm trusted publishing is switched on, the release workflow publishes with `npm publish --provenance`, which uses the same Sigstore signing, and npm's registry signatures are npm's.
- **TLS.** burgee's sites run on Vercel, and its domains use Cloudflare for DNS. Which key exchanges TLS offers is set by those platforms. A hybrid post-quantum key exchange (X25519MLKEM768, which combines X25519 with ML-KEM-768 from FIPS 203) protects traffic against being recorded now and decrypted later.

## TLS check: which hosts negotiate a hybrid post-quantum key exchange

Checked 2026-12-11 at 21:07 UTC with OpenSSL 3.5.9 (`openssl s_client -tls1_3`), from one Linux machine, one connection per test. A client that offers only `X25519MLKEM768` shows whether the server can do it; a client that offers `X25519MLKEM768:X25519` shows what the server picks when it has the choice.

| Host | Offers only X25519MLKEM768 | Offers X25519MLKEM768 and X25519 | Offers only X25519 | Certificate issuer |
| --- | --- | --- | --- | --- |
| burgee-scorer (the scorer, on Vercel's shared app domain) | X25519MLKEM768 | X25519MLKEM768 | connects (TLS 1.3) | Google Trust Services WR1 |
| burgee-viewer (the viewer, on Vercel's shared app domain) | X25519MLKEM768 | X25519MLKEM768 | connects (TLS 1.3) | Google Trust Services WR1 |
| jdfowler.dev | X25519MLKEM768 | X25519MLKEM768 | connects (TLS 1.3) | Let's Encrypt YR2 |
| burgee.dev | X25519MLKEM768 | X25519MLKEM768 | connects (TLS 1.3) | Let's Encrypt YE1 |
| mcp.johndfowler.com | X25519MLKEM768 | X25519MLKEM768 | connects (TLS 1.3) | Let's Encrypt YE2 |

The two Vercel-domain hosts are named here by project, not full hostname, because this repository keeps hosted Vercel hostnames out of its docs (`packages/proxy/test/repo-hygiene.test.ts`). All five negotiated X25519MLKEM768 when offered, and chose it over X25519. They still accept a client without it. This covers the key exchange only: the certificates are signed with classical public-key algorithms, which is the platforms' and certificate authorities' to change. A different client, network path, or date can give a different answer; run the same command to check again:

```sh
echo | openssl s_client -connect burgee.dev:443 -servername burgee.dev -tls1_3 -groups X25519MLKEM768 2>&1 | grep 'Negotiated TLS1.3 group'
```

## The dates that set the pace

- **FIPS 203** (ML-KEM), **FIPS 204** (ML-DSA), and **FIPS 205** (SLH-DSA) were published on 2024-08-13 ([FIPS 203](https://csrc.nist.gov/pubs/fips/203/final), [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final), [FIPS 205](https://csrc.nist.gov/pubs/fips/205/final)).
- **NIST IR 8547**, *Transition to Post-Quantum Cryptography Standards*, was published as a final report on 2026-10-27, replacing the draft of 2024-11-12 ([IR 8547](https://csrc.nist.gov/pubs/ir/8547/final), [PDF](https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf)). Its Table 2 lists EdDSA (which includes Ed25519), ECDSA, and RSA signatures as deprecated after 2030 and disallowed under NIST standards and guidelines after 2035.

All five pages were read on 2026-12-11. burgee is not a federal system and makes no claim about meeting any standard; the dates are here because they say how long a signature made today is expected to be relied on.

## Related

- [README: Decision ledger](https://github.com/johndfowler/burgee/blob/main/README.md#decision-ledger-a-signed-track-record)
- [Threat model](threat-model.md)
- [ADR 0017: Hybrid post-quantum signatures on the decision ledger](adr/0017-hybrid-post-quantum-ledger-signatures.md)
- [Roadmap](ROADMAP.md)
