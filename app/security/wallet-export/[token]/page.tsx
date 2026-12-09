"use client";

import { useState } from "react";
import { useParams } from "next/navigation";

export default function WalletExportPage() {
  const params = useParams<{ token: string }>();
  const [authMethod, setAuthMethod] = useState<"passkey" | "pin">("passkey");
  const [pin, setPin] = useState("");
  const [status, setStatus] = useState<string>("Verify with Passkey or PIN to reveal your out-of-band backup.");
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleExport() {
    setBusy(true);
    setStatus("Verifying single-use security token and account freeze status...");
    try {
      const res = await fetch("/api/security/wallet-export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: params.token,
          authMethod,
          pin: authMethod === "pin" ? pin : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.error || "Export blocked. Verify token validity and ensure account is not frozen.");
        return;
      }
      setRevealedSecret(data.backupMaterial ?? null);
      setStatus("Backup unlocked. Store offline and never paste into Telegram or WhatsApp.");
    } catch {
      setStatus("Network error while verifying security token.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-lg p-6 space-y-4">
      <h1 className="text-2xl font-semibold">Out-of-Band Wallet Backup (SEP-0005)</h1>
      <p className="text-sm text-neutral-600">
        Single-use security link. Secret material is never sent to Telegram or WhatsApp chat logs.
      </p>
      <div className="flex gap-2">
        <button type="button" onClick={() => setAuthMethod("passkey")} className="border px-3 py-1 rounded">
          WebAuthn Passkey
        </button>
        <button type="button" onClick={() => setAuthMethod("pin")} className="border px-3 py-1 rounded">
          Account PIN
        </button>
      </div>
      {authMethod === "pin" && (
        <input
          type="password"
          inputMode="numeric"
          placeholder="Enter PIN"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          className="w-full border rounded px-3 py-2"
        />
      )}
      <button type="button" disabled={busy} onClick={handleExport} className="bg-black text-white px-4 py-2 rounded">
        {busy ? "Verifying..." : "Unlock Backup"}
      </button>
      <p role="status" className="text-sm">{status}</p>
      {revealedSecret && (
        <pre className="p-3 bg-neutral-100 rounded text-xs break-all select-all">{revealedSecret}</pre>
      )}
    </main>
  );
}
