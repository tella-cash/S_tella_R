/**
 * /history parsing and rendering tests (#68). Runner-free — run with
 * `pnpm test`. Exits non-zero on any failure.
 */

import {
  HISTORY_PAGE_SIZE,
  MAX_HISTORY_PAGE,
  historyPageTitle,
  pageRange,
  parseHistoryRequest,
  renderHistoryPage,
} from "./history";
import type { tellaTransaction } from "@/lib/supabase/types";

const explorer = (hash: string) => `https://stellar.expert/explorer/public/tx/${hash}`;
const when = (iso: string) => `at ${iso}`;

function tx(n: number, overrides: Partial<tellaTransaction> = {}): tellaTransaction {
  return {
    id: `tx_${n}`,
    user_id: "user_1",
    direction: n % 2 === 0 ? "received" : "sent",
    amount_usdc: `${n}.50`,
    amount_ngn: "0",
    token: "USDC",
    counterparty_label: `Contact ${n}`,
    counterparty_address: null,
    tx_hash: `hash${n}`,
    circle_transaction_id: null,
    stellar_operation_id: null,
    stellar_tx_xdr: null,
    status: "complete",
    created_at: `2026-12-0${(n % 9) + 1}T10:00:00Z`,
    ...overrides,
  };
}

const page = (transactions: tellaTransaction[], p = 1, hasNext = false) =>
  renderHistoryPage({ name: "Ada", page: p, transactions, hasNext, explorerTxUrl: explorer, formatWhen: when });

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  // Parsing
  ["/history is page 1", () => parseHistoryRequest("/history") === 1],
  ["plain history is page 1", () => parseHistoryRequest("  History ") === 1],
  ["/history@BotName is page 1", () => parseHistoryRequest("/history@TellaStellarBot") === 1],
  ["/history 3 is page 3", () => parseHistoryRequest("/history 3") === 3],
  ["the button text \"History page 2\" is page 2", () => parseHistoryRequest(historyPageTitle(2)) === 2],
  ["page 0 clamps to 1", () => parseHistoryRequest("history page 0") === 1],
  ["a huge page clamps to the maximum", () => parseHistoryRequest("history 999") === MAX_HISTORY_PAGE],
  [
    "other messages are not history requests",
    () =>
      ["history of stellar", "send 5 to history", "histories", "/historyx", "balance", ""].every(
        (t) => parseHistoryRequest(t) === null,
      ),
  ],
  // Range
  ["page 1 reads rows 0..5 (5 plus one look-ahead)", () => {
    const r = pageRange(1, HISTORY_PAGE_SIZE);
    return r.from === 0 && r.to === 5;
  }],
  ["page 3 reads rows 10..15", () => {
    const r = pageRange(3, HISTORY_PAGE_SIZE);
    return r.from === 10 && r.to === 15;
  }],
  // Rendering
  ["empty first page says there are no transactions, with no buttons", () => {
    const out = page([]);
    return out.reply.includes("don't have any transactions yet") && out.choices.length === 0;
  }],
  ["empty later page offers a way back to page 1", () => {
    const out = page([], 4);
    return out.reply.includes("no older transactions") && out.choices[0]?.title === historyPageTitle(1);
  }],
  ["shows at most 5 rows even if given more", () => {
    const out = page([1, 2, 3, 4, 5, 6, 7].map((n) => tx(n)), 1, true);
    return out.reply.includes("5. ") && !out.reply.includes("6. ");
  }],
  ["each row has direction, amount, counterparty, time and a Stellar Expert link", () => {
    const out = page([tx(1)]);
    return (
      out.reply.includes("*Sent* 1.50 USDC to Contact 1") &&
      out.reply.includes("at 2026-12-02T10:00:00Z") &&
      out.reply.includes("https://stellar.expert/explorer/public/tx/hash1")
    );
  }],
  ["received rows say Received ... from", () => page([tx(2)]).reply.includes("*Received* 2.50 USDC from Contact 2")],
  ["a row without a tx hash has no link", () => !page([tx(1, { tx_hash: null })]).reply.includes("stellar.expert")],
  ["an unlabelled counterparty shows a shortened address", () =>
    page([tx(1, { counterparty_label: null, counterparty_address: "GABCDEFGHIJKLMNOPQRSTUVWXYZ234567" })]).reply.includes(
      "to GABCDE…4567",
    )],
  ["a processing transaction is marked", () => page([tx(1, { status: "submitted" })]).reply.includes("processing")],
  ["numbering continues across pages", () => {
    const out = page([tx(1), tx(2)], 2, false);
    return out.reply.includes("6. ") && out.reply.includes("7. ") && out.reply.includes("6–7");
  }],
  ["a full first page with more rows offers the next page only", () => {
    const out = page([1, 2, 3, 4, 5].map((n) => tx(n)), 1, true);
    return out.choices.length === 1 && out.choices[0].title === historyPageTitle(2);
  }],
  ["a middle page offers next and previous", () => {
    const titles = page([1, 2, 3, 4, 5].map((n) => tx(n)), 2, true).choices.map((c) => c.title);
    return titles.join("|") === `${historyPageTitle(3)}|${historyPageTitle(1)}`;
  }],
  ["the last page offers only previous", () => {
    const titles = page([tx(1)], 3, false).choices.map((c) => c.title);
    return titles.join("|") === historyPageTitle(2);
  }],
  ["a tapped next button parses back to the page it names", () => {
    const next = page([1, 2, 3, 4, 5].map((n) => tx(n)), 1, true).choices[0];
    return parseHistoryRequest(next.title) === 2;
  }],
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

console.log(`history: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
