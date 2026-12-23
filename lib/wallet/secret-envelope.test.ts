import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  currentKekId,
  decryptSecretKey,
  encryptSecretKey,
  rewrapSecretCiphertext,
  secretEnvelopeKekId,
  type KekId,
} from "./secret-envelope";

const SAMPLE_SECRET = "SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN";
const prevKey = process.env.STELLAR_WALLET_MASTER_KEY_V1;
const prevKeyV2 = process.env.STELLAR_WALLET_MASTER_KEY_V2;

function flipFirstBitBase64(b64: string): string {
  const buf = Buffer.from(b64, "base64");
  buf[0] ^= 0x01;
  return buf.toString("base64");
}

try {
  // A developer's own V2 must not change what these checks see.
  delete process.env.STELLAR_WALLET_MASTER_KEY_V2;

  // 1. Missing master key fails closed
  delete process.env.STELLAR_WALLET_MASTER_KEY_V1;
  assert.throws(
    () => encryptSecretKey(SAMPLE_SECRET),
    /Missing STELLAR_WALLET_MASTER_KEY_V1/,
  );

  // 2. Wrong-length master key fails closed
  process.env.STELLAR_WALLET_MASTER_KEY_V1 = randomBytes(16).toString("base64");
  assert.throws(
    () => encryptSecretKey(SAMPLE_SECRET),
    /must decode to exactly 32 bytes/,
  );

  // 3. Valid 32-byte master key round-trip & random IV uniqueness
  process.env.STELLAR_WALLET_MASTER_KEY_V1 = randomBytes(32).toString("base64");
  const env1 = encryptSecretKey(SAMPLE_SECRET);
  const env2 = encryptSecretKey(SAMPLE_SECRET);
  assert.notEqual(env1, env2, "Encrypting the same secret twice must produce distinct ciphertexts");
  assert.equal(decryptSecretKey(env1), SAMPLE_SECRET);
  assert.equal(decryptSecretKey(env2), SAMPLE_SECRET);

  // 4. Flipping 1 bit of ciphertext throws
  const parts = env1.split("$");
  assert.equal(parts.length, 5);
  const tamperedCiphertext = [
    parts[0],
    parts[1],
    parts[2],
    parts[3],
    flipFirstBitBase64(parts[4]),
  ].join("$");
  assert.throws(() => decryptSecretKey(tamperedCiphertext));

  // 5. Flipping 1 bit of auth tag throws
  const tamperedAuthTag = [
    parts[0],
    parts[1],
    parts[2],
    flipFirstBitBase64(parts[3]),
    parts[4],
  ].join("$");
  assert.throws(() => decryptSecretKey(tamperedAuthTag));

  // 6. Flipping 1 bit of IV throws
  const tamperedIv = [
    parts[0],
    parts[1],
    flipFirstBitBase64(parts[2]),
    parts[3],
    parts[4],
  ].join("$");
  assert.throws(() => decryptSecretKey(tamperedIv));

  // 7. Malformed envelope throws
  assert.throws(() => decryptSecretKey("v2$v1$abc$def$ghi"), /Malformed secret envelope/);
  assert.throws(() => decryptSecretKey("not-an-envelope"), /Malformed secret envelope/);

  // 8. With only V1 configured, new envelopes name V1
  assert.equal(currentKekId(), "v1");
  assert.equal(secretEnvelopeKekId(env1), "v1");
  assert.ok(env1.startsWith("v1$v1$"));

  // 9. Adding V2 switches new writes to V2 while V1 rows still decrypt
  process.env.STELLAR_WALLET_MASTER_KEY_V2 = randomBytes(32).toString("base64");
  assert.equal(currentKekId(), "v2");
  const envV2 = encryptSecretKey(SAMPLE_SECRET);
  assert.ok(envV2.startsWith("v1$v2$"), "new envelopes are written under V2");
  assert.equal(secretEnvelopeKekId(envV2), "v2");
  assert.equal(decryptSecretKey(envV2), SAMPLE_SECRET);
  assert.equal(decryptSecretKey(env1), SAMPLE_SECRET, "V1 rows keep decrypting during rotation");

  // 10. rewrapSecretCiphertext moves a V1 row to V2, and is idempotent
  const rewrapped = rewrapSecretCiphertext(env1);
  assert.equal(secretEnvelopeKekId(rewrapped), "v2");
  assert.notEqual(rewrapped, env1);
  assert.equal(decryptSecretKey(rewrapped), SAMPLE_SECRET);
  assert.equal(rewrapSecretCiphertext(rewrapped), rewrapped, "re-running the job changes nothing");

  // 11. An explicit target re-wraps back to V1 (rollback before V1 is retired)
  const rolledBack = rewrapSecretCiphertext(envV2, "v1");
  assert.equal(secretEnvelopeKekId(rolledBack), "v1");
  assert.equal(decryptSecretKey(rolledBack), SAMPLE_SECRET);

  // 12. Rewrapping fails closed on a tampered row, even one already under the target
  assert.throws(() => rewrapSecretCiphertext(tamperedCiphertext));
  const v2Parts = envV2.split("$");
  const tamperedV2 = [...v2Parts.slice(0, 4), flipFirstBitBase64(v2Parts[4])].join("$");
  assert.throws(() => rewrapSecretCiphertext(tamperedV2));

  // 13. An envelope naming V2 does not open under a different V2 key
  const otherV2 = encryptSecretKey(SAMPLE_SECRET, "v2");
  process.env.STELLAR_WALLET_MASTER_KEY_V2 = randomBytes(32).toString("base64");
  assert.throws(() => decryptSecretKey(otherV2));

  // 14. Unknown master key ids are refused on read and write
  assert.throws(() => decryptSecretKey("v1$v3$abc$def$ghi"), /unknown master key "v3"/);
  assert.throws(() => secretEnvelopeKekId("v1$V1$abc$def$ghi"), /unknown master key/);
  assert.throws(() => encryptSecretKey(SAMPLE_SECRET, "v3" as KekId), /Unknown master key id/);
  assert.throws(() => rewrapSecretCiphertext(rewrapped, "v3" as KekId), /Unknown master key id/);

  // 15. After V1 is retired, re-wrapped rows still open and stragglers fail loudly
  const freshV2 = encryptSecretKey(SAMPLE_SECRET);
  delete process.env.STELLAR_WALLET_MASTER_KEY_V1;
  assert.equal(currentKekId(), "v2");
  assert.equal(decryptSecretKey(freshV2), SAMPLE_SECRET);
  assert.throws(() => decryptSecretKey(env1), /Missing STELLAR_WALLET_MASTER_KEY_V1/);

  console.log("[test] lib/wallet/secret-envelope.test.ts passed");
} finally {
  if (prevKey === undefined) {
    delete process.env.STELLAR_WALLET_MASTER_KEY_V1;
  } else {
    process.env.STELLAR_WALLET_MASTER_KEY_V1 = prevKey;
  }
  if (prevKeyV2 === undefined) {
    delete process.env.STELLAR_WALLET_MASTER_KEY_V2;
  } else {
    process.env.STELLAR_WALLET_MASTER_KEY_V2 = prevKeyV2;
  }
}
