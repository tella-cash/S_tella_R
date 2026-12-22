/**
 * rate-limit tests. Runner-free — run with `pnpm test`.
 *
 * recordAuthAttempt is a thin wrapper: the counting, the lockout and the
 * cooldown all live in the `tella_record_auth_attempt` Postgres function
 * (migrations/0007_auth_attempts.sql). So these tests drive the REAL
 * supabase-js client and the REAL wrapper, and replace only the network
 * underneath them with a fake PostgREST endpoint.
 *
 * The fake models that SQL function line for line, on a controllable clock,
 * so "lockout expires cleanly after the cooldown" is checked against the
 * documented semantics rather than asserted in the abstract. What this does
 * NOT prove is that the deployed SQL still matches migration 0007 — only a
 * database-backed test could, and the repo has none.
 *
 * The other half of the file is the fail-closed contract: whatever the
 * database does wrong (HTTP error, unreachable, empty or malformed reply),
 * the attempt is refused, never waved through.
 */
import assert from "node:assert/strict";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
delete process.env.ALERT_WEBHOOK_URL;
delete process.env.TELLA_AUTH_MAX_ATTEMPTS;
delete process.env.TELLA_AUTH_WINDOW_SECONDS;
delete process.env.TELLA_AUTH_LOCKOUT_SECONDS;

// ---------------------------------------------------------------------------
// A controllable clock. Date.now feeds both the fake database and
// secondsUntil() in the module under test, so they always agree.
// ---------------------------------------------------------------------------

let now = Date.parse("2026-12-21T12:00:00Z");
Date.now = () => now;
const advance = (seconds: number) => {
  now += seconds * 1000;
};

// ---------------------------------------------------------------------------
// Fake PostgREST: tella_record_auth_attempt / tella_reset_auth_attempts.
// ---------------------------------------------------------------------------

interface Row {
  windowStart: number;
  attempts: number;
  lockedUntil: number | null;
}

const table = new Map<string, Row>();
const rpcBodies: Array<Record<string, unknown>> = [];

type Failure = "http" | "network" | "empty" | "malformed" | null;
let failure: Failure = null;
let resetFails = false;

const seconds = (interval: unknown): number => {
  const m = /^(\d+) seconds$/.exec(String(interval));
  if (!m) throw new Error(`unexpected interval ${String(interval)}`);
  return Number(m[1]) * 1000;
};

/** Mirrors migrations/0007_auth_attempts.sql, statement for statement. */
function recordAttempt(body: Record<string, unknown>) {
  const key = `${body.p_user_id}|${body.p_scope}`;
  const max = Number(body.p_max);
  const window = seconds(body.p_window);
  const lockout = seconds(body.p_lockout);

  const row = table.get(key) ?? { windowStart: now, attempts: 0, lockedUntil: null };
  table.set(key, row);

  // Active lockout: refuse without counting.
  if (row.lockedUntil !== null && row.lockedUntil > now) {
    return [{ allowed: false, attempts: row.attempts, locked_until: iso(row.lockedUntil) }];
  }

  // Expired lockout or elapsed window: fresh window.
  if (row.lockedUntil !== null || row.windowStart + window <= now) {
    row.windowStart = now;
    row.attempts = 0;
    row.lockedUntil = null;
  }

  row.attempts += 1;
  if (row.attempts >= max) row.lockedUntil = now + lockout;

  return [
    {
      allowed: true,
      attempts: row.attempts,
      locked_until: row.lockedUntil === null ? null : iso(row.lockedUntil),
    },
  ];
}

const iso = (ms: number) => new Date(ms).toISOString();

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

  if (url.endsWith("/rpc/tella_record_auth_attempt")) {
    rpcBodies.push(body);
    switch (failure) {
      case "network":
        throw new TypeError("fetch failed");
      case "http":
        return json(500, { message: "connection to database lost", code: "08006" });
      case "empty":
        return json(200, []);
      case "malformed":
        return json(200, [{ attempts: 1 }]);
      default:
        return json(200, recordAttempt(body));
    }
  }

  if (url.endsWith("/rpc/tella_reset_auth_attempts")) {
    if (resetFails) return json(500, { message: "reset failed", code: "XX000" });
    table.delete(`${body.p_user_id}|${body.p_scope}`);
    return new Response(null, { status: 204 });
  }

  throw new Error(`unexpected request to ${url}`);
}) as typeof fetch;

// Alerts are console.error lines; capture so the suite stays readable and so
// the lockout alert can be asserted.
const errorLog: string[] = [];
const realConsoleError = console.error;
console.error = (...args: unknown[]) => {
  errorLog.push(args.map(String).join(" "));
};

// Imported after the environment and fetch are in place: the supabase client
// is created lazily on first use and captures the global fetch at that point.
async function load() {
  return import("./rate-limit");
}

function reset() {
  table.clear();
  rpcBodies.length = 0;
  errorLog.length = 0;
  failure = null;
  resetFails = false;
  delete process.env.TELLA_AUTH_MAX_ATTEMPTS;
  delete process.env.TELLA_AUTH_WINDOW_SECONDS;
  delete process.env.TELLA_AUTH_LOCKOUT_SECONDS;
}

const USER = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
const COOLDOWN = 15 * 60;

async function main() {
  const { recordAuthAttempt, resetAuthAttempts, formatRetryAfter } = await load();

  // -------------------------------------------------------------------------
  // Lockout after consecutive failures, for both scopes the issue names.
  // -------------------------------------------------------------------------

  for (const scope of ["pin_verify", "panic_code"] as const) {
    reset();

    for (let i = 1; i <= 4; i++) {
      const r = await recordAuthAttempt(USER, scope);
      assert.equal(r.allowed, true, `${scope}: attempt ${i} allowed`);
      assert.equal(r.attempts, i);
      assert.equal(r.retryAfterSeconds, 0, `${scope}: no lockout before the limit`);
    }

    // The attempt that trips the limit is still checked; the lockout applies
    // from the next one (see the comment at the end of the SQL function).
    const fifth = await recordAuthAttempt(USER, scope);
    assert.equal(fifth.allowed, true, `${scope}: 5th attempt still allowed`);
    assert.equal(fifth.retryAfterSeconds, COOLDOWN, `${scope}: lockout starts after 5th`);

    const sixth = await recordAuthAttempt(USER, scope);
    assert.equal(sixth.allowed, false, `${scope}: 6th attempt refused`);
    assert.equal(sixth.retryAfterSeconds, COOLDOWN);

    const alerts = errorLog.filter((l) => l.includes("[alert:auth_locked_out]"));
    assert.ok(alerts.length >= 1, `${scope}: a lockout raises an alert`);
    assert.ok(
      !alerts.some((l) => l.includes(USER)),
      `${scope}: the alert never names the account`,
    );
  }

  // -------------------------------------------------------------------------
  // A locked-out caller cannot extend or reset their own lockout.
  // -------------------------------------------------------------------------

  reset();
  for (let i = 0; i < 5; i++) await recordAuthAttempt(USER, "pin_verify");

  advance(10 * 60);
  const midway = await recordAuthAttempt(USER, "pin_verify");
  assert.equal(midway.allowed, false, "still locked ten minutes in");
  assert.equal(midway.retryAfterSeconds, 5 * 60, "refused attempts do not push the deadline out");
  assert.equal(midway.attempts, 5, "refused attempts are not counted");

  // -------------------------------------------------------------------------
  // The lockout expires cleanly after the cooldown.
  // -------------------------------------------------------------------------

  // One millisecond early is still locked...
  now += 5 * 60 * 1000 - 1;
  const early = await recordAuthAttempt(USER, "pin_verify");
  assert.equal(early.allowed, false, "locked 1ms before the cooldown ends");

  // ...and exactly at the boundary it is free (SQL: locked_until > now).
  now += 1;
  const after = await recordAuthAttempt(USER, "pin_verify");
  assert.equal(after.allowed, true, "allowed once the cooldown has elapsed");
  assert.equal(after.attempts, 1, "the counter restarts from one, not from the old total");
  assert.equal(after.retryAfterSeconds, 0, "no residual lockout");

  // A full budget is available again, not a partial one.
  for (let i = 2; i <= 4; i++) {
    const r = await recordAuthAttempt(USER, "pin_verify");
    assert.equal(r.allowed, true);
    assert.equal(r.attempts, i);
  }

  // -------------------------------------------------------------------------
  // The rolling window: slow guessing does not accumulate forever.
  // -------------------------------------------------------------------------

  reset();
  for (let i = 0; i < 4; i++) await recordAuthAttempt(USER, "pin_verify");
  advance(COOLDOWN);
  const fresh = await recordAuthAttempt(USER, "pin_verify");
  assert.equal(fresh.allowed, true);
  assert.equal(fresh.attempts, 1, "an elapsed window restarts the count");

  // -------------------------------------------------------------------------
  // Isolation: scopes and users do not lock each other out.
  // -------------------------------------------------------------------------

  reset();
  for (let i = 0; i < 5; i++) await recordAuthAttempt(USER, "pin_verify");
  assert.equal((await recordAuthAttempt(USER, "pin_verify")).allowed, false);
  assert.equal(
    (await recordAuthAttempt(USER, "panic_code")).allowed,
    true,
    "locking the PIN path leaves the freeze door open",
  );
  assert.equal(
    (await recordAuthAttempt(OTHER, "pin_verify")).allowed,
    true,
    "one account's lockout does not touch another's",
  );

  // -------------------------------------------------------------------------
  // Success clears the counter, and a failed clear never breaks the success.
  // -------------------------------------------------------------------------

  reset();
  for (let i = 0; i < 3; i++) await recordAuthAttempt(USER, "pin_verify");
  await resetAuthAttempts(USER, "pin_verify");
  assert.equal((await recordAuthAttempt(USER, "pin_verify")).attempts, 1);

  resetFails = true;
  await resetAuthAttempts(USER, "pin_verify"); // must resolve, not throw
  failure = "network";
  await resetAuthAttempts(USER, "pin_verify");
  failure = null;
  resetFails = false;

  // -------------------------------------------------------------------------
  // FAIL CLOSED. Every way the database can go wrong refuses the attempt.
  // -------------------------------------------------------------------------

  const failures: Array<[Failure, string]> = [
    ["http", "Supabase returns an error"],
    ["network", "Supabase is unreachable"],
    ["empty", "the RPC returns no row"],
    ["malformed", "the RPC returns a row with no verdict"],
  ];

  for (const scope of ["pin_verify", "panic_code"] as const) {
    for (const [mode, label] of failures) {
      reset();
      failure = mode;
      const r = await recordAuthAttempt(USER, scope);
      assert.equal(r.allowed, false, `${scope}: denied when ${label}`);
      assert.equal(r.attempts, 5, `${scope}: reports an exhausted budget when ${label}`);
      assert.equal(
        r.retryAfterSeconds,
        COOLDOWN,
        `${scope}: asks the caller to wait out a full lockout when ${label}`,
      );
    }
  }

  // The refusal is logged without leaking the account.
  reset();
  failure = "http";
  await recordAuthAttempt(USER, "pin_verify");
  assert.ok(errorLog.some((l) => l.includes("[rate-limit] attempt check failed, refusing")));
  assert.ok(!errorLog.some((l) => l.includes(USER)), "the user id is never logged");

  // And recovery is automatic: the next healthy call is counted normally.
  failure = null;
  assert.equal((await recordAuthAttempt(USER, "pin_verify")).allowed, true);

  // -------------------------------------------------------------------------
  // Configuration reaches the database, and a bad value cannot disable it.
  // -------------------------------------------------------------------------

  reset();
  process.env.TELLA_AUTH_MAX_ATTEMPTS = "3";
  process.env.TELLA_AUTH_LOCKOUT_SECONDS = "60";
  await recordAuthAttempt(USER, "pin_verify");
  assert.equal(rpcBodies[0].p_max, 3);
  assert.equal(rpcBodies[0].p_lockout, "60 seconds");
  await recordAuthAttempt(USER, "pin_verify");
  const third = await recordAuthAttempt(USER, "pin_verify");
  assert.equal(third.retryAfterSeconds, 60, "a shorter configured cooldown is honoured");
  assert.equal((await recordAuthAttempt(USER, "pin_verify")).allowed, false);
  advance(60);
  assert.equal((await recordAuthAttempt(USER, "pin_verify")).allowed, true);

  for (const bad of ["0", "-5", "abc", ""]) {
    reset();
    process.env.TELLA_AUTH_MAX_ATTEMPTS = bad;
    await recordAuthAttempt(USER, "pin_verify");
    assert.equal(
      rpcBodies[0].p_max,
      5,
      `TELLA_AUTH_MAX_ATTEMPTS=${JSON.stringify(bad)} falls back to 5, never to "unlimited"`,
    );
  }

  // -------------------------------------------------------------------------
  // formatRetryAfter
  // -------------------------------------------------------------------------

  assert.equal(formatRetryAfter(0), "a minute");
  assert.equal(formatRetryAfter(60), "a minute");
  assert.equal(formatRetryAfter(61), "2 minutes");
  assert.equal(formatRetryAfter(COOLDOWN), "15 minutes");

  console.error = realConsoleError;
  console.log("[test] lib/auth/rate-limit.test.ts passed");
}

main().catch((err) => {
  console.error = realConsoleError;
  console.error(err);
  process.exit(1);
});
