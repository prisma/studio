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

  beforeAll(async () => {
    pool = createPool(MYSQL_TEST_URL!);
    adapter = createMySQLAdapter({ executor: createMySQL2Executor(pool) });

    await pool.query("DROP TABLE IF EXISTS `insert_bytes_pk_demo`");
    await pool.query(
      "CREATE TABLE `insert_bytes_pk_demo` (`id` VARBINARY(16) PRIMARY KEY, `label` VARCHAR(8) NOT NULL)",
    );
  });

  afterAll(async () => {
    await pool.query("DROP TABLE IF EXISTS `insert_bytes_pk_demo`");
    await pool.end();
  });

  async function getTable(): Promise<Table> {
    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    const table = Object.values(introspection.schemas)
      .map((schema) => schema.tables.insert_bytes_pk_demo)
      .find(Boolean);

    if (!table) {
      throw new Error("table insert_bytes_pk_demo not introspected");
    }

    return table;
  }

  it("returns the inserted row so the grid can show it", async () => {
    const table = await getTable();
    const [error, result] = await adapter.insert(
      {
        rows: [
          {
            id: { data: [0x00, 0x27, 0x5c, 0xff], type: "Buffer" },
            label: "a",
          },
        ],
        table,
      },
      {},
    );

    expect(error).toBeNull();
    expect(result?.rows.map((row) => row.label)).toEqual(["a"]);

    const [stored] = await pool.query(
      "SELECT lower(hex(`id`)) AS `hex`, `label` FROM `insert_bytes_pk_demo`",
    );

    expect(stored).toEqual([{ hex: "00275cff", label: "a" }]);
  });
});
