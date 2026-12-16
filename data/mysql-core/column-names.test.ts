import { createPool, type Pool } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Adapter, Table } from "../adapter";
import { createMySQL2Executor } from "../mysql2";
import { createMySQLAdapter } from "./adapter";

const MYSQL_TEST_URL = process.env.STUDIO_MYSQL_TEST_URL;
const describeMysql = MYSQL_TEST_URL ? describe : describe.skip;

const DATA_TABLE = "studio_column_names";

/**
 * Column names made of characters that mean something in SQL. Studio must
 * read and write these columns like any other.
 */
const COLUMN_NAMES = [
  `say "hi"`,
  "a (b); c",
  "back`tick",
  "user's name",
  "a?b",
  "c -- d",
  "e # f",
  "g /* h */",
  "j\\k",
];

/**
 * Values made of the same characters, used both as cell values and as
 * primary-key values.
 */
const VALUES = [
  "plain",
  "it's here",
  `say "hi"`,
  "a ? b ?",
  "x -- y",
  "x # y",
  "x /* y */",
  "back\\slash",
  "back`tick #",
  "(a); b",
];

/**
 * Tables whose primary key has such a name, so deletes, updates and
 * refetches select rows by it.
 */
const KEYED_TABLES = [
  { key: "a?b", name: "studio_column_name_keys_1" },
  { key: "it's a -- key", name: "studio_column_name_keys_2" },
];

const KEYED_CASES = KEYED_TABLES.flatMap((keyed, tableIndex) =>
  VALUES.map((value, valueIndex) => ({
    ...keyed,
    label: `${tableIndex + 1}.${valueIndex + 1}`,
    value,
  })),
);

function quoteIdentifier(name: string): string {
  return `\`${name.replaceAll("`", "``")}\``;
}

describeMysql("mysql reads and writes columns with any name", () => {
  let adapter: Adapter;
  let pool: Pool;
  let dataTable: Table;
  const keyedTables = new Map<string, Table>();

  async function getTable(name: string): Promise<Table> {
    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    const introspected = Object.values(introspection.schemas).find(
      (candidate) => candidate.tables[name],
    )!.tables[name]!;

    // Vitess introspects the keyspace under its physical name (vt_studio_0)
    // but only accepts the logical one in queries, so write to the database
    // the connection URL names. On MySQL the two are the same.
    const databaseName = new URL(MYSQL_TEST_URL!).pathname.slice(1);

    return {
      ...introspected,
      columns: Object.fromEntries(
        Object.entries(introspected.columns).map(([columnName, column]) => [
          columnName,
          { ...column, schema: databaseName },
        ]),
      ),
      schema: databaseName,
    };
  }

  async function readDataRows() {
    const [rows] = await pool.query(`SELECT * FROM ${DATA_TABLE} ORDER BY id`);

    return rows as Record<string, unknown>[];
  }

  async function readKeys(keyed: { key: string; name: string }) {
    const [rows] = await pool.query(
      `SELECT ${quoteIdentifier(keyed.key)} AS k FROM ${keyed.name}`,
    );

    return (rows as { k: string }[]).map((row) => row.k).sort(compareKeys);
  }

  function rowWith(
    id: number,
    value: (name: string) => unknown,
  ): Record<string, unknown> {
    return Object.fromEntries<unknown>([
      ["id", id],
      ...COLUMN_NAMES.map((name): [string, unknown] => [name, value(name)]),
    ]);
  }

  beforeAll(async () => {
    pool = createPool(MYSQL_TEST_URL!);
    adapter = createMySQLAdapter({ executor: createMySQL2Executor(pool) });

    await pool.query(`DROP TABLE IF EXISTS ${DATA_TABLE}`);
    await pool.query(`
      CREATE TABLE ${DATA_TABLE} (
        id INT PRIMARY KEY,
        ${COLUMN_NAMES.map((name) => `${quoteIdentifier(name)} VARCHAR(255) NULL`).join(",\n")}
      )
    `);

    for (const keyed of KEYED_TABLES) {
      await pool.query(`DROP TABLE IF EXISTS ${keyed.name}`);
      await pool.query(`
        CREATE TABLE ${keyed.name} (
          ${quoteIdentifier(keyed.key)} VARCHAR(191) PRIMARY KEY,
          note VARCHAR(191) NULL
        )
      `);
      keyedTables.set(keyed.name, await getTable(keyed.name));
    }

    dataTable = await getTable(DATA_TABLE);
  });

  afterAll(async () => {
    await pool?.query(`DROP TABLE IF EXISTS ${DATA_TABLE}`);
    for (const keyed of KEYED_TABLES) {
      await pool?.query(`DROP TABLE IF EXISTS ${keyed.name}`);
    }
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query(`DELETE FROM ${DATA_TABLE}`);
    await pool.query(`INSERT INTO ${DATA_TABLE} (id) VALUES (1), (2), (3)`);

    for (const keyed of KEYED_TABLES) {
      await pool.query(`DELETE FROM ${keyed.name}`);
      await pool.query(
        `INSERT INTO ${keyed.name} (${quoteIdentifier(keyed.key)}) VALUES ${VALUES.map(
          (value) => `(${pool.escape(value)})`,
        ).join(", ")}`,
      );
    }
  });

  it("introspects every column", () => {
    expect(Object.keys(dataTable.columns).sort()).toEqual(
      ["id", ...COLUMN_NAMES].sort(),
    );
  });

  it("inserts a row and reads it back", async () => {
    const row = rowWith(10, (name) => `${name} | ${VALUES.join(" | ")}`);

    const [error, result] = await adapter.insert(
      { rows: [row], table: dataTable },
      {},
    );

    expect(error).toBeNull();
    expect(result!.rows[0]).toMatchObject(row);
    expect((await readDataRows()).find((stored) => stored.id === 10)).toEqual(
      row,
    );
  });

  it("filters and pages on every column", async () => {
    for (const name of COLUMN_NAMES) {
      await pool.query(
        `UPDATE ${DATA_TABLE} SET ${quoteIdentifier(name)} = ${pool.escape(`match ${name}`)} WHERE id = 2`,
      );

      const [error, result] = await adapter.query(
        {
          filter: {
            after: "and",
            filters: [
              {
                after: "and",
                column: name,
                id: "filter",
                kind: "ColumnFilter",
                operator: "=",
                value: `match ${name}`,
              },
            ],
            id: "root",
            kind: "FilterGroup",
          },
          pageIndex: 0,
          pageSize: 10,
          sortOrder: [{ column: "id", direction: "desc" }],
          table: dataTable,
        },
        { abortSignal: new AbortController().signal },
      );

      expect(error).toBeNull();
      expect(result!.rows.map((row) => row.id)).toEqual([2]);
    }
  });

  // Most of these names hold a space, which used to make the sort read the
  // rest of the name as the direction (PRS-1615).
  it.each(["asc", "desc"] as const)(
    "sorts by every column (%s)",
    async (direction) => {
      for (const name of COLUMN_NAMES) {
        await pool.query(
          `UPDATE ${DATA_TABLE} SET ${quoteIdentifier(name)} = CASE id WHEN 1 THEN 'b' WHEN 2 THEN 'c' ELSE 'a' END`,
        );
      }

      const idsByColumn: Record<string, unknown> = {};

      for (const name of COLUMN_NAMES) {
        const [error, result] = await adapter.query(
          {
            pageIndex: 0,
            pageSize: 10,
            sortOrder: [{ column: name, direction }],
            table: dataTable,
          },
          { abortSignal: new AbortController().signal },
        );

        idsByColumn[name] = error
          ? error.message
          : result.rows.map((row) => row.id);
      }

      const expectedIds = direction === "asc" ? [3, 1, 2] : [2, 1, 3];

      expect(idsByColumn).toEqual(
        Object.fromEntries(COLUMN_NAMES.map((name) => [name, expectedIds])),
      );
    },
  );

  it("searches every column", async () => {
    await pool.query(
      `UPDATE ${DATA_TABLE} SET ${quoteIdentifier(COLUMN_NAMES.at(-1)!)} = 'needle' WHERE id = 3`,
    );

    const [error, result] = await adapter.query(
      {
        fullTableSearchTerm: "needle",
        pageIndex: 0,
        pageSize: 10,
        sortOrder: [{ column: "id", direction: "asc" }],
        table: dataTable,
      },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();
    expect(result!.rows.map((row) => row.id)).toEqual([3]);
  });

  it("updates every column of one row", async () => {
    const changes = Object.fromEntries(
      COLUMN_NAMES.map((name, index) => [name, VALUES[index % VALUES.length]]),
    );

    const [error, result] = await adapter.update(
      { changes, row: { id: 2 }, table: dataTable },
      {},
    );

    expect(error).toBeNull();
    expect(result!.row).toMatchObject({ id: 2, ...changes });
    expect(await readDataRows()).toEqual([
      rowWith(1, () => null),
      { id: 2, ...changes },
      rowWith(3, () => null),
    ]);
  });

  it("updates several rows in one save", async () => {
    const [error] = await adapter.updateMany!(
      {
        table: dataTable,
        updates: [
          {
            changes: { "user's name": "one" },
            row: { id: 1 },
            table: dataTable,
          },
          { changes: { "a?b": "three" }, row: { id: 3 }, table: dataTable },
        ],
      },
      {},
    );

    expect(error).toBeNull();
    expect(await readDataRows()).toEqual([
      rowWith(1, (name) => (name === "user's name" ? "one" : null)),
      rowWith(2, () => null),
      rowWith(3, (name) => (name === "a?b" ? "three" : null)),
    ]);
  });

  it("deletes exactly the chosen row", async () => {
    const [error] = await adapter.delete(
      { rows: [{ id: 2 }], table: dataTable },
      {},
    );

    expect(error).toBeNull();
    expect((await readDataRows()).map((row) => row.id)).toEqual([1, 3]);
  });

  it.each(KEYED_CASES)(
    "deletes the row with the given key ($label)",
    async (keyed) => {
      const [error] = await adapter.delete(
        {
          rows: [{ [keyed.key]: keyed.value }],
          table: keyedTables.get(keyed.name)!,
        },
        {},
      );

      expect(error).toBeNull();
      expect(await readKeys(keyed)).toEqual(
        VALUES.filter((value) => value !== keyed.value).sort(compareKeys),
      );
    },
  );

  it.each(KEYED_CASES)(
    "updates the row with the given key ($label)",
    async (keyed) => {
      const [error, result] = await adapter.update(
        {
          changes: { note: "changed" },
          row: { [keyed.key]: keyed.value },
          table: keyedTables.get(keyed.name)!,
        },
        {},
      );

      expect(error).toBeNull();
      expect(result!.row).toMatchObject({
        [keyed.key]: keyed.value,
        note: "changed",
      });

      const [rows] = await pool.query(
        `SELECT ${quoteIdentifier(keyed.key)} AS k FROM ${keyed.name} WHERE note = 'changed'`,
      );
      expect((rows as { k: string }[]).map((row) => row.k)).toEqual([
        keyed.value,
      ]);
    },
  );

  it.each(KEYED_CASES)(
    "inserts and refetches a row ($label)",
    async (keyed) => {
      await pool.query(`DELETE FROM ${keyed.name}`);

      const [error, result] = await adapter.insert(
        {
          rows: [{ [keyed.key]: keyed.value, note: "new" }],
          table: keyedTables.get(keyed.name)!,
        },
        {},
      );

      expect(error).toBeNull();
      expect(result!.rows).toMatchObject([
        { [keyed.key]: keyed.value, note: "new" },
      ]);
      expect(await readKeys(keyed)).toEqual([keyed.value]);
    },
  );
});

function compareKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
