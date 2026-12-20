"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { StrKey } from "@stellar/stellar-sdk";
import {
  connectLobstrWallet,
  connectMetaMaskStellar,
  connectVarialWallet,
  createPasskeyCredential,
  detectAvailableWallets,
  type ConnectedWallet,
  type StellarWalletId,
  type WalletOption,
} from "@/lib/wallet/wallets-kit";
import {
  MAX_DELEGATE_ALLOWED_RECIPIENTS,
  buildAuthorizeDelegatePreview,
} from "@/lib/wallet/cap71-delegate";

const DEFAULT_SAMPLE_OWNER =
  "GC4KBZJUQDIYHXU6X3TR5FURGOVZY67JWVH77A2SF3L5EEJ2GE3RQHOS";
const DEFAULT_SAMPLE_DELEGATE =
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

const EXPIRY_PRESETS = [
  { label: "24 hours", seconds: 24 * 60 * 60 },
  { label: "7 days", seconds: 7 * 24 * 60 * 60 },
  { label: "30 days", seconds: 30 * 24 * 60 * 60 },
  { label: "No expiry (0)", seconds: 0 },
] as const;

const EMPTY_WALLETS: WalletOption[] = [];
let cachedClientWallets: WalletOption[] | null = null;
function getClientWallets(): WalletOption[] {
  if (!cachedClientWallets) {
    cachedClientWallets = detectAvailableWallets();
  }
  return cachedClientWallets;
}
function subscribeNoop(): () => void {
  return () => {};
}

interface SandboxResult {
  ok: boolean;
  network: string;
  protocolVersion: number;
  captiveCoreVersion: string;
  latestLedger: number;
  passkeyCredentialId: string | null;
  muxedDeposit: {
    userIdentifier: string;
    muxedId: string;
    routerContractId: string;
    muxedAddress: string;
    standard: string;
    routerLiveOnChain: boolean;
    routerLiveUntilLedger: number | null;
    routerExplorerUrl: string;
  };
  policyContract: {
    contractId: string;
    explorerUrl: string;
  };
  demoAccount: {
    publicKey: string;
    fundedViaFriendbot: boolean;
    friendbotTxHash: string | null;
    explorerAccountUrl: string;
    explorerTxUrl: string | null;
  } | null;
  error?: string;
}

interface DemoClientProps {
  mainnetPolicyContractId: string;
  testnetPolicyContractId: string;
  testnetRouterContractId: string | null;
  mainnetWasmHash: string | null;
}

export function DemoClient({
  mainnetPolicyContractId,
  testnetPolicyContractId,
  testnetRouterContractId,
  mainnetWasmHash,
}: DemoClientProps) {
  const wallets = useSyncExternalStore(
    subscribeNoop,
    getClientWallets,
    () => EMPTY_WALLETS,
  );
  const [connected, setConnected] = useState<ConnectedWallet | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [connectingId, setConnectingId] = useState<StellarWalletId | null>(null);

  const [handle, setHandle] = useState("@judge_demo");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<SandboxResult | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // CAP-71 Delegated Policy Builder state
  const [policyOwner, setPolicyOwner] = useState(DEFAULT_SAMPLE_OWNER);
  const [delegateAddress, setDelegateAddress] = useState(DEFAULT_SAMPLE_DELEGATE);
  const [maxSingleUsdc, setMaxSingleUsdc] = useState("25");
  const [dailyLimitUsdc, setDailyLimitUsdc] = useState("100");
  const [expiryOffsetSecs, setExpiryOffsetSecs] = useState<number>(7 * 24 * 60 * 60);
  const [baseNowUnix] = useState<number>(() => Math.floor(Date.now() / 1000));
  const [allowedRecipients, setAllowedRecipients] = useState<string[]>([]);
  const [recipientDraft, setRecipientDraft] = useState("");
  const [recipientError, setRecipientError] = useState<string | null>(null);

  const effectiveOwner = connected?.publicKey || policyOwner;
  const expiresAtUnix = expiryOffsetSecs === 0 ? 0 : baseNowUnix + expiryOffsetSecs;

  const delegatePreview = useMemo(
    () =>
      buildAuthorizeDelegatePreview(
        {
          contractId: testnetPolicyContractId,
          ownerAddress: effectiveOwner,
          delegateAddress,
          maxSingleUsdc,
          dailyLimitUsdc,
          expiresAtUnix,
          allowedRecipients,
        },
        baseNowUnix,
      ),
    [
      testnetPolicyContractId,
      effectiveOwner,
      delegateAddress,
      maxSingleUsdc,
      dailyLimitUsdc,
      expiresAtUnix,
      allowedRecipients,
      baseNowUnix,
    ],
  );

  function handleAddRecipient() {
    const candidate = recipientDraft.trim();
    if (allowedRecipients.length >= MAX_DELEGATE_ALLOWED_RECIPIENTS) {
      setRecipientError(
        `Maximum ${MAX_DELEGATE_ALLOWED_RECIPIENTS} recipients allowed on-chain.`,
      );
      return;
    }
    if (!StrKey.isValidEd25519PublicKey(candidate)) {
      setRecipientError("Enter a valid Stellar G... public key.");
      return;
    }
    if (allowedRecipients.includes(candidate)) {
      setRecipientError("That recipient is already in the allowlist.");
      return;
    }
    setAllowedRecipients((prev) => [...prev, candidate]);
    setRecipientDraft("");
    setRecipientError(null);
  }

  function handleRemoveRecipient(address: string) {
    setAllowedRecipients((prev) => prev.filter((item) => item !== address));
    setRecipientError(null);
  }

  async function copyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Clipboard unavailable in insecure contexts.
    }
  }

  async function runSandbox(opts: {
    provisionDemoAccount: boolean;
    walletAddress?: string;
    passkeyCredentialId?: string;
  }) {
    setLoading(true);
    setWalletError(null);
    try {
      const res = await fetch("/api/demo/testnet-sandbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle: handle.trim() || "@judge_demo",
          walletAddress: opts.walletAddress,
          passkeyCredentialId: opts.passkeyCredentialId,
          provisionDemoAccount: opts.provisionDemoAccount,
        }),
      });
      const json = (await res.json()) as SandboxResult;
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Sandbox request failed");
      }
      setResult(json);
      return json;
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : "Sandbox failed");
      return null;
    } finally {
      setLoading(false);
    }
  }

  async function handleConnect(id: StellarWalletId) {
    setConnectingId(id);
    setWalletError(null);
    try {
      if (id === "passkey-demo") {
        const cred = await createPasskeyCredential(handle);
        const sandbox = await runSandbox({
          provisionDemoAccount: true,
          passkeyCredentialId: cred.credentialId,
        });
        if (sandbox?.demoAccount?.publicKey) {
          setConnected({
            id: "passkey-demo",
            name:
              cred.attestationMode === "webauthn-p256"
                ? "Seedless Passkey (WebAuthn P-256)"
                : "Seedless Passkey (Demo P-256)",
            publicKey: sandbox.demoAccount.publicKey,
            network: "TESTNET",
            passkeyCredentialId: cred.credentialId,
          });
        }
        return;
      }

      let wallet: ConnectedWallet;
      if (id === "varial") {
        wallet = await connectVarialWallet("TESTNET");
      } else if (id === "metamask-stellar") {
        wallet = await connectMetaMaskStellar("TESTNET");
      } else {
        wallet = await connectLobstrWallet("TESTNET");
      }
      setConnected(wallet);
      await runSandbox({
        provisionDemoAccount: false,
        walletAddress: wallet.publicKey,
      });
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : "Connection failed");
    } finally {
      setConnectingId(null);
    }
  }

  return (
    <div className="mx-auto max-w-[1200px] px-4 pb-24 pt-10 sm:px-8">
      {/* Header & SEP-55 Verified Source Banner */}
      <div className="rounded-3xl border border-ink-900/10 bg-white/85 p-6 shadow-sm backdrop-blur-md sm:p-10">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-600/20 bg-emerald-50 px-3.5 py-1 text-xs font-semibold text-emerald-800">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            SEP-55 Verified Source · Protocol 30 (&ldquo;Bell&rdquo;)
          </span>
          <span className="inline-flex items-center rounded-full border border-ink-900/10 bg-ink-900/5 px-3 py-1 text-xs font-medium text-ink-700">
            soroban-sdk 30.0.0 · wasm32v1-none ≤ 128 KB
          </span>
          <a
            href="https://github.com/tella-cash/S_tella_R/actions/workflows/ci.yml"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center rounded-full border border-blue-600/20 bg-blue-50 px-3 py-1 text-xs font-medium text-blue-800 hover:bg-blue-100"
          >
            SLSA Provenance CI ↗
          </a>
        </div>

        <h1 className="mt-5 font-display text-3xl font-semibold tracking-tight text-ink-900 sm:text-5xl">
          Protocol 30 Interactive Sandbox
        </h1>
        <p className="mt-3 max-w-3xl text-base leading-relaxed text-ink-700 sm:text-lg">
          Test Tella&apos;s Protocol 30 smart contracts in 15 seconds with zero
          wallet setup: connect <strong>Varial (Freighter)</strong>,{" "}
          <strong>MetaMask Stellar</strong>, or mint a{" "}
          <strong>Seedless WebAuthn Passkey (CAP-0051)</strong> with live
          Testnet funding and a deterministic{" "}
          <strong>CAP-0084 (`W...`) muxed-contract deposit address</strong>.
        </p>

        {/* Live Contract Grid */}
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          <ContractPill
            label="Mainnet tella-policy (Live)"
            id={mainnetPolicyContractId}
            href={`https://stellar.expert/explorer/public/contract/${mainnetPolicyContractId}`}
            sub={mainnetWasmHash ? `WASM ${mainnetWasmHash.slice(0, 12)}…` : "CAP-71 + Freeze"}
          />
          <ContractPill
            label="Testnet tella-policy (Live)"
            id={testnetPolicyContractId}
            href={`https://stellar.expert/explorer/testnet/contract/${testnetPolicyContractId}`}
            sub="Spend caps · Timelock · Delegates"
          />
          <ContractPill
            label="Testnet tella-deposit-router (CAP-0084)"
            id={testnetRouterContractId ?? "Deploying to Testnet"}
            href={
              testnetRouterContractId
                ? `https://stellar.expert/explorer/testnet/contract/${testnetRouterContractId}`
                : undefined
            }
            sub="1 contract → 1M W... deposit addresses"
          />
        </div>
      </div>

      {/* Interactive 2-column Workspace */}
      <div className="mt-8 grid gap-6 lg:grid-cols-12">
        {/* Column 1: Stellar Wallets Kit + Seedless Passkey */}
        <section className="rounded-3xl border border-ink-900/10 bg-white p-6 shadow-sm lg:col-span-5">
          <h2 className="font-display text-xl font-semibold text-ink-900">
            1. Connect Wallet or Seedless Passkey
          </h2>
          <p className="mt-1.5 text-sm text-ink-600">
            Supports 2026 Stellar browser signers or 1-tap sponsored Testnet
            passkey onboarding.
          </p>

          <div className="mt-4">
            <label
              htmlFor="tella-handle"
              className="block text-xs font-semibold uppercase tracking-wider text-ink-500"
            >
              Telegram / WhatsApp Handle
            </label>
            <input
              id="tella-handle"
              type="text"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="@judge_demo"
              className="mt-1.5 w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3.5 py-2.5 text-sm font-medium text-ink-900 outline-none focus:border-blue-600"
            />
          </div>

          <div className="mt-4 space-y-2.5">
            {wallets.map((w) => {
              const isBusy = connectingId === w.id;
              return (
                <button
                  key={w.id}
                  type="button"
                  disabled={loading || connectingId !== null}
                  onClick={() => handleConnect(w.id)}
                  className={`flex w-full items-start justify-between gap-3 rounded-2xl border p-3.5 text-left transition ${
                    w.id === "passkey-demo"
                      ? "border-blue-600/30 bg-blue-50/70 hover:bg-blue-50"
                      : "border-ink-900/10 bg-white hover:border-ink-900/25"
                  } disabled:opacity-60`}
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-ink-900">
                        {w.name}
                      </span>
                      <span className="rounded-full bg-ink-900/5 px-2 py-0.5 text-[11px] font-medium text-ink-700">
                        {isBusy ? "Connecting…" : w.badge}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-ink-600">
                      {w.subtitle}
                    </p>
                  </div>
                  <span className="mt-1 text-xs font-semibold text-blue-700">
                    {w.id === "passkey-demo" ? "Run →" : "Connect"}
                  </span>
                </button>
              );
            })}
          </div>

          {walletError && (
            <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
              {walletError}
            </div>
          )}

          {connected && (
            <div className="mt-4 rounded-2xl border border-emerald-600/20 bg-emerald-50/70 p-3.5">
              <p className="text-xs font-semibold text-emerald-900">
                Connected: {connected.name} ({connected.network})
              </p>
              <p className="mt-1 break-all font-mono text-[11px] text-emerald-800">
                {connected.publicKey}
              </p>
              {connected.passkeyCredentialId && (
                <p className="mt-1 break-all font-mono text-[11px] text-emerald-700">
                  Passkey ID: {connected.passkeyCredentialId}
                </p>
              )}
            </div>
          )}
        </section>

        {/* Column 2: Protocol 30 CAP-0084 Muxed Address + Live RPC Proof */}
        <section className="rounded-3xl border border-ink-900/10 bg-white p-6 shadow-sm lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-semibold text-ink-900">
                2. Protocol 30 CAP-0084 Muxed Deposit Address
              </h2>
              <p className="mt-1 text-sm text-ink-600">
                One deployed router contract generates a unique zero-reserve{" "}
                <code className="rounded bg-ink-900/5 px-1.5 py-0.5 text-xs">
                  W...
                </code>{" "}
                deposit address for every Telegram or WhatsApp user.
              </p>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() =>
                runSandbox({
                  provisionDemoAccount: false,
                  walletAddress: connected?.publicKey,
                })
              }
              className="rounded-full bg-ink-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-ink-800 disabled:opacity-60"
            >
              {loading ? "Querying RPC…" : "Generate W... Address"}
            </button>
          </div>

          {result ? (
            <div className="mt-5 space-y-4">
              <div className="rounded-2xl border border-blue-600/20 bg-blue-50/50 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-blue-900">
                    CAP-0084 Muxed Contract Address (69 chars)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      copyText("muxed", result.muxedDeposit.muxedAddress)
                    }
                    className="rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-blue-800 shadow-xs ring-1 ring-blue-600/15"
                  >
                    {copiedField === "muxed" ? "Copied ✓" : "Copy W..."}
                  </button>
                </div>
                <p className="mt-2 break-all font-mono text-xs font-semibold text-ink-900 sm:text-sm">
                  {result.muxedDeposit.muxedAddress}
                </p>
                <div className="mt-3 grid gap-2 text-xs text-ink-700 sm:grid-cols-2">
                  <div>
                    <span className="text-ink-500">Handle:</span>{" "}
                    <strong>{result.muxedDeposit.userIdentifier}</strong>
                  </div>
                  <div>
                    <span className="text-ink-500">u64 muxed_id:</span>{" "}
                    <code className="font-mono">{result.muxedDeposit.muxedId}</code>
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-ink-900/10 bg-surface-50 p-4 text-xs">
                  <p className="font-semibold text-ink-900">
                    Live Stellar RPC Verification
                  </p>
                  <p className="mt-1.5 text-ink-700">
                    Protocol: <strong>v{result.protocolVersion}</strong> (
                    {result.captiveCoreVersion})
                  </p>
                  <p className="mt-1 text-ink-700">
                    Latest Ledger: <strong>#{result.latestLedger}</strong>
                  </p>
                  <p className="mt-1 text-ink-700">
                    Router On-Chain:{" "}
                    <strong>
                      {result.muxedDeposit.routerLiveOnChain
                        ? `Verified (TTL ledger ${result.muxedDeposit.routerLiveUntilLedger})`
                        : "Checked"}
                    </strong>
                  </p>
                </div>

                <div className="rounded-2xl border border-ink-900/10 bg-surface-50 p-4 text-xs">
                  <p className="font-semibold text-ink-900">
                    Sponsored Testnet Sandbox Account
                  </p>
                  {result.demoAccount ? (
                    <>
                      <p className="mt-1.5 break-all font-mono text-[11px] text-ink-700">
                        {result.demoAccount.publicKey}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <a
                          href={result.demoAccount.explorerAccountUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold text-blue-700 underline"
                        >
                          View Account ↗
                        </a>
                        {result.demoAccount.explorerTxUrl && (
                          <a
                            href={result.demoAccount.explorerTxUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-semibold text-emerald-700 underline"
                          >
                            Friendbot Tx ↗
                          </a>
                        )}
                      </div>
                    </>
                  ) : (
                    <p className="mt-1.5 text-ink-600">
                      Click <strong>Seedless Passkey (CAP-0051)</strong> on the
                      left to provision &amp; fund a live Testnet account in one
                      tap.
                    </p>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-5 rounded-2xl border border-dashed border-ink-900/15 bg-surface-50/70 p-6 text-center text-sm text-ink-600">
              Click <strong>Seedless Passkey (CAP-0051)</strong> on the left or{" "}
              <strong>Generate W... Address</strong> above to query live Stellar
              Protocol 30 Testnet RPC and derive your deterministic muxed
              deposit address.
            </div>
          )}

          {/* Terminal CLI & CAP-71 Quick Reference */}
          <div className="mt-6 rounded-2xl bg-ink-900 p-4 text-surface-50">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wider text-surface-50/70">
                Terminal CLI &amp; CAP-71 Delegated Policy Verification
              </p>
              <button
                type="button"
                onClick={() =>
                  copyText(
                    "cli",
                    `pnpm tella status\npnpm tella muxed --user ${handle.trim() || "@judge_demo"}\npnpm tella send --to ${handle.trim() || "@judge_demo"} --usdc 5 --dry-run`,
                  )
                }
                className="rounded-md bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/20"
              >
                {copiedField === "cli" ? "Copied ✓" : "Copy commands"}
              </button>
            </div>
            <pre className="mt-2.5 overflow-x-auto font-mono text-xs leading-relaxed text-emerald-300">
{`pnpm verify:all
pnpm tella status
pnpm tella muxed --user ${handle.trim() || "@judge_demo"}
pnpm tella send --to ${handle.trim() || "@judge_demo"} --usdc 5 --dry-run`}
            </pre>
          </div>
        </section>
      </div>

      {/* Section 3: Live CAP-71 Delegated-Policy Builder & XDR Inspector */}
      <section className="mt-8 rounded-3xl border border-ink-900/10 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <span className="inline-flex items-center rounded-full border border-purple-600/20 bg-purple-50 px-3 py-1 text-xs font-semibold text-purple-800">
              CAP-71 Delegated Policy · Soroban XDR Inspector
            </span>
            <h2 className="mt-2 font-display text-2xl font-semibold text-ink-900">
              3. CAP-71 Delegated Policy Builder &amp; XDR Inspector
            </h2>
            <p className="mt-1 max-w-3xl text-sm text-ink-600">
              Configure a bounded <code className="rounded bg-ink-900/5 px-1.5 py-0.5 text-xs">authorize_delegate</code>{" "}
              policy for AI agents or trusted delegates and inspect the exact Soroban{" "}
              <code className="rounded bg-ink-900/5 px-1.5 py-0.5 text-xs">ScVal</code> arguments,
              base64 operation XDR, and on-chain safety invariants.
            </p>
          </div>
        </div>

        <div className="mt-6 grid gap-6 lg:grid-cols-12">
          {/* Builder Controls */}
          <div className="space-y-4 lg:col-span-5">
            <div>
              <label
                htmlFor="cap71-owner"
                className="block text-xs font-semibold uppercase tracking-wider text-ink-500"
              >
                Owner Address (G...)
              </label>
              <input
                id="cap71-owner"
                type="text"
                value={effectiveOwner}
                onChange={(e) => setPolicyOwner(e.target.value)}
                disabled={Boolean(connected?.publicKey)}
                className="mt-1 w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3 py-2 font-mono text-xs text-ink-900 outline-none focus:border-blue-600 disabled:opacity-70"
              />
            </div>

            <div>
              <label
                htmlFor="cap71-delegate"
                className="block text-xs font-semibold uppercase tracking-wider text-ink-500"
              >
                Delegate Address (G...)
              </label>
              <input
                id="cap71-delegate"
                type="text"
                value={delegateAddress}
                onChange={(e) => setDelegateAddress(e.target.value)}
                placeholder="G..."
                className="mt-1 w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3 py-2 font-mono text-xs text-ink-900 outline-none focus:border-blue-600"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="cap71-max-single"
                  className="block text-xs font-semibold uppercase tracking-wider text-ink-500"
                >
                  Single-Tx Cap (USDC)
                </label>
                <input
                  id="cap71-max-single"
                  type="text"
                  inputMode="decimal"
                  value={maxSingleUsdc}
                  onChange={(e) => setMaxSingleUsdc(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3 py-2 text-sm font-medium text-ink-900 outline-none focus:border-blue-600"
                />
              </div>
              <div>
                <label
                  htmlFor="cap71-daily-limit"
                  className="block text-xs font-semibold uppercase tracking-wider text-ink-500"
                >
                  24h Daily Cap (USDC)
                </label>
                <input
                  id="cap71-daily-limit"
                  type="text"
                  inputMode="decimal"
                  value={dailyLimitUsdc}
                  onChange={(e) => setDailyLimitUsdc(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3 py-2 text-sm font-medium text-ink-900 outline-none focus:border-blue-600"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="cap71-expiry"
                className="block text-xs font-semibold uppercase tracking-wider text-ink-500"
              >
                Delegation Expiry
              </label>
              <select
                id="cap71-expiry"
                value={expiryOffsetSecs}
                onChange={(e) => setExpiryOffsetSecs(Number(e.target.value))}
                className="mt-1 w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3 py-2 text-sm font-medium text-ink-900 outline-none focus:border-blue-600"
              >
                {EXPIRY_PRESETS.map((preset) => (
                  <option key={preset.label} value={preset.seconds}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor="cap71-recipient"
                  className="block text-xs font-semibold uppercase tracking-wider text-ink-500"
                >
                  Allowed Recipients (Optional Allowlist)
                </label>
                <span className="text-xs font-medium text-ink-500">
                  {allowedRecipients.length} / {MAX_DELEGATE_ALLOWED_RECIPIENTS} max
                </span>
              </div>
              <div className="mt-1 flex gap-2">
                <input
                  id="cap71-recipient"
                  type="text"
                  value={recipientDraft}
                  onChange={(e) => {
                    setRecipientDraft(e.target.value);
                    setRecipientError(null);
                  }}
                  disabled={allowedRecipients.length >= MAX_DELEGATE_ALLOWED_RECIPIENTS}
                  placeholder="Add recipient G... address"
                  className="min-w-0 flex-1 rounded-xl border border-ink-900/15 bg-surface-50 px-3 py-2 font-mono text-xs text-ink-900 outline-none focus:border-blue-600 disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={handleAddRecipient}
                  disabled={
                    !recipientDraft.trim() ||
                    allowedRecipients.length >= MAX_DELEGATE_ALLOWED_RECIPIENTS
                  }
                  className="rounded-xl bg-ink-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-ink-800 disabled:opacity-40"
                >
                  Add
                </button>
              </div>
              {recipientError && (
                <p className="mt-1 text-xs text-red-700">{recipientError}</p>
              )}
              {allowedRecipients.length > 0 && (
                <ul className="mt-2 space-y-1.5">
                  {allowedRecipients.map((addr) => (
                    <li
                      key={addr}
                      className="flex items-center justify-between gap-2 rounded-lg border border-ink-900/10 bg-surface-50 px-2.5 py-1.5 text-xs"
                    >
                      <span className="truncate font-mono text-ink-800">{addr}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveRecipient(addr)}
                        className="shrink-0 font-semibold text-red-700 hover:underline"
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* XDR & Invariant Inspector */}
          <div className="space-y-4 lg:col-span-7">
            {delegatePreview.ok ? (
              <>
                <div className="rounded-2xl border border-ink-900/10 bg-surface-50 p-4">
                  <p className="text-xs font-semibold uppercase tracking-wider text-ink-500">
                    Soroban Arguments — authorize_delegate
                  </p>
                  <div className="mt-3 space-y-2">
                    {delegatePreview.args.map((arg) => (
                      <div
                        key={arg.name}
                        className="rounded-xl border border-ink-900/10 bg-white p-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <code className="font-semibold text-ink-900">{arg.name}</code>
                          <span className="rounded bg-ink-900/5 px-1.5 py-0.5 font-mono text-[11px] text-ink-600">
                            {arg.sorobanType}
                          </span>
                        </div>
                        <p className="mt-1 break-all font-mono text-[11px] text-ink-700">
                          {arg.displayValue}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-2xl bg-ink-900 p-4 text-surface-50">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold uppercase tracking-wider text-surface-50/70">
                      InvokeHostFunction Operation XDR (Base64)
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          copyText("cap71-xdr", delegatePreview.operationXdrBase64)
                        }
                        className="rounded-md bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/20"
                      >
                        {copiedField === "cap71-xdr" ? "Copied XDR ✓" : "Copy XDR"}
                      </button>
                      <button
                        type="button"
                        onClick={() => copyText("cap71-cli", delegatePreview.cliCommand)}
                        className="rounded-md bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/20"
                      >
                        {copiedField === "cap71-cli" ? "Copied CLI ✓" : "Copy CLI"}
                      </button>
                    </div>
                  </div>
                  <p className="mt-2 break-all font-mono text-[11px] leading-relaxed text-emerald-300">
                    {delegatePreview.operationXdrBase64}
                  </p>
                </div>

                <div className="rounded-2xl border border-emerald-600/20 bg-emerald-50/60 p-4">
                  <p className="text-xs font-semibold uppercase tracking-wider text-emerald-900">
                    Verified On-Chain Safety Invariants
                  </p>
                  <ul className="mt-2 space-y-1 text-xs text-emerald-900">
                    {delegatePreview.invariants.map((inv) => (
                      <li key={inv}>✓ {inv}</li>
                    ))}
                  </ul>
                </div>
              </>
            ) : (
              <div className="rounded-2xl border border-red-200 bg-red-50 p-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-red-900">
                  Fix policy validation issues to build XDR
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-red-800">
                  {delegatePreview.errors.map((err) => (
                    <li key={err}>{err}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

function ContractPill({
  label,
  id,
  href,
  sub,
}: {
  label: string;
  id: string;
  href?: string;
  sub: string;
}) {
  return (
    <div className="rounded-2xl border border-ink-900/10 bg-surface-50/80 p-3.5">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
        {label}
      </p>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1 block truncate font-mono text-xs font-semibold text-blue-700 hover:underline"
          title={id}
        >
          {id} ↗
        </a>
      ) : (
        <p className="mt-1 truncate font-mono text-xs font-semibold text-ink-800">
          {id}
        </p>
      )}
      <p className="mt-1 text-[11px] text-ink-600">{sub}</p>
    </div>
  );
}
