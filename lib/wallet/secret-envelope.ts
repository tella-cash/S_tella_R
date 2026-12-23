import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";

/**
 * Envelope encryption for Stellar wallet secret keys.
 *
 * This is a DIFFERENT trust model from lib/auth/pin.ts, not a variant of it.
 * hashPin/verifyPin only ever need to VERIFY a PIN — the hash is one-way and
 * is never turned back into the PIN. Self-custodial, server-signed sends
 * need the opposite: the server must recover the RAW secret key to sign a
 * transaction, so this cannot be a one-way hash.
 *
 * That is a real asymmetry, worth stating plainly rather than glossing over:
 * a compromised master key plus database access is every user's funds, at
 * once — not a per-user brute-force problem the way a leaked PIN hash is.
 * An env-var master key is an acceptable trust boundary for testnet-only
 * work; treat it as a hard blocker to revisit (real KMS) before any mainnet
 * cutover.
 *
 * The stored format is self-describing, the same way hashPin's `$`-joined
 * string is: `v1$<kekKeyId>$<iv>$<authTag>$<ciphertext>`, so a future key
 * rotation can add STELLAR_WALLET_MASTER_KEY_V2 and keep decrypting old rows
 * under V1 while new rows encrypt under whatever is current — without a
 * separate "which scheme is this" column or a flag day.
 *
 * Rotation (V1 -> V2), with no downtime:
 *   1. Set STELLAR_WALLET_MASTER_KEY_V2 next to V1. From then on new wallets
 *      encrypt under V2, and every existing `v1$v1$...` row still decrypts
 *      under V1 because the envelope names its key.
 *   2. Re-wrap stored rows with rewrapSecretCiphertext(); it is idempotent, so
 *      the job can be re-run or resumed.
 *   3. Once no row names V1, remove STELLAR_WALLET_MASTER_KEY_V1.
 */

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const SCHEME = "v1";
/** Master keys this build can use, oldest first. */
export const KEK_IDS = ["v1", "v2"] as const;
export type KekId = (typeof KEK_IDS)[number];

function isKekId(value: string): value is KekId {
  return (KEK_IDS as readonly string[]).includes(value);
}

/**
 * The key new envelopes are written under: the newest master key that is
 * configured. Setting STELLAR_WALLET_MASTER_KEY_V2 switches new writes to V2.
 */
export function currentKekId(): KekId {
  for (let i = KEK_IDS.length - 1; i >= 0; i--) {
    const id = KEK_IDS[i];
    if (process.env[`STELLAR_WALLET_MASTER_KEY_${id.toUpperCase()}`]) return id;
  }
  return KEK_IDS[0];
}

function loadKek(kekKeyId: string): Buffer {
  const envName = `STELLAR_WALLET_MASTER_KEY_${kekKeyId.toUpperCase()}`;
  const raw = process.env[envName];
  if (!raw) {
    throw new Error(`Missing ${envName} environment variable`);
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error(`${envName} must decode to exactly 32 bytes (got ${key.length})`);
  }
  return key;
}

/**
 * Encrypts a Stellar secret key (an "S..." StrKey seed) for storage.
 *
 * The decrypted value must never be logged and must exist only as a
 * short-lived local variable in the one function that signs a transaction —
 * see lib/wallet/stellar.ts.
 */
export function encryptSecretKey(
  secret: string,
  kekKeyId: KekId = currentKekId(),
): string {
  if (!isKekId(kekKeyId)) {
    throw new Error(`Unknown master key id "${String(kekKeyId)}"`);
  }
  const kek = loadKek(kekKeyId);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, kek, iv);

  const ciphertext = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    SCHEME,
    kekKeyId,
    iv.toString("base64"),
    authTag.toString("base64"),
    ciphertext.toString("base64"),
  ].join("$");
}

/**
 * Decrypts a stored envelope back to the raw Stellar secret key.
 *
 * Fails closed: a malformed envelope or a bad auth tag throws rather than
 * returning null. Treating a corrupted ciphertext as "no key" could look
 * like "not provisioned" to a caller and trigger a re-provision that
 * abandons the account's real funds — a thrown error is the only safe
 * reading of "this row exists but I can't recover the secret from it".
 */
function parseEnvelope(envelope: string): {
  kekKeyId: KekId;
  ivB64: string;
  authTagB64: string;
  ciphertextB64: string;
} {
  const parts = typeof envelope === "string" ? envelope.split("$") : [];
  if (parts.length !== 5 || parts[0] !== SCHEME) {
    throw new Error("Malformed secret envelope");
  }
  const [, kekKeyId, ivB64, authTagB64, ciphertextB64] = parts;
  if (!isKekId(kekKeyId)) {
    throw new Error(`Secret envelope names an unknown master key "${kekKeyId}"`);
  }
  return { kekKeyId, ivB64, authTagB64, ciphertextB64 };
}

/** The master key id an envelope was written under, without decrypting it. */
export function secretEnvelopeKekId(envelope: string): KekId {
  return parseEnvelope(envelope).kekKeyId;
}

export function decryptSecretKey(envelope: string): string {
  const { kekKeyId, ivB64, authTagB64, ciphertextB64 } = parseEnvelope(envelope);

  const kek = loadKek(kekKeyId);
  const iv = Buffer.from(ivB64, "base64");
  const authTag = Buffer.from(authTagB64, "base64");
  const ciphertext = Buffer.from(ciphertextB64, "base64");

  const decipher = createDecipheriv(ALGORITHM, kek, iv);
  decipher.setAuthTag(authTag);

  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return plaintext.toString("utf8");
}

/**
 * Re-encrypts a stored envelope under `targetKekId` (by default the current
 * key, so V2 once it is configured). An envelope already under the target is
 * returned unchanged, which makes a rotation job safe to re-run. Decryption
 * fails closed exactly like decryptSecretKey, so a corrupt row is reported,
 * never silently replaced.
 */
export function rewrapSecretCiphertext(
  envelope: string,
  targetKekId: KekId = currentKekId(),
): string {
  if (!isKekId(targetKekId)) {
    throw new Error(`Unknown master key id "${String(targetKekId)}"`);
  }
  if (secretEnvelopeKekId(envelope) === targetKekId) {
    // Still authenticate it, so a rotation job never vouches for a bad row.
    decryptSecretKey(envelope);
    return envelope;
  }
  return encryptSecretKey(decryptSecretKey(envelope), targetKekId);
}
