import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { coerceToValue } from "../../lib/conversionUtils";
import type { Adapter, FilterOperator, Table } from "../adapter";
import { createNodeSQLiteExecutor } from "../node-sqlite";
import { createSQLiteAdapter } from "./adapter";

// A filter on a bigint column must match the value the user typed, even
// above 2^53 where a JS number can no longer hold it exactly (PRS-1253).
// Values go through `coerceToValue`, as the filter inputs do.
describe("sqlite-core bigint filtering", () => {
  let adapter: Adapter;
  let database: DatabaseSync;
  let table: Table;

  beforeAll(async () => {
    database = new DatabaseSync(":memory:");
    adapter = createSQLiteAdapter({
      executor: createNodeSQLiteExecutor(database),
    });

    database.exec(`
      create table "big_rows" ("id" integer primary key, "label" text not null);
      insert into "big_rows" ("id", "label") values
        (9007199254740992, '992'),
        (9007199254740993, '993'),
        (9223372036854775807, 'max'),
        (-9223372036854775808, 'min'),
        (42, '42');
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    table = introspection.schemas.main!.tables.big_rows!;
  });

  afterAll(() => {
    database.close();
  });

  async function labelsFor(operator: FilterOperator, typed: string) {
    const [error, result] = await adapter.query(
      {
        filter: {
          after: "and",
          filters: [
            {
              after: "and",
              column: "id",
              id: "bigint-filter",
              kind: "ColumnFilter",
              operator,
              value: coerceToValue(table.columns.id, operator, typed),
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

    return (result?.rows ?? []).map((row) => String(row.label)).sort();
  }

  it.each([
    ["=", "9007199254740993", ["993"]],
    ["=", "9007199254740992", ["992"]],
    ["=", "9223372036854775807", ["max"]],
    ["=", "-9223372036854775808", ["min"]],
    ["=", "42", ["42"]],
    ["!=", "9007199254740993", ["42", "992", "max", "min"]],
    [">", "9007199254740993", ["max"]],
    ["<", "9007199254740993", ["42", "992", "min"]],
  ] as const)("id %s %s finds %j", async (operator, typed, labels) => {
    await expect(labelsFor(operator, typed)).resolves.toEqual(labels);
  });
});
