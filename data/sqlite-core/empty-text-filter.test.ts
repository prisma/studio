import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { coerceToValue } from "../../lib/conversionUtils";
import type { Adapter, FilterOperator, Table } from "../adapter";
import { createNodeSQLiteExecutor } from "../node-sqlite";
import { createSQLiteAdapter } from "./adapter";

// A text filter with an empty value compares against the empty string, not
// NULL, whether the column is nullable or NOT NULL with a default
// (PRS-1270). Other column types keep comparing an empty value with NULL, so
// it finds nothing rather than erroring the query. Values go through
// `coerceToValue`, as the filter inputs do.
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
        "dt" date
      );
      insert into "f" ("id", "t", "v", "d", "dt") values
        (1, 'a', 'a', 'a', '2020-01-01'),
        (2, '', '', '', ''),
        (3, null, null, 'x', null);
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
              value: coerceToValue(table.columns[column], operator, typed),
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
});
