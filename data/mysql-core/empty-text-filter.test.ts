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
// (PRS-1270). Other column types compare an empty value with NULL, so it
// finds nothing rather than erroring the query, also where the column is NOT
// NULL with a default: a filter never compares with `default` (PRS-1736).
// Values go through `coerceToValue`, as the filter inputs do, unless a case
// passes the raw value a URL hash or an embedder can send.
describeMysql("mysql-core empty text filtering", () => {
  let adapter: Adapter;
  let pool: Pool;
  let table: Table;

  beforeAll(async () => {
    pool = createPool(MYSQL_TEST_URL!);
    adapter = createMySQLAdapter({ executor: createMySQL2Executor(pool) });

    await pool.query("DROP TABLE IF EXISTS empty_text_rows");
    await pool.query(
      "CREATE TABLE empty_text_rows (id INT PRIMARY KEY, t TEXT, v VARCHAR(16), d VARCHAR(16) NOT NULL DEFAULT 'x', n INT NOT NULL DEFAULT 0, dc DECIMAL(10, 2) NOT NULL DEFAULT 0, b BOOLEAN NOT NULL DEFAULT 0, dt DATE NOT NULL DEFAULT '2020-01-01', ts DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, tm TIME NOT NULL DEFAULT '00:00:00', en ENUM('ok', 'sad') NOT NULL DEFAULT 'ok', vb VARBINARY(4) NOT NULL DEFAULT 0x00)",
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
  ] as const)("%s %s %j finds %j", async (column, operator, typed, ids) => {
    await expect(idsFor(column, operator, typed)).resolves.toEqual(ids);
  });

  // Every row holds the column's default. A comparison with the empty value
  // finds no row, and `is` / `is not` with an empty value check for NULL, as
  // they do on a text column. (The filter input turns an empty boolean into
  // `false`, so boolean columns are only covered with the raw value below.)
  it.each(
    ["n", "dc", "dt", "ts", "tm", "en", "vb"].flatMap((column) =>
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
    ["dc", ">="],
    ["b", "="],
  ] as const)(
    "NOT NULL %s with a default: raw empty value with %s finds no row",
    async (column, operator) => {
      await expect(
        idsFor(column, operator, "", { raw: true }),
      ).resolves.toEqual([]);
    },
  );
});
