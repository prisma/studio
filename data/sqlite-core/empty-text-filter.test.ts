import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { coerceToValue } from "../../lib/conversionUtils";
import type { Adapter, FilterOperator, Table } from "../adapter";
import { createNodeSQLiteExecutor } from "../node-sqlite";
import { createSQLiteAdapter } from "./adapter";

// A text filter with an empty value compares against the empty string, not
// NULL, whether the column is nullable or NOT NULL with a default
// (PRS-1270). Other column types compare an empty value with NULL, so it
// finds nothing rather than erroring the query, also where the column is NOT
// NULL with a default: a filter never compares with `default` (PRS-1736).
// Values go through `coerceToValue`, as the filter inputs do, unless a case
// passes the raw value a URL hash or an embedder can send.
describe("sqlite-core empty text filtering", () => {
  let adapter: Adapter;
  let database: DatabaseSync;
  let table: Table;

  beforeAll(async () => {
    database = new DatabaseSync(":memory:");
    adapter = createSQLiteAdapter({
      executor: createNodeSQLiteExecutor(database),
    });

    database.exec(`
      create table "f" (
        "id" integer primary key,
        "t" text,
        "v" varchar(16),
        "d" text not null default 'x',
        "dt" date,
        "n" integer not null default 0,
        "r" real not null default 0,
        "b" boolean not null default 0,
        "ts" datetime not null default current_timestamp,
        "dd" date not null default '2020-01-01',
        "bl" blob not null default x'00',
        "j" json not null default '{}',
        "kd" date not null
      );
      insert into "f" ("id", "t", "v", "d", "dt", "kd") values
        (1, 'a', 'a', 'a', '2020-01-01', '2020-01-01'),
        (2, '', '', '', '', ''),
        (3, null, null, 'x', null, '2020-01-02');
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    table = introspection.schemas.main!.tables.f!;
  });

  afterAll(() => {
    database.close();
  });

  async function idsFor(
    column: string,
    operator: FilterOperator,
    typed: string,
    options: { raw?: boolean } = {},
  ) {
    const [error, result] = await adapter.query(
      {
        filter: {
          after: "and",
          filters: [
            {
              after: "and",
              column,
              id: "empty-text-filter",
              kind: "ColumnFilter",
              operator,
              value: options.raw
                ? typed
                : coerceToValue(table.columns[column], operator, typed),
            },
          ],
          id: "root",
          kind: "FilterGroup",
        },
        pageIndex: 0,
        pageSize: 25,
        sortOrder: [],
        table,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();

    return (result?.rows ?? [])
      .map((row) => Number(row.id))
      .sort((a, b) => a - b);
  }

  it.each([
    ["t", "=", "", [2]],
    ["t", "!=", "", [1]],
    ["v", "=", "", [2]],
    ["v", "!=", "", [1]],
    ["d", "=", "", [2]],
    ["d", "!=", "", [1, 3]],
    ["t", "is", "null", [3]],
    ["t", "is not", "null", [1, 2]],
    ["t", "is", "", [3]],
    ["dt", "=", "", []],
    ["dt", "!=", "", []],
  ] as const)("%s %s %j finds %j", async (column, operator, typed, ids) => {
    await expect(idsFor(column, operator, typed)).resolves.toEqual(ids);
  });

  // Every row holds the column's default. A comparison with the empty value
  // finds no row, and `is` / `is not` with an empty value check for NULL, as
  // they do on a text column. (The filter input turns an empty boolean into
  // `false`, so boolean columns are only covered with the raw value below.)
  it.each(
    ["n", "r", "ts", "dd", "bl", "j"].flatMap((column) =>
      (
        [
          ["=", []],
          ["!=", []],
          ["is", []],
          ["is not", [1, 2, 3]],
        ] as const
      ).map(([operator, ids]) => [column, operator, ids] as const),
    ),
  )(
    "NOT NULL %s with a default: %s with an empty value finds %j",
    async (column, operator, ids) => {
      await expect(idsFor(column, operator, "")).resolves.toEqual(ids);
    },
  );

  it.each([
    ["n", "="],
    ["n", "!="],
    ["n", "<"],
    ["r", ">="],
    ["b", "="],
  ] as const)(
    "NOT NULL %s with a default: raw empty value with %s finds no row",
    async (column, operator) => {
      await expect(
        idsFor(column, operator, "", { raw: true }),
      ).resolves.toEqual([]);
    },
  );

  // Without a default there is no DEFAULT to avoid: an empty value keeps
  // matching an empty value the column can hold.
  it.each([
    ["=", [2]],
    ["!=", [1, 3]],
  ] as const)(
    "NOT NULL date without a default: %s with an empty value finds %j",
    async (operator, ids) => {
      await expect(idsFor("kd", operator, "")).resolves.toEqual(ids);
    },
  );
});
