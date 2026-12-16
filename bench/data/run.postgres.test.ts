import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isBenchDependencyInstalled } from "../core/bench-dependencies";
import type { BenchMetric } from "../core/format";
import {
  type BenchDatabase,
  createBenchSqlClient,
  openBenchDatabase,
} from "../core/postgres";
import { seedDatasets, type SeededDataset } from "../datasets";
import { runScenarios } from "./run";
import { SCENARIO_IDS } from "./scenarios";

const SCALE = 0.01;

/**
 * The whole query benchmark at a tiny scale, against a real server started
 * from the embedded-postgres binaries: seeding with DuckDB's TPC-H data,
 * every scenario through Studio's adapter, and EXPLAIN with SERIALIZE.
 * Skipped until `pnpm bench:install` has installed the dependencies.
 */
describe.skipIf(
  !isBenchDependencyInstalled("embedded-postgres") ||
    !isBenchDependencyInstalled("@duckdb/node-api"),
)("the query benchmark on a real server", () => {
  let database: BenchDatabase;
  let datasets: SeededDataset[];
  let metrics: BenchMetric[];

  const metric = (id: string) => {
    const found = metrics.find((candidate) => candidate.id === id);

    if (!found) {
      throw new Error(`No metric ${id}`);
    }

    return found;
  };
  const dataset = (name: SeededDataset["name"]) =>
    datasets.find((candidate) => candidate.name === name)!;
  const withClient = async <T>(
    connectionString: string,
    action: (sql: Sql) => Promise<T>,
  ): Promise<T> => {
    const sql = createBenchSqlClient(connectionString, { max: 1 });

    try {
      return await action(sql);
    } finally {
      await sql.end({ timeout: 5 });
    }
  };
  const checksums = () =>
    withClient(database.connectionString, async (sql) => {
      const [row] = await sql<Record<string, string>[]>`
        select
          (select md5(string_agg(t::text, '|' order by l_orderkey, l_linenumber)) from tpch.lineitem t) as lineitem,
          (select md5(string_agg(t::text, '|' order by o_orderkey)) from tpch.orders t) as orders,
          (select md5(string_agg(t::text, '|' order by id)) from public.rows_5m t) as rows5m,
          (select md5(string_agg(t::text, '|' order by id)) from public.wide_71 t) as wide71,
          (select md5(string_agg(t::text, '|' order by id)) from public.large_values t) as largevalues
      `;
      return row;
    });

  beforeAll(async () => {
    database = await openBenchDatabase({ env: {} });
    datasets = await seedDatasets(database, { scale: SCALE });
    metrics = await runScenarios(
      datasets,
      { warmupRuns: 0, measuredRuns: 1, only: undefined },
      () => {},
    );
  }, 300_000);

  afterAll(async () => {
    await database?.close();
  });

  it("seeds every dataset with the rows its plan asks for", async () => {
    const counts = await withClient(
      database.connectionString,
      (sql) => sql`
      select
        (select count(*) from tpch.lineitem)::int as lineitem,
        (select count(*) from public.rows_5m)::int as rows5m,
        (select count(*) from public.wide_71)::int as wide71,
        (select count(*) from public.large_values)::int as largevalues
    `,
    );
    const tables = await withClient(
      dataset("tables1500").connectionString,
      (sql) => sql`
        select count(*)::int as count from pg_tables where schemaname = 'public'
      `,
    );

    expect(counts[0]).toEqual({
      lineitem: dataset("tpch-lineitem").rows,
      rows5m: dataset("rows5m").rows,
      wide71: dataset("wide71").rows,
      largevalues: dataset("largevalues").rows,
    });
    expect(dataset("tpch-lineitem").rows).toBeGreaterThan(50_000);
    expect(tables[0]?.count).toBe(1_500);
  });

  it("times every scenario through Studio's adapter without an error", () => {
    expect(SCENARIO_IDS.map((id) => [id, metric(id).error ?? null])).toEqual(
      SCENARIO_IDS.map((id) => [id, null]),
    );
  });

  it("finds the one seeded row the rows5m search looks for", () => {
    expect(metric("data.search.rows5m.rows").samples).toEqual([1]);
  });

  it("runs EXPLAIN with SERIALIZE and the bound parameters for every scenario", () => {
    expect(
      SCENARIO_IDS.filter((id) => !(metric(`${id}.buffers`).samples[0]! > 0)),
    ).toEqual([]);

    expect(
      (
        metric("data.page.first.largevalues").details?.explain as {
          serializedKb?: number;
        }
      ).serializedKb,
    ).toBeGreaterThan(1_000);
  });

  it("counts the same buffers for a scenario run alone as after the others", async () => {
    const alone = await runScenarios(
      datasets,
      { warmupRuns: 0, measuredRuns: 1, only: "data.page.first.largevalues" },
      () => {},
    );

    expect(
      alone.find((item) => item.id === "data.page.first.largevalues.buffers")
        ?.samples,
    ).toEqual(metric("data.page.first.largevalues.buffers").samples);
  });

  it("measures the same bytes when the database's timezone isn't UTC", async () => {
    // Introspection returns the session's timezone name, and PostgreSQL
    // writes timestamptz values in the session's zone.
    const setTimezone = (zone: string | undefined) =>
      withClient(database.connectionString, async (sql) => {
        for (const name of [
          dataset("rows5m").databaseName,
          dataset("tables1500").databaseName,
        ]) {
          await sql.unsafe(
            zone
              ? `alter database "${name}" set timezone to '${zone}'`
              : `alter database "${name}" reset timezone`,
          );
        }
      });
    const bytes = (metrics: BenchMetric[]) =>
      metrics
        .filter((item) => item.id.endsWith(".bytes"))
        .map((item) => [item.id, item.samples]);

    await setTimezone("Asia/Kolkata");

    try {
      const again = [
        ...(await runScenarios(
          datasets,
          { warmupRuns: 0, measuredRuns: 1, only: "data.page.first.rows5m" },
          () => {},
        )),
        ...(await runScenarios(
          datasets,
          {
            warmupRuns: 0,
            measuredRuns: 1,
            only: "data.introspect.tables1500",
          },
          () => {},
        )),
      ];

      expect(bytes(again)).toEqual(
        bytes(
          metrics.filter(
            (item) =>
              item.id === "data.page.first.rows5m.bytes" ||
              item.id === "data.introspect.tables1500.bytes",
          ),
        ),
      );
    } finally {
      await setTimezone(undefined);
    }
  }, 120_000);

  it("seeds the same data again, replacing its own 1,500-table database", async () => {
    const siblingOid = () =>
      withClient(
        database.connectionString,
        (sql) => sql`
          select oid::int as oid from pg_database
          where datname = ${dataset("tables1500").databaseName}
        `,
      );
    const before = { data: await checksums(), sibling: await siblingOid() };

    await seedDatasets(database, { scale: SCALE });

    expect(await checksums()).toEqual(before.data);
    expect(await siblingOid()).not.toEqual(before.sibling);
  }, 300_000);
});
