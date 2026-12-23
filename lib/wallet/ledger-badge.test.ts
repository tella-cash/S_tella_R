/**
 * Footer ledger badge tests (#99). Runner-free — run with `pnpm test`.
 * Exits non-zero on any failure.
 */

import {
  DEFAULT_PROTOCOL,
  LEDGER_PART_WIDTH_CH,
  ledgerBadgeLedgerPart,
  ledgerBadgePrefix,
  ledgerBadgeStateFromHealth,
  ledgerBadgeText,
} from "./ledger-badge";

const LIVE = {
  ok: true,
  network: "PUBLIC",
  rpc: { status: "healthy", latestLedger: 61_234_567, oldestLedger: 61_100_000, ledgerRetentionWindow: 120_960 },
  verifiedSource: { protocol: 30 },
};

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  ["a healthy payload is live with its ledger and protocol", () => {
    const s = ledgerBadgeStateFromHealth(LIVE);
    return s.kind === "live" && s.ledger === 61_234_567 && s.protocol === 30;
  }],
  ["live text matches the issue's format with a grouped ledger number", () =>
    ledgerBadgeText("Stellar Mainnet", ledgerBadgeStateFromHealth(LIVE)) ===
    "Stellar Mainnet · Protocol 30 · Ledger #61,234,567"],
  ["the 503 body (ok:false, rpc:null) is offline", () =>
    ledgerBadgeStateFromHealth({ ok: false, rpc: null, verifiedSource: { protocol: 30 } }).kind === "offline"],
  ["ok:true without a ledger is offline, not a made-up number", () =>
    ledgerBadgeStateFromHealth({ ok: true, rpc: {} }).kind === "offline"],
  ["a zero, negative or non-numeric ledger is offline", () =>
    [0, -5, "abc", 1.5].every((latestLedger) =>
      ledgerBadgeStateFromHealth({ ok: true, rpc: { latestLedger } }).kind === "offline")],
  ["null, a string or an array body is offline", () =>
    [null, undefined, "oops", []].every((b) => ledgerBadgeStateFromHealth(b).kind === "offline")],
  ["a missing protocol falls back to the default", () => {
    const s = ledgerBadgeStateFromHealth({ ok: true, rpc: { latestLedger: 5 } });
    return s.kind === "live" && s.protocol === DEFAULT_PROTOCOL;
  }],
  ["offline text keeps the network and protocol", () =>
    ledgerBadgeText("Stellar Testnet", { kind: "offline", protocol: 30 }) ===
    "Stellar Testnet · Protocol 30 · Ledger offline"],
  ["loading text is stable and needs no data, so server and client render the same", () =>
    ledgerBadgeText("Stellar Mainnet", { kind: "loading" }) === "Stellar Mainnet · Protocol 30 · Ledger …" &&
    ledgerBadgeText("Stellar Mainnet", { kind: "loading" }) === ledgerBadgeText("Stellar Mainnet", { kind: "loading" })],
  ["every ledger part fits the reserved width, so the pill never resizes", () =>
    [
      ledgerBadgeLedgerPart({ kind: "loading" }),
      ledgerBadgeLedgerPart({ kind: "offline", protocol: 30 }),
      ledgerBadgeLedgerPart({ kind: "live", ledger: 99_999_999, protocol: 30 }),
    ].every((part) => part.length <= LEDGER_PART_WIDTH_CH)],
  ["the prefix is identical while loading and once live", () =>
    ledgerBadgePrefix("Stellar Mainnet", { kind: "loading" }) ===
    ledgerBadgePrefix("Stellar Mainnet", ledgerBadgeStateFromHealth(LIVE))],
];

let passed = 0;
const failures: string[] = [];
for (const [name, check] of CHECKS) {
  let ok = false;
  try {
    ok = check();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`ledger-badge: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
