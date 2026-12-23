import {
  Account,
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
import { getDepositRouterContractId } from "@/lib/wallet/muxed-deposit";
import { networkPassphrase, stellarNetwork } from "@/lib/wallet/network";
import { getStellarRpc } from "@/lib/wallet/rpc";
import { decryptSecretKey } from "@/lib/wallet/secret-envelope";

/**
 * Typed Stellar RPC wrapper for `contracts/tella-deposit-router`
 * (`TellaDepositRouter`), mirroring `lib/wallet/policy-contract.ts`.
 *
 * The contract ID resolves through `getDepositRouterContractId()`:
 *   1. `STELLAR_DEPOSIT_ROUTER_CONTRACT_ID` env override (a valid `C...` StrKey)
 *   2. `depositRouterContractId` in `.deployments/<network>.json`
 *
 * Read helpers return `null` when no router is deployed on the active network,
 * so callers can degrade gracefully without faking an on-chain read.
 */

export { getDepositRouterContractId };

const U64_MAX = (BigInt(1) << BigInt(64)) - BigInt(1);

/**
 * Validates a CAP-0084 `muxed_id` and returns it as a `bigint` in the `u64`
 * range. Accepts a `bigint`, a safe non-negative integer `number`, or a
 * decimal digit string (as `buildUserMuxedDeposit()` returns it).
 */
export function parseMuxedId(value: bigint | number | string): bigint {
  let id: bigint;
  if (typeof value === "bigint") {
    id = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`muxed_id must be a safe integer, got ${value}`);
    }
    id = BigInt(value);
  } else if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    id = BigInt(value.trim());
  } else {
    throw new Error(`muxed_id must be a non-negative integer, got "${String(value)}"`);
  }
  if (id < BigInt(0) || id > U64_MAX) {
    throw new Error(`muxed_id ${id} is outside the u64 range`);
  }
  return id;
}

/** Encodes a validated `muxed_id` as the contract's `u64` argument. */
export function muxedIdScVal(value: bigint | number | string): xdr.ScVal {
  return nativeToScVal(parseMuxedId(value), { type: "u64" });
}

/** Requires a `G...` account or `C...` contract address, as `Address` accepts. */
export function assertRouterAddress(value: string, field: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!StrKey.isValidEd25519PublicKey(trimmed) && !StrKey.isValidContract(trimmed)) {
    throw new Error(`${field} must be a Stellar account ("G...") or contract ("C...") address`);
  }
  return trimmed;
}

/** Requires a `G...` account address: only an account can sign the transaction. */
export function assertSignerAddress(value: string, field: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!StrKey.isValidEd25519PublicKey(trimmed)) {
    throw new Error(`${field} must be a Stellar account address ("G...") that can sign`);
  }
  return trimmed;
}

function requireRouterContractId(): string {
  const contractId = getDepositRouterContractId();
  if (!contractId) {
    throw new Error(
      `No TellaDepositRouter deployed for ${stellarNetwork()} — deploy contracts/tella-deposit-router first`,
    );
  }
  return contractId;
}

/**
 * Simulates a read-only router call. Simulation does not consume a sequence
 * number, so any valid account works as the source; the caller's own address
 * is used when given, otherwise a throwaway key.
 */
async function simulateRouterRead(
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  sourceAddress?: string,
): Promise<unknown> {
  const source = sourceAddress
    ? assertSignerAddress(sourceAddress, "sourceAddress")
    : Keypair.random().publicKey();
  const tx = new TransactionBuilder(new Account(source, "0"), {
    fee: BASE_FEE,
    networkPassphrase: networkPassphrase(),
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await getStellarRpc().simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error(
      `Deposit router ${method} simulation failed: ${"error" in sim ? sim.error : "no result"}`,
    );
  }
  return scValToNative(sim.result.retval);
}

async function submitRouterCall({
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
  const contractId = requireRouterContractId();
  const server = getStellarRpc();
  const account = await server.getAccount(signerAddress);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: networkPassphrase(),
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();

  const prepared = await server.prepareTransaction(tx);
  prepared.sign(Keypair.fromSecret(decryptSecretKey(secretCiphertext)));

  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`Deposit router ${method} sendTransaction failed: ${sent.hash}`);
  }

  const final = await server.pollTransaction(sent.hash);
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Deposit router ${method} did not succeed (${final.status}): ${sent.hash}`);
  }

  const outcome = final.returnValue ? scValToNative(final.returnValue) : null;
  return { txHash: sent.hash, outcome };
}

export interface MuxedRoute {
  contractId: string;
  muxedId: bigint;
  /** Registered recipient wallet, or `null` when the `muxed_id` has no route yet. */
  recipient: string | null;
}

/**
 * Simulates `get_route(muxed_id)`. Returns `null` when no router is deployed
 * on the active network.
 */
export async function readMuxedRoute(
  muxedId: bigint | number | string,
  options: { sourceAddress?: string } = {},
): Promise<MuxedRoute | null> {
  const id = parseMuxedId(muxedId);
  const contractId = getDepositRouterContractId();
  if (!contractId) return null;

  const route = await simulateRouterRead(
    contractId,
    "get_route",
    [muxedIdScVal(id)],
    options.sourceAddress,
  );
  return {
    contractId,
    muxedId: id,
    recipient: typeof route === "string" ? route : null,
  };
}

/**
 * Simulates `get_virtual_balance(muxed_id)`: USDC stroops credited to a
 * `muxed_id` that has no route yet. Returns `null` when no router is deployed.
 */
export async function readVirtualBalance(
  muxedId: bigint | number | string,
  options: { sourceAddress?: string } = {},
): Promise<bigint | null> {
  const id = parseMuxedId(muxedId);
  const contractId = getDepositRouterContractId();
  if (!contractId) return null;

  const balance = await simulateRouterRead(
    contractId,
    "get_virtual_balance",
    [muxedIdScVal(id)],
    options.sourceAddress,
  );
  return BigInt(balance as bigint | number);
}

/**
 * Simulates `get_total_volume()`: lifetime USDC stroops routed through the
 * router. Returns `null` when no router is deployed.
 */
export async function readTotalVolume(
  options: { sourceAddress?: string } = {},
): Promise<bigint | null> {
  const contractId = getDepositRouterContractId();
  if (!contractId) return null;

  const volume = await simulateRouterRead(
    contractId,
    "get_total_volume",
    [],
    options.sourceAddress,
  );
  return BigInt(volume as bigint | number);
}

/**
 * Registers `muxed_id -> recipient` via `register_route`. The contract
 * requires the router admin's authorization, so the admin signs.
 */
export async function invokeRegisterRoute({
  adminAddress,
  adminSecretCiphertext,
  muxedId,
  recipientAddress,
}: {
  adminAddress: string;
  adminSecretCiphertext: string;
  muxedId: bigint | number | string;
  recipientAddress: string;
}): Promise<{ txHash: string; outcome: unknown }> {
  const admin = assertSignerAddress(adminAddress, "adminAddress");
  const recipient = assertRouterAddress(recipientAddress, "recipientAddress");
  return submitRouterCall({
    signerAddress: admin,
    secretCiphertext: adminSecretCiphertext,
    method: "register_route",
    args: [muxedIdScVal(muxedId), new Address(recipient).toScVal()],
  });
}

/**
 * Claims a `muxed_id`'s virtual balance via `claim(caller, muxed_id,
 * recipient)`. The contract accepts the router admin, or the registered route
 * owner claiming to itself. `outcome` is the claimed amount in stroops.
 */
export async function invokeClaimVirtualBalance({
  callerAddress,
  callerSecretCiphertext,
  muxedId,
  recipientAddress,
}: {
  callerAddress: string;
  callerSecretCiphertext: string;
  muxedId: bigint | number | string;
  recipientAddress: string;
}): Promise<{ txHash: string; outcome: unknown }> {
  const caller = assertSignerAddress(callerAddress, "callerAddress");
  const recipient = assertRouterAddress(recipientAddress, "recipientAddress");
  return submitRouterCall({
    signerAddress: caller,
    secretCiphertext: callerSecretCiphertext,
    method: "claim",
    args: [
      new Address(caller).toScVal(),
      muxedIdScVal(muxedId),
      new Address(recipient).toScVal(),
    ],
  });
}
