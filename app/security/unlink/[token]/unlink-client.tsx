"use client";

import type { ReturnTarget } from "@/lib/messaging/return-link";
import { useState } from "react";
import { startAuthentication, browserSupportsWebAuthn } from "@simplewebauthn/browser";

type Stage =
  | { kind: "form" }
  | { kind: "working" }
  | { kind: "done" }
  | { kind: "error"; message: string };

/** Confirm an unlink with a passkey (preferred) or the PIN. */
export function UnlinkClient({
  token,
  channelLabel,
  hasPin,
  hasPasskey,
  returnTo,
}: {
  token: string;
  channelLabel: string;
  hasPin: boolean;
  hasPasskey: boolean;
  returnTo: ReturnTarget;
}) {
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [pin, setPin] = useState("");

  const canUsePasskey = hasPasskey && browserSupportsWebAuthn();

  async function post(body: Record<string, unknown>) {
    const res = await fetch("/api/security/unlink", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, ...body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? "That didn't work.");
    return data;
  }

  async function withPin() {
    if (pin.length < 4) {
      setStage({ kind: "error", message: "Enter your PIN." });
      return;
    }
    setStage({ kind: "working" });
    try {
      await post({ pin });
      setStage({ kind: "done" });
    } catch (err) {
      setStage({ kind: "error", message: (err as Error).message });
    }
  }

  async function withPasskey() {
    setStage({ kind: "working" });
    try {
      const options = await fetch("/api/security/unlink/options", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      }).then((r) => r.json());

      const assertion = await startAuthentication({ optionsJSON: options });
      await post({ assertion });
      setStage({ kind: "done" });
    } catch (err) {
      setStage({ kind: "error", message: (err as Error).message });
    }
  }

  return (
    <div className="overflow-hidden rounded-[28px] border border-ink-200/70 bg-surface-0 shadow-card">
      <div className="px-7 pt-8 pb-2">
        <div className="text-[11px] font-medium uppercase tracking-[0.2em] text-ink-400">
          Linked channels
        </div>
        <h1 className="mt-4 font-display text-3xl text-ink-900">Unlink {channelLabel}</h1>
      </div>

      <div className="space-y-4 px-7 pb-7 pt-4">
        {stage.kind === "done" ? (
          <>
            <p className="text-sm leading-relaxed text-ink-900">
              ✅ {channelLabel} is no longer linked to your tella account.
            </p>
            <p className="text-sm leading-relaxed text-ink-500">
              {returnTo.url ? (
                <>
                  Head back to{" "}
                  <a
                    href={returnTo.url}
                    className="font-medium text-accent-600 underline underline-offset-4"
                  >
                    {returnTo.label}
                  </a>{" "}
                  to carry on.
                </>
              ) : (
                "Your other linked channels keep working as before."
              )}
            </p>
          </>
        ) : (
          <>
            <p className="text-sm leading-relaxed text-ink-500">
              Messages from {channelLabel} will stop reaching your account. Your
              other linked channels keep working. Confirm it&apos;s you to continue.
            </p>

            {stage.kind === "error" && (
              <p className="text-sm text-red-600" role="alert">
                {stage.message}
              </p>
            )}

            {canUsePasskey && (
              <button
                onClick={withPasskey}
                disabled={stage.kind === "working"}
                className="w-full rounded-2xl bg-accent-500 px-6 py-4 text-base font-medium text-white transition-all hover:bg-accent-600 active:scale-[0.98] disabled:opacity-60"
              >
                Confirm with Face ID or fingerprint
              </button>
            )}

            {hasPin && (
              <div className="space-y-2">
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="Your PIN"
                  aria-label="Your PIN"
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                  className="w-full rounded-2xl border border-ink-200 bg-surface-50 px-4 py-3.5 text-center text-lg tracking-[0.3em] text-ink-900 outline-none focus:border-accent-500"
                />
                <button
                  onClick={withPin}
                  disabled={stage.kind === "working"}
                  className="w-full rounded-2xl border border-ink-200 px-6 py-3.5 text-sm font-medium text-ink-900 transition-colors hover:bg-surface-50 disabled:opacity-60"
                >
                  {stage.kind === "working" ? "Checking…" : "Confirm with PIN"}
                </button>
              </div>
            )}

            {!hasPin && !hasPasskey && (
              <p className="text-sm leading-relaxed text-ink-500">
                This account has no PIN or passkey set, so a channel can&apos;t be
                unlinked from here.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
