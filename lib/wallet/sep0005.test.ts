import assert from "node:assert/strict";
import {
  deriveSep0005Keypair,
  isValidMnemonicWordCount,
  isValidStellarPublicKey,
  isValidStellarSecret,
  redactWalletSecrets,
} from "./sep0005";

const TEST_MNEMONIC =
  "illness spike retreat truth genius clock brain pass fit rack bargain toe";

const kp0 = deriveSep0005Keypair(TEST_MNEMONIC, 0);
assert.equal(kp0.derivationPath, "m/44'/148'/0'");
assert.equal(
  kp0.publicKey,
  "GCWQAGJBEC43LXKVZUG7PGAOD5MSZD32V7PULMS5ISBLZFZNA3JFKZXA",
  "Account 0 public key must match deterministic SLIP-0010 m/44'/148'/0' derivation",
);
assert.equal(
  kp0.secretKey,
  "SABH7KUPIO7NKQA5FTQMBDT6CLKEV2BJN26ZFR4Z2KGV2OLPFHFBR4R2",
  "Account 0 secret key must match deterministic SLIP-0010 m/44'/148'/0' derivation",
);

const kp1 = deriveSep0005Keypair(TEST_MNEMONIC, 1);
assert.equal(kp1.derivationPath, "m/44'/148'/1'");
assert.notEqual(kp1.publicKey, kp0.publicKey);
assert.equal(isValidStellarPublicKey(kp1.publicKey), true);
assert.equal(isValidStellarSecret(kp1.secretKey), true);

const kpPass = deriveSep0005Keypair(TEST_MNEMONIC, 0, "TREZOR");
assert.notEqual(kpPass.publicKey, kp0.publicKey);

assert.equal(isValidStellarSecret(kp0.secretKey), true);
assert.equal(isValidStellarPublicKey(kp0.publicKey), true);
assert.equal(isValidStellarSecret("SINVALID"), false);
assert.equal(isValidMnemonicWordCount(TEST_MNEMONIC), true);
assert.equal(isValidMnemonicWordCount("too few words"), false);

const redacted = redactWalletSecrets(`leaked ${kp0.secretKey} in log`);
assert.equal(redacted.includes(kp0.secretKey), false);
assert.equal(redacted.includes("[REDACTED_STELLAR_SECRET]"), true);

console.log("PASS: SEP-0005 derivation (m/44'/148'/0', m/44'/148'/1', passphrase), StrKey validation, and redaction verified (10 assertions).");
