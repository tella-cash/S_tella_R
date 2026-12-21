/** Browser-safe helpers for the receipt link shown after a confirmed send. */

const TX_HASH_RE = /^[0-9a-f]{64}$/i;

/** Public receipt page for a transaction, or null if `txHash` is not a hash. */
export function receiptPath(txHash: string): string | null {
  return TX_HASH_RE.test(txHash) ? `/receipt/${txHash}` : null;
}

export type ShareOutcome = "shared" | "copied" | "dismissed" | "unavailable";

type ShareNavigator = {
  share?: (data: { title: string; url: string }) => Promise<void>;
  clipboard?: { writeText: (text: string) => Promise<void> };
};

/**
 * Offer the native share sheet, falling back to the clipboard. In-app browsers
 * often have neither, which is reported so the page can say so.
 */
export async function shareReceipt(
  url: string,
  nav: ShareNavigator,
): Promise<ShareOutcome> {
  if (nav.share) {
    try {
      await nav.share({ title: "Payment receipt", url });
      return "shared";
    } catch (err) {
      // Closing the sheet is a choice, not a failure to work around.
      if (err instanceof Error && err.name === "AbortError") return "dismissed";
    }
  }
  try {
    if (!nav.clipboard) return "unavailable";
    await nav.clipboard.writeText(url);
    return "copied";
  } catch {
    return "unavailable";
  }
}
