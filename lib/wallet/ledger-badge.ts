/**
 * Pure helpers for the footer's live Stellar ledger badge (#99).
 *
 * The badge reads `/api/health/stellar` in the browser. Everything that
 * decides what it says lives here so it can be tested without a DOM.
 */

/** The protocol the badge names when the health payload does not say. */
export const DEFAULT_PROTOCOL = 30;

/** How long the footer waits for the health endpoint before giving up. */
export const LEDGER_BADGE_TIMEOUT_MS = 4_000;

export type LedgerBadgeState =
  | { kind: "loading" }
  | { kind: "live"; ledger: number; protocol: number }
  | { kind: "offline"; protocol: number };

/**
 * Reads the parts of the `/api/health/stellar` body the badge needs. Any
 * shape it does not understand, a 503 body (`ok: false`, `rpc: null`) or a
 * non-positive ledger reads as offline, never as a made-up number.
 */
export function ledgerBadgeStateFromHealth(body: unknown): LedgerBadgeState {
  const payload = (body && typeof body === "object" ? body : {}) as {
    ok?: unknown;
    rpc?: { latestLedger?: unknown } | null;
    verifiedSource?: { protocol?: unknown } | null;
  };
  const protocolValue = Number(payload.verifiedSource?.protocol);
  const protocol =
    Number.isInteger(protocolValue) && protocolValue > 0 ? protocolValue : DEFAULT_PROTOCOL;
  const ledger = Number(payload.rpc?.latestLedger);
  if (payload.ok === true && Number.isSafeInteger(ledger) && ledger > 0) {
    return { kind: "live", ledger, protocol };
  }
  return { kind: "offline", protocol };
}

/**
 * Width, in monospace characters, reserved for the ledger part so the pill
 * never changes size: "Ledger #99,999,999" is 18 characters.
 */
export const LEDGER_PART_WIDTH_CH = 18;

/** "Stellar Mainnet · Protocol 30 · " — the part that never changes after load. */
export function ledgerBadgePrefix(networkLabel: string, state: LedgerBadgeState): string {
  const protocol = state.kind === "loading" ? DEFAULT_PROTOCOL : state.protocol;
  return `${networkLabel} · Protocol ${protocol} · `;
}

/** "Ledger #123,456", "Ledger offline" or "Ledger …". */
export function ledgerBadgeLedgerPart(state: LedgerBadgeState): string {
  if (state.kind === "live") return `Ledger #${state.ledger.toLocaleString("en-US")}`;
  return state.kind === "offline" ? "Ledger offline" : "Ledger …";
}

/** "Stellar Mainnet · Protocol 30 · Ledger #123,456" (or "…" / "offline"). */
export function ledgerBadgeText(networkLabel: string, state: LedgerBadgeState): string {
  return ledgerBadgePrefix(networkLabel, state) + ledgerBadgeLedgerPart(state);
}
