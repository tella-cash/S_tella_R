"use client";

import { useState } from "react";
import { signTransactionXdr, type ConnectedWallet } from "@/lib/wallet/wallets-kit";

const FIELDS = [
  { name: "maxSingleUsdc", label: "Single-transfer cap (USDC, 0 = none)" },
  { name: "dailyLimitUsdc", label: "Rolling 24h cap (USDC, 0 = none)" },
  { name: "holdThresholdUsdc", label: "Hold transfers from (USDC, 0 = never)" },
  { name: "holdDurationSecs", label: "Hold duration (seconds)" },
] as const;

type Inputs = Record<(typeof FIELDS)[number]["name"], string>;

type Phase = "idle" | "preparing" | "signing" | "submitting";

const BUTTON_TEXT: Record<Phase, string> = {
  idle: "Sign & submit set_policy",
  preparing: "Preparing on Testnet…",
  signing: "Approve in your wallet…",
  submitting: "Submitting to Testnet…",
};

interface PreparedPolicy {
  xdr: string;
  networkPassphrase: string;
}

interface SubmittedPolicy {
  txHash: string;
  confirmed: boolean;
  explorerTxUrl: string;
}

interface Failure {
  message: string;
  /** Set when the transaction reached Testnet and failed there. */
  explorerTxUrl?: string;
}

class SandboxError extends Error {
  constructor(message: string, readonly explorerTxUrl?: string) {
    super(message);
  }
}

async function callSandbox<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/demo/testnet-sandbox", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as T & { ok: boolean; error?: string; explorerTxUrl?: string };
  if (!res.ok || !json.ok) {
    throw new SandboxError(json.error || "Sandbox request failed", json.explorerTxUrl);
  }
  return json;
}

/**
 * Sets a real Testnet spend policy from the connected wallet (#102): the
 * server prepares the transaction, the wallet signs it, the server submits it.
 */
export function SetPolicyPanel({ connected }: { connected: ConnectedWallet | null }) {
  const [inputs, setInputs] = useState<Inputs>({
    maxSingleUsdc: "50",
    dailyLimitUsdc: "200",
    holdThresholdUsdc: "100",
    holdDurationSecs: "86400",
  });
  const [phase, setPhase] = useState<Phase>("idle");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [submitted, setSubmitted] = useState<SubmittedPolicy | null>(null);

  const busy = phase !== "idle";
  const canSign = connected !== null && connected.id !== "passkey-demo";

  async function submit() {
    if (!connected || !canSign) return;
    setFailure(null);
    setSubmitted(null);
    try {
      setPhase("preparing");
      const prepared = await callSandbox<PreparedPolicy>({
        action: "prepare_set_policy",
        walletAddress: connected.publicKey,
        ...inputs,
      });
      setPhase("signing");
      const signedXdr = await signTransactionXdr(
        connected.id,
        prepared.xdr,
        prepared.networkPassphrase,
        { address: connected.publicKey },
      );
      setPhase("submitting");
      setSubmitted(
        await callSandbox<SubmittedPolicy>({ action: "submit_set_policy", signedXdr }),
      );
    } catch (err) {
      setFailure({
        message: err instanceof Error ? err.message : "Setting the policy failed",
        explorerTxUrl: err instanceof SandboxError ? err.explorerTxUrl : undefined,
      });
    } finally {
      setPhase("idle");
    }
  }

  return (
    <section className="mt-6 rounded-3xl border border-ink-900/10 bg-white/90 p-6 shadow-xs">
      <h2 className="text-base font-semibold text-ink-900">
        Set a live Testnet spend policy from your wallet
      </h2>
      <p className="mt-0.5 text-xs text-ink-600">
        Signs a real <code>set_policy</code> call on the Testnet{" "}
        <code>tella-policy</code> contract with your connected wallet. It replaces
        any policy, including a guardian, that this account already set there.
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {FIELDS.map(({ name, label }) => (
          <label key={name} className="block">
            <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">
              {label}
            </span>
            <input
              type="text"
              inputMode={name === "holdDurationSecs" ? "numeric" : "decimal"}
              value={inputs[name]}
              disabled={busy}
              onChange={(e) => setInputs((prev) => ({ ...prev, [name]: e.target.value }))}
              className="mt-1.5 w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3.5 py-2.5 font-mono text-xs text-ink-900 outline-none focus:border-blue-600 disabled:opacity-60"
            />
          </label>
        ))}
      </div>

      <button
        type="button"
        onClick={submit}
        disabled={!canSign || busy}
        className="mt-4 rounded-full bg-ink-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-ink-800 disabled:opacity-60"
      >
        {BUTTON_TEXT[phase]}
      </button>
      {!canSign && (
        <p className="mt-2 text-xs text-ink-600">
          {connected
            ? "The seedless passkey demo can't sign transactions. Connect Varial, MetaMask Stellar or LOBSTR to continue."
            : "Connect Varial, MetaMask Stellar or LOBSTR above to continue."}
        </p>
      )}

      <div aria-live="polite">
        {failure && (
          <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
            {failure.message}
            {failure.explorerTxUrl && (
              <>
                {" "}
                <a
                  href={failure.explorerTxUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold underline"
                >
                  View on Stellar Expert ↗
                </a>
              </>
            )}
          </div>
        )}
        {submitted && (
          <div className="mt-4 rounded-2xl border border-emerald-600/20 bg-emerald-50/70 p-3.5 text-xs text-emerald-900">
            <p className="font-semibold">
              {submitted.confirmed
                ? "Policy set on Testnet"
                : "Submitted, but not confirmed yet. Check the transaction on Stellar Expert."}
            </p>
            <a
              href={submitted.explorerTxUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 block break-all font-mono text-[11px] text-blue-700 underline"
            >
              {submitted.txHash} ↗
            </a>
          </div>
        )}
      </div>
    </section>
  );
}
