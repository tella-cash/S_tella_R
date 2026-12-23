/**
 * `/history`: the user's recent USDC transactions, five at a time, each with
 * a Stellar Expert link (#68).
 *
 * Pure, so parsing and rendering are testable without a database. The
 * handler fetches one page with listTransactionsPage (scoped to the
 * authenticated user's id) and hands the rows here.
 *
 * Paging rides the existing button contract (lib/agent/menus.ts): the "Next"
 * button's title is "History page N", and a tap arrives back as exactly that
 * text, so a tap and a typed "history page 2" take the same path.
 */

import type { Choice } from "@/lib/agent/menus";
import type { tellaTransaction } from "@/lib/supabase/types";

export const HISTORY_PAGE_SIZE = 5;

/** Pages beyond this are refused rather than queried: nobody pages 200 deep in a chat. */
export const MAX_HISTORY_PAGE = 50;

const HISTORY_PATTERN = /^\s*\/?history(?:@\w+)?(?:\s+(?:page\s+)?(\d{1,3}))?\s*$/i;

/**
 * The 1-based page a message asks for, or null when it is not a history
 * request. Accepts "/history", "history", "/history 2", "history page 2",
 * and Telegram's "/history@BotName". Page 0 and pages past MAX_HISTORY_PAGE
 * clamp to the nearest valid page.
 */
export function parseHistoryRequest(text: string): number | null {
  const match = HISTORY_PATTERN.exec(text);
  if (!match) return null;
  if (match[1] === undefined) return 1;
  const page = Number(match[1]);
  return Math.min(Math.max(page, 1), MAX_HISTORY_PAGE);
}

/**
 * Inclusive row range for a 1-based page, with one look-ahead row so the
 * caller can tell whether an older page exists without a count query.
 */
export function pageRange(page: number, pageSize: number): { from: number; to: number } {
  const safePage = Math.max(1, Math.floor(page));
  const from = (safePage - 1) * pageSize;
  return { from, to: from + pageSize };
}

/** The title (and so the tapped text) of the button that opens `page`. */
export function historyPageTitle(page: number): string {
  return `History page ${page}`;
}

export interface HistoryPage {
  reply: string;
  choices: Choice[];
}

export interface RenderHistoryOptions {
  name: string;
  page: number;
  /** Rows for this page, newest first. At most HISTORY_PAGE_SIZE are shown. */
  transactions: readonly tellaTransaction[];
  /** True when at least one older transaction exists after this page. */
  hasNext: boolean;
  /** Builds the explorer link for a transaction hash (explorerTxUrl in production). */
  explorerTxUrl: (txHash: string) => string;
  /** Formats a timestamp for display. Defaults to Lagos time. */
  formatWhen?: (iso: string) => string;
}

const lagosFormatter = new Intl.DateTimeFormat("en-NG", {
  timeZone: "Africa/Lagos",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function defaultFormatWhen(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "unknown time" : lagosFormatter.format(date);
}

function counterpartyOf(t: tellaTransaction): string {
  if (t.counterparty_label) return t.counterparty_label;
  const address = t.counterparty_address;
  if (address && address.length > 12) return `${address.slice(0, 6)}…${address.slice(-4)}`;
  return address || "an external wallet";
}

export function renderHistoryPage({
  name,
  page,
  transactions,
  hasNext,
  explorerTxUrl,
  formatWhen = defaultFormatWhen,
}: RenderHistoryOptions): HistoryPage {
  const rows = transactions.slice(0, HISTORY_PAGE_SIZE);

  if (rows.length === 0) {
    if (page > 1) {
      return {
        reply: `There are no older transactions, ${name}. Reply /history to see your latest ones.`,
        choices: [{ id: "history_page_1", title: historyPageTitle(1) }],
      };
    }
    return {
      reply: `You don't have any transactions yet, ${name}. Once you send or receive, they'll show up here.`,
      choices: [],
    };
  }

  const first = (page - 1) * HISTORY_PAGE_SIZE + 1;
  const last = first + rows.length - 1;
  const lines = rows.map((t, i) => {
    const sent = t.direction === "sent";
    const direction = sent ? "Sent" : "Received";
    const preposition = sent ? "to" : "from";
    const status = t.status === "complete" ? "" : " · processing";
    const link = t.tx_hash ? `\n    ${explorerTxUrl(t.tx_hash)}` : "";
    return (
      `${first + i}. *${direction}* ${t.amount_usdc} USDC ${preposition} ${counterpartyOf(t)}` +
      `\n    ${formatWhen(t.created_at)}${status}${link}`
    );
  });

  const header = `📜 *Your transactions ${first}–${last}*`;
  const choices: Choice[] = [];
  if (hasNext && page < MAX_HISTORY_PAGE) {
    choices.push({ id: `history_page_${page + 1}`, title: historyPageTitle(page + 1) });
  }
  if (page > 1) {
    choices.push({ id: `history_page_${page - 1}`, title: historyPageTitle(page - 1) });
  }
  const footer = hasNext
    ? `\nTap *${historyPageTitle(page + 1)}* (or type it) for older ones.`
    : "";

  return { reply: [header, "", lines.join("\n\n"), footer].join("\n").trimEnd(), choices };
}
