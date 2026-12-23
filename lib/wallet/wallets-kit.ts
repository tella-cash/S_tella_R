/**
 * Tella Stellar Wallets Kit Adapter (2026 Ecosystem).
 *
 * Unified browser connector supporting:
 * - Varial (formerly Freighter) browser extension
 * - MetaMask Stellar Snap (`npm:@stellar/metamask-stellar-snap`)
 * - LOBSTR Signer extension
 * - Seedless WebAuthn Passkey (CAP-0051 secp256r1) + gasless Testnet sandbox
 *
 * Designed for zero-dependency reliability in strict TypeScript/Next.js bundles
 * while remaining compatible with Stellar Wallets Kit v2 signers.
 */

export type StellarWalletId =
  | "varial"
  | "metamask-stellar"
  | "lobstr"
  | "passkey-demo";

export interface WalletOption {
  id: StellarWalletId;
  name: string;
  subtitle: string;
  badge: string;
  detected: boolean;
  installUrl?: string;
}

export interface ConnectedWallet {
  id: StellarWalletId;
  name: string;
  publicKey: string;
  network: "TESTNET" | "PUBLIC";
  passkeyCredentialId?: string;
}

interface FreighterLikeApi {
  isConnected?: () => Promise<boolean | { isConnected: boolean }>;
  requestAccess?: () => Promise<string | { address: string; error?: string }>;
  getAddress?: () => Promise<string | { address: string; error?: string }>;
  getPublicKey?: () => Promise<string>;
  signTransaction?: (
    xdr: string,
    opts?: { networkPassphrase?: string; address?: string },
  ) => Promise<string | { signedTxXdr: string; error?: string }>;
}

interface EthereumProviderLike {
  isMetaMask?: boolean;
  request: (args: { method: string; params?: unknown }) => Promise<unknown>;
}

interface LobstrSignerLike {
  getPublicKey?: () => Promise<string>;
  signTransaction?: (xdr: string) => Promise<string>;
}

interface BrowserWindowWithWallets extends Window {
  varial?: FreighterLikeApi;
  freighterApi?: FreighterLikeApi;
  freighter?: FreighterLikeApi;
  ethereum?: EthereumProviderLike;
  lobstrSigner?: LobstrSignerLike;
}

const METAMASK_STELLAR_SNAP_ID = "npm:@stellar/metamask-stellar-snap";

function getWin(): BrowserWindowWithWallets | null {
  if (typeof window === "undefined") return null;
  return window as unknown as BrowserWindowWithWallets;
}

function getVarialApi(): FreighterLikeApi | null {
  const win = getWin();
  if (!win) return null;
  return win.varial ?? win.freighterApi ?? win.freighter ?? null;
}

export function detectAvailableWallets(): WalletOption[] {
  const win = getWin();
  const hasVarial = Boolean(getVarialApi());
  const hasMetaMask = Boolean(win?.ethereum?.isMetaMask);
  const hasLobstr = Boolean(win?.lobstrSigner);
  const hasPasskey =
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined";

  return [
    {
      id: "passkey-demo",
      name: "Seedless Passkey (CAP-0051)",
      subtitle:
        "1-tap Face ID / Touch ID / Windows Hello — zero seed phrase, sponsored Testnet demo",
      badge: "Recommended",
      detected: hasPasskey,
    },
    {
      id: "varial",
      name: "Varial (Freighter)",
      subtitle: "Official Stellar browser wallet extension (formerly Freighter)",
      badge: hasVarial ? "Detected" : "Extension",
      detected: hasVarial,
      installUrl: "https://www.freighter.app/",
    },
    {
      id: "metamask-stellar",
      name: "MetaMask Stellar",
      subtitle: "Connect Stellar via MetaMask Stellar Snap (SEP-10 / Soroban)",
      badge: hasMetaMask ? "Detected" : "Snap",
      detected: hasMetaMask,
      installUrl: "https://snaps.metamask.io/",
    },
    {
      id: "lobstr",
      name: "LOBSTR Signer",
      subtitle: "LOBSTR browser signer extension for Stellar assets",
      badge: hasLobstr ? "Detected" : "Extension",
      detected: hasLobstr,
      installUrl: "https://lobstr.co/",
    },
  ];
}

export async function connectVarialWallet(
  network: "TESTNET" | "PUBLIC",
): Promise<ConnectedWallet> {
  const api = getVarialApi();
  if (!api) {
    throw new Error(
      "Varial (Freighter) extension not detected in this browser. Install it or use Seedless Passkey mode.",
    );
  }

  let publicKey = "";
  if (api.requestAccess) {
    const res = await api.requestAccess();
    if (typeof res === "string") {
      publicKey = res;
    } else if (res?.error) {
      throw new Error(res.error);
    } else if (res?.address) {
      publicKey = res.address;
    }
  } else if (api.getAddress) {
    const res = await api.getAddress();
    publicKey = typeof res === "string" ? res : res?.address ?? "";
  } else if (api.getPublicKey) {
    publicKey = await api.getPublicKey();
  }

  if (!publicKey || !publicKey.startsWith("G")) {
    throw new Error("Varial did not return a valid Stellar G... public key.");
  }

  return {
    id: "varial",
    name: "Varial (Freighter)",
    publicKey,
    network,
  };
}

export async function connectMetaMaskStellar(
  network: "TESTNET" | "PUBLIC",
): Promise<ConnectedWallet> {
  const win = getWin();
  if (!win?.ethereum) {
    throw new Error(
      "MetaMask not detected in this browser. Install MetaMask or use Seedless Passkey mode.",
    );
  }

  await win.ethereum.request({
    method: "wallet_requestSnaps",
    params: {
      [METAMASK_STELLAR_SNAP_ID]: {},
    },
  });

  const result = await win.ethereum.request({
    method: "wallet_invokeSnap",
    params: {
      snapId: METAMASK_STELLAR_SNAP_ID,
      request: {
        method: "getPublicKey",
        params: { network: network === "PUBLIC" ? "mainnet" : "testnet" },
      },
    },
  });

  const publicKey =
    typeof result === "string"
      ? result
      : typeof result === "object" && result !== null && "publicKey" in result
        ? String((result as { publicKey: unknown }).publicKey)
        : "";

  if (!publicKey || !publicKey.startsWith("G")) {
    throw new Error(
      "MetaMask Stellar Snap did not return a valid Stellar public key.",
    );
  }

  return {
    id: "metamask-stellar",
    name: "MetaMask Stellar",
    publicKey,
    network,
  };
}

export async function connectLobstrWallet(
  network: "TESTNET" | "PUBLIC",
): Promise<ConnectedWallet> {
  const win = getWin();
  if (!win?.lobstrSigner?.getPublicKey) {
    throw new Error(
      "LOBSTR Signer extension not detected. Install LOBSTR or use Seedless Passkey mode.",
    );
  }
  const publicKey = await win.lobstrSigner.getPublicKey();
  if (!publicKey || !publicKey.startsWith("G")) {
    throw new Error("LOBSTR Signer did not return a valid Stellar public key.");
  }
  return {
    id: "lobstr",
    name: "LOBSTR Signer",
    publicKey,
    network,
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Registers a real browser WebAuthn secp256r1 (ES256 / CAP-0051) passkey
 * credential on the device for seedless sandbox interaction.
 * Falls back gracefully to a deterministic demo credential ID when WebAuthn
 * is unavailable (e.g., headless environments).
 */
export async function createPasskeyCredential(handle: string): Promise<{
  credentialId: string;
  attestationMode: "webauthn-p256" | "simulated-p256";
}> {
  const safeHandle = handle.trim() || "judge-demo";
  if (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    navigator.credentials &&
    typeof window.PublicKeyCredential !== "undefined"
  ) {
    try {
      const challenge = new Uint8Array(32);
      crypto.getRandomValues(challenge);
      const userId = new TextEncoder().encode(`tella:${safeHandle}`);

      const cred = (await navigator.credentials.create({
        publicKey: {
          challenge,
          rp: {
            name: "Tella Stellar (Protocol 30)",
            id: window.location.hostname,
          },
          user: {
            id: userId,
            name: `${safeHandle}@tella.cash`,
            displayName: `Tella (${safeHandle})`,
          },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }], // ES256 / secp256r1 (CAP-0051)
          authenticatorSelection: {
            residentKey: "preferred",
            userVerification: "preferred",
          },
          timeout: 45_000,
          attestation: "none",
        },
      })) as PublicKeyCredential | null;

      if (cred?.rawId) {
        return {
          credentialId: bytesToBase64Url(new Uint8Array(cred.rawId)),
          attestationMode: "webauthn-p256",
        };
      }
    } catch {
      // User cancelled biometric prompt or headless browser lacks authenticator;
      // fall through to deterministic P-256 demo credential below.
    }
  }

  const fallbackBytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(fallbackBytes);
  }
  return {
    credentialId: `demo_${bytesToBase64Url(fallbackBytes)}`,
    attestationMode: "simulated-p256",
  };
}

// ---------------------------------------------------------------------------
// Transaction signing (#101)
// ---------------------------------------------------------------------------

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const PUBLIC_PASSPHRASE = "Public Global Stellar Network ; September 2015";

export type WalletSignErrorCode = "rejected" | "unavailable" | "unsupported" | "failed";

/**
 * Every signing failure, normalised. `message` is written for the person at
 * the browser; `cause` keeps the wallet's own error for logs.
 */
export class WalletSignError extends Error {
  readonly code: WalletSignErrorCode;
  readonly walletId: StellarWalletId;

  constructor(walletId: StellarWalletId, code: WalletSignErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = "WalletSignError";
    this.code = code;
    this.walletId = walletId;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

const WALLET_NAMES: Record<StellarWalletId, string> = {
  varial: "Varial (Freighter)",
  "metamask-stellar": "MetaMask Stellar",
  lobstr: "LOBSTR Signer",
  "passkey-demo": "Seedless Passkey",
};

/**
 * The signed XDR from any wallet's response shape: Varial v2's
 * `{ signedTxXdr }` (with or without `error`), the legacy bare string, and
 * the snap's `{ signedTxXdr }` / `{ signedXdr }` / `{ xdr }` variants.
 * Throws on an `error` field or when no non-empty string can be found.
 */
export function normalizeSignedXdr(response: unknown): string {
  if (typeof response === "string") {
    const value = response.trim();
    if (value) return value;
    throw new Error("Wallet returned an empty signed transaction.");
  }
  if (response && typeof response === "object") {
    const r = response as Record<string, unknown>;
    if (typeof r.error === "string" && r.error.trim()) throw new Error(r.error);
    if (r.error && typeof r.error === "object") {
      const message = (r.error as { message?: unknown }).message;
      throw new Error(typeof message === "string" ? message : "Wallet reported an error.");
    }
    for (const key of ["signedTxXdr", "signedXdr", "signedTransaction", "xdr"]) {
      const value = r[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  throw new Error("Wallet did not return a signed transaction.");
}

/**
 * Did the person decline? EIP-1193 code 4001 (MetaMask), Freighter/Varial's
 * "User declined" family, and LOBSTR's "rejected"/"cancelled" strings.
 */
export function isUserRejection(err: unknown): boolean {
  if (err && typeof err === "object") {
    const code = (err as { code?: unknown }).code;
    if (code === 4001 || code === "ACTION_REJECTED" || code === -4) return true;
  }
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return /\b(user\s+(declined|rejected|denied|cancel+ed)|rejected by (the )?user|request rejected|declined|cancel+ed)\b/i.test(
    message,
  );
}

/** Turns any wallet failure into a WalletSignError with a friendly message. */
export function toWalletSignError(walletId: StellarWalletId, err: unknown): WalletSignError {
  if (err instanceof WalletSignError) return err;
  const name = WALLET_NAMES[walletId];
  if (isUserRejection(err)) {
    return new WalletSignError(
      walletId,
      "rejected",
      `You declined the signature in ${name}. Nothing was submitted — try again when you're ready.`,
      err,
    );
  }
  const detail = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return new WalletSignError(
    walletId,
    "failed",
    `${name} couldn't sign this transaction${detail ? `: ${detail}` : "."}`,
    err,
  );
}

function snapNetwork(networkPassphrase: string): "testnet" | "mainnet" {
  return networkPassphrase === PUBLIC_PASSPHRASE ? "mainnet" : "testnet";
}

/**
 * Signs a transaction envelope with the chosen browser wallet and returns the
 * signed XDR (base64). Never submits anything.
 *
 * Errors are always a WalletSignError: `rejected` when the person declined,
 * `unavailable` when the wallet is not installed, `unsupported` for wallets
 * that cannot sign arbitrary XDR (the passkey demo), `failed` otherwise.
 */
export async function signTransactionXdr(
  walletId: StellarWalletId,
  xdr: string,
  networkPassphrase: string,
  opts: { address?: string } = {},
): Promise<string> {
  const envelope = xdr.trim();
  if (!envelope) {
    throw new WalletSignError(walletId, "failed", "There is no transaction to sign.");
  }
  if (!networkPassphrase.trim()) {
    throw new WalletSignError(walletId, "failed", "Missing network passphrase for signing.");
  }
  const name = WALLET_NAMES[walletId];

  try {
    switch (walletId) {
      case "varial": {
        const api = getVarialApi();
        if (!api?.signTransaction) {
          throw new WalletSignError(walletId, "unavailable", `${name} isn't available in this browser.`);
        }
        const res = await api.signTransaction(envelope, {
          networkPassphrase,
          ...(opts.address ? { address: opts.address } : {}),
        });
        return normalizeSignedXdr(res);
      }
      case "metamask-stellar": {
        const win = getWin();
        if (!win?.ethereum) {
          throw new WalletSignError(walletId, "unavailable", `${name} isn't available in this browser.`);
        }
        const res = await win.ethereum.request({
          method: "wallet_invokeSnap",
          params: {
            snapId: METAMASK_STELLAR_SNAP_ID,
            request: {
              method: "signTransaction",
              params: { transaction: envelope, network: snapNetwork(networkPassphrase) },
            },
          },
        });
        return normalizeSignedXdr(res);
      }
      case "lobstr": {
        const win = getWin();
        if (!win?.lobstrSigner?.signTransaction) {
          throw new WalletSignError(walletId, "unavailable", `${name} isn't available in this browser.`);
        }
        return normalizeSignedXdr(await win.lobstrSigner.signTransaction(envelope));
      }
      case "passkey-demo":
        throw new WalletSignError(
          walletId,
          "unsupported",
          "The seedless passkey demo can't sign arbitrary transactions. Connect Varial, MetaMask Stellar or LOBSTR.",
        );
    }
  } catch (err) {
    throw toWalletSignError(walletId, err);
  }
}
