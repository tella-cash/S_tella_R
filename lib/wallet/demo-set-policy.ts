import {
  Address,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  type Account,
  type Transaction,
} from "@stellar/stellar-sdk";
import { usdcToStroops } from "@/lib/wallet/delegate-policy";

/**
 * The /demo "set a real Testnet policy from your own wallet" flow (#102).
 *
 * The server builds an unsigned `set_policy` transaction for the connected
 * wallet's account (the owner, who must authorise it), the browser wallet signs
 * it, and the server submits the signed envelope to Testnet. The server never
 * holds a key, and before submitting it checks the envelope is exactly one
 * `set_policy` call on the demo policy contract for the account that signed,
 * so the endpoint cannot be used to relay arbitrary transactions.
 */

/** Mirrors contracts/tella-policy MAX_HOLD_DURATION_SECS. */
export const MAX_HOLD_DURATION_SECS = 7 * 86_400;

const I128_MAX = (BigInt(1) << BigInt(127)) - BigInt(1);

export interface DemoSetPolicyInput {
  owner: string;
  maxSingle: bigint;
  dailyLimit: bigint;
  holdThreshold: bigint;
  holdDurationSecs: bigint;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Validates the form with the same rules the contract enforces, so a request
 * the contract would reject with InvalidPolicy is refused before a wallet
 * prompt appears.
 */
export function parseDemoSetPolicyInput(body: {
  walletAddress?: unknown;
  maxSingleUsdc?: unknown;
  dailyLimitUsdc?: unknown;
  holdThresholdUsdc?: unknown;
  holdDurationSecs?: unknown;
}): ParseResult<DemoSetPolicyInput> {
  const owner = typeof body.walletAddress === "string" ? body.walletAddress.trim() : "";
  if (!StrKey.isValidEd25519PublicKey(owner)) {
    return { ok: false, error: "Connect a wallet with a valid Stellar G... account first." };
  }
  const amounts: Record<string, bigint> = {};
  for (const [key, label] of [
    ["maxSingleUsdc", "Max single"],
    ["dailyLimitUsdc", "Daily limit"],
    ["holdThresholdUsdc", "Hold threshold"],
  ] as const) {
    const raw = body[key];
    const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw : "";
    try {
      amounts[key] = usdcToStroops(text);
      if (amounts[key] > I128_MAX) return { ok: false, error: `${label} is too large.` };
    } catch {
      return { ok: false, error: `${label} must be a USDC amount like 50 or 12.5 (up to 7 decimals).` };
    }
  }
  const rawSecs = body.holdDurationSecs;
  const secs =
    typeof rawSecs === "number"
      ? rawSecs
      : typeof rawSecs === "string" && rawSecs.trim() !== ""
        ? Number(rawSecs)
        : NaN;
  if (!Number.isInteger(secs) || secs < 0 || secs > MAX_HOLD_DURATION_SECS) {
    return { ok: false, error: `Hold duration must be a whole number of seconds from 0 to ${MAX_HOLD_DURATION_SECS}.` };
  }
  if (amounts.holdThresholdUsdc > BigInt(0) && secs === 0) {
    return { ok: false, error: "A hold threshold needs a hold duration above 0 seconds." };
  }
  return {
    ok: true,
    value: {
      owner,
      maxSingle: amounts.maxSingleUsdc,
      dailyLimit: amounts.dailyLimitUsdc,
      holdThreshold: amounts.holdThresholdUsdc,
      holdDurationSecs: BigInt(secs),
    },
  };
}

/** The unsigned (not yet simulated) set_policy transaction for `source`. */
export function buildDemoSetPolicyTx(source: Account, contractId: string, input: DemoSetPolicyInput): Transaction {
  return new TransactionBuilder(source, { fee: "100000", networkPassphrase: Networks.TESTNET })
    .addOperation(
      new Contract(contractId).call(
        "set_policy",
        new Address(input.owner).toScVal(),
        nativeToScVal(input.maxSingle, { type: "i128" }),
        nativeToScVal(input.dailyLimit, { type: "i128" }),
        nativeToScVal(input.holdThreshold, { type: "i128" }),
        nativeToScVal(input.holdDurationSecs, { type: "u64" }),
        nativeToScVal(null),
      ),
    )
    .setTimeout(180)
    .build();
}

/**
 * Parses a signed envelope and accepts it only if it is a Testnet transaction
 * whose single operation invokes `set_policy` on `contractId` with the
 * transaction source as the policy owner, signed by that account for Testnet.
 */
export function parseSignedDemoSetPolicy(signedXdr: string, contractId: string): ParseResult<Transaction> {
  let tx: Transaction;
  try {
    const parsed = TransactionBuilder.fromXDR(signedXdr.trim(), Networks.TESTNET);
    if (!("operations" in parsed) || "innerTransaction" in parsed) {
      return { ok: false, error: "Expected a plain Testnet transaction." };
    }
    tx = parsed as Transaction;
  } catch {
    return { ok: false, error: "That isn't a valid signed Testnet transaction." };
  }
  if (tx.signatures.length === 0) return { ok: false, error: "The transaction is not signed." };
  if (tx.operations.length !== 1) return { ok: false, error: "Expected exactly one operation." };
  const op = tx.operations[0];
  if (op.type !== "invokeHostFunction") return { ok: false, error: "Expected a contract call." };
  if (op.func.type !== "hostFunctionTypeInvokeContract") {
    return { ok: false, error: "Expected a contract call." };
  }
  const call = op.func.invokeContract;
  const target = Address.fromScAddress(call.contractAddress).toString();
  const method = call.functionName.toString();
  if (target !== contractId || method !== "set_policy") {
    return { ok: false, error: "Only set_policy on the demo policy contract can be submitted here." };
  }
  const { args } = call;
  const owner = args[0]?.type === "scvAddress" ? Address.fromScVal(args[0]).toString() : null;
  if (args.length !== 6 || owner !== tx.source) {
    return { ok: false, error: "The policy owner must be the account that signs." };
  }
  // An envelope doesn't name its network, so this also refuses one signed for
  // Mainnet: its signature doesn't match the Testnet hash.
  const signer = Keypair.fromPublicKey(tx.source);
  const hash = tx.hash();
  if (!tx.signatures.some((sig) => signer.verify(hash, sig.signature))) {
    return { ok: false, error: "The transaction isn't signed by that account for Testnet. Check your wallet's network." };
  }
  return { ok: true, value: tx };
}

export function testnetTxUrl(hash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}
