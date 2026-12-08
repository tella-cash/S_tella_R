import { createHmac, timingSafeEqual } from "crypto";
import { raiseAlert, type AlertKind, type AlertPayload } from "@/lib/observability/alerts";

export const TELLA_POLICY_MAINNET_CONTRACT_ID =
  "CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5";

export type OzMonitorEventType =
  | "ContractPausedEvent"
  | "ContractUpgradedEvent"
  | "AccountFrozenEvent";

export interface OzMonitorEvent {
  eventType: string;
  contractId: string | null;
  txHash: string | null;
  ledger: number | null;
  monitorName: string | null;
  timestamp: string | null;
}

const EVENT_ALERT_MAP: Record<OzMonitorEventType, { kind: AlertKind; label: string }> = {
  ContractPausedEvent: {
    kind: "contract_paused",
    label: "tella-policy contract paused on-chain",
  },
  ContractUpgradedEvent: {
    kind: "contract_upgraded",
    label: "tella-policy contract WASM upgraded on-chain",
  },
  AccountFrozenEvent: {
    kind: "account_frozen",
    label: "tella-policy account frozen on-chain",
  },
};

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies an OpenZeppelin Monitor webhook request using either:
 *   1. HMAC-SHA256 signature header (`x-oz-signature` or `x-hub-signature-256`,
 *      optionally prefixed with `sha256=`), OR
 *   2. Bearer token (`Authorization: Bearer <secret>`).
 *
 * Always fails closed when `secret` is unset or empty.
 */
export function verifyOzMonitorAuth(params: {
  rawBody: string;
  authorizationHeader?: string | null;
  signatureHeader?: string | null;
  secret?: string | null;
}): boolean {
  const secret = params.secret?.trim();
  if (!secret) return false;

  const sigRaw = params.signatureHeader?.trim();
  if (sigRaw) {
    const providedHex = sigRaw.startsWith("sha256=") ? sigRaw.slice(7) : sigRaw;
    if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) return false;
    const expectedHex = createHmac("sha256", secret)
      .update(params.rawBody, "utf8")
      .digest("hex");
    const providedBuf = Buffer.from(providedHex.toLowerCase(), "hex");
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (providedBuf.length !== expectedBuf.length) return false;
    return timingSafeEqual(providedBuf, expectedBuf);
  }

  const authHeader = params.authorizationHeader?.trim();
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (!token) return false;
    return constantTimeStringEqual(token, secret);
  }

  return false;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

function extractEventRecord(
  item: unknown,
  defaults: { contractId: string | null; txHash: string | null; ledger: number | null; monitorName: string | null; timestamp: string | null },
): OzMonitorEvent | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const rec = item as Record<string, unknown>;
  const eventType =
    asString(rec.event_type) ??
    asString(rec.eventType) ??
    asString(rec.event) ??
    asString(rec.name) ??
    asString(rec.signature);
  if (!eventType) return null;

  return {
    eventType,
    contractId: asString(rec.contract_id) ?? asString(rec.contractId) ?? asString(rec.address) ?? defaults.contractId,
    txHash: asString(rec.tx_hash) ?? asString(rec.txHash) ?? asString(rec.hash) ?? defaults.txHash,
    ledger: asNumber(rec.ledger) ?? asNumber(rec.block_number) ?? defaults.ledger,
    monitorName: asString(rec.monitor_name) ?? asString(rec.monitorName) ?? defaults.monitorName,
    timestamp: asString(rec.timestamp) ?? defaults.timestamp,
  };
}

export type ParseOzPayloadResult =
  | { ok: true; events: OzMonitorEvent[] }
  | { ok: false; error: string };

/**
 * Parses an OpenZeppelin Monitor webhook payload into normalized event records.
 * Accepts both batch envelopes (`{ events: [...] }` / `{ match_reasons: [...] }`)
 * and single-event payloads (`{ event_type: "ContractPausedEvent", ... }`).
 */
export function parseOzMonitorPayload(raw: unknown): ParseOzPayloadResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Payload must be a JSON object" };
  }

  const obj = raw as Record<string, unknown>;
  const defaults = {
    contractId: asString(obj.contract_id) ?? asString(obj.contractId) ?? asString(obj.address),
    txHash: asString(obj.tx_hash) ?? asString(obj.txHash) ?? asString(obj.hash),
    ledger: asNumber(obj.ledger) ?? asNumber(obj.block_number),
    monitorName: asString(obj.monitor_name) ?? asString(obj.monitorName) ?? asString(obj.monitor),
    timestamp: asString(obj.timestamp),
  };

  const listCandidate = Array.isArray(obj.events)
    ? obj.events
    : Array.isArray(obj.match_reasons)
      ? obj.match_reasons
      : null;

  if (listCandidate !== null) {
    if (listCandidate.length === 0) {
      return { ok: false, error: "Payload events list is empty" };
    }
    const events: OzMonitorEvent[] = [];
    for (const item of listCandidate) {
      const parsed = extractEventRecord(item, defaults);
      if (!parsed) {
        return { ok: false, error: "Malformed event entry in payload" };
      }
      events.push(parsed);
    }
    return { ok: true, events };
  }

  const single = extractEventRecord(obj, defaults);
  if (!single) {
    return { ok: false, error: "Missing event_type or events array" };
  }
  return { ok: true, events: [single] };
}

export interface RouteOzEventsResult {
  routed: number;
  ignored: number;
  kinds: AlertKind[];
}

export function routeOzMonitorEvents(
  events: readonly OzMonitorEvent[],
  raiseAlertFn: (payload: AlertPayload) => void = raiseAlert,
): RouteOzEventsResult {
  let routed = 0;
  let ignored = 0;
  const kinds: AlertKind[] = [];

  for (const ev of events) {
    const mapping = EVENT_ALERT_MAP[ev.eventType as OzMonitorEventType];
    if (!mapping) {
      ignored += 1;
      continue;
    }

    raiseAlertFn({
      kind: mapping.kind,
      message: `${mapping.label} (${ev.eventType})`,
      force: true,
      context: {
        source: "oz_monitor",
        eventType: ev.eventType,
        contractId: ev.contractId ?? TELLA_POLICY_MAINNET_CONTRACT_ID,
        txHash: ev.txHash,
        ledger: ev.ledger,
        monitorName: ev.monitorName,
      },
    });
    routed += 1;
    kinds.push(mapping.kind);
  }

  return { routed, ignored, kinds };
}
