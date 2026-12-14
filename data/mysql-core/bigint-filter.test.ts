import { createPool, type Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { coerceToValue } from "../../lib/conversionUtils";
import type { Adapter, FilterOperator, Table } from "../adapter";
import { createMySQL2Executor } from "../mysql2";
import { createMySQLAdapter } from "./adapter";

const MYSQL_TEST_URL = process.env.STUDIO_MYSQL_TEST_URL;
const describeMysql = MYSQL_TEST_URL ? describe : describe.skip;

// A filter on a bigint column must match the value the user typed, even
// above 2^53 where a JS number can no longer hold it exactly (PRS-1253).
// Values go through `coerceToValue`, as the filter inputs do.
describeMysql("mysql-core bigint filtering", () => {
  let adapter: Adapter;
  let pool: Pool;
  let table: Table;

  beforeAll(async () => {
    pool = createPool(MYSQL_TEST_URL!);
    adapter = createMySQLAdapter({ executor: createMySQL2Executor(pool) });

    await pool.query("DROP TABLE IF EXISTS big_rows");
    await pool.query(
      "CREATE TABLE big_rows (id BIGINT PRIMARY KEY, label VARCHAR(16) NOT NULL)",
    );
    await pool.query(`
      INSERT INTO big_rows (id, label) VALUES
        (9007199254740992, '992'),
        (9007199254740993, '993'),
        (9223372036854775807, 'max'),
        (-9223372036854775808, 'min'),
        (42, '42')
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    const introspected = Object.values(introspection.schemas).find(
      (schema) => schema.tables.big_rows,
    )!.tables.big_rows!;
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
    await pool?.query("DROP TABLE IF EXISTS big_rows");
    await pool?.end();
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
