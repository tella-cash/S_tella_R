import { createHmac } from "crypto";
import { StrKey, rpc } from "@stellar/stellar-sdk";
import { isMainnet, stellarNetwork, usdcSacAddress } from "@/lib/wallet/network";
import { getStellarRpc } from "@/lib/wallet/rpc";

export const STELLAR_CAIP2_PUBNET = "stellar:pubnet";
export const STELLAR_CAIP2_TESTNET = "stellar:testnet";

/** Classic Stellar USDC issuer (G...) used for trustlines, distinct from the SAC (C...). */
export const CLASSIC_USDC_ISSUER_MAINNET =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
export const CLASSIC_USDC_ISSUER_TESTNET =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/** Official Circle USDC Stellar Asset Contract (SEP-41) addresses. */
export const USDC_SAC_MAINNET =
  "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
export const USDC_SAC_TESTNET =
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

/** Default price: 0.01 USDC (100,000 stroops at 7 decimals). */
export const DEFAULT_X402_PRICE_STROOPS = "100000";

export function activeCaip2Network(): string {
  return isMainnet() ? STELLAR_CAIP2_PUBNET : STELLAR_CAIP2_TESTNET;
}

export function activeClassicUsdcIssuer(): string {
  const override = process.env.STELLAR_USDC_ISSUER?.trim();
  if (override && StrKey.isValidEd25519PublicKey(override)) return override;
  return isMainnet() ? CLASSIC_USDC_ISSUER_MAINNET : CLASSIC_USDC_ISSUER_TESTNET;
}

export interface X402PaymentRequirement {
  scheme: "exact";
  network: string;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: string;
  maxTimeoutSeconds: number;
  asset: string;
  extra: {
    assetStandard: "SEP-41";
    usdcSacContractId: string;
    classicUsdcAsset: {
      code: "USDC";
      issuer: string;
    };
  };
}

export interface X402PaymentChallenge {
  x402Version: 1;
  error?: string;
  accepts: X402PaymentRequirement[];
}

export function buildX402PaymentRequirements(params: {
  resource: string;
  payTo: string;
  priceStroops?: string;
  error?: string;
}): X402PaymentChallenge {
  const sacContractId = usdcSacAddress();
  const classicIssuer = activeClassicUsdcIssuer();
  const network = activeCaip2Network();
  const maxAmountRequired =
    params.priceStroops?.trim() ||
    process.env.X402_POLICY_CHECK_PRICE_STROOPS?.trim() ||
    DEFAULT_X402_PRICE_STROOPS;

  return {
    x402Version: 1,
    ...(params.error ? { error: params.error } : {}),
    accepts: [
      {
        scheme: "exact",
        network,
        maxAmountRequired,
        resource: params.resource,
        description:
          "Agentic Stellar wallet risk/policy posture and sponsor-reserve quote settled in SEP-41 Circle USDC SAC",
        mimeType: "application/json",
        payTo: params.payTo,
        maxTimeoutSeconds: 60,
        asset: sacContractId,
        extra: {
          assetStandard: "SEP-41",
          usdcSacContractId: sacContractId,
          classicUsdcAsset: {
            code: "USDC",
            issuer: classicIssuer,
          },
        },
      },
    ],
  };
}

export interface X402PaymentReceipt {
  txHash: string;
  payer: string;
  amountStroops: string;
  assetContractId: string;
  network: string;
  payTo?: string;
}

export type ParseX402HeaderResult =
  | { ok: true; receipt: X402PaymentReceipt }
  | { ok: false; error: string };

/**
 * Parses an `X-PAYMENT` or `PAYMENT-SIGNATURE` header (base64-encoded JSON or raw JSON)
 * into a validated Stellar SEP-41 payment receipt.
 */
export function parseX402PaymentHeader(headerValue: string | null | undefined): ParseX402HeaderResult {
  const raw = headerValue?.trim();
  if (!raw) return { ok: false, error: "Missing X-PAYMENT header" };

  let decodedText = raw;
  if (!raw.startsWith("{")) {
    try {
      decodedText = Buffer.from(raw, "base64").toString("utf8");
    } catch {
      return { ok: false, error: "Invalid base64 encoding in X-PAYMENT header" };
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decodedText);
  } catch {
    return { ok: false, error: "Invalid JSON in X-PAYMENT header" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "X-PAYMENT payload must be a JSON object" };
  }

  const obj = parsed as Record<string, unknown>;
  const payload =
    obj.payload && typeof obj.payload === "object" && !Array.isArray(obj.payload)
      ? (obj.payload as Record<string, unknown>)
      : obj;

  const txHash = typeof payload.txHash === "string" ? payload.txHash.trim().toLowerCase() : "";
  const payer = typeof payload.payer === "string" ? payload.payer.trim() : "";
  const amountStroops =
    typeof payload.amountStroops === "string"
      ? payload.amountStroops.trim()
      : typeof payload.amount === "string"
        ? payload.amount.trim()
        : "";
  const assetContractId =
    typeof payload.assetContractId === "string"
      ? payload.assetContractId.trim()
      : typeof payload.asset === "string"
        ? payload.asset.trim()
        : "";
  const network =
    typeof obj.network === "string"
      ? obj.network.trim()
      : typeof payload.network === "string"
        ? payload.network.trim()
        : "";
  const payTo = typeof payload.payTo === "string" ? payload.payTo.trim() : undefined;

  if (!/^[0-9a-f]{64}$/.test(txHash)) {
    return { ok: false, error: "Invalid Stellar transaction hash in payment receipt" };
  }
  if (!StrKey.isValidEd25519PublicKey(payer)) {
    return { ok: false, error: "Invalid Stellar payer address in payment receipt" };
  }
  if (!/^[1-9]\d*$/.test(amountStroops)) {
    return { ok: false, error: "Invalid positive integer amountStroops in payment receipt" };
  }
  if (!StrKey.isValidContract(assetContractId)) {
    return { ok: false, error: "Payment asset must be a valid SEP-41 Stellar Asset Contract (C...) address" };
  }
  if (!network) {
    return { ok: false, error: "Missing CAIP-2 network identifier in payment receipt" };
  }

  return {
    ok: true,
    receipt: { txHash, payer, amountStroops, assetContractId, network, payTo },
  };
}

export interface SettlementCheckResult {
  settled: boolean;
  ledger?: number;
  error?: string;
}

export type SettlementVerifierFn = (txHash: string) => Promise<SettlementCheckResult>;

export async function defaultStellarSettlementVerifier(
  txHash: string,
): Promise<SettlementCheckResult> {
  const server = getStellarRpc();
  const tx = await server.getTransaction(txHash);
  if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) {
    return { settled: true, ledger: tx.ledger };
  }
  return { settled: false, error: `Transaction status is ${tx.status}` };
}

/**
 * Bounded in-memory replay guard tracking redeemed Stellar transaction hashes.
 */
export class X402ReplayGuard {
  private readonly seen = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(ttlMs = 24 * 60 * 60 * 1000, maxEntries = 10_000) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  private prune(now: number): void {
    for (const [hash, expiresAt] of this.seen.entries()) {
      if (expiresAt <= now) this.seen.delete(hash);
    }
    if (this.seen.size >= this.maxEntries) {
      const oldestKey = this.seen.keys().next().value;
      if (oldestKey) this.seen.delete(oldestKey);
    }
  }

  has(txHash: string, now = Date.now()): boolean {
    const key = txHash.toLowerCase();
    const expiresAt = this.seen.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= now) {
      this.seen.delete(key);
      return false;
    }
    return true;
  }

  markUsed(txHash: string, now = Date.now()): void {
    this.prune(now);
    this.seen.set(txHash.toLowerCase(), now + this.ttlMs);
  }

  clear(): void {
    this.seen.clear();
  }
}

export const defaultReplayGuard = new X402ReplayGuard();

export type VerifySacPaymentResult =
  | {
      ok: true;
      txHash: string;
      payer: string;
      amountStroops: string;
      assetContractId: string;
      network: string;
      ledger?: number;
    }
  | {
      ok: false;
      code:
        | "NETWORK_MISMATCH"
        | "ASSET_MISMATCH"
        | "PAYEE_MISMATCH"
        | "INSUFFICIENT_AMOUNT"
        | "REPLAY_DETECTED"
        | "NOT_SETTLED";
      error: string;
    };

export async function verifySacPaymentReceipt(params: {
  receipt: X402PaymentReceipt;
  expectedPayTo: string;
  minAmountStroops?: string;
  expectedAssetContractId?: string;
  expectedNetwork?: string;
  verifySettlement?: SettlementVerifierFn;
  replayGuard?: X402ReplayGuard;
}): Promise<VerifySacPaymentResult> {
  const expectedNetwork = params.expectedNetwork ?? activeCaip2Network();
  const expectedAsset = params.expectedAssetContractId ?? usdcSacAddress();
  const minAmount = BigInt(
    params.minAmountStroops ??
      process.env.X402_POLICY_CHECK_PRICE_STROOPS?.trim() ??
      DEFAULT_X402_PRICE_STROOPS,
  );
  const guard = params.replayGuard ?? defaultReplayGuard;
  const checkSettlement = params.verifySettlement ?? defaultStellarSettlementVerifier;

  if (params.receipt.network !== expectedNetwork) {
    return {
      ok: false,
      code: "NETWORK_MISMATCH",
      error: `Expected network ${expectedNetwork}, got ${params.receipt.network}`,
    };
  }

  if (params.receipt.assetContractId !== expectedAsset) {
    return {
      ok: false,
      code: "ASSET_MISMATCH",
      error: `Expected Circle USDC SAC ${expectedAsset}, got ${params.receipt.assetContractId}`,
    };
  }

  if (params.receipt.payTo && params.receipt.payTo !== params.expectedPayTo) {
    return {
      ok: false,
      code: "PAYEE_MISMATCH",
      error: "Payment recipient does not match configured x402 payTo address",
    };
  }

  if (BigInt(params.receipt.amountStroops) < minAmount) {
    return {
      ok: false,
      code: "INSUFFICIENT_AMOUNT",
      error: `Payment amount ${params.receipt.amountStroops} is below required ${minAmount.toString()} stroops`,
    };
  }

  if (guard.has(params.receipt.txHash)) {
    return {
      ok: false,
      code: "REPLAY_DETECTED",
      error: "Payment transaction hash has already been redeemed",
    };
  }

  const settlement = await checkSettlement(params.receipt.txHash);
  if (!settlement.settled) {
    return {
      ok: false,
      code: "NOT_SETTLED",
      error: settlement.error ?? "Payment transaction is not settled on Stellar",
    };
  }

  guard.markUsed(params.receipt.txHash);

  return {
    ok: true,
    txHash: params.receipt.txHash,
    payer: params.receipt.payer,
    amountStroops: params.receipt.amountStroops,
    assetContractId: params.receipt.assetContractId,
    network: params.receipt.network,
    ledger: settlement.ledger,
  };
}

export function signPolicyCheckPayload(
  payload: Record<string, unknown>,
  secret = process.env.X402_RESPONSE_SIGNING_SECRET,
): { algorithm: "HMAC-SHA256"; signature: string; signedWithConfiguredSecret: boolean } {
  const key = secret?.trim() || `tella-x402-${stellarNetwork()}`;
  const canonical = JSON.stringify(payload);
  const digest = createHmac("sha256", key).update(canonical, "utf8").digest("hex");
  return {
    algorithm: "HMAC-SHA256",
    signature: `sha256=${digest}`,
    signedWithConfiguredSecret: Boolean(secret?.trim()),
  };
}
