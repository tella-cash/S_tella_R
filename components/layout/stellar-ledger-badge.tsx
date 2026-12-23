"use client";

import { useEffect, useRef, useState } from "react";
import {
  LEDGER_BADGE_TIMEOUT_MS,
  LEDGER_PART_WIDTH_CH,
  ledgerBadgeLedgerPart,
  ledgerBadgePrefix,
  ledgerBadgeStateFromHealth,
  type LedgerBadgeState,
} from "@/lib/wallet/ledger-badge";

const HEALTH_PATH = "/api/health/stellar";

/**
 * A subtle live status pill for the footer: "Stellar Mainnet · Protocol 30 ·
 * Ledger #…", linking to the health JSON (#99).
 *
 * - Lazy: the request starts only once the footer is near the viewport.
 * - No layout shift: the ledger part sits in a fixed-width slot (the footer
 *   row is monospace, so `ch` is exact), and every state (loading, live,
 *   offline) renders in the same box.
 * - No hydration warnings: the server and the first client render both show
 *   the loading text, which depends only on the `networkLabel` prop; the
 *   live value arrives after mount.
 * - Slow or offline RPC: the request is aborted after a few seconds and the
 *   pill says "Ledger offline" instead of spinning forever.
 */
export function StellarLedgerBadge({ networkLabel }: { networkLabel: string }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const [state, setState] = useState<LedgerBadgeState>({ kind: "loading" });

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unmounted = false;
    let started = false;

    const load = () => {
      if (started) return;
      started = true;
      // A slow RPC check is cut off; the abort lands in catch and reads as offline.
      timer = setTimeout(() => controller.abort(), LEDGER_BADGE_TIMEOUT_MS);
      fetch(HEALTH_PATH, { signal: controller.signal, cache: "no-store" })
        // A 503 still carries a JSON body with ok:false, which reads as offline.
        .then((res) => res.json())
        .then((body: unknown) => {
          if (!unmounted) setState(ledgerBadgeStateFromHealth(body));
        })
        .catch(() => {
          if (!unmounted) setState(ledgerBadgeStateFromHealth(null));
        })
        .finally(() => clearTimeout(timer));
    };

    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === "undefined") {
      load();
    } else {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer?.disconnect();
            load();
          }
        },
        { rootMargin: "200px" },
      );
      observer.observe(node);
    }

    return () => {
      unmounted = true;
      observer?.disconnect();
      clearTimeout(timer);
      controller.abort();
    };
  }, []);

  const dot =
    state.kind === "live"
      ? "bg-accent-500"
      : state.kind === "offline"
        ? "bg-surface-50/30"
        : "bg-surface-50/50 animate-pulse";

  return (
    <a
      ref={ref}
      href={HEALTH_PATH}
      target="_blank"
      rel="noopener noreferrer"
      aria-live="polite"
      title="Live Stellar RPC health"
      className="inline-flex items-center gap-2 rounded-full border border-surface-50/10 px-3 py-1 tabular-nums text-surface-50/60 transition-colors hover:text-surface-50"
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
      <span>
        {ledgerBadgePrefix(networkLabel, state)}
        <span className="inline-block text-left" style={{ minWidth: `${LEDGER_PART_WIDTH_CH}ch` }}>
          {ledgerBadgeLedgerPart(state)}
        </span>
      </span>
    </a>
  );
}
