import { Keypair, StrKey, type Transaction } from "@stellar/stellar-sdk";
import {
  AnchorError,
  authenticateSep10,
  validateEndpointUrl,
  type AnchorTomlConfig,
} from "@/lib/anchors/sep10";

/**
 * SEP-0024 Interactive Anchor Withdrawal (Off-Ramp) Adapter.
 *
 * Enables Stellar USDC -> local fiat bank payouts (e.g., NGN) through any
 * standards-compliant SEP-10 + SEP-24 Stellar anchor.
 *
 * Production integrity rules:
 * - Zero hardcoded FX rates, anchor URLs, or payout fees: all limits, fees,
 *   interactive KYC/bank-payout URLs, and quoted payout amounts are read live
 *   from the anchor's `/info`, `/fee`, `/transactions/withdraw/interactive`,
 *   and `/transaction` responses.
 * - Fails closed if the anchor disables withdrawals for the asset, rejects
 *   auth, returns an invalid/non-HTTPS interactive URL, or omits a required
 *   destination/memo pairing on `pending_user_transfer_start`.
 */

const DEFAULT_TIMEOUT_MS = 12_000;

export type Sep24MemoType = "text" | "id" | "hash";

export type Sep24TransactionStatus =
  | "incomplete"
  | "pending_user_transfer_start"
  | "pending_user_transfer_complete"
  | "pending_external"
  | "pending_anchor"
  | "pending_stellar"
  | "pending_trust"
  | "pending_user"
  | "completed"
  | "refunded"
  | "expired"
  | "no_market"
  | "too_small"
  | "too_large"
  | "error";

export interface Sep24AssetInfo {
  enabled: boolean;
  authentication_required?: boolean;
  min_amount?: number;
  max_amount?: number;
  fee_fixed?: number;
  fee_percent?: number;
  fee_minimum?: number;
  fields?: Record<string, unknown>;
}

export interface Sep24InfoResponse {
  deposit?: Record<string, Sep24AssetInfo>;
  withdraw?: Record<string, Sep24AssetInfo>;
  fee?: {
    enabled?: boolean;
    authentication_required?: boolean;
    description?: string;
  };
  features?: {
    account_creation?: boolean;
    claimable_balances?: boolean;
  };
}

export interface Sep24FeeResponse {
  fee: number;
}

export interface Sep24InteractiveResponse {
  type: "interactive_customer_info_needed";
  url: string;
  id: string;
}

export interface Sep24Transaction {
  id: string;
  kind: "deposit" | "withdrawal";
  status: Sep24TransactionStatus;
  status_eta?: number;
  more_info_url?: string;
  amount_in?: string;
  amount_in_asset?: string;
  amount_out?: string;
  amount_out_asset?: string;
  amount_fee?: string;
  amount_fee_asset?: string;
  started_at?: string;
  completed_at?: string;
  updated_at?: string;
  stellar_transaction_id?: string;
  external_transaction_id?: string;
  message?: string;
  refunded?: boolean;
  from?: string;
  to?: string;
  withdraw_anchor_account?: string;
  withdraw_memo?: string;
  withdraw_memo_type?: Sep24MemoType;
}

export interface AnchorPayoutInstruction {
  transactionId: string;
  destinationAddress: string;
  memo: string | null;
  memoType: Sep24MemoType | null;
  amountIn: string | null;
  amountInAsset: string | null;
  amountOut: string | null;
  amountOutAsset: string | null;
  amountFee: string | null;
}

export interface GetSep24InfoOptions {
  transferServerSep24: string;
  lang?: string;
  allowHttp?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface GetSep24FeeOptions {
  transferServerSep24: string;
  operation: "deposit" | "withdraw";
  assetCode: string;
  amount: string | number;
  type?: string;
  token?: string;
  allowHttp?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface InitiateSep24WithdrawOptions {
  transferServerSep24: string;
  token: string;
  assetCode: string;
  assetIssuer?: string;
  amount?: string | number;
  account?: string;
  memo?: string;
  memoType?: Sep24MemoType;
  lang?: string;
  claimableBalanceSupported?: boolean;
  extraParams?: Record<string, string | number | boolean>;
  allowHttp?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface GetSep24TransactionOptions {
  transferServerSep24: string;
  token: string;
  id?: string;
  stellarTransactionId?: string;
  externalTransactionId?: string;
  lang?: string;
  allowHttp?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ListSep24TransactionsOptions {
  transferServerSep24: string;
  token: string;
  assetCode: string;
  noOlderThan?: string;
  limit?: number;
  kind?: "deposit" | "withdrawal";
  pagingId?: string;
  lang?: string;
  allowHttp?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface CreateSep24WithdrawalSessionOptions {
  anchorDomain: string;
  assetCode: string;
  assetIssuer?: string;
  amount?: string | number;
  clientAccountId?: string;
  clientKeypair?: Keypair;
  secretCiphertext?: string;
  signChallenge?: (tx: Transaction) => Promise<void> | void;
  networkPassphrase?: string;
  lang?: string;
  extraParams?: Record<string, string | number | boolean>;
  allowHttp?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface Sep24WithdrawalSession {
  transactionId: string;
  interactiveUrl: string;
  anchorConfig: AnchorTomlConfig;
  assetInfo: Sep24AssetInfo;
  authToken: string;
  authExpiresAt: number | null;
}

async function parseErrorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return "";
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === "string") return parsed.error;
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    // Not JSON; fall back to raw response snippet.
  }
  return text;
}

/** Fetches live asset capabilities, limits, and fee metadata from SEP-24 `/info`. */
export async function getSep24Info({
  transferServerSep24,
  lang,
  allowHttp = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}: GetSep24InfoOptions): Promise<Sep24InfoResponse> {
  const base = validateEndpointUrl(
    transferServerSep24,
    "TRANSFER_SERVER_SEP0024",
    allowHttp,
  );
  const url = new URL(`${base}/info`);
  if (lang) url.searchParams.set("lang", lang);

  let res: Response;
  try {
    res = await fetchImpl(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AnchorError(
      "SEP24_ERROR",
      `Failed to fetch SEP-24 /info: ${(err as Error).message}`,
    );
  }

  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new AnchorError(
      "SEP24_ERROR",
      `SEP-24 /info failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`,
      res.status,
    );
  }

  return (await res.json()) as Sep24InfoResponse;
}

/**
 * Verifies the anchor supports interactive withdrawal for `assetCode` and
 * (when provided) that `amount` is valid and within live anchor limits.
 */
export function assertSep24WithdrawSupported(
  info: Sep24InfoResponse,
  assetCode: string,
  amount?: string | number,
): Sep24AssetInfo {
  const assetInfo = info.withdraw?.[assetCode];
  if (!assetInfo || assetInfo.enabled !== true) {
    throw new AnchorError(
      "SEP24_ERROR",
      `Anchor does not support SEP-24 withdrawal for asset "${assetCode}"`,
    );
  }

  if (amount !== undefined) {
    const numeric = typeof amount === "number" ? amount : Number(amount);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      throw new AnchorError(
        "SEP24_ERROR",
        `Invalid withdrawal amount: "${amount}"`,
      );
    }
    if (
      typeof assetInfo.min_amount === "number" &&
      numeric < assetInfo.min_amount
    ) {
      throw new AnchorError(
        "SEP24_ERROR",
        `Withdrawal amount ${numeric} ${assetCode} is below anchor minimum ${assetInfo.min_amount}`,
      );
    }
    if (
      typeof assetInfo.max_amount === "number" &&
      numeric > assetInfo.max_amount
    ) {
      throw new AnchorError(
        "SEP24_ERROR",
        `Withdrawal amount ${numeric} ${assetCode} exceeds anchor maximum ${assetInfo.max_amount}`,
      );
    }
  }

  return assetInfo;
}

/** Queries live anchor withdrawal/deposit fees via SEP-24 `GET /fee`. */
export async function getSep24Fee({
  transferServerSep24,
  operation,
  assetCode,
  amount,
  type,
  token,
  allowHttp = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}: GetSep24FeeOptions): Promise<Sep24FeeResponse> {
  const base = validateEndpointUrl(
    transferServerSep24,
    "TRANSFER_SERVER_SEP0024",
    allowHttp,
  );
  const url = new URL(`${base}/fee`);
  url.searchParams.set("operation", operation);
  url.searchParams.set("asset_code", assetCode);
  url.searchParams.set("amount", String(amount));
  if (type) url.searchParams.set("type", type);

  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetchImpl(url.toString(), {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AnchorError(
      "SEP24_ERROR",
      `Failed to fetch SEP-24 /fee: ${(err as Error).message}`,
    );
  }

  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new AnchorError(
      "SEP24_ERROR",
      `SEP-24 /fee failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`,
      res.status,
    );
  }

  const body = (await res.json()) as { fee?: unknown };
  if (typeof body.fee !== "number" || !Number.isFinite(body.fee)) {
    throw new AnchorError(
      "SEP24_ERROR",
      "SEP-24 /fee response did not include a numeric fee",
    );
  }

  return { fee: body.fee };
}

/**
 * Initiates a SEP-24 interactive withdrawal session (`POST /transactions/withdraw/interactive`).
 * Returns the live anchor-hosted URL for KYC, local bank selection, and quote confirmation.
 */
export async function initiateSep24Withdraw({
  transferServerSep24,
  token,
  assetCode,
  assetIssuer,
  amount,
  account,
  memo,
  memoType,
  lang,
  claimableBalanceSupported,
  extraParams,
  allowHttp = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}: InitiateSep24WithdrawOptions): Promise<Sep24InteractiveResponse> {
  if (!token.trim()) {
    throw new AnchorError(
      "SEP24_ERROR",
      "SEP-10 JWT token is required for SEP-24 withdrawal",
    );
  }

  const base = validateEndpointUrl(
    transferServerSep24,
    "TRANSFER_SERVER_SEP0024",
    allowHttp,
  );

  const payload: Record<string, string | number | boolean> = {
    ...(extraParams ?? {}),
    asset_code: assetCode,
  };
  if (assetIssuer) payload.asset_issuer = assetIssuer;
  if (amount !== undefined) payload.amount = String(amount);
  if (account) payload.account = account;
  if (memo) payload.memo = memo;
  if (memoType) payload.memo_type = memoType;
  if (lang) payload.lang = lang;
  if (claimableBalanceSupported !== undefined) {
    payload.claimable_balance_supported = claimableBalanceSupported;
  }

  let res: Response;
  try {
    res = await fetchImpl(`${base}/transactions/withdraw/interactive`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AnchorError(
      "SEP24_ERROR",
      `Failed to initiate SEP-24 withdrawal: ${(err as Error).message}`,
    );
  }

  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new AnchorError(
      "SEP24_ERROR",
      `SEP-24 withdraw/interactive failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`,
      res.status,
    );
  }

  const body = (await res.json()) as {
    type?: unknown;
    url?: unknown;
    id?: unknown;
  };

  if (body.type !== "interactive_customer_info_needed") {
    throw new AnchorError(
      "SEP24_ERROR",
      `Unexpected SEP-24 interactive response type: "${String(body.type)}"`,
    );
  }
  if (typeof body.url !== "string" || !body.url.trim()) {
    throw new AnchorError(
      "SEP24_ERROR",
      "SEP-24 interactive response missing url",
    );
  }
  if (typeof body.id !== "string" || !body.id.trim()) {
    throw new AnchorError(
      "SEP24_ERROR",
      "SEP-24 interactive response missing transaction id",
    );
  }

  const validatedUrl = validateEndpointUrl(
    body.url,
    "SEP-24 interactive url",
    allowHttp,
  );

  return {
    type: "interactive_customer_info_needed",
    url: validatedUrl,
    id: body.id.trim(),
  };
}

/** Fetches the current live state of a SEP-24 transaction (`GET /transaction`). */
export async function getSep24Transaction({
  transferServerSep24,
  token,
  id,
  stellarTransactionId,
  externalTransactionId,
  lang,
  allowHttp = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}: GetSep24TransactionOptions): Promise<Sep24Transaction> {
  if (!id && !stellarTransactionId && !externalTransactionId) {
    throw new AnchorError(
      "SEP24_ERROR",
      "getSep24Transaction requires one of id, stellarTransactionId, or externalTransactionId",
    );
  }

  const base = validateEndpointUrl(
    transferServerSep24,
    "TRANSFER_SERVER_SEP0024",
    allowHttp,
  );
  const url = new URL(`${base}/transaction`);
  if (id) url.searchParams.set("id", id);
  if (stellarTransactionId) {
    url.searchParams.set("stellar_transaction_id", stellarTransactionId);
  }
  if (externalTransactionId) {
    url.searchParams.set("external_transaction_id", externalTransactionId);
  }
  if (lang) url.searchParams.set("lang", lang);

  let res: Response;
  try {
    res = await fetchImpl(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AnchorError(
      "SEP24_ERROR",
      `Failed to fetch SEP-24 /transaction: ${(err as Error).message}`,
    );
  }

  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new AnchorError(
      "SEP24_ERROR",
      `SEP-24 /transaction failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`,
      res.status,
    );
  }

  const body = (await res.json()) as { transaction?: Sep24Transaction };
  if (!body.transaction || typeof body.transaction.id !== "string") {
    throw new AnchorError(
      "SEP24_ERROR",
      "SEP-24 /transaction response missing transaction payload",
    );
  }
  return body.transaction;
}

/** Lists SEP-24 transactions for an asset (`GET /transactions`). */
export async function listSep24Transactions({
  transferServerSep24,
  token,
  assetCode,
  noOlderThan,
  limit,
  kind,
  pagingId,
  lang,
  allowHttp = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}: ListSep24TransactionsOptions): Promise<Sep24Transaction[]> {
  const base = validateEndpointUrl(
    transferServerSep24,
    "TRANSFER_SERVER_SEP0024",
    allowHttp,
  );
  const url = new URL(`${base}/transactions`);
  url.searchParams.set("asset_code", assetCode);
  if (noOlderThan) url.searchParams.set("no_older_than", noOlderThan);
  if (limit !== undefined) url.searchParams.set("limit", String(limit));
  if (kind) url.searchParams.set("kind", kind);
  if (pagingId) url.searchParams.set("paging_id", pagingId);
  if (lang) url.searchParams.set("lang", lang);

  let res: Response;
  try {
    res = await fetchImpl(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AnchorError(
      "SEP24_ERROR",
      `Failed to list SEP-24 /transactions: ${(err as Error).message}`,
    );
  }

  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new AnchorError(
      "SEP24_ERROR",
      `SEP-24 /transactions failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`,
      res.status,
    );
  }

  const body = (await res.json()) as { transactions?: Sep24Transaction[] };
  if (!Array.isArray(body.transactions)) {
    throw new AnchorError(
      "SEP24_ERROR",
      "SEP-24 /transactions response missing transactions array",
    );
  }
  return body.transactions;
}

/**
 * Extracts and validates the Stellar destination account and memo required to
 * fund an anchor withdrawal once the user completes the interactive flow.
 *
 * Fails closed on missing or invalid Stellar addresses or mismatched memo
 * fields so USDC is never sent to an uncredited address or without its tag.
 */
export function extractAnchorPayoutInstruction(
  tx: Sep24Transaction,
): AnchorPayoutInstruction {
  if (tx.kind !== "withdrawal") {
    throw new AnchorError(
      "SEP24_ERROR",
      `Expected withdrawal transaction, got "${tx.kind}"`,
    );
  }
  if (tx.status !== "pending_user_transfer_start") {
    throw new AnchorError(
      "SEP24_ERROR",
      `Withdrawal ${tx.id} is not ready for Stellar transfer (status: "${tx.status}")`,
    );
  }

  const destination = tx.withdraw_anchor_account?.trim();
  if (
    !destination ||
    (!StrKey.isValidEd25519PublicKey(destination) &&
      !StrKey.isValidMed25519PublicKey(destination))
  ) {
    throw new AnchorError(
      "SEP24_ERROR",
      `Withdrawal ${tx.id} has missing or invalid withdraw_anchor_account`,
    );
  }

  const hasMemo = Boolean(tx.withdraw_memo);
  const hasMemoType = Boolean(tx.withdraw_memo_type);
  if (hasMemo !== hasMemoType) {
    throw new AnchorError(
      "SEP24_ERROR",
      `Withdrawal ${tx.id} has inconsistent withdraw_memo / withdraw_memo_type`,
    );
  }
  if (
    tx.withdraw_memo_type &&
    tx.withdraw_memo_type !== "text" &&
    tx.withdraw_memo_type !== "id" &&
    tx.withdraw_memo_type !== "hash"
  ) {
    throw new AnchorError(
      "SEP24_ERROR",
      `Unsupported withdraw_memo_type "${String(tx.withdraw_memo_type)}" on withdrawal ${tx.id}`,
    );
  }

  return {
    transactionId: tx.id,
    destinationAddress: destination,
    memo: tx.withdraw_memo ?? null,
    memoType: tx.withdraw_memo_type ?? null,
    amountIn: tx.amount_in ?? null,
    amountInAsset: tx.amount_in_asset ?? null,
    amountOut: tx.amount_out ?? null,
    amountOutAsset: tx.amount_out_asset ?? null,
    amountFee: tx.amount_fee ?? null,
  };
}

/**
 * End-to-end SEP-1 + SEP-10 + SEP-24 withdrawal session setup:
 * 1. Discovers `stellar.toml` (`WEB_AUTH_ENDPOINT`, `TRANSFER_SERVER_SEP0024`, `SIGNING_KEY`)
 * 2. Verifies & signs SEP-10 challenge to obtain a JWT
 * 3. Checks live SEP-24 `/info` for asset support and amount bounds
 * 4. Opens `/transactions/withdraw/interactive` and returns the hosted URL
 */
export async function createSep24WithdrawalSession({
  anchorDomain,
  assetCode,
  assetIssuer,
  amount,
  clientAccountId,
  clientKeypair,
  secretCiphertext,
  signChallenge,
  networkPassphrase,
  lang,
  extraParams,
  allowHttp = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}: CreateSep24WithdrawalSessionOptions): Promise<Sep24WithdrawalSession> {
  const { token, expiresAt, anchorConfig } = await authenticateSep10({
    anchorDomain,
    clientAccountId,
    clientKeypair,
    secretCiphertext,
    signChallenge,
    networkPassphrase,
    allowHttp,
    timeoutMs,
    fetchImpl,
  });

  const info = await getSep24Info({
    transferServerSep24: anchorConfig.transferServerSep24,
    lang,
    allowHttp,
    timeoutMs,
    fetchImpl,
  });

  const assetInfo = assertSep24WithdrawSupported(info, assetCode, amount);
  const resolvedAccount = clientAccountId ?? clientKeypair?.publicKey();

  const interactive = await initiateSep24Withdraw({
    transferServerSep24: anchorConfig.transferServerSep24,
    token,
    assetCode,
    assetIssuer,
    amount,
    account: resolvedAccount,
    lang,
    extraParams,
    allowHttp,
    timeoutMs,
    fetchImpl,
  });

  return {
    transactionId: interactive.id,
    interactiveUrl: interactive.url,
    anchorConfig,
    assetInfo,
    authToken: token,
    authExpiresAt: expiresAt,
  };
}
