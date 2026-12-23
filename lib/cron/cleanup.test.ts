import assert from "node:assert/strict";
import { GET } from "@/app/api/cron/cleanup/route";
import { PURGEABLE_HELD_SEND_STATES, runCleanup } from "./cleanup";

type Row = Record<string, unknown>;
type Predicate = (row: Row) => boolean;

/**
 * In-memory stand-in for the slice of the Supabase query builder cleanup uses.
 * It applies the filters for real, so the assertions are about which rows
 * survive rather than which methods were called.
 */
function fakeSupabase(tables: Record<string, Row[]>, failing: string[] = []) {
  const client = {
    from(table: string) {
      const predicates: Predicate[] = [];
      let remove = false;
      const builder = {
        select(_columns: string, options: { head: boolean }) {
          assert.equal(options.head, true, "a dry run must not fetch rows");
          return builder;
        },
        delete() {
          remove = true;
          return builder;
        },
        lt(column: string, value: string) {
          predicates.push((r) => r[column] !== null && String(r[column]) < value);
          return builder;
        },
        is(column: string, value: null) {
          predicates.push((r) => r[column] === value);
          return builder;
        },
        in(column: string, values: string[]) {
          predicates.push((r) => values.includes(String(r[column])));
          return builder;
        },
        or(expression: string) {
          const match = expression.match(
            /^locked_until\.is\.null,locked_until\.lt\.(.+)$/,
          );
          assert.ok(match, `unexpected or() filter: ${expression}`);
          predicates.push(
            (r) => r.locked_until === null || String(r.locked_until) < match[1],
          );
          return builder;
        },
        then(resolve: (value: unknown) => unknown) {
          if (failing.includes(table)) {
            return resolve({ count: null, error: { message: "boom" } });
          }
          const rows = tables[table] ?? [];
          const matched = rows.filter((r) => predicates.every((p) => p(r)));
          if (remove) tables[table] = rows.filter((r) => !matched.includes(r));
          return resolve({ count: matched.length, error: null });
        },
      };
      return builder;
    },
  };
  return client as unknown as Parameters<typeof runCleanup>[0];
}

const ago = (days: number) =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
const ahead = (days: number) => ago(-days);

function seed(): Record<string, Row[]> {
  return {
    tella_pending_send: [
      { id: "expired", expires_at: ago(1), claimed_at: null },
      { id: "claimed", expires_at: ago(1), claimed_at: ago(1) },
      { id: "live", expires_at: ahead(1), claimed_at: null },
    ],
    tella_pending_action: [
      { id: "expired", expires_at: ago(1) },
      { id: "live", expires_at: ahead(1) },
    ],
    tella_security_token: [
      { id: "old", created_at: ago(31) },
      { id: "recent", created_at: ago(29) },
    ],
    tella_held_send: ["holding", "executing", "unknown", "sent", "failed", "cancelled"]
      .map((state) => ({ id: state, state, created_at: ago(90) }))
      .concat({ id: "recent-sent", state: "sent", created_at: ago(1) }),
    tella_auth_attempts: [
      { user_id: "idle", window_start: ago(2), locked_until: null },
      { user_id: "locked", window_start: ago(2), locked_until: ahead(1) },
    ],
  };
}

const ids = (rows: Row[]) => rows.map((r) => r.id ?? r.user_id);

async function main() {
  assert.deepEqual(PURGEABLE_HELD_SEND_STATES, ["sent", "failed", "cancelled"]);

  // 1. A dry run reports the counts and deletes nothing
  const expected = {
    pending_sends: 1,
    webauthn_challenges: 0,
    pending_actions: 1,
    security_tokens: 1,
    processed_notifications: 0,
    processed_messages: 0,
    held_sends: 3,
    auth_attempts: 1,
  };
  {
    const tables = seed();
    const before = structuredClone(tables);
    const summary = await runCleanup(fakeSupabase(tables), { dryRun: true });

    assert.deepEqual(summary.results, expected);
    assert.equal(summary.totalRows, 7);
    assert.deepEqual(summary.failed, []);
    assert.deepEqual(tables, before);
  }

  // 2. A real run deletes exactly what the dry run reported
  {
    const tables = seed();
    const summary = await runCleanup(fakeSupabase(tables), { dryRun: false });

    assert.deepEqual(summary.results, expected);
    assert.deepEqual(ids(tables.tella_pending_send), ["claimed", "live"]);
    assert.deepEqual(ids(tables.tella_pending_action), ["live"]);
    assert.deepEqual(ids(tables.tella_security_token), ["recent"]);
    assert.deepEqual(ids(tables.tella_held_send), [
      "holding",
      "executing",
      "unknown",
      "recent-sent",
    ]);
    assert.deepEqual(ids(tables.tella_auth_attempts), ["locked"]);
  }

  // 3. One failing table is reported and does not stop the others
  {
    const tables = seed();
    const summary = await runCleanup(
      fakeSupabase(tables, ["tella_pending_action"]),
      { dryRun: false },
    );

    assert.equal(summary.results.pending_actions, "error: boom");
    assert.deepEqual(summary.failed, ["pending_actions"]);
    assert.equal(summary.results.held_sends, 3);
    assert.equal(summary.totalRows, 6);
  }

  // 4. The route fails closed, before any database client is created
  const call = (query: string, authorization?: string) =>
    GET(
      new Request(`https://example.test/api/cron/cleanup${query}`, {
        headers: authorization ? { authorization } : {},
      }),
    );
  const originalSecret = process.env.CRON_SECRET;
  try {
    delete process.env.CRON_SECRET;
    assert.equal((await call("?dryRun=true", "Bearer ")).status, 401);
    assert.equal((await call("", "Bearer undefined")).status, 401);

    process.env.CRON_SECRET = "test-secret";
    assert.equal((await call("")).status, 401);
    assert.equal((await call("", "Bearer wrong")).status, 401);
    for (const query of ["?dryRun=1", "?dryRun=TRUE", "?dryRun=", "?dryRun=true&dryRun=false"]) {
      assert.equal((await call(query, "Bearer test-secret")).status, 400, query);
    }
  } finally {
    if (originalSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalSecret;
  }
}

main()
  .then(() => console.log("[test] cron cleanup checks passed"))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
