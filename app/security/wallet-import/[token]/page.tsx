"use client";

import { useState } from "react";
import { useParams } from "next/navigation";

export default function WalletImportPage() {
  const params = useParams<{ token: string }>();
  const [material, setMaterial] = useState("");
  const [pin, setPin] = useState("");
  const [status, setStatus] = useState("Enter a 12/24-word SEP-0005 recovery phrase or Stellar S... secret key.");
  const [busy, setBusy] = useState(false);

  async function handleImport() {
    setBusy(true);
    setStatus("Validating key material, encrypting with AES-256-GCM, and checking Circle USDC trustline...");
    try {
      const res = await fetch("/api/security/wallet-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: params.token,
          keyMaterial: material.trim(),
          pin,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.error || "Import failed. Check your recovery phrase or secret key.");
        return;
      }
      setMaterial("");
      setStatus(`Wallet imported (${data.publicKey ?? "verified"}) and Circle USDC trustline ensured.`);
    } catch {
      setStatus("Network error while importing wallet.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-lg p-6 space-y-4">
      <h1 className="text-2xl font-semibold">Import Existing Stellar Wallet (SEP-0005)</h1>
      <p className="text-sm text-neutral-600">
        Your recovery phrase or secret key is envelope-encrypted at rest (AES-256-GCM) and never echoed to chat webhooks.
      </p>
      <textarea
        rows={3}
        placeholder="12/24-word SEP-0005 recovery phrase or S... secret key"
        value={material}
        onChange={(e) => setMaterial(e.target.value)}
        className="w-full border rounded p-2 font-mono text-sm"
      />
      <input
        type="password"
        inputMode="numeric"
        placeholder="Confirm PIN"
        value={pin}
        onChange={(e) => setPin(e.target.value)}
        className="w-full border rounded px-3 py-2"
      />
      <button type="button" disabled={busy} onClick={handleImport} className="bg-black text-white px-4 py-2 rounded">
        {busy ? "Importing..." : "Import Wallet"}
      </button>
      <p role="status" className="text-sm">{status}</p>
    </main>
  );
}
