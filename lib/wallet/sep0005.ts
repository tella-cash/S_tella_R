import { createHmac, createPrivateKey, createPublicKey, pbkdf2Sync } from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const VERSION_BYTE_ACCOUNT_ID = 6 << 3; // 'G'
const VERSION_BYTE_SEED = 18 << 3;      // 'S'
const HARDENED_OFFSET = 0x80000000;

export interface Sep0005DerivedKeypair {
  derivationPath: string;
  publicKey: string;
  secretKey: string;
  rawSeed: Buffer;
}

function crc16XModem(data: Buffer): number {
  let crc = 0x0000;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function base32Decode(str: string): Buffer | null {
  const clean = str.trim().toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function encodeStrKey(versionByte: number, payload: Buffer): string {
  const versioned = Buffer.concat([Buffer.from([versionByte]), payload]);
  const checksum = Buffer.alloc(2);
  checksum.writeUInt16LE(crc16XModem(versioned), 0);
  return base32Encode(Buffer.concat([versioned, checksum]));
}

export function isValidStrKey(key: string, expectedVersionByte: number): boolean {
  if (!key || typeof key !== "string" || key.length !== 56) return false;
  const decoded = base32Decode(key);
  if (!decoded || decoded.length !== 35) return false;
  if (decoded[0] !== expectedVersionByte) return false;
  const payload = decoded.subarray(0, 33);
  const expectedCrc = crc16XModem(payload);
  const actualCrc = decoded.readUInt16LE(33);
  return expectedCrc === actualCrc;
}

export function isValidStellarSecret(secret: string): boolean {
  return isValidStrKey(secret, VERSION_BYTE_SEED);
}

export function isValidStellarPublicKey(pub: string): boolean {
  return isValidStrKey(pub, VERSION_BYTE_ACCOUNT_ID);
}

export function normalizeMnemonic(mnemonic: string): string {
  return mnemonic.normalize("NFKD").trim().replace(/\s+/g, " ");
}

export function isValidMnemonicWordCount(mnemonic: string): boolean {
  const words = normalizeMnemonic(mnemonic).split(" ").filter(Boolean);
  return words.length === 12 || words.length === 24;
}

function slip10MasterKey(seed: Buffer): { key: Buffer; chainCode: Buffer } {
  const digest = createHmac("sha512", "ed25519 seed").update(seed).digest();
  return { key: digest.subarray(0, 32), chainCode: digest.subarray(32, 64) };
}

function slip10DeriveHardened(key: Buffer, chainCode: Buffer, index: number): { key: Buffer; chainCode: Buffer } {
  const data = Buffer.alloc(1 + 32 + 4);
  data[0] = 0x00;
  key.copy(data, 1);
  data.writeUInt32BE((HARDENED_OFFSET + index) >>> 0, 33);
  const digest = createHmac("sha512", chainCode).update(data).digest();
  return { key: digest.subarray(0, 32), chainCode: digest.subarray(32, 64) };
}

/**
 * Derives a SEP-0005 Stellar Ed25519 keypair at path m/44'/148'/<accountIndex>'.
 * Matches Freighter, Lobstr, and SEP-0005 reference test vectors.
 */
export function deriveSep0005Keypair(
  mnemonic: string,
  accountIndex = 0,
  passphrase = "",
): Sep0005DerivedKeypair {
  if (!isValidMnemonicWordCount(mnemonic)) {
    throw new Error("Mnemonic must contain 12 or 24 words");
  }
  if (!Number.isInteger(accountIndex) || accountIndex < 0) {
    throw new Error("accountIndex must be a non-negative integer");
  }
  const normalized = normalizeMnemonic(mnemonic);
  const salt = `mnemonic${passphrase.normalize("NFKD")}`;
  const bip39Seed = pbkdf2Sync(normalized, salt, 2048, 64, "sha512");

  let node = slip10MasterKey(bip39Seed);
  for (const segment of [44, 148, accountIndex]) {
    node = slip10DeriveHardened(node.key, node.chainCode, segment);
  }

  const rawSeed = Buffer.from(node.key);
  const privKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, rawSeed]),
    format: "der",
    type: "pkcs8",
  });
  const pubSpki = createPublicKey(privKey).export({ format: "der", type: "spki" }) as Buffer;
  const rawPub = pubSpki.subarray(pubSpki.length - 32);

  return {
    derivationPath: `m/44'/148'/${accountIndex}'`,
    publicKey: encodeStrKey(VERSION_BYTE_ACCOUNT_ID, rawPub),
    secretKey: encodeStrKey(VERSION_BYTE_SEED, rawSeed),
    rawSeed,
  };
}

/** Scrubs Stellar S... secrets from diagnostic log lines. */
export function redactWalletSecrets(text: string): string {
  return text.replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED_STELLAR_SECRET]");
}
