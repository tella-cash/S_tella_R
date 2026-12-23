import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  type xdr,
} from "@stellar/stellar-sdk";
import {
  isMainnet,
  networkPassphrase,
  stellarNetwork,
} from "@/lib/wallet/network";
import { getStellarRpc } from "@/lib/wallet/rpc";
import { decryptSecretKey } from "@/lib/wallet/secret-envelope";
import { usdcToStroops } from "@/lib/wallet/delegate-policy";
import testnetManifest from "@/.deployments/testnet.json";
import mainnetManifest from "@/.deployments/mainnet.json";

/**
 * Typed Stellar RPC wrapper for `contracts/tella-policy` (`TellaPolicyContract`).
 *
 * Resolution order for the active contract ID:
 *   1. `STELLAR_POLICY_CONTRACT_ID` env override (must be a valid `C...` StrKey)
 *   2. Committed manifest `.deployments/mainnet.json` or `.deployments/testnet.json`
 *
 * Returns `null` when no contract has been deployed for the active network yet
 * so callers can degrade gracefully to off-chain checks without ever faking an
 * on-chain invocation.
 */

export {
  buildDelegatePreview,
  usdcToStroops,
  MAX_ALLOWED_RECIPIENTS,
} from "@/lib/wallet/delegate-policy";

export interface DeploymentManifest {
  network: "TESTNET" | "PUBLIC";
  protocol: number;
  contractName: string;
  contractId: string;
  usdcSacId: string;
  wasmHash?: string | null;
  admin?: string | null;
  status: "pending_deploy" | "deployed";
  deployedAt: string | null;
  deployTxHash: string | null;
  smokeTxHash?: string | null;
}

export interface OnChainPolicy {
  max_single: bigint;
  daily_limit: bigint;
  hold_threshold: bigint;
  hold_duration_secs: bigint;
  guardian: string | null;
}

export function getDeploymentManifest(): DeploymentManifest {
  return (isMainnet() ? mainnetManifest : testnetManifest) as DeploymentManifest;
}

export function getPolicyContractId(): string | null {
  const override = process.env.STELLAR_POLICY_CONTRACT_ID?.trim();
  if (override) {
    if (!StrKey.isValidContract(override)) {
      throw new Error(
        `STELLAR_POLICY_CONTRACT_ID is not a valid Stellar contract address ("C...")`,
      );
    }
    return override;
  }

  const fromManifest = getDeploymentManifest().contractId.trim();
  if (!fromManifest) return null;
  if (!StrKey.isValidContract(fromManifest)) {
    throw new Error(
      `Invalid contractId in .deployments/${stellarNetwork().toLowerCase()}.json`,
    );
  }
  return fromManifest;
}

export function isPolicyContractExecutionEnabled(): boolean {
  return (
    process.env.STELLAR_USE_POLICY_CONTRACT === "true" &&
    getPolicyContractId() !== null
  );
}

/**
 * A policy-contract call that definitely did not take effect: it was never
 * submitted, or the network refused it, or it was applied and failed.
 *
 * The send path reads this as a definite rejection (see isAmbiguousFailure),
 * so it must only be thrown when nothing can have moved. A lost response after
 * submission is NOT this error.
 */
export class PolicyContractRejectedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PolicyContractRejectedError";
  }
}

/**
 * The contract refused because the hold is already released or cancelled
 * (`Error::HoldNotActive`). Retrying cannot succeed; a person has to check
 * which of the two happened.
 */
export function isHoldNotActive(err: unknown): boolean {
  return (
    err instanceof PolicyContractRejectedError &&
    /Error\(Contract, #9\)/.test(err.message)
  );
}

/** The RPC calls a policy invocation needs, so tests can substitute them. */
export type PolicyRpc = Pick<
  rpc.Server,
  "getAccount" | "prepareTransaction" | "sendTransaction" | "pollTransaction"
>;

/** A ledger closes about every 5s; the SDK default of 5 polls is too tight. */
const POLL_ATTEMPTS = 20;

export async function submitPolicyContractCall({
  signerAddress,
  secretCiphertext,
  method,
  args,
  server,
}: {
  signerAddress: string;
  secretCiphertext: string;
  method: string;
  args: xdr.ScVal[];
  server?: PolicyRpc;
}): Promise<{ txHash: string; outcome: unknown }> {
  // Everything up to sendTransaction happens locally or is read-only, so any
  // failure in here (including a simulation that trips a spend limit) is
  // definite: no transaction exists on the network.
  let client: PolicyRpc;
  let prepared: Awaited<ReturnType<PolicyRpc["prepareTransaction"]>>;
  try {
    const contractId = getPolicyContractId();
    if (!contractId) {
      throw new Error(
        `No TellaPolicyContract deployed for ${stellarNetwork()} — deploy contracts/tella-policy first`,
      );
    }

    client = server ?? getStellarRpc();
    const account = await client.getAccount(signerAddress);
    const contract = new Contract(contractId);

    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: networkPassphrase(),
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(60)
      .build();

    prepared = await client.prepareTransaction(tx);
    const secret = decryptSecretKey(secretCiphertext);
    prepared.sign(Keypair.fromSecret(secret));
  } catch (err) {
    throw new PolicyContractRejectedError(
      `Policy contract ${method} was not submitted: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }

  // From here a thrown error means "no verdict" and stays a plain error.
  const sent = await client.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new PolicyContractRejectedError(
      `Policy contract ${method} sendTransaction was refused: ${sent.hash}`,
    );
  }

  const final = await client.pollTransaction(sent.hash, {
    attempts: POLL_ATTEMPTS,
  });
  if (final.status === rpc.Api.GetTransactionStatus.FAILED) {
    throw new PolicyContractRejectedError(
      `Policy contract ${method} failed on-chain: ${sent.hash}`,
    );
  }
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(
      `Policy contract ${method} outcome unknown (${final.status}): ${sent.hash}`,
    );
  }

  const outcome = final.returnValue ? scValToNative(final.returnValue) : null;
  return { txHash: sent.hash, outcome };
}

/** The contract's `SendResult` enum, as decoded by `scValToNative`. */
export type SendOrHoldResult =
  | { kind: "executed" }
  | { kind: "held"; holdId: bigint };

/**
 * Decode what `send_or_hold` returned. A tagged Soroban enum arrives as
 * `["Executed"]` or `["Held", id]`.
 *
 * Throws a plain (ambiguous) error on anything else: the transaction did
 * succeed, so we must not claim nothing moved, and must not guess "sent".
 */
export function parseSendOrHoldOutcome(outcome: unknown): SendOrHoldResult {
  if (Array.isArray(outcome)) {
    if (outcome[0] === "Executed") return { kind: "executed" };
    if (outcome[0] === "Held" && typeof outcome[1] === "bigint") {
      return { kind: "held", holdId: outcome[1] };
    }
  }
  throw new Error("Unrecognized send_or_hold result from TellaPolicyContract");
}

/** Simulates a read-only contract call and returns its decoded value. */
async function simulatePolicyRead(
  sourceAddress: string,
  method: string,
  args: xdr.ScVal[],
  server: Pick<rpc.Server, "getAccount" | "simulateTransaction"> = getStellarRpc(),
): Promise<unknown> {
  const contractId = getPolicyContractId();
  if (!contractId) return null;

  const sourceAccount = await server.getAccount(sourceAddress);
  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: networkPassphrase(),
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error(
      `Policy contract simulation failed: ${"error" in sim ? sim.error : "no result"}`,
    );
  }
  return scValToNative(sim.result.retval);
}

/** When an on-chain hold unlocks, as an ISO timestamp. */
export async function readOnChainHoldReleaseAt(
  sourceAddress: string,
  holdId: bigint,
): Promise<string | null> {
  const hold = (await simulatePolicyRead(sourceAddress, "get_hold", [
    nativeToScVal(holdId, { type: "u64" }),
  ])) as { release_at?: bigint } | null;
  return hold?.release_at
    ? new Date(Number(hold.release_at) * 1000).toISOString()
    : null;
}

/**
 * Simulates a read-only `is_frozen(owner)` call against `TellaPolicyContract`.
 * Returns `null` if no contract is deployed on the active network.
 */
export async function readOnChainFrozen(ownerAddress: string): Promise<boolean | null> {
  if (!getPolicyContractId()) return null;
  return Boolean(
    await simulatePolicyRead(ownerAddress, "is_frozen", [
      new Address(ownerAddress).toScVal(),
    ]),
  );
}

/** Invokes `send_or_hold(owner, to, amount)` on `TellaPolicyContract` via Stellar RPC. */
export async function invokePolicySendOrHold({
  ownerAddress,
  secretCiphertext,
  toAddress,
  amountUsdc,
}: {
  ownerAddress: string;
  secretCiphertext: string;
  toAddress: string;
  amountUsdc: string;
}): Promise<{ txHash: string; outcome: unknown }> {
  const stroops = usdcToStroops(amountUsdc);
  return submitPolicyContractCall({
    signerAddress: ownerAddress,
    secretCiphertext,
    method: "send_or_hold",
    args: [
      new Address(ownerAddress).toScVal(),
      new Address(toAddress).toScVal(),
      nativeToScVal(stroops, { type: "i128" }),
    ],
  });
}

/**
 * Builds the `TellaPolicyContract.freeze(owner, caller)` method name & ScVal arguments.
 * Exported separately so unit tests can assert exact call arguments without RPC I/O.
 */
export function buildPolicyFreezeCall(
  ownerAddress: string,
  callerAddress: string,
): { method: "freeze"; args: xdr.ScVal[] } {
  return {
    method: "freeze",
    args: [
      new Address(ownerAddress).toScVal(),
      new Address(callerAddress).toScVal(),
    ],
  };
}

/**
 * Builds the `TellaPolicyContract.unfreeze(owner)` method name & ScVal arguments.
 * Exported separately so unit tests can assert exact call arguments without RPC I/O.
 */
export function buildPolicyUnfreezeCall(
  ownerAddress: string,
): { method: "unfreeze"; args: xdr.ScVal[] } {
  return {
    method: "unfreeze",
    args: [new Address(ownerAddress).toScVal()],
  };
}

/** Mirrors an account freeze to `TellaPolicyContract.freeze(owner, caller)`. */
export async function invokePolicyFreeze({
  ownerAddress,
  callerAddress,
  callerSecretCiphertext,
}: {
  ownerAddress: string;
  callerAddress: string;
  callerSecretCiphertext: string;
}): Promise<{ txHash: string; outcome: unknown }> {
  const call = buildPolicyFreezeCall(ownerAddress, callerAddress);
  return submitPolicyContractCall({
    signerAddress: callerAddress,
    secretCiphertext: callerSecretCiphertext,
    method: call.method,
    args: call.args,
  });
}

/** Mirrors an owner unfreeze to `TellaPolicyContract.unfreeze(owner)`. */
export async function invokePolicyUnfreeze({
  ownerAddress,
  secretCiphertext,
}: {
  ownerAddress: string;
  secretCiphertext: string;
}): Promise<{ txHash: string; outcome: unknown }> {
  const call = buildPolicyUnfreezeCall(ownerAddress);
  return submitPolicyContractCall({
    signerAddress: ownerAddress,
    secretCiphertext,
    method: call.method,
    args: call.args,
  });
}

/** Releases a matured on-chain hold via `TellaPolicyContract.release_hold(hold_id)`. */
export async function invokePolicyReleaseHold({
  callerAddress,
  callerSecretCiphertext,
  holdId,
}: {
  callerAddress: string;
  callerSecretCiphertext: string;
  holdId: bigint;
}): Promise<{ txHash: string; outcome: unknown }> {
  return submitPolicyContractCall({
    signerAddress: callerAddress,
    secretCiphertext: callerSecretCiphertext,
    method: "release_hold",
    args: [nativeToScVal(holdId, { type: "u64" })],
  });
}

/** Cancels an active on-chain hold via `TellaPolicyContract.cancel_hold(owner, hold_id)`. */
export async function invokePolicyCancelHold({
  ownerAddress,
  secretCiphertext,
  holdId,
}: {
  ownerAddress: string;
  secretCiphertext: string;
  holdId: bigint;
}): Promise<{ txHash: string; outcome: unknown }> {
  return submitPolicyContractCall({
    signerAddress: ownerAddress,
    secretCiphertext,
    method: "cancel_hold",
    args: [
      new Address(ownerAddress).toScVal(),
      nativeToScVal(holdId, { type: "u64" }),
    ],
  });
}

/** Configures on-chain spend caps and timelock thresholds via `set_policy`. */
export async function invokePolicySetPolicy({
  ownerAddress,
  secretCiphertext,
  maxSingleUsdc,
  dailyLimitUsdc,
  holdThresholdUsdc,
  holdDurationSecs,
  guardianAddress,
}: {
  ownerAddress: string;
  secretCiphertext: string;
  maxSingleUsdc: string;
  dailyLimitUsdc: string;
  holdThresholdUsdc: string;
  holdDurationSecs: number;
  guardianAddress?: string | null;
}): Promise<{ txHash: string; outcome: unknown }> {
  const guardianVal = guardianAddress
    ? new Address(guardianAddress).toScVal()
    : nativeToScVal(null);
  return submitPolicyContractCall({
    signerAddress: ownerAddress,
    secretCiphertext,
    method: "set_policy",
    args: [
      new Address(ownerAddress).toScVal(),
      nativeToScVal(usdcToStroops(maxSingleUsdc), { type: "i128" }),
      nativeToScVal(usdcToStroops(dailyLimitUsdc), { type: "i128" }),
      nativeToScVal(usdcToStroops(holdThresholdUsdc), { type: "i128" }),
      nativeToScVal(BigInt(holdDurationSecs), { type: "u64" }),
      guardianVal,
    ],
  });
}

/**
 * Adds a trusted beneficiary via `add_beneficiary(owner, beneficiary)`. While
 * strict mode is on, the entry only takes effect after the contract timelock.
 */
export async function invokePolicyAddBeneficiary({
  ownerAddress,
  secretCiphertext,
  beneficiaryAddress,
  server,
}: {
  ownerAddress: string;
  secretCiphertext: string;
  beneficiaryAddress: string;
  server?: PolicyRpc;
}): Promise<{ txHash: string; outcome: unknown }> {
  return submitPolicyContractCall({
    signerAddress: ownerAddress,
    secretCiphertext,
    method: "add_beneficiary",
    args: [
      new Address(ownerAddress).toScVal(),
      new Address(beneficiaryAddress).toScVal(),
    ],
    server,
  });
}

/** Removes a trusted beneficiary immediately via `remove_beneficiary`. */
export async function invokePolicyRemoveBeneficiary({
  ownerAddress,
  secretCiphertext,
  beneficiaryAddress,
  server,
}: {
  ownerAddress: string;
  secretCiphertext: string;
  beneficiaryAddress: string;
  server?: PolicyRpc;
}): Promise<{ txHash: string; outcome: unknown }> {
  return submitPolicyContractCall({
    signerAddress: ownerAddress,
    secretCiphertext,
    method: "remove_beneficiary",
    args: [
      new Address(ownerAddress).toScVal(),
      new Address(beneficiaryAddress).toScVal(),
    ],
    server,
  });
}

/**
 * Turns strict allowlist mode on (at once) or off (after the contract
 * timelock) via `set_strict_allowlist(owner, enabled)`.
 */
export async function invokePolicySetStrictAllowlist({
  ownerAddress,
  secretCiphertext,
  enabled,
  server,
}: {
  ownerAddress: string;
  secretCiphertext: string;
  enabled: boolean;
  server?: PolicyRpc;
}): Promise<{ txHash: string; outcome: unknown }> {
  return submitPolicyContractCall({
    signerAddress: ownerAddress,
    secretCiphertext,
    method: "set_strict_allowlist",
    args: [new Address(ownerAddress).toScVal(), nativeToScVal(enabled)],
    server,
  });
}

/**
 * Simulates `is_beneficiary(owner, beneficiary)`. Returns `null` if no
 * contract is deployed on the active network.
 */
export async function readOnChainIsBeneficiary(
  ownerAddress: string,
  beneficiaryAddress: string,
  server?: Pick<rpc.Server, "getAccount" | "simulateTransaction">,
): Promise<boolean | null> {
  if (!getPolicyContractId()) return null;
  return Boolean(
    await simulatePolicyRead(
      ownerAddress,
      "is_beneficiary",
      [
        new Address(ownerAddress).toScVal(),
        new Address(beneficiaryAddress).toScVal(),
      ],
      server,
    ),
  );
}
