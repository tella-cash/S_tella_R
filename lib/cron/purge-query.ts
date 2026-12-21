import type { getSupabaseAdmin } from "@/lib/supabase/admin";

type SupabaseAdmin = ReturnType<typeof getSupabaseAdmin>;

/**
 * Starts a query that either deletes matching rows or, on a dry run, only
 * counts them. Both take the same filters, so a preview cannot drift from the
 * purge. `count: "exact"` because a returned row list is capped by PostgREST's
 * max-rows and would under-report a large purge.
 */
export function purgeQuery(
  supabase: SupabaseAdmin,
  table: string,
  dryRun: boolean,
) {
  return dryRun
    ? supabase.from(table).select("*", { count: "exact", head: true })
    : supabase.from(table).delete({ count: "exact" });
}

export function exactCount({
  count,
  error,
}: {
  count: number | null;
  error: { message: string } | null;
}): number {
  if (error) throw new Error(error.message);
  if (count === null) throw new Error("row count was not returned");
  return count;
}
