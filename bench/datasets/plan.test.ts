import { describe, expect, it } from "vitest";

import { getDatasetPlans, manyTableName, parseScale } from "./plan";

describe("parseScale", () => {
  it("defaults to the full scale", () => {
    expect(parseScale(undefined)).toBe(1);
  });

  it("accepts CI and larger scales", () => {
    expect(parseScale("0.01")).toBe(0.01);
    expect(parseScale("10")).toBe(10);
  });

  it.each(["0", "-1", "11", "abc", ""])("rejects %j", (value) => {
    expect(() => parseScale(value)).toThrow(/--scale must be a number/);
  });

  it("rejects scales below 0.01, where TPC-H's generator repeats partsupp keys", () => {
    expect(() => parseScale("0.001")).toThrow(
      "--scale must be a number from 0.01 to 10, for example 1 (full) or 0.01 (CI).",
    );
  });
});

describe("getDatasetPlans", () => {
  it("plans the full datasets at scale 1", () => {
    expect(
      getDatasetPlans(1).map(
        ({ database, name, rows, schema, table, tables }) => ({
          database,
          name,
          rows,
          schema,
          table,
          tables,
        }),
      ),
    ).toEqual([
      {
        database: "main",
        name: "tpch-lineitem",
        rows: 6_001_215,
        schema: "tpch",
        table: "lineitem",
        tables: 8,
      },
      {
        database: "main",
        name: "rows5m",
        rows: 5_000_000,
        schema: "public",
        table: "rows_5m",
        tables: 1,
      },
      {
        database: "main",
        name: "wide71",
        rows: 100_000,
        schema: "public",
        table: "wide_71",
        tables: 1,
      },
      {
        database: "main",
        name: "largevalues",
        rows: 1_000,
        schema: "public",
        table: "large_values",
        tables: 1,
      },
      {
        database: "manyTables",
        name: "tables1500",
        rows: 10,
        schema: "public",
        table: "table_0001",
        tables: 1_500,
      },
    ]);
  });

  it("keeps enough rows at CI scale for every UI scenario", () => {
    const rows = Object.fromEntries(
      getDatasetPlans(0.01).map((plan) => [plan.name, plan.rows]),
    );

    expect(rows).toMatchObject({
      rows5m: 50_000,
      // 500 rows per page needs a second page.
      wide71: 1_000,
      // A full 25-row page.
      largevalues: 100,
      tables1500: 10,
    });
    expect(
      getDatasetPlans(0.01).find((plan) => plan.name === "tables1500")?.tables,
    ).toBe(1_500);
  });

  it("labels the standard set as derived from TPC-H", () => {
    expect(getDatasetPlans(1)[0]?.source).toMatch(/^derived from TPC-H/);
  });
});

describe("manyTableName", () => {
  it("pads table numbers to four digits", () => {
    expect(manyTableName(1)).toBe("table_0001");
    expect(manyTableName(1_500)).toBe("table_1500");
  });
});
