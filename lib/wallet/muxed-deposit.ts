import { createHash } from "crypto";
import { StrKey } from "@stellar/stellar-sdk";
import testnetManifest from "@/.deployments/testnet.json";
import mainnetManifest from "@/.deployments/mainnet.json";
import { isMainnet } from "@/lib/wallet/network";

/**
 * Protocol 30 ("Bell") CAP-0084 Muxed-Contract Deposit Address Utilities (`W...`).
 *
 * Implements SEP-23 / CAP-0084 StrKey encoding & decoding for muxed contract
 * addresses:
 * - Version byte: `22 << 3` (`0xb0`) -> human-readable prefix `W`
 * - Payload: 32-byte contract ID || 8-byte big-endian u64 muxed ID (40 bytes)
 * - Checksum: 2-byte little-endian CRC16-XMODEM over version byte + payload
 * - Encoding: unpadded RFC 4648 Base32 (69 chars, matching `M...` muxed accounts)
 *
 * Every Telegram handle, WhatsApp number, or internal account key maps
 * deterministically to a 64-bit `muxedId`, giving each user a unique
 * zero-reserve deposit address backed by one `TellaDepositRouter` contract.
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const MUXED_CONTRACT_VERSION_BYTE = 22 << 3; // 0xb0 -> 'W'
const CONTRACT_VERSION_BYTE = 2 << 3; // 0x10 -> 'C'
const MAX_U64 = (BigInt(1) << BigInt(64)) - BigInt(1);

function crc16Xmodem(data: Uint8Array): number {
  let crc = 0x0000;
  for (let i = 0; i < data.length; i += 1) {
    crc ^= data[i] << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bitsLeft = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    buffer = (buffer << 8) | bytes[i];
    bitsLeft += 8;
    while (bitsLeft >= 5) {
      bitsLeft -= 5;
      out += BASE32_ALPHABET[(buffer >>> bitsLeft) & 31];
    }
  }
  if (bitsLeft > 0) {
    out += BASE32_ALPHABET[(buffer << (5 - bitsLeft)) & 31];
  }
  return out;
}

function base32Decode(encoded: string): Uint8Array {
  const clean = encoded.trim();
  if (!/^[A-Z2-7]+$/.test(clean)) {
    throw new Error("Invalid Base32 characters in StrKey");
  }
  const out: number[] = [];
  let buffer = 0;
  let bitsLeft = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const val = BASE32_ALPHABET.indexOf(clean[i]);
    if (val < 0) throw new Error(`Invalid Base32 char: ${clean[i]}`);
    buffer = (buffer << 5) | val;
    bitsLeft += 5;
    if (bitsLeft >= 8) {
      bitsLeft -= 8;
      out.push((buffer >>> bitsLeft) & 0xff);
    }
  }
  if (bitsLeft > 0 && (buffer & ((1 << bitsLeft) - 1)) !== 0) {
    throw new Error("Non-zero trailing padding bits in Base32 StrKey");
  }
  return new Uint8Array(out);
}

function encodeRawStrKey(versionByte: number, payload: Uint8Array): string {
  const body = new Uint8Array(1 + payload.length);
  body[0] = versionByte;
  body.set(payload, 1);

  const checksum = crc16Xmodem(body);
  const full = new Uint8Array(body.length + 2);
  full.set(body, 0);
  full[body.length] = checksum & 0xff;
  full[body.length + 1] = (checksum >>> 8) & 0xff;
  return base32Encode(full);
}

function decodeRawStrKey(
  strkey: string,
  expectedVersionByte: number,
  expectedPayloadLength: number,
): Uint8Array {
  const raw = base32Decode(strkey);
  if (raw.length !== 1 + expectedPayloadLength + 2) {
    throw new Error(`Invalid StrKey byte length: ${raw.length}`);
  }
  if (raw[0] !== expectedVersionByte) {
    throw new Error(`Unexpected StrKey version byte: 0x${raw[0].toString(16)}`);
  }
  const body = raw.subarray(0, raw.length - 2);
  const expectedCrc = crc16Xmodem(body);
  const actualCrc = raw[raw.length - 2] | (raw[raw.length - 1] << 8);
  if (actualCrc !== expectedCrc) {
    throw new Error("Invalid StrKey CRC16-XMODEM checksum");
  }
  return raw.subarray(1, 1 + expectedPayloadLength);
}

/**
 * Derives a deterministic, non-zero 64-bit unsigned `muxedId` from any user
 * handle (e.g. `@alice`, `tg:1162690160`, `wa:2348012345678`).
 */
export function deriveMuxedId(userIdentifier: string): bigint {
  const normalized = userIdentifier.trim().toLowerCase();
  if (!normalized) {
    throw new Error("User identifier cannot be empty");
  }
  const digest = createHash("sha256")
    .update(`tella:cap84:v1:${normalized}`)
    .digest();
  let id = BigInt(0);
  for (let i = 0; i < 8; i += 1) {
    id = (id << BigInt(8)) | BigInt(digest[i]);
  }
  // Avoid 0 so every derived ID is unambiguously non-zero.
  return id === BigInt(0) ? BigInt(1) : id;
}

/**
 * Encodes a Stellar Contract ID (`C...`) + 64-bit `muxedId` into a Protocol 30
 * CAP-0084 muxed contract address (`W...`, 69 characters).
 */
export function encodeMuxedContractAddress(
  contractId: string,
  muxedId: bigint,
): string {
  if (!StrKey.isValidContract(contractId)) {
    throw new Error(`Invalid Stellar contract ID: "${contractId}"`);
  }
  if (muxedId < BigInt(0) || muxedId > MAX_U64) {
    throw new Error("muxedId must fit in unsigned 64-bit integer (0..2^64-1)");
  }

  const contractBytes = StrKey.decodeContract(contractId);
  const payload = new Uint8Array(40);
  payload.set(contractBytes, 0);

  let remaining = muxedId;
  for (let i = 39; i >= 32; i -= 1) {
    payload[i] = Number(remaining & BigInt(0xff));
    remaining >>= BigInt(8);
  }

  return encodeRawStrKey(MUXED_CONTRACT_VERSION_BYTE, payload);
}

/**
 * Decodes a Protocol 30 CAP-0084 muxed contract address (`W...`) back into its
 * underlying `C...` contract ID and 64-bit `muxedId`.
 */
export function decodeMuxedContractAddress(muxedContract: string): {
  contractId: string;
  muxedId: bigint;
} {
  const payload = decodeRawStrKey(
    muxedContract,
    MUXED_CONTRACT_VERSION_BYTE,
    40,
  );
  const contractBytes = payload.subarray(0, 32);
  const contractId = encodeRawStrKey(CONTRACT_VERSION_BYTE, contractBytes);

  let muxedId = BigInt(0);
  for (let i = 32; i < 40; i += 1) {
    muxedId = (muxedId << BigInt(8)) | BigInt(payload[i]);
  }
  return { contractId, muxedId };
}

export function isValidMuxedContractAddress(value: string): boolean {
  try {
    if (!value || !value.startsWith("W") || value.length !== 69) return false;
    decodeMuxedContractAddress(value);
    return true;
  } catch {
    return false;
  }
}

interface RouterManifestLike {
  depositRouterContractId?: string | null;
  depositRouterWasmHash?: string | null;
  contractId: string;
  usdcSacId: string;
}

export interface ResolvedDepositRouter {
  network: "TESTNET" | "PUBLIC";
  routerContractId: string | null;
  policyContractId: string;
  effectiveContractId: string;
  hasDedicatedRouter: boolean;
  rpcUrl: string;
  explorerNetwork: "testnet" | "public";
  readOnly: boolean;
}

const DEFAULT_TESTNET_RPC_URL = "https://soroban-testnet.stellar.org";
const DEFAULT_MAINNET_RPC_URL = "https://mainnet.sorobanrpc.com";

/**
 * Normalizes an optional caller-supplied network label (`"testnet"`,
 * `"TESTNET"`, `"mainnet"`, `"public"`, `"PUBLIC"`) into a canonical
 * `StellarNetwork` (`"TESTNET" | "PUBLIC"`). Throws on unrecognized values.
 */
export function parseRouterNetwork(
  input?: string | null,
): "TESTNET" | "PUBLIC" {
  if (!input || !input.trim()) {
    return isMainnet() ? "PUBLIC" : "TESTNET";
  }
  const normalized = input.trim().toUpperCase();
  if (normalized === "TESTNET") return "TESTNET";
  if (normalized === "PUBLIC" || normalized === "MAINNET") return "PUBLIC";
  throw new Error(
    `Unsupported network "${input}" (expected TESTNET, PUBLIC, or MAINNET)`,
  );
}

/**
 * Returns the active `TellaDepositRouter` contract ID (`C...`) if deployed,
 * checking per-network env overrides, `STELLAR_DEPOSIT_ROUTER_CONTRACT_ID`
 * (when targeting the active env network), and the committed network manifest.
 */
export function getDepositRouterContractId(
  networkOverride?: "TESTNET" | "PUBLIC",
): string | null {
  const targetNetwork = networkOverride ?? (isMainnet() ? "PUBLIC" : "TESTNET");
  const activeNetwork = isMainnet() ? "PUBLIC" : "TESTNET";

  const scopedOverride =
    targetNetwork === "PUBLIC"
      ? process.env.STELLAR_MAINNET_DEPOSIT_ROUTER_CONTRACT_ID?.trim()
      : process.env.STELLAR_TESTNET_DEPOSIT_ROUTER_CONTRACT_ID?.trim();
  if (scopedOverride && StrKey.isValidContract(scopedOverride)) {
    return scopedOverride;
  }

  if (!networkOverride || targetNetwork === activeNetwork) {
    const override = process.env.STELLAR_DEPOSIT_ROUTER_CONTRACT_ID?.trim();
    if (override && StrKey.isValidContract(override)) {
      return override;
    }
  }

  const manifest = (
    targetNetwork === "PUBLIC" ? mainnetManifest : testnetManifest
  ) as RouterManifestLike;
  const candidate = manifest.depositRouterContractId?.trim();
  if (candidate && StrKey.isValidContract(candidate)) {
    return candidate;
  }
  return null;
}

/**
 * Resolves full network-aware router & RPC verification metadata for either
 * Testnet or Mainnet (strictly read-only on Mainnet).
 */
export function resolveDepositRouter(
  networkOverride?: "TESTNET" | "PUBLIC",
): ResolvedDepositRouter {
  const network = networkOverride ?? (isMainnet() ? "PUBLIC" : "TESTNET");
  const isPublic = network === "PUBLIC";
  const manifest = (
    isPublic ? mainnetManifest : testnetManifest
  ) as RouterManifestLike;

  const routerContractId = getDepositRouterContractId(network);
  const rpcUrl = isPublic
    ? process.env.STELLAR_MAINNET_RPC_URL?.trim() ||
      (isMainnet() ? process.env.STELLAR_RPC_URL?.trim() : "") ||
      DEFAULT_MAINNET_RPC_URL
    : process.env.STELLAR_TESTNET_RPC_URL?.trim() ||
      (!isMainnet() ? process.env.STELLAR_RPC_URL?.trim() : "") ||
      DEFAULT_TESTNET_RPC_URL;

  return {
    network,
    routerContractId,
    policyContractId: manifest.contractId,
    effectiveContractId: routerContractId || manifest.contractId,
    hasDedicatedRouter: Boolean(routerContractId),
    rpcUrl,
    explorerNetwork: isPublic ? "public" : "testnet",
    readOnly: isPublic,
  };
}

/**
 * Builds a complete Protocol 30 muxed deposit descriptor for a Telegram or
 * WhatsApp user handle.
 */
export function buildUserMuxedDeposit(
  userIdentifier: string,
  routerContractId: string,
): {
  userIdentifier: string;
  muxedId: string;
  routerContractId: string;
  muxedAddress: string;
} {
  const id = deriveMuxedId(userIdentifier);
  const muxedAddress = encodeMuxedContractAddress(routerContractId, id);
  return {
    userIdentifier: userIdentifier.trim(),
    muxedId: id.toString(),
    routerContractId,
    muxedAddress,
  };
}
