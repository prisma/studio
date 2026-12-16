import { randomUUID } from "node:crypto";

import type { PendingQuery, Row, Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { serializeError } from "../../../data/bff/index";
import { createPostgresJSExecutor } from "../../../data/postgresjs/index";
import { isBenchDependencyInstalled } from "../../core/bench-dependencies";
import {
  type BenchDatabase,
  createBenchSqlClient,
  openBenchDatabase,
} from "../../core/postgres";
import { BENCH_TOKEN_HEADER, type RunningHost, startHost } from "./host";

/**
 * Checks, on a real PostgreSQL server the harness starts, the two properties
 * the repo demo host lacks: queries run concurrently, and a query whose
 * request the browser abandons is cancelled in the database. Skipped until
 * `pnpm bench:install` has installed the embedded PostgreSQL binaries.
 */
describe.skipIf(!isBenchDependencyInstalled("embedded-postgres"))(
  "benchmark host on PostgreSQL",
  () => {
    const token = "postgres-test-token";
    let database: BenchDatabase;
    let client: Sql;
    let admin: Sql;
    let bystander: Sql;
    let bystanderSleep: PendingQuery<Row[]>;
    let host: RunningHost;

    const runQuery = (
      sql: string,
      signal?: AbortSignal,
      target: RunningHost = host,
    ) =>
      fetch(`${target.url}/api/query?db=main`, {
        body: JSON.stringify({
          procedure: "query",
          query: { parameters: [], sql },
        }),
        headers: {
          "Content-Type": "application/json",
          [BENCH_TOKEN_HEADER]: token,
        },
        method: "POST",
        signal,
      });

    // Marks this file's queries, so the checks count only those.
    const marker = `studio-bench-host-test-${randomUUID()}`;
    const sleep = (seconds: number) =>
      `select pg_sleep(${seconds}) /* ${marker} */`;
    const activeSleeps = async () => {
      const [row] = await admin<{ count: number }[]>`
      select count(*)::int as count from pg_stat_activity
      where state = 'active' and pid <> pg_backend_pid()
        and query like ${`%${marker}%`}`;
      return row?.count ?? 0;
    };

    const waitFor = async (
      condition: () => Promise<boolean>,
      timeoutMs: number,
    ) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await condition()) return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    };

    beforeAll(async () => {
      database = await openBenchDatabase();
      client = createBenchSqlClient(database.connectionString, { max: 4 });
      admin = createBenchSqlClient(database.connectionString, { max: 1 });
      // Another session sleeping on the same server, as on a shared
      // STUDIO_BENCH_DATABASE_URL server. The checks below must not count it.
      const bystanderSql = `select pg_sleep(120) /* studio-bench-bystander-${randomUUID()} */`;
      bystander = createBenchSqlClient(database.connectionString, { max: 1 });
      bystanderSleep = bystander.unsafe(bystanderSql);
      bystanderSleep.catch(() => undefined);
      expect(
        await waitFor(
          async () =>
            (
              await admin<{ count: number }[]>`
                select count(*)::int as count from pg_stat_activity
                where state = 'active' and query = ${bystanderSql}`
            )[0]?.count === 1,
          5_000,
        ),
      ).toBe(true);
      host = await startHost({
        assets: new Map(),
        executors: new Map([["main", createPostgresJSExecutor(client)]]),
        maxConcurrentQueries: 3,
        renderHtml: () => "",
        serializeError,
        token,
      });
    });

    afterAll(async () => {
      await host?.close();
      await client?.end({ timeout: 5 });
      bystanderSleep?.cancel();
      await bystander?.end({ timeout: 5 });
      await admin?.end({ timeout: 5 });
      await database?.close();
    });

    it("answers a quick query while a slow one is still running", async () => {
      const slow = new AbortController();
      const slowRequest = runQuery(sleep(5), slow.signal).catch(() => null);
      expect(
        await waitFor(async () => (await activeSleeps()) === 1, 5_000),
      ).toBe(true);

      const startedAt = performance.now();
      const quick = await runQuery("select 1 as one");
      const quickMs = performance.now() - startedAt;

      expect(await quick.json()).toEqual([null, [{ one: 1 }]]);
      // One at a time, it would wait for the 5 s sleep.
      expect(quickMs).toBeLessThan(2_500);
      expect(await activeSleeps()).toBe(1);

      slow.abort();
      await slowRequest;
    }, 30_000);

    it("cancels the query in PostgreSQL when the browser abandons the request", async () => {
      expect(
        await waitFor(async () => (await activeSleeps()) === 0, 5_000),
      ).toBe(true);
      const controller = new AbortController();
      const request = runQuery(sleep(30), controller.signal).catch(
        () => "abandoned",
      );
      expect(
        await waitFor(async () => (await activeSleeps()) === 1, 5_000),
      ).toBe(true);

      controller.abort();

      expect(await request).toBe("abandoned");
      // Without cancellation the sleep would hold its connection for 30 s.
      expect(
        await waitFor(async () => (await activeSleeps()) === 0, 3_000),
      ).toBe(true);
      expect(host.stats().abortedRequests).toBeGreaterThanOrEqual(1);
    }, 30_000);

    it("still cancels when every request slot is busy", async () => {
      expect(
        await waitFor(async () => (await activeSleeps()) === 0, 5_000),
      ).toBe(true);
      // Studio's executor cancels through the same pool, so the host must
      // keep a connection free for pg_cancel_backend.
      const pool = createBenchSqlClient(database.connectionString, { max: 3 });
      const smallHost = await startHost({
        assets: new Map(),
        executors: new Map([["main", createPostgresJSExecutor(pool)]]),
        maxConcurrentQueries: 2,
        renderHtml: () => "",
        serializeError,
        token,
      });

      try {
        const controllers = [0, 1, 2].map(() => new AbortController());
        const requests = controllers.map((controller) =>
          runQuery(sleep(30), controller.signal, smallHost).catch(
            () => "abandoned",
          ),
        );
        expect(
          await waitFor(async () => (await activeSleeps()) >= 2, 5_000),
        ).toBe(true);

        for (const controller of controllers) controller.abort();

        expect(await Promise.all(requests)).toEqual([
          "abandoned",
          "abandoned",
          "abandoned",
        ]);
        expect(
          await waitFor(async () => (await activeSleeps()) === 0, 3_000),
        ).toBe(true);
      } finally {
        await smallHost.close();
        await pool.end({ timeout: 5 });
      }
    }, 30_000);

    it("lints SQL with the database's own parser", async () => {
      const response = await fetch(`${host.url}/api/query?db=main`, {
        body: JSON.stringify({
          procedure: "sql-lint",
          sql: "select * from no_such_table",
        }),
        headers: {
          "Content-Type": "application/json",
          [BENCH_TOKEN_HEADER]: token,
        },
        method: "POST",
      });
      const [error, result] = (await response.json()) as [
        unknown,
        { diagnostics: { message: string; severity: string }[] },
      ];

      expect(error).toBeNull();
      expect(
        result.diagnostics.map(({ message, severity }) => ({
          mentionsTable: message.includes("no_such_table"),
          severity,
        })),
      ).toEqual([{ mentionsTable: true, severity: "error" }]);
    }, 30_000);
  },
);
