import { createPool, type Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { coerceToValue } from "../../lib/conversionUtils";
import type { Adapter, FilterOperator, Table } from "../adapter";
import { createMySQL2Executor } from "../mysql2";
import { createMySQLAdapter } from "./adapter";

const MYSQL_TEST_URL = process.env.STUDIO_MYSQL_TEST_URL;
const describeMysql = MYSQL_TEST_URL ? describe : describe.skip;

// A text filter with an empty value compares against the empty string, not
// NULL, whether the column is nullable or NOT NULL with a default
// (PRS-1270). Other column types keep comparing an empty value with NULL, so
// it finds nothing rather than erroring the query. Values go through
// `coerceToValue`, as the filter inputs do.
describeMysql("mysql-core empty text filtering", () => {
  let adapter: Adapter;
  let pool: Pool;
  let table: Table;

  beforeAll(async () => {
    pool = createPool(MYSQL_TEST_URL!);
    adapter = createMySQLAdapter({ executor: createMySQL2Executor(pool) });

    await pool.query("DROP TABLE IF EXISTS empty_text_rows");
    await pool.query(
      "CREATE TABLE empty_text_rows (id INT PRIMARY KEY, t TEXT, v VARCHAR(16), d VARCHAR(16) NOT NULL DEFAULT 'x')",
    );
    await pool.query(`
      INSERT INTO empty_text_rows (id, t, v, d) VALUES
        (1, 'a', 'a', 'a'),
        (2, '', '', ''),
        (3, NULL, NULL, 'x')
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    const introspected = Object.values(introspection.schemas).find(
      (schema) => schema.tables.empty_text_rows,
    )!.tables.empty_text_rows!;
    // Vitess introspects the keyspace under its physical name (vt_studio_0)
    // but only accepts the logical one in queries, so query the database the
    // connection URL names. On MySQL the two are the same.
    const schema = new URL(MYSQL_TEST_URL!).pathname.slice(1);

    table = {
      ...introspected,
      columns: Object.fromEntries(
        Object.entries(introspected.columns).map(([name, column]) => [
          name,
          { ...column, schema },
        ]),
      ),
      schema,
    };
  });

  afterAll(async () => {
    await pool?.query("DROP TABLE IF EXISTS empty_text_rows");
    await pool?.end();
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
  ] as const)("%s %s %j finds %j", async (column, operator, typed, ids) => {
    await expect(idsFor(column, operator, typed)).resolves.toEqual(ids);
  });
});
