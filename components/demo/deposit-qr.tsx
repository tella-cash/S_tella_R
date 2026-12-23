"use client";

import { useEffect, useState } from "react";
import { depositQrSvg } from "@/lib/wallet/deposit-qr";

/**
 * Scannable QR code for a deposit address, generated in the browser (#96).
 * The SVG is produced locally by the `qrcode` package from the address string
 * only, so there are no external requests and no markup from outside.
 */
export function DepositQr({ address, size = 168 }: { address: string; size?: number }) {
  // Keyed by the address it was made for, so a new address never shows the
  // previous code while its own is being generated.
  const [qr, setQr] = useState<{ address: string; svg: string | null; failed: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    depositQrSvg(address)
      .then((markup) => {
        if (!cancelled) setQr({ address, svg: markup, failed: false });
      })
      .catch(() => {
        if (!cancelled) setQr({ address, svg: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [address]);

  const current = qr?.address === address ? qr : null;
  const svg = current?.svg ?? null;
  const failed = current?.failed ?? false;

  const label = `QR code for deposit address ${address}`;

  if (failed) {
    return (
      <p className="text-xs text-ink-500" role="status">
        QR code unavailable. Copy the address instead.
      </p>
    );
  }

  return (
    <div
      role="img"
      aria-label={label}
      title={label}
      className="shrink-0 overflow-hidden rounded-xl bg-white p-1 ring-1 ring-ink-900/10"
      style={{ width: size, height: size }}
      // Markup generated locally from the address by the qrcode library.
      dangerouslySetInnerHTML={svg ? { __html: svg.replace("<svg ", '<svg aria-hidden="true" focusable="false" width="100%" height="100%" ') } : undefined}
    />
  );
}
