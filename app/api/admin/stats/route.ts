import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ADMIN_COOKIE_NAME, readAdminCookie } from "@/lib/admin/session";
import { loadDashboard, parseHeldSendFilter } from "@/lib/analytics/queries";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/stats
 *
 * Middleware has already checked that a cookie is PRESENT; this verifies that
 * it is valid, unexpired, and still on the allowlist. Both checks exist on
 * purpose — the middleware one is a cheap early-out that runs on the edge
 * without node:crypto, and this is the actual authorization decision.
 *
 * Optional query parameter:
 *   - holdState: "all" | "active" | "released" | "cancelled" | "issues"
 *     Filters the recent 20 held-send rows while preserving full aggregate
 *     counts across all states.
 */
export async function GET(request: NextRequest) {
  const jar = await cookies();
  const identity = readAdminCookie(jar.get(ADMIN_COOKIE_NAME)?.value);

  if (!identity) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  const holdFilter = parseHeldSendFilter(request.nextUrl.searchParams.get("holdState"));

  try {
    return NextResponse.json(await loadDashboard({ holdFilter }));
  } catch (err) {
    console.error("[admin] stats failed", err);
    return NextResponse.json({ error: "Couldn't load stats" }, { status: 500 });
  }
}
