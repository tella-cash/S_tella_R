import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron/auth";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import {
  countExpiredPendingSends,
  purgeExpiredPendingSends,
} from "@/lib/pending_sends/repository";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const TERMINAL_HELD_SEND_STATES = ["sent", "failed", "cancelled"] as const;

function parseDryRun(request: Request): boolean {
  try {
    const raw = new URL(request.url).searchParams.get("dryRun")?.trim().toLowerCase();
    return raw === "true" || raw === "1";
  } catch {
    return false;
  }
}

/**
 * GET /api/cron/cleanup
 *
 * Deletes expired rows (or previews exact counts when `?dryRun=true`).
 *
 * Protected by `CRON_SECRET` bearer check (fails closed if unset).
 * Claimed-but-unresolved sends (`outcome = 'unknown'`, migration 0008) and
 * active `tella_held_send` rows (`holding`, `executing`, `unknown`) are
 * deliberately NEVER deleted here.
 */
export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const dryRun = parseDryRun(request);
  const supabase = getSupabaseAdmin();
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const thirtyDaysAgo = new Date(nowDate.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const sevenDaysAgo = new Date(nowDate.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const oneDayAgo = new Date(nowDate.getTime() - 24 * 60 * 60 * 1000).toISOString();

  const counts: Record<string, number> = {};
  const errors: Record<string, string> = {};

  async function runTable(key: string, fn: () => Promise<number>) {
    try {
      counts[key] = await fn();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[cron:cleanup] purge failed", { table: key, dryRun, message });
      counts[key] = 0;
      errors[key] = message;
    }
  }

  // Expired, unclaimed pending sends. Claimed rows are never purged.
  await runTable("pending_sends", () =>
    dryRun ? countExpiredPendingSends(now) : purgeExpiredPendingSends(now),
  );

  await runTable("webauthn_challenges", async () => {
    if (dryRun) {
      const { count, error } = await supabase
        .from("tella_webauthn_challenges")
        .select("id", { count: "exact", head: true })
        .lt("expires_at", now);
      if (error) throw new Error(error.message);
      return count ?? 0;
    }
    const { data, error } = await supabase
      .from("tella_webauthn_challenges")
      .delete()
      .lt("expires_at", now)
      .select("id");
    if (error) throw new Error(error.message);
    return data?.length ?? 0;
  });

  await runTable("pending_actions", async () => {
    if (dryRun) {
      const { count, error } = await supabase
        .from("tella_pending_action")
        .select("id", { count: "exact", head: true })
        .lt("expires_at", now);
      if (error) throw new Error(error.message);
      return count ?? 0;
    }
    const { data, error } = await supabase
      .from("tella_pending_action")
      .delete()
      .lt("expires_at", now)
      .select("id");
    if (error) throw new Error(error.message);
    return data?.length ?? 0;
  });

  // Kept for 30 days as the audit trail for PIN resets, then dropped.
  await runTable("security_tokens", async () => {
    if (dryRun) {
      const { count, error } = await supabase
        .from("tella_security_token")
        .select("id", { count: "exact", head: true })
        .lt("created_at", thirtyDaysAgo);
      if (error) throw new Error(error.message);
      return count ?? 0;
    }
    const { data, error } = await supabase
      .from("tella_security_token")
      .delete()
      .lt("created_at", thirtyDaysAgo)
      .select("id");
    if (error) throw new Error(error.message);
    return data?.length ?? 0;
  });

  // Webhook dedupe keys (migration 0011) older than 7 days.
  await runTable("processed_notifications", async () => {
    if (dryRun) {
      const { count, error } = await supabase
        .from("tella_processed_notification")
        .select("key", { count: "exact", head: true })
        .lt("processed_at", sevenDaysAgo);
      if (error) throw new Error(error.message);
      return count ?? 0;
    }
    const { data, error } = await supabase
      .from("tella_processed_notification")
      .delete()
      .lt("processed_at", sevenDaysAgo)
      .select("key");
    if (error) throw new Error(error.message);
    return data?.length ?? 0;
  });

  // Inbound message dedupe keys (migration 0013) older than 7 days.
  await runTable("processed_messages", async () => {
    if (dryRun) {
      const { count, error } = await supabase
        .from("tella_processed_message")
        .select("key", { count: "exact", head: true })
        .lt("processed_at", sevenDaysAgo);
      if (error) throw new Error(error.message);
      return count ?? 0;
    }
    const { data, error } = await supabase
      .from("tella_processed_message")
      .delete()
      .lt("processed_at", sevenDaysAgo)
      .select("key");
    if (error) throw new Error(error.message);
    return data?.length ?? 0;
  });

  // Held sends, terminal states only ('sent', 'failed', 'cancelled').
  // Active ('holding') and in-flight/unresolved ('executing', 'unknown')
  // rows are never touched.
  await runTable("held_sends", async () => {
    if (dryRun) {
      const { count, error } = await supabase
        .from("tella_held_send")
        .select("id", { count: "exact", head: true })
        .in("state", [...TERMINAL_HELD_SEND_STATES])
        .lt("created_at", thirtyDaysAgo);
      if (error) throw new Error(error.message);
      return count ?? 0;
    }
    const { data, error } = await supabase
      .from("tella_held_send")
      .delete()
      .in("state", [...TERMINAL_HELD_SEND_STATES])
      .lt("created_at", thirtyDaysAgo)
      .select("id");
    if (error) throw new Error(error.message);
    return data?.length ?? 0;
  });

  // Auth attempts whose window and lockout have both elapsed.
  await runTable("auth_attempts", async () => {
    if (dryRun) {
      const { count, error } = await supabase
        .from("tella_auth_attempts")
        .select("user_id", { count: "exact", head: true })
        .lt("window_start", oneDayAgo)
        .or(`locked_until.is.null,locked_until.lt.${now}`);
      if (error) throw new Error(error.message);
      return count ?? 0;
    }
    const { data, error } = await supabase
      .from("tella_auth_attempts")
      .delete()
      .lt("window_start", oneDayAgo)
      .or(`locked_until.is.null,locked_until.lt.${now}`)
      .select("user_id");
    if (error) throw new Error(error.message);
    return data?.length ?? 0;
  });

  const totalAffected = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const errorCount = Object.keys(errors).length;
  const summary = {
    ok: errorCount === 0,
    dryRun,
    executedAt: now,
    totalAffected,
    counts,
    errors,
    ...counts,
  };

  console.log("[cron:cleanup] done", { dryRun, totalAffected, counts, errorCount });
  return NextResponse.json(summary);
}
