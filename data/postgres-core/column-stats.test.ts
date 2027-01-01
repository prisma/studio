import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { Adapter, Column } from "../adapter";
import { createMySQLAdapter } from "../mysql-core";
import { createPGLiteExecutor } from "../pglite";
import { createSQLiteAdapter } from "../sqlite-core";
import { createPostgresAdapter } from "./adapter";
import { type ColumnStatsRow, parseColumnStatsRow } from "./column-stats";

/** Values with their shares rounded, so sampled floats compare exactly. */
function shares(values: { fraction: number; value: string }[]) {
  return values.map(({ fraction, value }) => [
    value,
    Math.round(fraction * 1000) / 1000,
  ]);
}

function row(overrides: Partial<ColumnStatsRow>): ColumnStatsRow {
  return {
    analyzed_at: null,
    has_stats: true,
    most_common_freqs: [],
    most_common_vals: [],
    n_distinct: 0,
    null_frac: 0,
    relkind: "r",
    reltuples: 1000,
    ...overrides,
  };
}

describe("parseColumnStatsRow", () => {
  it("reads a positive n_distinct as the distinct count", () => {
    const stats = parseColumnStatsRow(row({ n_distinct: 4 }));

    expect(stats?.distinctCount).toBe(4);
    expect(stats?.isEveryValueUnique).toBe(false);
  });

  it("reads a negative n_distinct as a share of the estimated rows", () => {
    const stats = parseColumnStatsRow(
      row({ n_distinct: -0.25, reltuples: 2000 }),
    );

    expect(stats?.distinctCount).toBe(500);
    expect(stats?.isEveryValueUnique).toBe(false);
  });

  it("reads n_distinct -1 as every value unique", () => {
    const stats = parseColumnStatsRow(row({ n_distinct: -1, reltuples: 300 }));

    expect(stats?.distinctCount).toBe(300);
    expect(stats?.isEveryValueUnique).toBe(true);
  });

  it("leaves the distinct count unknown when Postgres does not know it", () => {
    expect(parseColumnStatsRow(row({ n_distinct: 0 }))?.distinctCount).toBe(
      null,
    );
    // reltuples is -1 for a table that was never vacuumed or analysed.
    expect(
      parseColumnStatsRow(row({ n_distinct: -0.5, reltuples: -1 }))
        ?.distinctCount,
    ).toBe(null);
  });

  it("reads null_frac as the NULL share", () => {
    expect(parseColumnStatsRow(row({ null_frac: 0.2 }))?.nullFraction).toBe(
      0.2,
    );
  });

  it("reads the most common values with their shares, in order", () => {
    const stats = parseColumnStatsRow(
      row({
        most_common_freqs: [0.5, 0.2],
        most_common_vals: ["DE", 'a "quoted", value'],
        n_distinct: 5,
      }),
    );

    expect(stats?.mostCommonValues).toEqual([
      { fraction: 0.5, value: "DE" },
      { fraction: 0.2, value: 'a "quoted", value' },
    ]);
  });

  it("accepts the arrays as JSON text, as some drivers return json", () => {
    const stats = parseColumnStatsRow(
      row({
        most_common_freqs: "[0.6]",
        most_common_vals: '["x"]',
        n_distinct: "2",
        null_frac: "0.1",
      }),
    );

    expect(stats?.mostCommonValues).toEqual([{ fraction: 0.6, value: "x" }]);
    expect(stats?.distinctCount).toBe(2);
    expect(stats?.nullFraction).toBe(0.1);
  });

  it("gives the other values the remaining share and count", () => {
    const stats = parseColumnStatsRow(
      row({
        most_common_freqs: [0.5, 0.2],
        most_common_vals: ["DE", "US"],
        n_distinct: 12,
        null_frac: 0.1,
      }),
    );

    expect(stats?.otherValuesCount).toBe(10);
    expect(stats?.otherValuesFraction).toBe(0.2);
  });

  it("has no other values when the common values cover every row", () => {
    const stats = parseColumnStatsRow(
      row({
        most_common_freqs: [0.7, 0.2],
        most_common_vals: ["a", "b"],
        n_distinct: 2,
        null_frac: 0.1,
      }),
    );

    expect(stats?.otherValuesCount).toBe(0);
    expect(stats?.otherValuesFraction).toBe(0);
  });

  it("shows no values rather than mismatched ones", () => {
    const stats = parseColumnStatsRow(
      row({ most_common_freqs: [0.5], most_common_vals: ["(1,1)", "(0,0)"] }),
    );

    expect(stats?.mostCommonValues).toEqual([]);
  });

  it("shows at most 10 common values and counts the rest as other values", () => {
    const values = Array.from({ length: 40 }, (_, index) => `v${index}`);
    const stats = parseColumnStatsRow(
      row({
        most_common_freqs: values.map(() => 1 / 60),
        most_common_vals: values,
        n_distinct: 2040,
      }),
    );

    expect(stats?.mostCommonValues.map((entry) => entry.value)).toEqual(
      values.slice(0, 10),
    );
    expect(stats?.otherValuesCount).toBe(2030);
    expect(stats?.otherValuesFraction).toBeCloseTo(50 / 60, 3);
  });

  it("reads a unique column with NULLs as every value unique", () => {
    // Postgres stores -(1 - null_frac) for a column whose values all differ.
    const stats = parseColumnStatsRow(
      row({ n_distinct: -0.8, null_frac: 0.2, reltuples: 1000 }),
    );

    expect(stats?.isEveryValueUnique).toBe(true);
    expect(stats?.distinctCount).toBe(800);
  });

  it("returns null when there are no statistics", () => {
    expect(parseColumnStatsRow(undefined)).toBe(null);
    expect(parseColumnStatsRow(row({ has_stats: false }))).toBe(null);
    expect(parseColumnStatsRow(row({ has_stats: null }))).toBe(null);
  });
});

function column(table: string, name: string, schema = "public"): Column {
  return {
    datatype: {
      group: "string",
      isArray: false,
      isNative: true,
      name: "text",
      options: [],
      schema: "pg_catalog",
    },
    defaultValue: null,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: false,
    name,
    nullable: true,
    pkPosition: null,
    schema,
    table,
  };
}

describe("postgres-core columnStats (PGlite)", () => {
  let adapter: Adapter;
  let pglite: PGlite;
  const options = () => ({ abortSignal: new AbortController().signal });

  beforeAll(async () => {
    pglite = new PGlite();
    adapter = createPostgresAdapter({ executor: createPGLiteExecutor(pglite) });

    // 100 rows: 50 DE, 20 US, 10 FR, 10 unique values, 10 NULL.
    await pglite.exec(`
      create table "public"."visits" ("id" serial primary key, "country" text);
      insert into "public"."visits" ("country")
        select case
          when g <= 50 then 'DE'
          when g <= 70 then 'US'
          when g <= 80 then 'FR'
          when g <= 90 then 'unique-' || g
          else null
        end
        from generate_series(1, 100) g;
      analyze "public"."visits";

      create table "public"."never_analyzed" ("name" text);
      insert into "public"."never_analyzed" values ('a'), ('b');

      create table "public"."parent" ("kind" text);
      create table "public"."child" () inherits ("public"."parent");
      insert into "public"."parent" select 'parent-only' from generate_series(1, 10);
      insert into "public"."child" select 'child' from generate_series(1, 30);
      analyze "public"."parent";

      create table "public"."events" ("kind" text, "day" int) partition by range ("day");
      create table "public"."events_1" partition of "public"."events" for values from (0) to (100);
      insert into "public"."events" select 'click', g from generate_series(0, 39) g;
      analyze "public"."events";

      create table "public"."uparent" ("code" text);
      create table "public"."uchild" () inherits ("public"."uparent");
      insert into "public"."uchild" select 'code-' || g from generate_series(1, 1000) g;
      analyze "public"."uchild";
      analyze "public"."uparent";

      create view "public"."visits_view" as select * from "public"."visits";

      create schema "odd ""schema""";
      create table "odd ""schema""".";drop table x;--" ("col""umn" text);
      insert into "odd ""schema""".";drop table x;--" values ('v'), ('v'), (null);
      analyze "odd ""schema""".";drop table x;--";
    `);
  });

  afterAll(async () => {
    await pglite.close();
  });

  it("reads the NULL share, distinct count and most common values", async () => {
    const [error, result] = await adapter.columnStats!(
      { column: column("visits", "country") },
      options(),
    );

    expect(error).toBe(null);
    const stats = result!.stats!;
    expect(stats.nullFraction).toBeCloseTo(0.1, 5);
    expect(stats.distinctCount).toBe(13);
    expect(shares(stats.mostCommonValues.slice(0, 3))).toEqual([
      ["DE", 0.5],
      ["US", 0.2],
      ["FR", 0.1],
    ]);
    expect(stats.otherValuesFraction).toBeCloseTo(0.1, 5);
    expect(stats.otherValuesCount).toBe(10);
    expect(result!.analyzedAt).toBeGreaterThan(Date.now() - 60 * 60 * 1000);
  });

  it("reads -1 for a unique column as every value unique", async () => {
    const [, result] = await adapter.columnStats!(
      { column: column("visits", "id") },
      options(),
    );

    expect(result!.stats!.isEveryValueUnique).toBe(true);
    expect(result!.stats!.distinctCount).toBe(100);
  });

  it("returns no statistics for a table that was never analysed", async () => {
    const [error, result] = await adapter.columnStats!(
      { column: column("never_analyzed", "name") },
      options(),
    );

    expect(error).toBe(null);
    expect(result!.stats).toBe(null);
  });

  it("uses the statistics that include inheritance children", async () => {
    const [, result] = await adapter.columnStats!(
      { column: column("parent", "kind") },
      options(),
    );

    expect(shares(result!.stats!.mostCommonValues)).toEqual([
      ["child", 0.75],
      ["parent-only", 0.25],
    ]);
  });

  it("reads the statistics of a partitioned table", async () => {
    const [, result] = await adapter.columnStats!(
      { column: column("events", "kind") },
      options(),
    );

    expect(shares(result!.stats!.mostCommonValues)).toEqual([["click", 1]]);
  });

  it("passes names that need quoting as parameters", async () => {
    const [error, result] = await adapter.columnStats!(
      { column: column(";drop table x;--", 'col"umn', 'odd "schema"') },
      options(),
    );

    expect(error).toBe(null);
    expect(result!.stats!.nullFraction).toBeCloseTo(1 / 3, 5);
    expect(result!.stats!.mostCommonValues[0]?.value).toBe("v");
  });

  it("counts the children's rows for a parent whose values are unique", async () => {
    const [, result] = await adapter.columnStats!(
      { column: column("uparent", "code") },
      options(),
    );

    expect(result!.stats!.isEveryValueUnique).toBe(true);
    expect(result!.stats!.distinctCount).toBe(1000);
  });

  it("says a view has no statistics of its own", async () => {
    const [error, result] = await adapter.columnStats!(
      { column: column("visits_view", "country") },
      options(),
    );

    expect(error).toBe(null);
    expect(result!.stats).toBe(null);
    expect(result!.isView).toBe(true);
  });

  it("gives up with a plain message when Postgres does not answer in time", async () => {
    vi.useFakeTimers();

    try {
      const hanging = createPostgresAdapter({
        executor: {
          execute: (_query, executeOptions) =>
            new Promise((resolve) => {
              executeOptions?.abortSignal?.addEventListener("abort", () =>
                resolve([new Error("This operation was aborted")]),
              );
            }),
        },
      });
      const pending = hanging.columnStats!(
        { column: column("visits", "country") },
        options(),
      );

      await vi.advanceTimersByTimeAsync(5_000);
      const [error] = await pending;

      expect(error?.message).toBe(
        "Postgres did not return the statistics within 5 seconds.",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a failed query as an error", async () => {
    const failing = createPostgresAdapter({
      executor: {
        execute: () => Promise.resolve([new Error("permission denied")]),
      },
    });

    const [error] = await failing.columnStats!(
      { column: column("visits", "country") },
      options(),
    );

    expect(error?.message).toContain("permission denied");
  });

  it("is not offered by the MySQL and SQLite adapters", () => {
    const executor = {
      execute: () => Promise.resolve([null, []]),
      executeSequence: () => Promise.resolve([null, []]),
    } as never;

    expect("columnStats" in createMySQLAdapter({ executor })).toBe(false);
    expect("columnStats" in createSQLiteAdapter({ executor })).toBe(false);
  });
});
