import assert from "node:assert/strict";
import { Networks, StrKey } from "@stellar/stellar-sdk";
import {
  buildUserMuxedDeposit,
  decodeMuxedContractAddress,
  deriveMuxedId,
  encodeMuxedContractAddress,
  getDepositRouterContractId,
  isValidMuxedContractAddress,
  resolveRouterTarget,
} from "./muxed-deposit";
import testnetManifest from "@/.deployments/testnet.json";

const SAMPLE_CONTRACT =
  "CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5";

// 1. Round-trip CAP-0084 muxed contract encoding (`W...`, 69 chars)
{
  const muxedId = BigInt("1162690160");
  const encoded = encodeMuxedContractAddress(SAMPLE_CONTRACT, muxedId);

  assert.equal(encoded.startsWith("W"), true, "CAP-0084 must start with W");
  assert.equal(encoded.length, 69, "CAP-0084 muxed contract must be 69 chars");
  assert.equal(isValidMuxedContractAddress(encoded), true);

  const decoded = decodeMuxedContractAddress(encoded);
  assert.equal(decoded.contractId, SAMPLE_CONTRACT);
  assert.equal(decoded.muxedId, muxedId);
  assert.equal(StrKey.isValidContract(decoded.contractId), true);
}

// 2. Supports full 64-bit unsigned boundary values (0 and 2^64 - 1)
{
  const maxU64 = (BigInt(1) << BigInt(64)) - BigInt(1);
  for (const id of [BigInt(0), BigInt(1), maxU64]) {
    const w = encodeMuxedContractAddress(SAMPLE_CONTRACT, id);
    const decoded = decodeMuxedContractAddress(w);
    assert.equal(decoded.contractId, SAMPLE_CONTRACT);
    assert.equal(decoded.muxedId, id);
  }
}

// 3. Deterministic case-insensitive user ID derivation
{
  const a = deriveMuxedId("  @Alice ");
  const b = deriveMuxedId("@alice");
  const c = deriveMuxedId("@bob");

  assert.equal(a, b, "same user handle must produce identical muxedId");
  assert.notEqual(a, c, "distinct handles must produce distinct muxedIds");
  assert.equal(a > BigInt(0), true);
}

// 4. Rejects corrupted checksum & non-W addresses
{
  const valid = encodeMuxedContractAddress(SAMPLE_CONTRACT, BigInt(42));
  const lastChar = valid[valid.length - 1];
  const tampered = valid.slice(0, -1) + (lastChar === "A" ? "B" : "A");

  assert.equal(isValidMuxedContractAddress(tampered), false);
  assert.equal(isValidMuxedContractAddress(SAMPLE_CONTRACT), false);
  assert.throws(() => encodeMuxedContractAddress("NOT_A_CONTRACT", BigInt(1)));
  assert.throws(() => encodeMuxedContractAddress(SAMPLE_CONTRACT, BigInt(-1)));
}

// 5. High-level descriptor helper
{
  const desc = buildUserMuxedDeposit("@tella_judge", SAMPLE_CONTRACT);
  assert.equal(desc.routerContractId, SAMPLE_CONTRACT);
  assert.equal(isValidMuxedContractAddress(desc.muxedAddress), true);
}

// 6. RFC 4648 Base32 negative test vectors (must return false, never throw)
{
  const valid = encodeMuxedContractAddress(SAMPLE_CONTRACT, BigInt(99));
  const negativeCases: Array<[string, string]> = [
    ["empty string", ""],
    ["whitespace only", "   "],
    ["lowercase valid address", valid.toLowerCase()],
    ["mixed-case valid address", valid.slice(0, 10) + valid.slice(10).toLowerCase()],
    ["truncated 68-char address", valid.slice(0, 68)],
    ["overlong 70-char address", `${valid}A`],
    ["classic G... Ed25519 address", "GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6"],
    ["contract C... address", SAMPLE_CONTRACT],
    ["muxed account M... prefix", `M${valid.slice(1)}`],
    ["base32 padding '=' suffix", `${valid.slice(0, 68)}=`],
    ["invalid base32 digits (0/1/8/9)", `${valid.slice(0, 65)}0189`],
    ["non-zero trailing base32 padding bits", `${valid.slice(0, 68)}B`],
  ];

  for (const [label, input] of negativeCases) {
    let result: boolean;
    try {
      result = isValidMuxedContractAddress(input);
    } catch (err) {
      throw new Error(`isValidMuxedContractAddress threw on ${label}: ${String(err)}`);
    }
    assert.equal(result, false, `expected false for ${label}`);
  }
}

// 7. Network-aware router resolution
{
  const KEYS = [
    "STELLAR_NETWORK",
    "STELLAR_RPC_URL",
    "STELLAR_MAINNET_RPC_URL",
    "STELLAR_DEPOSIT_ROUTER_CONTRACT_ID",
  ];
  const original = new Map(KEYS.map((key) => [key, process.env[key]]));
  const setEnv = (values: Record<string, string>) => {
    for (const key of KEYS) delete process.env[key];
    Object.assign(process.env, values);
  };
  const testnetRouter = testnetManifest.depositRouterContractId;

  try {
    setEnv({});
    const testnet = resolveRouterTarget("TESTNET");
    assert.equal(testnet.routerContractId, testnetRouter);
    assert.equal(testnet.networkPassphrase, Networks.TESTNET);
    assert.equal(testnet.manifestWasmHash, testnetManifest.depositRouterWasmHash);
    assert.equal(testnet.rpcUrl, "https://soroban-testnet.stellar.org");
    assert.match(testnet.explorerUrl ?? "", /explorer\/testnet\//);

    // A Testnet deployment has no Mainnet RPC unless one is named explicitly,
    // and must not reuse its own.
    setEnv({ STELLAR_RPC_URL: "https://testnet.example" });
    const mainnet = resolveRouterTarget("PUBLIC");
    assert.equal(mainnet.networkPassphrase, Networks.PUBLIC);
    assert.equal(mainnet.rpcUrl, null);
    assert.equal(resolveRouterTarget("TESTNET").rpcUrl, "https://testnet.example");

    setEnv({ STELLAR_NETWORK: "PUBLIC", STELLAR_RPC_URL: "https://main.example" });
    assert.equal(resolveRouterTarget("PUBLIC").rpcUrl, "https://main.example");
    assert.equal(
      resolveRouterTarget("TESTNET").rpcUrl,
      "https://soroban-testnet.stellar.org",
    );

    // The env override belongs to the active network only.
    setEnv({ STELLAR_DEPOSIT_ROUTER_CONTRACT_ID: SAMPLE_CONTRACT });
    assert.equal(getDepositRouterContractId(), SAMPLE_CONTRACT);
    assert.equal(getDepositRouterContractId("TESTNET"), SAMPLE_CONTRACT);
    assert.notEqual(getDepositRouterContractId("PUBLIC"), SAMPLE_CONTRACT);
    assert.equal(resolveRouterTarget("TESTNET").manifestWasmHash, null);

    setEnv({
      STELLAR_NETWORK: "PUBLIC",
      STELLAR_DEPOSIT_ROUTER_CONTRACT_ID: SAMPLE_CONTRACT,
    });
    assert.equal(getDepositRouterContractId("PUBLIC"), SAMPLE_CONTRACT);
    assert.equal(getDepositRouterContractId("TESTNET"), testnetRouter);
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

console.log("[test] muxed-deposit CAP-0084 checks passed");
