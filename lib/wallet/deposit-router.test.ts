/**
 * TellaDepositRouter RPC client tests: contract ID resolution and input
 * validation. No network calls are made.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import { nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import {
  assertRouterAddress,
  assertSignerAddress,
  getDepositRouterContractId,
  invokeClaimVirtualBalance,
  invokeRegisterRoute,
  muxedIdScVal,
  parseMuxedId,
  readMuxedRoute,
  readTotalVolume,
  readVirtualBalance,
} from "./deposit-router";

const TESTNET_ROUTER = "CCNCWOFBLTFJALKCOLFWH2QHHQL7XH7FOVXQ7HGDWCE4L7WKZRUN3ATO";
const OVERRIDE_ROUTER = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const ACCOUNT = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const U64_MAX = BigInt("18446744073709551615");

async function withEnv<T>(
  env: Record<string, string | undefined>,
  fn: () => T | Promise<T>,
): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(env)) {
    saved[key] = process.env[key];
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function throws(fn: () => unknown, match?: string): boolean {
  try {
    fn();
    return false;
  } catch (err) {
    return match === undefined || (err as Error).message.includes(match);
  }
}

async function rejects(fn: () => Promise<unknown>, match: string): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (err) {
    return (err as Error).message.includes(match);
  }
}

/** Mainnet has no router in its manifest, so every call must stop before RPC. */
const NO_ROUTER = {
  STELLAR_NETWORK: "PUBLIC",
  STELLAR_DEPOSIT_ROUTER_CONTRACT_ID: undefined,
};

type Check = [string, () => boolean | Promise<boolean>];

const CHECKS: Check[] = [
  [
    "resolves the testnet router from .deployments/testnet.json",
    () =>
      withEnv(
        { STELLAR_NETWORK: "TESTNET", STELLAR_DEPOSIT_ROUTER_CONTRACT_ID: undefined },
        () => getDepositRouterContractId() === TESTNET_ROUTER,
      ),
  ],
  [
    "returns null on mainnet where no router is deployed",
    () => withEnv(NO_ROUTER, () => getDepositRouterContractId() === null),
  ],
  [
    "honors a valid C... override",
    () =>
      withEnv(
        { STELLAR_NETWORK: "PUBLIC", STELLAR_DEPOSIT_ROUTER_CONTRACT_ID: OVERRIDE_ROUTER },
        () => getDepositRouterContractId() === OVERRIDE_ROUTER,
      ),
  ],
  [
    "ignores an override that is not a contract address",
    () =>
      withEnv(
        { STELLAR_NETWORK: "TESTNET", STELLAR_DEPOSIT_ROUTER_CONTRACT_ID: ACCOUNT },
        () => getDepositRouterContractId() === TESTNET_ROUTER,
      ),
  ],
  ["parses a bigint muxed_id", () => parseMuxedId(BigInt(42)) === BigInt(42)],
  ["parses a decimal string muxed_id", () => parseMuxedId(" 18446744073709551615 ") === U64_MAX],
  ["parses a safe integer muxed_id", () => parseMuxedId(7) === BigInt(7)],
  ["accepts muxed_id 0", () => parseMuxedId("0") === BigInt(0)],
  ["rejects a muxed_id above u64", () => throws(() => parseMuxedId(U64_MAX + BigInt(1)), "u64")],
  ["rejects a negative bigint muxed_id", () => throws(() => parseMuxedId(BigInt(-1)), "u64")],
  ["rejects a negative string muxed_id", () => throws(() => parseMuxedId("-1"))],
  ["rejects a fractional muxed_id", () => throws(() => parseMuxedId(1.5), "safe integer")],
  ["rejects an unsafe number muxed_id", () => throws(() => parseMuxedId(2 ** 60), "safe integer")],
  ["rejects a hex string muxed_id", () => throws(() => parseMuxedId("0x10"))],
  ["rejects an empty muxed_id", () => throws(() => parseMuxedId(""))],
  [
    "encodes muxed_id as a u64 ScVal",
    () => {
      const val = muxedIdScVal("18446744073709551615");
      const u64 = nativeToScVal(BigInt(0), { type: "u64" });
      const i128 = nativeToScVal(BigInt(0), { type: "i128" });
      return (
        val.constructor === u64.constructor &&
        val.constructor !== i128.constructor &&
        scValToNative(val) === U64_MAX
      );
    },
  ],
  ["accepts G... and C... route addresses", () =>
    assertRouterAddress(` ${ACCOUNT} `, "recipient") === ACCOUNT &&
    assertRouterAddress(TESTNET_ROUTER, "recipient") === TESTNET_ROUTER],
  ["rejects a malformed route address", () => throws(() => assertRouterAddress("GABC", "recipient"), "recipient")],
  ["rejects a muxed W... address as a route recipient", () =>
    throws(() => assertRouterAddress("W" + TESTNET_ROUTER.slice(1), "recipient"))],
  ["requires a G... signer", () =>
    assertSignerAddress(ACCOUNT, "callerAddress") === ACCOUNT &&
    throws(() => assertSignerAddress(TESTNET_ROUTER, "callerAddress"), "can sign")],
  [
    "readMuxedRoute returns null without a deployed router",
    () => withEnv(NO_ROUTER, async () => (await readMuxedRoute("1")) === null),
  ],
  [
    "readVirtualBalance returns null without a deployed router",
    () => withEnv(NO_ROUTER, async () => (await readVirtualBalance(BigInt(1))) === null),
  ],
  [
    "readTotalVolume returns null without a deployed router",
    () => withEnv(NO_ROUTER, async () => (await readTotalVolume()) === null),
  ],
  [
    "read helpers validate muxed_id before resolving the router",
    () =>
      withEnv(NO_ROUTER, async () =>
        (await rejects(() => readMuxedRoute("abc"), "muxed_id")) &&
        (await rejects(() => readVirtualBalance(-1), "muxed_id")),
      ),
  ],
  [
    "invokeRegisterRoute rejects a contract admin signer",
    () =>
      withEnv(NO_ROUTER, () =>
        rejects(
          () =>
            invokeRegisterRoute({
              adminAddress: TESTNET_ROUTER,
              adminSecretCiphertext: "unused",
              muxedId: "1",
              recipientAddress: ACCOUNT,
            }),
          "adminAddress",
        ),
      ),
  ],
  [
    "invokeRegisterRoute rejects an invalid muxed_id",
    () =>
      withEnv(NO_ROUTER, () =>
        rejects(
          () =>
            invokeRegisterRoute({
              adminAddress: ACCOUNT,
              adminSecretCiphertext: "unused",
              muxedId: "1e3",
              recipientAddress: ACCOUNT,
            }),
          "muxed_id",
        ),
      ),
  ],
  [
    "invokeRegisterRoute stops when no router is deployed",
    () =>
      withEnv(NO_ROUTER, () =>
        rejects(
          () =>
            invokeRegisterRoute({
              adminAddress: ACCOUNT,
              adminSecretCiphertext: "unused",
              muxedId: "1",
              recipientAddress: ACCOUNT,
            }),
          "No TellaDepositRouter deployed for PUBLIC",
        ),
      ),
  ],
  [
    "invokeClaimVirtualBalance rejects an invalid recipient",
    () =>
      withEnv(NO_ROUTER, () =>
        rejects(
          () =>
            invokeClaimVirtualBalance({
              callerAddress: ACCOUNT,
              callerSecretCiphertext: "unused",
              muxedId: "1",
              recipientAddress: "not-an-address",
            }),
          "recipientAddress",
        ),
      ),
  ],
  [
    "invokeClaimVirtualBalance stops when no router is deployed",
    () =>
      withEnv(NO_ROUTER, () =>
        rejects(
          () =>
            invokeClaimVirtualBalance({
              callerAddress: ACCOUNT,
              callerSecretCiphertext: "unused",
              muxedId: BigInt(5),
              recipientAddress: ACCOUNT,
            }),
          "No TellaDepositRouter deployed",
        ),
      ),
  ],
];

async function main(): Promise<void> {
  let passed = 0;
  const failures: string[] = [];

  for (const [name, fn] of CHECKS) {
    let ok = false;
    try {
      ok = await fn();
    } catch (err) {
      failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
      continue;
    }
    if (ok) passed++;
    else failures.push(`  ✗ ${name}`);
  }

  console.log(`deposit-router: ${passed}/${CHECKS.length} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

void main();
