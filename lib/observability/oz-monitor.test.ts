/**
 * OpenZeppelin Monitor webhook authentication, payload parsing, event routing,
 * and route handler tests. Runner-free — run with `pnpm test`.
 */

import { createHmac } from "crypto";
import {
  parseOzMonitorPayload,
  routeOzMonitorEvents,
  TELLA_POLICY_MAINNET_CONTRACT_ID,
  verifyOzMonitorAuth,
} from "./oz-monitor";
import type { AlertPayload } from "./alerts";
import { POST } from "@/app/api/internal/oz-monitor/route";

const SECRET = "oz-test-shared-secret-32bytes-minimum";

function signBody(body: string, secret = SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
}

const SYNC_CHECKS: Array<[string, () => boolean]> = [
  [
    "fails closed when secret is unset or whitespace",
    () =>
      !verifyOzMonitorAuth({ rawBody: "{}", authorizationHeader: "Bearer x", secret: undefined }) &&
      !verifyOzMonitorAuth({ rawBody: "{}", authorizationHeader: "Bearer x", secret: "   " }),
  ],
  [
    "accepts valid sha256= prefixed HMAC-SHA256 signature",
    () => {
      const body = JSON.stringify({ event_type: "ContractPausedEvent" });
      return verifyOzMonitorAuth({
        rawBody: body,
        signatureHeader: signBody(body),
        secret: SECRET,
      });
    },
  ],
  [
    "accepts valid raw hex HMAC-SHA256 signature",
    () => {
      const body = JSON.stringify({ event_type: "AccountFrozenEvent" });
      const rawHex = createHmac("sha256", SECRET).update(body, "utf8").digest("hex");
      return verifyOzMonitorAuth({ rawBody: body, signatureHeader: rawHex, secret: SECRET });
    },
  ],
  [
    "rejects tampered body or wrong HMAC secret",
    () => {
      const body = JSON.stringify({ event_type: "ContractPausedEvent" });
      const sig = signBody(body);
      return (
        !verifyOzMonitorAuth({ rawBody: body + " ", signatureHeader: sig, secret: SECRET }) &&
        !verifyOzMonitorAuth({ rawBody: body, signatureHeader: signBody(body, "wrong"), secret: SECRET }) &&
        !verifyOzMonitorAuth({ rawBody: body, signatureHeader: "sha256=not-hex", secret: SECRET })
      );
    },
  ],
  [
    "accepts matching Bearer token and rejects mismatched tokens",
    () =>
      verifyOzMonitorAuth({ rawBody: "{}", authorizationHeader: `Bearer ${SECRET}`, secret: SECRET }) &&
      !verifyOzMonitorAuth({ rawBody: "{}", authorizationHeader: "Bearer wrong", secret: SECRET }) &&
      !verifyOzMonitorAuth({ rawBody: "{}", authorizationHeader: "Basic abc", secret: SECRET }),
  ],
  [
    "rejects malformed payloads (non-object, array, empty events, missing event_type)",
    () =>
      !parseOzMonitorPayload(null).ok &&
      !parseOzMonitorPayload("str").ok &&
      !parseOzMonitorPayload([]).ok &&
      !parseOzMonitorPayload({ events: [] }).ok &&
      !parseOzMonitorPayload({ foo: "bar" }).ok &&
      !parseOzMonitorPayload({ events: [123] }).ok,
  ],
  [
    "parses single-event and batch OZ Monitor payloads",
    () => {
      const single = parseOzMonitorPayload({
        event_type: "ContractPausedEvent",
        contract_id: TELLA_POLICY_MAINNET_CONTRACT_ID,
        tx_hash: "abc123",
        ledger: 123456,
      });
      const batch = parseOzMonitorPayload({
        tx_hash: "def456",
        ledger: 123457,
        events: [
          { name: "ContractUpgradedEvent" },
          { signature: "AccountFrozenEvent" },
        ],
      });
      return (
        single.ok &&
        single.events.length === 1 &&
        single.events[0].eventType === "ContractPausedEvent" &&
        single.events[0].ledger === 123456 &&
        batch.ok &&
        batch.events.length === 2 &&
        batch.events[0].txHash === "def456" &&
        batch.events[1].eventType === "AccountFrozenEvent"
      );
    },
  ],
  [
    "routes ContractPausedEvent, ContractUpgradedEvent, and AccountFrozenEvent with force=true and ignores unknown events",
    () => {
      const captured: AlertPayload[] = [];
      const result = routeOzMonitorEvents(
        [
          {
            eventType: "ContractPausedEvent",
            contractId: TELLA_POLICY_MAINNET_CONTRACT_ID,
            txHash: "tx1",
            ledger: 100,
            monitorName: "tella-policy",
            timestamp: null,
          },
          {
            eventType: "ContractUpgradedEvent",
            contractId: TELLA_POLICY_MAINNET_CONTRACT_ID,
            txHash: "tx2",
            ledger: 101,
            monitorName: "tella-policy",
            timestamp: null,
          },
          {
            eventType: "AccountFrozenEvent",
            contractId: TELLA_POLICY_MAINNET_CONTRACT_ID,
            txHash: "tx3",
            ledger: 102,
            monitorName: "tella-policy",
            timestamp: null,
          },
          {
            eventType: "UnrelatedHeartbeatEvent",
            contractId: TELLA_POLICY_MAINNET_CONTRACT_ID,
            txHash: "tx4",
            ledger: 103,
            monitorName: "tella-policy",
            timestamp: null,
          },
        ],
        (alert) => captured.push(alert),
      );

      return (
        result.routed === 3 &&
        result.ignored === 1 &&
        result.kinds.join(",") === "contract_paused,contract_upgraded,account_frozen" &&
        captured.length === 3 &&
        captured.every((a) => a.force === true && a.context?.source === "oz_monitor")
      );
    },
  ],
];

const ASYNC_CHECKS: Array<[string, () => Promise<boolean>]> = [
  [
    "POST returns 401 when OZ_MONITOR_WEBHOOK_SECRET is unset",
    async () => {
      const prev = process.env.OZ_MONITOR_WEBHOOK_SECRET;
      delete process.env.OZ_MONITOR_WEBHOOK_SECRET;
      try {
        const req = new Request("http://localhost/api/internal/oz-monitor", {
          method: "POST",
          headers: { authorization: `Bearer ${SECRET}` },
          body: JSON.stringify({ event_type: "ContractPausedEvent" }),
        });
        const res = await POST(req);
        return res.status === 401;
      } finally {
        if (prev !== undefined) process.env.OZ_MONITOR_WEBHOOK_SECRET = prev;
      }
    },
  ],
  [
    "POST returns 401 on invalid HMAC signature",
    async () => {
      const prev = process.env.OZ_MONITOR_WEBHOOK_SECRET;
      process.env.OZ_MONITOR_WEBHOOK_SECRET = SECRET;
      try {
        const req = new Request("http://localhost/api/internal/oz-monitor", {
          method: "POST",
          headers: { "x-oz-signature": "sha256=" + "0".repeat(64) },
          body: JSON.stringify({ event_type: "ContractPausedEvent" }),
        });
        const res = await POST(req);
        return res.status === 401;
      } finally {
        if (prev === undefined) delete process.env.OZ_MONITOR_WEBHOOK_SECRET;
        else process.env.OZ_MONITOR_WEBHOOK_SECRET = prev;
      }
    },
  ],
  [
    "POST returns 400 on malformed JSON or invalid payload",
    async () => {
      const prev = process.env.OZ_MONITOR_WEBHOOK_SECRET;
      process.env.OZ_MONITOR_WEBHOOK_SECRET = SECRET;
      try {
        const badJson = "{not-json";
        const r1 = await POST(
          new Request("http://localhost/api/internal/oz-monitor", {
            method: "POST",
            headers: { "x-oz-signature": signBody(badJson) },
            body: badJson,
          }),
        );
        const badShape = JSON.stringify({ nope: true });
        const r2 = await POST(
          new Request("http://localhost/api/internal/oz-monitor", {
            method: "POST",
            headers: { "x-oz-signature": signBody(badShape) },
            body: badShape,
          }),
        );
        return r1.status === 400 && r2.status === 400;
      } finally {
        if (prev === undefined) delete process.env.OZ_MONITOR_WEBHOOK_SECRET;
        else process.env.OZ_MONITOR_WEBHOOK_SECRET = prev;
      }
    },
  ],
  [
    "POST returns 200 and routes alerts on valid HMAC-signed payload",
    async () => {
      const prevSecret = process.env.OZ_MONITOR_WEBHOOK_SECRET;
      const prevWebhook = process.env.ALERT_WEBHOOK_URL;
      process.env.OZ_MONITOR_WEBHOOK_SECRET = SECRET;
      delete process.env.ALERT_WEBHOOK_URL;
      try {
        const body = JSON.stringify({
          contract_id: TELLA_POLICY_MAINNET_CONTRACT_ID,
          tx_hash: "tx_mainnet_999",
          ledger: 555001,
          events: [
            { event_type: "ContractPausedEvent" },
            { event_type: "AccountFrozenEvent" },
          ],
        });
        const res = await POST(
          new Request("http://localhost/api/internal/oz-monitor", {
            method: "POST",
            headers: { "x-oz-signature": signBody(body) },
            body,
          }),
        );
        const data = (await res.json()) as { received: boolean; routed: number; alerts: string[] };
        return (
          res.status === 200 &&
          data.received === true &&
          data.routed === 2 &&
          data.alerts.join(",") === "contract_paused,account_frozen"
        );
      } finally {
        if (prevSecret === undefined) delete process.env.OZ_MONITOR_WEBHOOK_SECRET;
        else process.env.OZ_MONITOR_WEBHOOK_SECRET = prevSecret;
        if (prevWebhook !== undefined) process.env.ALERT_WEBHOOK_URL = prevWebhook;
      }
    },
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of SYNC_CHECKS) {
  let ok = false;
  try {
    ok = fn();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

const total = SYNC_CHECKS.length + ASYNC_CHECKS.length;

async function main() {
  for (const [name, fn] of ASYNC_CHECKS) {
    let ok = false;
    try {
      ok = await fn();
    } catch (err) {
      failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
      continue;
    }
    if (ok) passed++;
    else failures.push(`  ✗ ${name}`);
  }

  console.log(`oz-monitor: ${passed}/${total} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

void main();
