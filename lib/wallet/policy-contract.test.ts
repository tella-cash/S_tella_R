/**
 * Policy contract helper and Stellar RPC configuration tests.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import { scValToNative } from "@stellar/stellar-sdk";
import {
  buildPolicyFreezeCall,
  buildPolicyUnfreezeCall,
  getPolicyContractId,
  usdcToStroops,
} from "./policy-contract";
import { stellarRpcUrl, usdcSacAddress } from "./network";

const SAMPLE_CONTRACT =
  "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(env)) {
    saved[key] = process.env[key];
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  ["converts whole USDC to 7-decimal stroops", () => usdcToStroops("25") === BigInt(250_000_000)],
  ["converts fractional USDC to stroops", () => usdcToStroops("1.25") === BigInt(12_500_000)],
  ["converts 7-decimal precision cleanly", () => usdcToStroops("0.0000001") === BigInt(1)],
  ["rejects >7 decimals", () => throws(() => usdcToStroops("1.00000001"))],
  ["rejects negative amounts", () => throws(() => usdcToStroops("-5"))],
  ["rejects non-numeric strings", () => throws(() => usdcToStroops("abc"))],
  // Edge cases (#2): whitespace, zero, and values past Number.MAX_SAFE_INTEGER.
  ["trims surrounding whitespace", () => usdcToStroops("  25  ") === BigInt(250_000_000)],
  ["trims tabs and newlines", () => usdcToStroops("\t1.5\n") === BigInt(15_000_000)],
  ["rejects whitespace inside the number", () => throws(() => usdcToStroops("1 000"))],
  ["rejects an empty or blank amount", () => throws(() => usdcToStroops("")) && throws(() => usdcToStroops("   "))],
  ["zero converts to 0n", () => usdcToStroops("0") === BigInt(0)],
  ["zero with seven decimals converts to 0n", () => usdcToStroops("0.0000000") === BigInt(0)],
  ["leading zeros do not change the value", () => usdcToStroops("007.5") === BigInt(75_000_000)],
  [
    "keeps exact precision just past Number.MAX_SAFE_INTEGER stroops",
    () => {
      // 9007199254740993 stroops = MAX_SAFE_INTEGER + 2, which a Number cannot hold.
      const stroops = usdcToStroops("900719925.4740993");
      return stroops === BigInt("9007199254740993") && stroops > BigInt(Number.MAX_SAFE_INTEGER);
    },
  ],
  [
    "converts the int64 maximum (922337203685.4775807 USDC) exactly",
    () => usdcToStroops("922337203685.4775807") === BigInt("9223372036854775807"),
  ],
  [
    "a large whole amount keeps its last stroop digit",
    () => usdcToStroops("100000000000.0000001") === BigInt("1000000000000000001"),
  ],
  [
    "rejects exponent, signed, thousands-separated and dangling-dot forms",
    () =>
      ["1e3", "+5", "1,000", "1.", ".5", "0x10"].every((amount) => throws(() => usdcToStroops(amount))),
  ],
  [
    "resolves deployed testnet contract ID from .deployments/testnet.json when override is unset",
    () =>
      withEnv({ STELLAR_NETWORK: "TESTNET", STELLAR_POLICY_CONTRACT_ID: undefined }, () =>
        getPolicyContractId() ===
        "CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L",
      ),
  ],
  [
    "resolves deployed mainnet contract ID from .deployments/mainnet.json when override is unset",
    () =>
      withEnv({ STELLAR_NETWORK: "PUBLIC", STELLAR_POLICY_CONTRACT_ID: undefined }, () =>
        getPolicyContractId() ===
        "CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5",
      ),
  ],
  [
    "accepts valid C... override",
    () =>
      withEnv({ STELLAR_POLICY_CONTRACT_ID: SAMPLE_CONTRACT }, () =>
        getPolicyContractId() === SAMPLE_CONTRACT,
      ),
  ],
  [
    "rejects invalid G... account address as contract ID",
    () =>
      withEnv(
        { STELLAR_POLICY_CONTRACT_ID: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" },
        () => throws(getPolicyContractId),
      ),
  ],
  [
    "testnet RPC defaults to SDF public endpoint",
    () =>
      withEnv({ STELLAR_NETWORK: "TESTNET", STELLAR_RPC_URL: undefined }, () =>
        stellarRpcUrl() === "https://soroban-testnet.stellar.org",
      ),
  ],
  [
    "mainnet RPC throws if STELLAR_RPC_URL is unset",
    () =>
      withEnv({ STELLAR_NETWORK: "PUBLIC", STELLAR_RPC_URL: undefined }, () =>
        throws(stellarRpcUrl),
      ),
  ],
  [
    "mainnet RPC honors explicit STELLAR_RPC_URL",
    () =>
      withEnv({ STELLAR_NETWORK: "PUBLIC", STELLAR_RPC_URL: "https://rpc.example.org" }, () =>
        stellarRpcUrl() === "https://rpc.example.org",
      ),
  ],
  [
    "usdcSacAddress resolves official mainnet & testnet SACs",
    () =>
      withEnv({ STELLAR_NETWORK: "PUBLIC", STELLAR_USDC_SAC_ADDRESS: undefined }, () =>
        usdcSacAddress().startsWith("CCW67"),
      ) &&
      withEnv({ STELLAR_NETWORK: "TESTNET", STELLAR_USDC_SAC_ADDRESS: undefined }, () =>
        usdcSacAddress().startsWith("CBIEL"),
      ),
  ],
  [
    "buildPolicyFreezeCall encodes owner and caller addresses for freeze()",
    () => {
      const owner = "GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6";
      const guardian = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
      const call = buildPolicyFreezeCall(owner, guardian);
      return (
        call.method === "freeze" &&
        call.args.length === 2 &&
        scValToNative(call.args[0]) === owner &&
        scValToNative(call.args[1]) === guardian
      );
    },
  ],
  [
    "buildPolicyUnfreezeCall encodes owner address for unfreeze()",
    () => {
      const owner = "GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6";
      const call = buildPolicyUnfreezeCall(owner);
      return (
        call.method === "unfreeze" &&
        call.args.length === 1 &&
        scValToNative(call.args[0]) === owner
      );
    },
  ],
  [
    "buildPolicyFreezeCall rejects invalid owner address",
    () =>
      throws(() =>
        buildPolicyFreezeCall(
          "INVALID",
          "GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6",
        ),
      ),
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  let ok = false;
  try {
    ok = fn();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`policy-contract: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
