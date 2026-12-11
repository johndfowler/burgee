/* ML-DSA-65 (NIST FIPS 204) for the decision ledger's hybrid signature. Never hand-rolled: two vetted implementations of
   the same standard, picked at run time.

   - node:crypto, when the runtime has ML-DSA (Node.js 24 and 26 built with OpenSSL 3.5 do; Node.js 22 does not).
   - @noble/post-quantum (pinned to an exact version, see DEPENDENCIES.md) on a runtime without it.

   Both read and write the same bytes: a raw FIPS 204 public key (1952 bytes), a 32-byte private seed, and a FIPS 204
   signature (3309 bytes), pure ML-DSA with an empty context. So a ledger signed on Node.js 22 verifies on Node.js 26 and
   the other way round (packages/proxy/test/ledger-pq.test.ts checks both directions where both are present).

   Key files are JSON Web Keys of type "AKP" (alg "ML-DSA-65"): "pub" is the raw public key and "priv" the 32-byte seed,
   both base64url. Signing is randomized (hedged), as FIPS 204 recommends, so the same record signs differently each time;
   verification does not depend on it. Offline: no network, no model. */
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

export const ML_DSA_ALG = "ML-DSA-65";
export const ML_DSA_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_SIGNATURE_BYTES = 3309;
const SEED_BYTES = 32;

export type MlDsaBackendName = "node:crypto" | "@noble/post-quantum";
export type MlDsaKeyJwk = { kty: "AKP"; alg: typeof ML_DSA_ALG; pub: string; priv?: string };

/* One implementation of ML-DSA-65. Keys go in and out as raw bytes, so both implementations agree on every format. */
export type MlDsaBackend = {
  name: MlDsaBackendName;
  /* A new key pair: a fresh 32-byte seed and its raw public key. */
  generate(): { seed: Uint8Array; publicKey: Uint8Array };
  /* Throws unless the seed's public key (FIPS 204 ML-DSA.KeyGen_internal) is this public key. */
  checkPair(seed: Uint8Array, publicKey: Uint8Array): void;
  sign(msg: Uint8Array, seed: Uint8Array, publicKey: Uint8Array): Uint8Array;
  /* False for a wrong, short, or malformed signature or key; never throws. */
  verify(sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array): boolean;
};

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const jwkOf = (publicKey: Uint8Array, seed?: Uint8Array): MlDsaKeyJwk => ({ kty: "AKP", alg: ML_DSA_ALG, pub: b64u(publicKey), ...(seed ? { priv: b64u(seed) } : {}) });

/* node:crypto: keys are imported from their JWK form ("AKP"), which Node.js checks for a seed that matches the public key.
   The key type names are cast because @types/node 22 does not list them; feature detection below decides whether they run. */
const nodePrivate = (seed: Uint8Array, publicKey: Uint8Array): KeyObject => createPrivateKey({ format: "jwk", key: jwkOf(publicKey, seed) as never });
/* A ledger signs every record with the same seed, so the expanded key is kept per seed array (held only while the seed is). */
const nodeKeys = new WeakMap<Uint8Array, KeyObject>();
const nobleKeys = new WeakMap<Uint8Array, Uint8Array>();
const nodePublic = (publicKey: Uint8Array): KeyObject => createPublicKey({ format: "jwk", key: jwkOf(publicKey) as never });
export const nodeBackend: MlDsaBackend = {
  name: "node:crypto",
  generate() {
    const jwk = generateKeyPairSync("ml-dsa-65" as never).privateKey.export({ format: "jwk" }) as { pub?: string; priv?: string };
    if (typeof jwk.pub !== "string" || typeof jwk.priv !== "string") throw new Error("burgee: node:crypto did not export the ML-DSA-65 key");
    return { seed: new Uint8Array(Buffer.from(jwk.priv, "base64url")), publicKey: new Uint8Array(Buffer.from(jwk.pub, "base64url")) };
  },
  checkPair(seed, publicKey) {
    /* Node.js refuses a JWK whose seed does not produce its "pub". */
    try { nodePrivate(seed, publicKey); } catch { throw new Error("burgee: the ML-DSA-65 key's seed does not match its public key"); }
  },
  sign(msg, seed, publicKey) {
    let key = nodeKeys.get(seed);
    if (!key) { key = nodePrivate(seed, publicKey); nodeKeys.set(seed, key); }
    return new Uint8Array(sign(null, msg, key));
  },
  verify(sig, msg, publicKey) {
    if (sig.length !== ML_DSA_SIGNATURE_BYTES || publicKey.length !== ML_DSA_PUBLIC_KEY_BYTES) return false;
    try { return verify(null, msg, nodePublic(publicKey), sig); } catch { return false; }
  },
};

export const nobleBackend: MlDsaBackend = {
  name: "@noble/post-quantum",
  generate() {
    const seed = new Uint8Array(randomBytes(SEED_BYTES)); /* node:crypto's random source */
    return { seed, publicKey: ml_dsa65.keygen(seed).publicKey };
  },
  checkPair(seed, publicKey) {
    if (!Buffer.from(ml_dsa65.keygen(seed).publicKey).equals(Buffer.from(publicKey))) throw new Error("burgee: the ML-DSA-65 key's seed does not match its public key");
  },
  sign(msg, seed, publicKey) {
    let secretKey = nobleKeys.get(seed);
    if (!secretKey) {
      const keys = ml_dsa65.keygen(seed);
      if (!Buffer.from(keys.publicKey).equals(Buffer.from(publicKey))) throw new Error("burgee: the ML-DSA-65 key's seed does not match its public key");
      secretKey = keys.secretKey; nobleKeys.set(seed, secretKey);
    }
    return ml_dsa65.sign(msg, secretKey);
  },
  verify(sig, msg, publicKey) {
    if (sig.length !== ML_DSA_SIGNATURE_BYTES || publicKey.length !== ML_DSA_PUBLIC_KEY_BYTES) return false;
    try { return ml_dsa65.verify(sig, msg, publicKey); } catch { return false; }
  },
};

let detected: boolean | undefined;
/* Whether this runtime's node:crypto has ML-DSA-65: one key generation, tried once and remembered. */
export function nodeHasMlDsa(): boolean {
  if (detected === undefined) {
    try { generateKeyPairSync("ml-dsa-65" as never); detected = true; } catch { detected = false; }
  }
  return detected;
}

/* The implementation this runtime uses: node:crypto when it has ML-DSA-65, otherwise @noble/post-quantum. */
export const mlDsa = (): MlDsaBackend => (nodeHasMlDsa() ? nodeBackend : nobleBackend);

/* The private key file's text (a JWK with "pub" and "priv") for a key pair. */
export const mlDsaPrivateJwk = (k: { seed: Uint8Array; publicKey: Uint8Array }): string => JSON.stringify(jwkOf(k.publicKey, k.seed)) + "\n";

/* The key pair for a given seed. Only for fixed keys (the demo's recording, tests): node:crypto takes no bare seed, so
   this derives the public key with @noble/post-quantum on every runtime. A real ledger generates its own key. */
export function mlDsaKeyFromSeed(seed: Uint8Array): { seed: Uint8Array; publicKey: Uint8Array } {
  if (seed.length !== SEED_BYTES) throw new Error(`burgee: an ML-DSA-65 seed is ${SEED_BYTES} bytes`);
  return { seed, publicKey: ml_dsa65.keygen(seed).publicKey };
}
export const mlDsaPublicJwk = (publicKey: Uint8Array): string => JSON.stringify(jwkOf(publicKey)) + "\n";

/* Reads a JWK written by mlDsaPrivateJwk or mlDsaPublicJwk. A private key must carry a seed whose public key matches. */
export function parseMlDsaJwk(text: string, backend: MlDsaBackend = mlDsa()): { publicKey: Uint8Array; seed?: Uint8Array } {
  let j: Partial<MlDsaKeyJwk>;
  try { j = JSON.parse(text) as Partial<MlDsaKeyJwk>; } catch { throw new Error("burgee: the ML-DSA-65 key file is not JSON"); }
  if (j.kty !== "AKP" || j.alg !== ML_DSA_ALG || typeof j.pub !== "string") throw new Error("burgee: the ML-DSA-65 key file is not an AKP JSON Web Key for ML-DSA-65");
  const publicKey = new Uint8Array(Buffer.from(j.pub, "base64url"));
  if (publicKey.length !== ML_DSA_PUBLIC_KEY_BYTES) throw new Error("burgee: the ML-DSA-65 public key has the wrong length");
  if (j.priv === undefined) return { publicKey };
  const seed = new Uint8Array(Buffer.from(j.priv, "base64url"));
  if (seed.length !== SEED_BYTES) throw new Error("burgee: the ML-DSA-65 private seed has the wrong length");
  backend.checkPair(seed, publicKey);
  return { publicKey, seed };
}
