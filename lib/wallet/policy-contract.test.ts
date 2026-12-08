/**
 * Policy contract helper and Stellar RPC configuration tests.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import { scValToNative } from "@stellar/stellar-sdk";
import {
  buildPolicyFreezeCallSpec,
  buildPolicyUnfreezeCallSpec,
  getPolicyContractId,
  usdcToStroops,
} from "./policy-contract";
import { stellarRpcUrl, usdcSacAddress } from "./network";

const SAMPLE_CONTRACT =
  "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const SAMPLE_OWNER =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const SAMPLE_GUARDIAN =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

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
    "buildPolicyFreezeCallSpec builds freeze(owner, caller) ScVal arguments",
    () => {
      const spec = buildPolicyFreezeCallSpec({
        ownerAddress: SAMPLE_OWNER,
        callerAddress: SAMPLE_OWNER,
      });
      return (
        spec.method === "freeze" &&
        spec.signerAddress === SAMPLE_OWNER &&
        spec.args.length === 2 &&
        scValToNative(spec.args[0]) === SAMPLE_OWNER &&
        scValToNative(spec.args[1]) === SAMPLE_OWNER
      );
    },
  ],
  [
    "buildPolicyFreezeCallSpec supports guardian caller distinct from owner",
    () => {
      const spec = buildPolicyFreezeCallSpec({
        ownerAddress: SAMPLE_OWNER,
        callerAddress: SAMPLE_GUARDIAN,
      });
      return (
        spec.method === "freeze" &&
        spec.signerAddress === SAMPLE_GUARDIAN &&
        spec.args.length === 2 &&
        scValToNative(spec.args[0]) === SAMPLE_OWNER &&
        scValToNative(spec.args[1]) === SAMPLE_GUARDIAN
      );
    },
  ],
  [
    "buildPolicyFreezeCallSpec rejects invalid owner or caller address",
    () =>
      throws(() =>
        buildPolicyFreezeCallSpec({
          ownerAddress: "not-a-stellar-key",
          callerAddress: SAMPLE_OWNER,
        }),
      ) &&
      throws(() =>
        buildPolicyFreezeCallSpec({
          ownerAddress: SAMPLE_OWNER,
          callerAddress: "bad-caller",
        }),
      ),
  ],
  [
    "buildPolicyUnfreezeCallSpec builds unfreeze(owner) ScVal argument",
    () => {
      const spec = buildPolicyUnfreezeCallSpec({ ownerAddress: SAMPLE_OWNER });
      return (
        spec.method === "unfreeze" &&
        spec.signerAddress === SAMPLE_OWNER &&
        spec.args.length === 1 &&
        scValToNative(spec.args[0]) === SAMPLE_OWNER
      );
    },
  ],
  [
    "buildPolicyUnfreezeCallSpec rejects invalid owner address",
    () =>
      throws(() =>
        buildPolicyUnfreezeCallSpec({ ownerAddress: "invalid-address" }),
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
