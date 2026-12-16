import { describe, expect, it, vi } from "vitest";

import type { Adapter, Column, Table } from "../../data/adapter";
import { rows5mEmail } from "../datasets/stress";
import {
  buildScenarios,
  getPrimaryKeyDefaultSorting,
  SCENARIO_IDS,
  STUDIO_PAGE_SIZE,
} from "./scenarios";

function column(
  table: string,
  name: string,
  pkPosition: number | null = null,
): Column {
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
    isRequired: pkPosition !== null,
    name,
    nullable: pkPosition === null,
    pkPosition,
    schema: "public",
    table,
  } as Column;
}

function table(name: string, columns: Column[]): Table {
  return {
    columns: Object.fromEntries(columns.map((item) => [item.name, item])),
    name,
    schema: "public",
  };
}

const lineitem = table("lineitem", [
  column("lineitem", "l_comment"),
  column("lineitem", "l_linenumber", 2),
  column("lineitem", "l_orderkey", 1),
]);
const rows5m = table("rows_5m", [column("rows_5m", "id", 1)]);
const scenarios = buildScenarios({
  lineitem: { table: lineitem, rows: 6_001_215 },
  rows5m: { table: rows5m, rows: 5_000_000 },
  wide71: { table: table("wide_71", [column("wide_71", "id", 1)]) },
  largeValues: {
    table: table("large_values", [column("large_values", "id", 1)]),
  },
});

describe("getPrimaryKeyDefaultSorting", () => {
  it("sorts by every primary-key column in key order, like the table view", () => {
    expect(getPrimaryKeyDefaultSorting(lineitem)).toEqual([
      { column: "l_orderkey", direction: "asc" },
      { column: "l_linenumber", direction: "asc" },
    ]);
  });

  it("returns no order for a table without a primary key", () => {
    expect(
      getPrimaryKeyDefaultSorting(table("log", [column("log", "line")])),
    ).toEqual([]);
  });
});

describe("buildScenarios", () => {
  it("builds exactly the scenarios SCENARIO_IDS lists, which --only is checked against", () => {
    expect(scenarios.map((scenario) => scenario.id)).toEqual(SCENARIO_IDS);
  });

  it("builds every scenario with a metric id the results format accepts", () => {
    expect(scenarios.map((scenario) => scenario.id)).toEqual([
      "data.page.first.tpch-lineitem",
      "data.page.deep.tpch-lineitem",
      "data.sort.pk.tpch-lineitem",
      "data.sort.unindexed.tpch-lineitem",
      "data.filter.tpch-lineitem",
      "data.search.tpch-lineitem",
      "data.page.first.rows5m",
      "data.page.deep.rows5m",
      "data.sort.pk.rows5m",
      "data.sort.unindexed.rows5m",
      "data.filter.rows5m",
      "data.search.rows5m",
      "data.page.first.wide71",
      "data.page.first.largevalues",
      "data.introspect.tables1500",
    ]);
  });

  it("asks for Studio's page size and the last page for a deep page", () => {
    const deepPage = scenarios.find(
      (scenario) => scenario.id === "data.page.deep.rows5m",
    );

    expect(deepPage?.request).toMatchObject({
      method: "query",
      table: "public.rows_5m",
      pageSize: STUDIO_PAGE_SIZE,
      pageIndex: 5_000_000 / STUDIO_PAGE_SIZE - 1,
      sortOrder: [{ column: "id", direction: "asc" }],
    });
  });

  it("sorts like a click on the first key column's sort button: that column only, descending", () => {
    // The header replaces the default [l_orderkey asc, l_linenumber asc]
    // with the clicked column (TanStack's toggleSorting without multi-sort).
    expect(
      scenarios.find((scenario) => scenario.id === "data.sort.pk.tpch-lineitem")
        ?.request.sortOrder,
    ).toEqual([{ column: "l_orderkey", direction: "desc" }]);
  });

  it("sorts an unindexed column like a first click on its header: ascending", () => {
    // An unsorted column's header calls toggleSorting(false) on the first
    // click (ui/studio/grid/DataGridHeader.tsx, handleSortToggle).
    expect(
      ["data.sort.unindexed.tpch-lineitem", "data.sort.unindexed.rows5m"].map(
        (id) =>
          scenarios.find((scenario) => scenario.id === id)?.request.sortOrder,
      ),
    ).toEqual([
      [{ column: "l_shipdate", direction: "asc" }],
      [{ column: "created_at", direction: "asc" }],
    ]);
  });

  it("searches rows5m for the email the seeder gives row 4,242,424", () => {
    expect(
      scenarios.find((scenario) => scenario.id === "data.search.rows5m")
        ?.request.fullTableSearchTerm,
    ).toBe(rows5mEmail(4_242_424));
    expect(rows5mEmail(4_242_424)).toBe("user4242424@example.com");
  });

  it("runs introspection on the database with many tables", () => {
    const introspect = scenarios.at(-1);
    expect(introspect?.database).toBe("manyTables");
    expect(
      scenarios.slice(0, -1).every((item) => item.database === "main"),
    ).toBe(true);
  });

  it("calls the adapter the way the table view does and reports its error", async () => {
    const query = vi.fn<Adapter["query"]>(() =>
      Promise.resolve([
        new Error("canceling statement due to statement timeout"),
      ]),
    );
    const adapter = { query } as unknown as Adapter;
    const firstPage = scenarios[0]!;

    await expect(firstPage.run(adapter)).resolves.toBe(
      "canceling statement due to statement timeout",
    );
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({ table: lineitem, pageIndex: 0, pageSize: 25 }),
      { abortSignal: expect.any(AbortSignal) as AbortSignal },
    );
  });
});
