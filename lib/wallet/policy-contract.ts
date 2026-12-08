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

export type PolicySendOutcome =
  | { kind: "executed" }
  | { kind: "held"; holdId: string };

/**
 * Thrown when Stellar RPC returns a definite contract rejection (as opposed
 * to a timeout, 5xx, or dropped connection whose on-chain fate is unknown).
 */
export class PolicyContractRejectedError extends Error {
  readonly txHash?: string;
  constructor(message: string, txHash?: string) {
    super(message);
    this.name = "PolicyContractRejectedError";
    this.txHash = txHash;
  }
}

/**
 * Decodes `TellaPolicyContract::send_or_hold`'s `SendResult` (`Executed` or
 * `Held(u64)`) from `scValToNative` output into a typed outcome.
 */
export function parsePolicySendOutcome(outcome: unknown): PolicySendOutcome {
  if (Array.isArray(outcome) && outcome[0] === "Held" && outcome[1] !== undefined) {
    return { kind: "held", holdId: String(outcome[1]) };
  }
  if (outcome && typeof outcome === "object") {
    const rec = outcome as Record<string, unknown>;
    if (rec.tag === "Held" && Array.isArray(rec.values) && rec.values[0] !== undefined) {
      return { kind: "held", holdId: String(rec.values[0]) };
    }
    if (rec.Held !== undefined) {
      return { kind: "held", holdId: String(rec.Held) };
    }
    if (rec.hold_id !== undefined) {
      return { kind: "held", holdId: String(rec.hold_id) };
    }
  }
  return { kind: "executed" };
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

/** Converts a decimal USDC amount string (up to 7 decimals) into i128 stroops. */
export function usdcToStroops(amount: string): bigint {
  const trimmed = amount.trim();
  if (!/^\d+(?:\.\d{1,7})?$/.test(trimmed)) {
    throw new Error(`Invalid USDC amount for Stellar 7-decimal stroops: "${amount}"`);
  }
  const [whole, frac = ""] = trimmed.split(".");
  const padded = frac.padEnd(7, "0");
  return BigInt(whole) * BigInt(10_000_000) + BigInt(padded);
}

async function submitPolicyContractCall({
  signerAddress,
  secretCiphertext,
  method,
  args,
}: {
  signerAddress: string;
  secretCiphertext: string;
  method: string;
  args: xdr.ScVal[];
}): Promise<{ txHash: string; outcome: unknown }> {
  const contractId = getPolicyContractId();
  if (!contractId) {
    throw new Error(
      `No TellaPolicyContract deployed for ${stellarNetwork()} — deploy contracts/tella-policy first`,
    );
  }

  const server = getStellarRpc();
  const account = await server.getAccount(signerAddress);
  const contract = new Contract(contractId);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: networkPassphrase(),
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(tx);
  const secret = decryptSecretKey(secretCiphertext);
  prepared.sign(Keypair.fromSecret(secret));

  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new PolicyContractRejectedError(
      `Policy contract ${method} sendTransaction failed: ${sent.hash}`,
      sent.hash,
    );
  }

  const final = await server.pollTransaction(sent.hash);
  if (final.status === rpc.Api.GetTransactionStatus.FAILED) {
    throw new PolicyContractRejectedError(
      `Policy contract ${method} failed on-chain: ${sent.hash}`,
      sent.hash,
    );
  }
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(
      `Policy contract ${method} did not succeed (${final.status}): ${sent.hash}`,
    );
  }

  const outcome = final.returnValue ? scValToNative(final.returnValue) : null;
  return { txHash: sent.hash, outcome };
}

/**
 * Simulates a read-only `is_frozen(owner)` call against `TellaPolicyContract`.
 * Returns `null` if no contract is deployed on the active network.
 */
export async function readOnChainFrozen(ownerAddress: string): Promise<boolean | null> {
  const contractId = getPolicyContractId();
  if (!contractId) return null;

  const server = getStellarRpc();
  const sourceAccount = await server.getAccount(ownerAddress);
  const contract = new Contract(contractId);

  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: networkPassphrase(),
  })
    .addOperation(
      contract.call("is_frozen", new Address(ownerAddress).toScVal()),
    )
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error(
      `Policy contract simulation failed: ${"error" in sim ? sim.error : "no result"}`,
    );
  }

  return Boolean(scValToNative(sim.result.retval));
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
}): Promise<{
  txHash: string;
  outcome: unknown;
  parsedOutcome: PolicySendOutcome;
  holdId: string | null;
}> {
  const stroops = usdcToStroops(amountUsdc);
  const res = await submitPolicyContractCall({
    signerAddress: ownerAddress,
    secretCiphertext,
    method: "send_or_hold",
    args: [
      new Address(ownerAddress).toScVal(),
      new Address(toAddress).toScVal(),
      nativeToScVal(stroops, { type: "i128" }),
    ],
  });
  const parsedOutcome = parsePolicySendOutcome(res.outcome);
  return {
    ...res,
    parsedOutcome,
    holdId: parsedOutcome.kind === "held" ? parsedOutcome.holdId : null,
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
  return submitPolicyContractCall({
    signerAddress: callerAddress,
    secretCiphertext: callerSecretCiphertext,
    method: "freeze",
    args: [
      new Address(ownerAddress).toScVal(),
      new Address(callerAddress).toScVal(),
    ],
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
  return submitPolicyContractCall({
    signerAddress: ownerAddress,
    secretCiphertext,
    method: "unfreeze",
    args: [new Address(ownerAddress).toScVal()],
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
