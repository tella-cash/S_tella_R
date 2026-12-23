/**
 * Policy contract helper and Stellar RPC configuration tests.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import {
  Account,
  Keypair,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Operation,
  type Transaction,
} from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import {
  buildPolicyFreezeCall,
  buildPolicyUnfreezeCall,
  getPolicyContractId,
  invokePolicyAddBeneficiary,
  invokePolicyRemoveBeneficiary,
  invokePolicySetStrictAllowlist,
  isHoldNotActive,
  parseSendOrHoldOutcome,
  readOnChainIsBeneficiary,
  PolicyContractRejectedError,
  submitPolicyContractCall,
  usdcToStroops,
  type PolicyRpc,
} from "./policy-contract";
import { encryptSecretKey } from "./secret-envelope";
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

/** How submitPolicyContractCall ends for a given fake RPC behaviour. */
async function submitWith(
  behaviour: Partial<Record<keyof PolicyRpc, () => unknown>>,
): Promise<"ok" | "rejected" | "unknown"> {
  const keypair = Keypair.random();
  const server = {
    getAccount: async () => new Account(keypair.publicKey(), "1"),
    prepareTransaction: async (tx: unknown) => tx,
    sendTransaction: async () => ({ status: "PENDING", hash: "abc" }),
    pollTransaction: async () => ({ status: rpc.Api.GetTransactionStatus.SUCCESS }),
  } as Record<string, (arg?: unknown) => Promise<unknown>>;
  for (const [name, fn] of Object.entries(behaviour)) {
    server[name] = async () => fn!();
  }

  try {
    await submitPolicyContractCall({
      signerAddress: keypair.publicKey(),
      secretCiphertext: encryptSecretKey(keypair.secret()),
      method: "send_or_hold",
      args: [],
      server: server as unknown as PolicyRpc,
    });
    return "ok";
  } catch (err) {
    return err instanceof PolicyContractRejectedError ? "rejected" : "unknown";
  }
}

const fail = () => {
  throw new Error("boom");
};

const SUBMIT_CASES: Array<[string, Parameters<typeof submitWith>[0], string]> = [
  ["a successful call resolves", {}, "ok"],
  ["a failed simulation is definite", { prepareTransaction: fail }, "rejected"],
  ["an unreachable RPC before submission is definite", { getAccount: fail }, "rejected"],
  ["sendTransaction ERROR is definite", { sendTransaction: () => ({ status: "ERROR", hash: "abc" }) }, "rejected"],
  ["an on-chain FAILED is definite", { pollTransaction: () => ({ status: rpc.Api.GetTransactionStatus.FAILED }) }, "rejected"],
  ["a lost send response is ambiguous", { sendTransaction: fail }, "unknown"],
  ["a lost poll response is ambiguous", { pollTransaction: fail }, "unknown"],
  ["NOT_FOUND after polling is ambiguous", { pollTransaction: () => ({ status: rpc.Api.GetTransactionStatus.NOT_FOUND }) }, "unknown"],
];

type Invocation = { method: string; args: unknown[] };

/** The contract function and decoded arguments of a built transaction. */
function invocationOf(tx: unknown): Invocation {
  const op = (tx as Transaction).operations[0] as Operation.InvokeHostFunction;
  if (op.func.type !== "hostFunctionTypeInvokeContract") {
    throw new Error(`Not a contract invocation: ${op.func.type}`);
  }
  const call = op.func.invokeContract;
  return {
    method: String(call.functionName),
    args: call.args.map((arg) => scValToNative(arg)),
  };
}

/** Run each beneficiary helper against a fake RPC and compare what it sent. */
async function beneficiaryCases(): Promise<Array<[string, boolean]>> {
  const owner = Keypair.random();
  const beneficiary = Keypair.random().publicKey();
  const secretCiphertext = encryptSecretKey(owner.secret());
  const ownerAddress = owner.publicKey();
  let sent: Invocation | null = null;
  const server = {
    getAccount: async () => new Account(ownerAddress, "1"),
    prepareTransaction: async (tx: unknown) => {
      sent = invocationOf(tx);
      return tx;
    },
    sendTransaction: async () => ({ status: "PENDING", hash: "abc" }),
    pollTransaction: async () => ({ status: rpc.Api.GetTransactionStatus.SUCCESS }),
    simulateTransaction: async (tx: unknown) => {
      sent = invocationOf(tx);
      return { transactionData: {}, result: { retval: nativeToScVal(true) } };
    },
  } as unknown as PolicyRpc & Pick<rpc.Server, "simulateTransaction">;

  const matches = (method: string, args: unknown[]) =>
    JSON.stringify(sent) === JSON.stringify({ method, args });
  const common = { ownerAddress, secretCiphertext, server };

  await invokePolicyAddBeneficiary({ ...common, beneficiaryAddress: beneficiary });
  const added = matches("add_beneficiary", [ownerAddress, beneficiary]);
  await invokePolicyRemoveBeneficiary({ ...common, beneficiaryAddress: beneficiary });
  const removed = matches("remove_beneficiary", [ownerAddress, beneficiary]);
  await invokePolicySetStrictAllowlist({ ...common, enabled: true });
  const strict = matches("set_strict_allowlist", [ownerAddress, true]);
  const read = await readOnChainIsBeneficiary(ownerAddress, beneficiary, server);
  const queried = matches("is_beneficiary", [ownerAddress, beneficiary]);

  return [
    ["add_beneficiary passes owner and beneficiary", added],
    ["remove_beneficiary passes owner and beneficiary", removed],
    ["set_strict_allowlist passes owner and a bool", strict],
    ["is_beneficiary is simulated and decoded", queried && read === true],
  ];
}

/** The ScVal shape a Soroban tuple enum variant is returned as. */
function enumVal(tag: string, ...values: xdr.ScVal[]): unknown {
  return scValToNative(xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(tag), ...values]));
}

CHECKS.push(
  [
    "decodes SendResult::Executed",
    () => parseSendOrHoldOutcome(enumVal("Executed")).kind === "executed",
  ],
  [
    "decodes SendResult::Held(id)",
    () => {
      const result = parseSendOrHoldOutcome(
        enumVal("Held", nativeToScVal(BigInt(42), { type: "u64" })),
      );
      return result.kind === "held" && result.holdId === BigInt(42);
    },
  ],
  ["refuses an unknown result shape", () => throws(() => parseSendOrHoldOutcome("Executed"))],
  [
    "recognises an already settled hold",
    () =>
      isHoldNotActive(new PolicyContractRejectedError("HostError: Error(Contract, #9)")) &&
      !isHoldNotActive(new PolicyContractRejectedError("HostError: Error(Contract, #10)")) &&
      !isHoldNotActive(new Error("Error(Contract, #9)")),
  ],
);

async function main() {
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

  process.env.STELLAR_NETWORK = "TESTNET";
  delete process.env.STELLAR_POLICY_CONTRACT_ID;
  process.env.STELLAR_WALLET_MASTER_KEY_V1 = randomBytes(32).toString("base64");
  for (const [name, behaviour, expected] of SUBMIT_CASES) {
    const actual = await submitWith(behaviour);
    if (actual === expected) passed++;
    else failures.push(`  ✗ ${name}: got ${actual}, expected ${expected}`);
  }

  for (const [name, ok] of await beneficiaryCases()) {
    if (ok) passed++;
    else failures.push(`  ✗ ${name}`);
  }

  const total = passed + failures.length;
  console.log(`policy-contract: ${passed}/${total} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
