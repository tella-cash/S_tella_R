import {
  Keypair,
  StrKey,
  WebAuth,
  type Transaction,
} from "@stellar/stellar-sdk";
import { networkPassphrase as activeNetworkPassphrase } from "@/lib/wallet/network";
import { decryptSecretKey } from "@/lib/wallet/secret-envelope";

/**
 * SEP-0001 stellar.toml discovery and SEP-0010 Web Authentication client.
 *
 * Every anchor endpoint (`WEB_AUTH_ENDPOINT`, `TRANSFER_SERVER_SEP0024`) and
 * signing key (`SIGNING_KEY`) is discovered dynamically from the anchor's live
 * `stellar.toml` — never hardcoded.
 *
 * Security invariants (fail-closed):
 * 1. Challenge transactions are validated for network passphrase, `manageData`
 *    home domain / `web_auth_domain`, zero sequence number, active timebounds,
 *    exact client account ID, and cryptographic server signature BEFORE the
 *    client key ever signs.
 * 2. HTTPS is enforced for `stellar.toml` and discovered endpoints unless
 *    `allowHttp: true` is explicitly passed for local test harnesses.
 * 3. Decrypted wallet secrets and SEP-10 JWTs are never logged.
 */

export const STELLAR_TOML_MAX_SIZE = 100 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const INVALID_DOMAIN_CHARS = /[\s@/?#\\]/;

export type AnchorErrorCode =
  | "INVALID_DOMAIN"
  | "TOML_FETCH_FAILED"
  | "TOML_TOO_LARGE"
  | "TOML_INVALID"
  | "NETWORK_MISMATCH"
  | "CHALLENGE_FETCH_FAILED"
  | "INVALID_CHALLENGE"
  | "AUTH_SUBMIT_FAILED"
  | "SEP24_ERROR";

export class AnchorError extends Error {
  readonly code: AnchorErrorCode;
  readonly status?: number;

  constructor(code: AnchorErrorCode, message: string, status?: number) {
    super(message);
    this.name = "AnchorError";
    this.code = code;
    this.status = status;
  }
}

export interface AnchorTomlConfig {
  homeDomain: string;
  webAuthEndpoint: string;
  transferServerSep24: string;
  signingKey: string;
  networkPassphrase?: string;
  anchorQuoteServer?: string;
  kycServer?: string;
}

export interface DiscoverAnchorTomlOptions {
  anchorDomain: string;
  expectedNetworkPassphrase?: string;
  allowHttp?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface RequestSep10ChallengeOptions {
  webAuthEndpoint: string;
  account: string;
  homeDomain?: string;
  memo?: string;
  clientDomain?: string;
  expectedNetworkPassphrase?: string;
  allowHttp?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface VerifyAndSignChallengeOptions {
  challengeXdr: string;
  serverSigningKey: string;
  clientAccountId?: string;
  homeDomain: string;
  webAuthDomain: string;
  networkPassphrase?: string;
  expectedMemo?: string | null;
  clientKeypair?: Keypair;
  secretCiphertext?: string;
  signChallenge?: (tx: Transaction) => Promise<void> | void;
}

export interface SubmitSep10ChallengeOptions {
  webAuthEndpoint: string;
  signedChallengeXdr: string;
  allowHttp?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface AuthenticateSep10Options {
  anchorDomain: string;
  clientAccountId?: string;
  clientKeypair?: Keypair;
  secretCiphertext?: string;
  signChallenge?: (tx: Transaction) => Promise<void> | void;
  networkPassphrase?: string;
  memo?: string;
  clientDomain?: string;
  allowHttp?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface Sep10AuthResult {
  token: string;
  expiresAt: number | null;
  anchorConfig: AnchorTomlConfig;
}

/**
 * Normalizes and validates an anchor domain (`host` or `host:port`) before any
 * outbound request is made, preventing path/query/credential smuggling.
 */
export function normalizeAnchorDomain(
  rawDomain: string,
  allowHttp = false,
): string {
  const trimmed = rawDomain.trim().replace(/[\\/]+$/, "");
  if (!trimmed || INVALID_DOMAIN_CHARS.test(trimmed)) {
    throw new AnchorError(
      "INVALID_DOMAIN",
      `Invalid anchor domain: "${rawDomain}". Expected a plain hostname with optional port.`,
    );
  }
  const protocol = allowHttp ? "http" : "https";
  let url: URL;
  try {
    url = new URL(`${protocol}://${trimmed}/.well-known/stellar.toml`);
  } catch {
    throw new AnchorError(
      "INVALID_DOMAIN",
      `Invalid anchor domain: "${rawDomain}".`,
    );
  }
  if (
    url.host.includes("%") ||
    url.href !== `${protocol}://${url.host}/.well-known/stellar.toml`
  ) {
    throw new AnchorError(
      "INVALID_DOMAIN",
      `Invalid anchor domain: "${rawDomain}".`,
    );
  }
  return url.host;
}

/** Validates an endpoint URL discovered from `stellar.toml` or anchor APIs. */
export function validateEndpointUrl(
  rawUrl: string,
  label: string,
  allowHttp = false,
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AnchorError(
      "TOML_INVALID",
      `Invalid URL for ${label}: "${rawUrl}"`,
    );
  }
  const allowedProtocols = allowHttp ? ["https:", "http:"] : ["https:"];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new AnchorError(
      "TOML_INVALID",
      `${label} must use ${allowHttp ? "http(s)" : "https"} (got "${parsed.protocol}")`,
    );
  }
  return parsed.toString().replace(/\/$/, "");
}

function stripTomlCommentOutsideQuotes(line: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === '"') {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function countBracketDeltaOutsideQuotes(text: string): number {
  let delta = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "[") {
      delta++;
    } else if (ch === "]") {
      delta--;
    }
  }
  return delta;
}

function unescapeDoubleQuotedToml(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    switch (next) {
      case '"':
        out += '"';
        break;
      case "\\":
        out += "\\";
        break;
      case "n":
        out += "\n";
        break;
      case "r":
        out += "\r";
        break;
      case "t":
        out += "\t";
        break;
      default:
        out += next;
    }
  }
  return out;
}

function parseTomlStringValue(rawValue: string): string | null {
  const trimmed = rawValue.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return unescapeDoubleQuotedToml(trimmed.slice(1, -1));
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return null;
}

/**
 * Parses top-level string fields from a SEP-0001 `stellar.toml` document.
 *
 * Stops at the first `[section]` or `[[table]]` header so nested
 * `[DOCUMENTATION]` or `[[CURRENCIES]]` keys can never shadow top-level anchor
 * endpoints or `SIGNING_KEY`.
 */
export function parseStellarToml(tomlText: string): Record<string, string> {
  const cleaned = tomlText.replace(/^\uFEFF/, "");
  const lines = cleaned.split(/\r?\n/);
  const result: Record<string, string> = {};
  let bracketDepth = 0;

  for (const rawLine of lines) {
    const line = stripTomlCommentOutsideQuotes(rawLine).trim();
    if (!line) continue;

    if (bracketDepth > 0) {
      bracketDepth = Math.max(
        0,
        bracketDepth + countBracketDeltaOutsideQuotes(line),
      );
      continue;
    }

    // In TOML, any [table] or [[array_of_tables]] header ends the root table.
    if (line.startsWith("[")) {
      break;
    }

    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;

    const rawKey = line.slice(0, eqIndex).trim();
    const key =
      parseTomlStringValue(rawKey) ??
      rawKey.replace(/^["']|["']$/g, "");
    if (!/^[A-Za-z0-9_-]+$/.test(key)) continue;

    const rawValue = line.slice(eqIndex + 1).trim();
    if (rawValue.startsWith("[")) {
      bracketDepth = Math.max(0, countBracketDeltaOutsideQuotes(rawValue));
      continue;
    }

    const parsedStr = parseTomlStringValue(rawValue);
    if (parsedStr !== null) {
      result[key] = parsedStr;
    }
  }

  return result;
}

/**
 * Fetches and validates an anchor's SEP-0001 `/.well-known/stellar.toml`
 * metadata, dynamically discovering `WEB_AUTH_ENDPOINT`,
 * `TRANSFER_SERVER_SEP0024`, and `SIGNING_KEY`.
 */
export async function discoverAnchorToml({
  anchorDomain,
  expectedNetworkPassphrase = activeNetworkPassphrase(),
  allowHttp = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}: DiscoverAnchorTomlOptions): Promise<AnchorTomlConfig> {
  const homeDomain = normalizeAnchorDomain(anchorDomain, allowHttp);
  const protocol = allowHttp ? "http" : "https";
  const tomlUrl = `${protocol}://${homeDomain}/.well-known/stellar.toml`;

  let res: Response;
  try {
    res = await fetchImpl(tomlUrl, {
      method: "GET",
      headers: { Accept: "text/plain, application/toml;q=0.9, */*;q=0.8" },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AnchorError(
      "TOML_FETCH_FAILED",
      `Failed to fetch stellar.toml from ${tomlUrl}: ${(err as Error).message}`,
    );
  }

  if (!res.ok) {
    throw new AnchorError(
      "TOML_FETCH_FAILED",
      `stellar.toml request to ${tomlUrl} failed with HTTP ${res.status}`,
      res.status,
    );
  }

  const contentLength = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > STELLAR_TOML_MAX_SIZE) {
    throw new AnchorError(
      "TOML_TOO_LARGE",
      `stellar.toml exceeds maximum allowed size (${STELLAR_TOML_MAX_SIZE} bytes)`,
    );
  }

  const body = await res.text();
  if (Buffer.byteLength(body, "utf8") > STELLAR_TOML_MAX_SIZE) {
    throw new AnchorError(
      "TOML_TOO_LARGE",
      `stellar.toml exceeds maximum allowed size (${STELLAR_TOML_MAX_SIZE} bytes)`,
    );
  }

  const fields = parseStellarToml(body);

  if (
    fields.NETWORK_PASSPHRASE &&
    fields.NETWORK_PASSPHRASE !== expectedNetworkPassphrase
  ) {
    throw new AnchorError(
      "NETWORK_MISMATCH",
      `Anchor stellar.toml NETWORK_PASSPHRASE ("${fields.NETWORK_PASSPHRASE}") does not match active network ("${expectedNetworkPassphrase}")`,
    );
  }

  if (!fields.WEB_AUTH_ENDPOINT) {
    throw new AnchorError(
      "TOML_INVALID",
      `Anchor ${homeDomain} stellar.toml is missing WEB_AUTH_ENDPOINT`,
    );
  }
  if (!fields.TRANSFER_SERVER_SEP0024) {
    throw new AnchorError(
      "TOML_INVALID",
      `Anchor ${homeDomain} stellar.toml is missing TRANSFER_SERVER_SEP0024`,
    );
  }
  if (
    !fields.SIGNING_KEY ||
    !StrKey.isValidEd25519PublicKey(fields.SIGNING_KEY)
  ) {
    throw new AnchorError(
      "TOML_INVALID",
      `Anchor ${homeDomain} stellar.toml is missing a valid SIGNING_KEY`,
    );
  }

  return {
    homeDomain,
    webAuthEndpoint: validateEndpointUrl(
      fields.WEB_AUTH_ENDPOINT,
      "WEB_AUTH_ENDPOINT",
      allowHttp,
    ),
    transferServerSep24: validateEndpointUrl(
      fields.TRANSFER_SERVER_SEP0024,
      "TRANSFER_SERVER_SEP0024",
      allowHttp,
    ),
    signingKey: fields.SIGNING_KEY,
    networkPassphrase: fields.NETWORK_PASSPHRASE,
    anchorQuoteServer: fields.ANCHOR_QUOTE_SERVER
      ? validateEndpointUrl(
          fields.ANCHOR_QUOTE_SERVER,
          "ANCHOR_QUOTE_SERVER",
          allowHttp,
        )
      : undefined,
    kycServer: fields.KYC_SERVER
      ? validateEndpointUrl(fields.KYC_SERVER, "KYC_SERVER", allowHttp)
      : undefined,
  };
}

/** Requests a SEP-0010 challenge transaction XDR from `WEB_AUTH_ENDPOINT`. */
export async function requestSep10Challenge({
  webAuthEndpoint,
  account,
  homeDomain,
  memo,
  clientDomain,
  expectedNetworkPassphrase = activeNetworkPassphrase(),
  allowHttp = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}: RequestSep10ChallengeOptions): Promise<string> {
  const endpoint = validateEndpointUrl(
    webAuthEndpoint,
    "WEB_AUTH_ENDPOINT",
    allowHttp,
  );
  const url = new URL(endpoint);
  url.searchParams.set("account", account);
  if (homeDomain) url.searchParams.set("home_domain", homeDomain);
  if (memo) url.searchParams.set("memo", memo);
  if (clientDomain) url.searchParams.set("client_domain", clientDomain);

  let res: Response;
  try {
    res = await fetchImpl(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AnchorError(
      "CHALLENGE_FETCH_FAILED",
      `Failed to fetch SEP-10 challenge: ${(err as Error).message}`,
    );
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new AnchorError(
      "CHALLENGE_FETCH_FAILED",
      `SEP-10 challenge request failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`,
      res.status,
    );
  }

  const body = (await res.json()) as {
    transaction?: unknown;
    network_passphrase?: unknown;
  };

  if (
    typeof body.network_passphrase === "string" &&
    body.network_passphrase !== expectedNetworkPassphrase
  ) {
    throw new AnchorError(
      "NETWORK_MISMATCH",
      `SEP-10 challenge network_passphrase ("${body.network_passphrase}") does not match expected ("${expectedNetworkPassphrase}")`,
    );
  }

  if (typeof body.transaction !== "string" || !body.transaction.trim()) {
    throw new AnchorError(
      "INVALID_CHALLENGE",
      "SEP-10 endpoint response did not include a base64 challenge transaction",
    );
  }

  return body.transaction;
}

/**
 * Verifies a SEP-0010 challenge transaction before signing it.
 *
 * Uses `WebAuth.readChallengeTx` to enforce:
 * - expected `networkPassphrase`
 * - `sequence === 0` (cannot be submitted as a real ledger transaction)
 * - first `manageData` op matches `${homeDomain} auth` with 48-byte random value
 * - `web_auth_domain` op (when present) matches `webAuthDomain`
 * - non-infinite, active timebounds
 * - valid cryptographic signature from `serverSigningKey`
 *
 * Additionally enforces `clientAccountID === expectedClientAccountId` (and memo
 * if specified) so a compromised endpoint cannot swap the target account.
 */
export async function verifyAndSignSep10Challenge({
  challengeXdr,
  serverSigningKey,
  clientAccountId,
  homeDomain,
  webAuthDomain,
  networkPassphrase = activeNetworkPassphrase(),
  expectedMemo,
  clientKeypair,
  secretCiphertext,
  signChallenge,
}: VerifyAndSignChallengeOptions): Promise<string> {
  const resolvedAccountId = clientAccountId ?? clientKeypair?.publicKey();
  if (!resolvedAccountId) {
    throw new AnchorError(
      "INVALID_CHALLENGE",
      "verifyAndSignSep10Challenge requires clientAccountId or clientKeypair",
    );
  }
  if (clientKeypair && clientKeypair.publicKey() !== resolvedAccountId) {
    throw new AnchorError(
      "INVALID_CHALLENGE",
      "clientKeypair public key does not match clientAccountId",
    );
  }

  let parsed: ReturnType<typeof WebAuth.readChallengeTx>;
  try {
    parsed = WebAuth.readChallengeTx(
      challengeXdr,
      serverSigningKey,
      networkPassphrase,
      homeDomain,
      webAuthDomain,
    );
  } catch (err) {
    throw new AnchorError(
      "INVALID_CHALLENGE",
      `SEP-10 challenge verification failed: ${(err as Error).message}`,
    );
  }

  if (parsed.clientAccountID !== resolvedAccountId) {
    throw new AnchorError(
      "INVALID_CHALLENGE",
      `SEP-10 challenge clientAccountID (${parsed.clientAccountID}) does not match expected account (${resolvedAccountId})`,
    );
  }

  if (expectedMemo !== undefined && parsed.memo !== expectedMemo) {
    throw new AnchorError(
      "INVALID_CHALLENGE",
      `SEP-10 challenge memo mismatch (expected "${expectedMemo}", got "${parsed.memo}")`,
    );
  }

  // Only sign after all SEP-10 structural, domain, network, and server-sig checks pass.
  if (signChallenge) {
    await signChallenge(parsed.tx);
  } else if (clientKeypair) {
    parsed.tx.sign(clientKeypair);
  } else if (secretCiphertext) {
    const secret = decryptSecretKey(secretCiphertext);
    const kp = Keypair.fromSecret(secret);
    if (kp.publicKey() !== resolvedAccountId) {
      throw new AnchorError(
        "INVALID_CHALLENGE",
        "Decrypted wallet keypair does not match clientAccountId",
      );
    }
    parsed.tx.sign(kp);
  } else {
    throw new AnchorError(
      "INVALID_CHALLENGE",
      "No signing mechanism provided (clientKeypair, secretCiphertext, or signChallenge required)",
    );
  }

  return parsed.tx.toEnvelope().toXDR("base64");
}

function decodeJwtExp(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as { exp?: unknown };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp)
      ? payload.exp
      : null;
  } catch {
    return null;
  }
}

/** Submits a signed SEP-0010 challenge transaction and returns the JWT. */
export async function submitSep10Challenge({
  webAuthEndpoint,
  signedChallengeXdr,
  allowHttp = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}: SubmitSep10ChallengeOptions): Promise<{
  token: string;
  expiresAt: number | null;
}> {
  const endpoint = validateEndpointUrl(
    webAuthEndpoint,
    "WEB_AUTH_ENDPOINT",
    allowHttp,
  );

  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ transaction: signedChallengeXdr }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AnchorError(
      "AUTH_SUBMIT_FAILED",
      `Failed to submit signed SEP-10 challenge: ${(err as Error).message}`,
    );
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new AnchorError(
      "AUTH_SUBMIT_FAILED",
      `SEP-10 token exchange failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`,
      res.status,
    );
  }

  const body = (await res.json()) as { token?: unknown };
  if (typeof body.token !== "string" || !body.token.trim()) {
    throw new AnchorError(
      "AUTH_SUBMIT_FAILED",
      "SEP-10 token response did not include a JWT token",
    );
  }

  const token = body.token.trim();
  const expiresAt = decodeJwtExp(token);
  if (expiresAt !== null && expiresAt * 1000 <= Date.now()) {
    throw new AnchorError(
      "AUTH_SUBMIT_FAILED",
      "SEP-10 anchor returned an already-expired JWT token",
    );
  }

  return { token, expiresAt };
}

/**
 * Runs the full SEP-1 discovery + SEP-10 challenge/verify/sign/token flow
 * against an anchor domain.
 */
export async function authenticateSep10({
  anchorDomain,
  clientAccountId,
  clientKeypair,
  secretCiphertext,
  signChallenge,
  networkPassphrase = activeNetworkPassphrase(),
  memo,
  clientDomain,
  allowHttp = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
}: AuthenticateSep10Options): Promise<Sep10AuthResult> {
  const accountId = clientAccountId ?? clientKeypair?.publicKey();
  if (!accountId) {
    throw new AnchorError(
      "INVALID_CHALLENGE",
      "authenticateSep10 requires clientAccountId or clientKeypair",
    );
  }

  const anchorConfig = await discoverAnchorToml({
    anchorDomain,
    expectedNetworkPassphrase: networkPassphrase,
    allowHttp,
    timeoutMs,
    fetchImpl,
  });

  const challengeXdr = await requestSep10Challenge({
    webAuthEndpoint: anchorConfig.webAuthEndpoint,
    account: accountId,
    homeDomain: anchorConfig.homeDomain,
    memo,
    clientDomain,
    expectedNetworkPassphrase: networkPassphrase,
    allowHttp,
    timeoutMs,
    fetchImpl,
  });

  const webAuthDomain = new URL(anchorConfig.webAuthEndpoint).host;
  const signedChallengeXdr = await verifyAndSignSep10Challenge({
    challengeXdr,
    serverSigningKey: anchorConfig.signingKey,
    clientAccountId: accountId,
    homeDomain: anchorConfig.homeDomain,
    webAuthDomain,
    networkPassphrase,
    expectedMemo: memo ?? null,
    clientKeypair,
    secretCiphertext,
    signChallenge,
  });

  const { token, expiresAt } = await submitSep10Challenge({
    webAuthEndpoint: anchorConfig.webAuthEndpoint,
    signedChallengeXdr,
    allowHttp,
    timeoutMs,
    fetchImpl,
  });

  return {
    token,
    expiresAt,
    anchorConfig,
  };
}
