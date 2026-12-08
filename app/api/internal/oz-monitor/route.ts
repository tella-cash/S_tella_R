import { NextResponse } from "next/server";
import { raiseAlert } from "@/lib/observability/alerts";
import {
  parseOzMonitorPayload,
  routeOzMonitorEvents,
  verifyOzMonitorAuth,
} from "@/lib/observability/oz-monitor";

export const dynamic = "force-dynamic";

/**
 * POST /api/internal/oz-monitor
 *
 * Receives OpenZeppelin Monitor webhook notifications for live Stellar Mainnet
 * `tella-policy` security events (`ContractPausedEvent`, `ContractUpgradedEvent`,
 * `AccountFrozenEvent`) and forwards them to `raiseAlert` / `ALERT_WEBHOOK_URL`.
 *
 * Fails closed whenever `OZ_MONITOR_WEBHOOK_SECRET` is unset or authentication fails.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  const secret = process.env.OZ_MONITOR_WEBHOOK_SECRET;
  const signatureHeader =
    request.headers.get("x-oz-signature") ??
    request.headers.get("x-hub-signature-256");
  const authorizationHeader = request.headers.get("authorization");

  const authorized = verifyOzMonitorAuth({
    rawBody,
    authorizationHeader,
    signatureHeader,
    secret,
  });

  if (!authorized) {
    raiseAlert({
      kind: "webhook_signature_failed",
      message: "Rejected unauthorized OpenZeppelin Monitor webhook request",
      context: {
        source: "oz_monitor",
        secretConfigured: Boolean(secret?.trim()),
      },
    });
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = parseOzMonitorPayload(json);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const result = routeOzMonitorEvents(parsed.events);
  return NextResponse.json(
    {
      received: true,
      routed: result.routed,
      ignored: result.ignored,
      alerts: result.kinds,
    },
    { status: 200 },
  );
}
