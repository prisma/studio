import { createPool, type Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter, Table } from "../adapter";
import { createMySQL2Executor } from "../mysql2";
import { createMySQLAdapter } from "./adapter";

const MYSQL_TEST_URL = process.env.STUDIO_MYSQL_TEST_URL;
const describeMysql = MYSQL_TEST_URL ? describe : describe.skip;

/**
 * A row inserted from the insert row comes back from the database so the grid
 * shows it. When its primary key is bytes, the read-back must match those
 * bytes the way they were written (PRS-1463), or the saved row disappears
 * until a refresh. Real introspection, real inserts.
 */
describeMysql("mysql-core insert with a bytes primary key", () => {
  let adapter: Adapter;
  let pool: Pool;

  // BINARY(n) pads a shorter key with zero bytes, so `\x01` is stored as
  // `0100000000000000`; VARBINARY stores the bytes as they are.
  const cases = [
    {
      definition: "VARBINARY(16)",
      key: [0x00, 0x27, 0x5c, 0xff],
      stored: "00275cff",
      table: "insert_varbinary_pk_demo",
    },
    {
      definition: "BINARY(8)",
      key: [0x01],
      stored: "0100000000000000",
      table: "insert_binary_pk_demo",
    },
    // MySQL compares a BIT column with a string as a number.
    {
      definition: "BIT(16)",
      key: [0x01, 0x02],
      stored: "0102",
      table: "insert_bit_pk_demo",
    },
  ];

  beforeAll(async () => {
    pool = createPool(MYSQL_TEST_URL!);
    adapter = createMySQLAdapter({ executor: createMySQL2Executor(pool) });

    for (const { definition, table } of cases) {
      await pool.query(`DROP TABLE IF EXISTS \`${table}\``);
      await pool.query(
        `CREATE TABLE \`${table}\` (\`id\` ${definition} PRIMARY KEY, \`label\` VARCHAR(8) NOT NULL)`,
      );
    }
  });

  afterAll(async () => {
    for (const { table } of cases) {
      await pool.query(`DROP TABLE IF EXISTS \`${table}\``);
    }

    await pool.end();
  });

  async function getTable(name: string): Promise<Table> {
    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    const table = Object.values(introspection.schemas)
      .map((schema) => schema.tables[name])
      .find(Boolean);

    if (!table) {
      throw new Error(`table ${name} not introspected`);
    }

    return table;
  }

  it.each(cases)(
    "returns a row inserted with a $definition key so the grid can show it",
    async ({ key, stored, table: name }) => {
      const table = await getTable(name);
      const [error, result] = await adapter.insert(
        {
          rows: [{ id: { data: key, type: "Buffer" }, label: "a" }],
          table,
        },
        {},
      );

      expect(error).toBeNull();
      expect(result?.rows.map((row) => row.label)).toEqual(["a"]);

      const [rows] = await pool.query(
        `SELECT lower(hex(cast(\`id\` as binary))) AS \`hex\`, \`label\` FROM \`${name}\``,
      );

      expect(rows).toEqual([{ hex: stored, label: "a" }]);
    },
  );
});
