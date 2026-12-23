import { NextResponse } from "next/server";
import { isAuthorizedCron } from "@/lib/cron/auth";
import { runCleanup } from "@/lib/cron/cleanup";
import { getSupabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/cron/cleanup[?dryRun=true]
 *
 * Deletes expired rows (see `lib/cron/cleanup.ts` for the retention rules) and
 * reports exact counts per table. `dryRun=true` reports what would be deleted
 * without deleting anything. Any other value than "true" or "false" is
 * rejected, so a mistyped preview can never run as a real purge.
 */
export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const requested = new URL(request.url).searchParams.getAll("dryRun");
  if (
    requested.length > 1 ||
    (requested.length === 1 && !["true", "false"].includes(requested[0]))
  ) {
    return NextResponse.json(
      { error: 'dryRun must be "true" or "false"' },
      { status: 400 },
    );
  }
  const dryRun = requested[0] === "true";

  const { results, totalRows, failed } = await runCleanup(getSupabaseAdmin(), {
    dryRun,
  });

  console.log("[cron:cleanup] done", { dryRun, totalRows, ...results });
  // Per-table counts stay at the top level for existing callers.
  return NextResponse.json({ ...results, dryRun, totalRows, failed });
}
