import type { getSupabaseAdmin } from "@/lib/supabase/admin";
import { exactCount, purgeQuery } from "@/lib/cron/purge-query";
import { purgeExpiredPendingSends } from "@/lib/pending_sends/repository";

type SupabaseAdmin = ReturnType<typeof getSupabaseAdmin>;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Terminal `tella_held_send` states — the only ones cleanup may delete.
 * 'holding' rows are the feature itself, and 'executing' or 'unknown' rows are
 * transfers whose fate needs a person. An allowlist, so a state added later is
 * kept until someone decides otherwise.
 */
export const PURGEABLE_HELD_SEND_STATES = ["sent", "failed", "cancelled"];

export interface CleanupSummary {
  /** Rows deleted (or, on a dry run, matching) per table; "error: …" if it failed. */
  results: Record<string, number | string>;
  totalRows: number;
  failed: string[];
}

/**
 * Deletes expired rows. Every table below has a TTL column that the code
 * respects on read — an expired pending send doesn't load, an expired
 * challenge doesn't verify — but nothing ever removed them, as
 * migrations/0006's own comment notes. So the tables grow forever, holding
 * onto payloads that name recipients and amounts long after they stopped
 * meaning anything. Expired data that is never deleted is just data waiting
 * to be in a breach.
 *
 * With `dryRun`, nothing is deleted: the same filters are only counted.
 */
export async function runCleanup(
  supabase: SupabaseAdmin,
  { dryRun }: { dryRun: boolean },
): Promise<CleanupSummary> {
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const daysAgo = (days: number) => new Date(nowMs - days * DAY_MS).toISOString();
  const query = (table: string) => purgeQuery(supabase, table, dryRun);

  const tasks: Record<string, () => Promise<number>> = {
    pending_sends: () => purgeExpiredPendingSends(supabase, { now, dryRun }),

    webauthn_challenges: async () =>
      exactCount(await query("tella_webauthn_challenges").lt("expires_at", now)),

    pending_actions: async () =>
      exactCount(await query("tella_pending_action").lt("expires_at", now)),

    // Kept for 30 days as the audit trail for "when was this PIN last reset",
    // then dropped. Long enough to investigate a dispute, short enough not to
    // be an indefinite record.
    security_tokens: async () =>
      exactCount(
        await query("tella_security_token").lt("created_at", daysAgo(30)),
      ),

    // Webhook dedupe keys (migration 0011). Circle stops retrying a delivery
    // long before this, so a week-old key can only ever match a notification
    // that will never arrive again. Kept a week rather than a day so a
    // redelivery during an outage still finds its claim.
    processed_notifications: async () =>
      exactCount(
        await query("tella_processed_notification").lt(
          "processed_at",
          daysAgo(7),
        ),
      ),

    // Inbound message dedupe keys (migration 0013). Same reasoning and window.
    processed_messages: async () =>
      exactCount(
        await query("tella_processed_message").lt("processed_at", daysAgo(7)),
      ),

    held_sends: async () =>
      exactCount(
        await query("tella_held_send")
          .in("state", PURGEABLE_HELD_SEND_STATES)
          .lt("created_at", daysAgo(30)),
      ),

    // Only rows whose window and lockout have both elapsed — deleting an
    // active counter would hand an attacker a free reset of their attempts.
    auth_attempts: async () =>
      exactCount(
        await query("tella_auth_attempts")
          .lt("window_start", daysAgo(1))
          .or(`locked_until.is.null,locked_until.lt.${now}`),
      ),
  };

  const summary: CleanupSummary = { results: {}, totalRows: 0, failed: [] };

  // One table failing must not stop the rest — a missing table or a permission
  // problem on one is not a reason to leave the others growing.
  for (const [name, run] of Object.entries(tasks)) {
    try {
      const count = await run();
      summary.results[name] = count;
      summary.totalRows += count;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[cron:cleanup] purge failed", { table: name, message });
      summary.results[name] = `error: ${message}`;
      summary.failed.push(name);
    }
  }

  return summary;
}
