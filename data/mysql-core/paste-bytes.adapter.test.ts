import { randomUUID } from "node:crypto";

import { createPool, type Pool } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getPastedCellValue } from "../../ui/studio/views/table/paste-cell-value";
import type { Adapter, Table } from "../adapter";
import { createMySQL2Executor } from "../mysql2";
import { createMySQLAdapter } from "./adapter";

const MYSQL_TEST_URL = process.env.STUDIO_MYSQL_TEST_URL;
const describeMysql = MYSQL_TEST_URL ? describe : describe.skip;
// A name of its own, so the run never drops a table it did not create.
const TABLE = `paste_bytes_${randomUUID().replaceAll("-", "")}`;

/**
 * PRS-2090: pasting `\x0aff` (what copying a binary cell puts on the
 * clipboard) into a binary cell staged the text, and saving stored the
 * text's own bytes. Each case pastes text the way the grid does, saves what
 * the paste stages, and reads the stored bytes back. Real introspection, real
 * writes.
 */
describeMysql("mysql-core paste into bytes", () => {
  let adapter: Adapter;
  let pool: Pool;
  let table: Table;

  beforeAll(async () => {
    pool = createPool(MYSQL_TEST_URL!);
    adapter = createMySQLAdapter({ executor: createMySQL2Executor(pool) });

    await pool.query(`DROP TABLE IF EXISTS \`${TABLE}\``);
    await pool.query(
      `CREATE TABLE \`${TABLE}\` (\`id\` INT PRIMARY KEY, \`b\` BLOB, \`bin\` BINARY(4), \`vb\` VARBINARY(8), \`bits\` BIT(16), \`label\` TEXT)`,
    );

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    const found = Object.values(introspection.schemas)
      .map((schema) => schema.tables[TABLE])
      .find(Boolean);

    if (!found) {
      throw new Error(`table ${TABLE} not introspected`);
    }

    // Vitess introspects the keyspace under its physical name (vt_studio_0)
    // but only accepts the logical one in queries, so write to the database
    // the connection URL names. On MySQL the two are the same.
    const databaseName = new URL(MYSQL_TEST_URL!).pathname.slice(1);

    table = {
      ...found,
      columns: Object.fromEntries(
        Object.entries(found.columns).map(([name, column]) => [
          name,
          { ...column, schema: databaseName },
        ]),
      ),
      schema: databaseName,
    };
  });

  beforeEach(async () => {
    await pool.query(`DELETE FROM \`${TABLE}\``);
    await pool.query(
      `INSERT INTO \`${TABLE}\` VALUES (1, X'00', X'00', X'00', b'0', 'a')`,
    );
  });

  afterAll(async () => {
    await pool.query(`DROP TABLE IF EXISTS \`${TABLE}\``);
    await pool.end();
  });

  /** The row as the grid holds it: after the BFF's JSON serialisation. */
  async function readGridRow(): Promise<Record<string, unknown>> {
    const [error, result] = await adapter.query(
      { pageIndex: 0, pageSize: 10, sortOrder: [], table },
      { abortSignal: new AbortController().signal },
    );

    if (error) {
      throw error;
    }

    return JSON.parse(JSON.stringify(result.rows[0])) as Record<
      string,
      unknown
    >;
  }

  async function readStoredHex(column: string): Promise<string> {
    const [rows] = await pool.query(
      `SELECT lower(hex(\`${column}\`)) AS \`hex\` FROM \`${TABLE}\``,
    );

    return (rows as { hex: string }[])[0]!.hex;
  }

  async function paste(columnName: string, text: string) {
    const row = await readGridRow();

    return {
      pasted: getPastedCellValue({
        column: table.columns[columnName]!,
        currentValue: row[columnName],
        text,
      }),
      row,
    };
  }

  async function pasteAndSave(columnName: string, text: string) {
    const { pasted, row } = await paste(columnName, text);

    if (!pasted.accepted) {
      throw new Error(`paste of ${JSON.stringify(text)} was refused`);
    }

    const [error] = await adapter.update(
      { changes: { [columnName]: pasted.value }, row, table },
      {},
    );

    expect(error).toBeNull();

    return pasted.value;
  }

  // BINARY(n) pads a shorter value with zero bytes. hex() of a BIT value
  // prints the number it holds, without leading zeros.
  it.each([
    { column: "b", stored: "0aff" },
    { column: "bin", stored: "0aff0000" },
    { column: "vb", stored: "0aff" },
    { column: "bits", stored: "aff" },
  ])(
    "stores the bytes of copied hex in $column, not its text",
    async ({ column, stored }) => {
      expect(await pasteAndSave(column, "\\x0aff")).toEqual({
        data: [0x0a, 0xff],
        type: "Buffer",
      });
      expect(await readStoredHex(column)).toBe(stored);
    },
  );

  it.each(["b", "bin", "vb", "bits"])(
    "refuses text in %s, so nothing is staged for the cell",
    async (column) => {
      for (const text of [
        "hello",
        "\\x0af",
        '{"type":"Buffer","data":[1,2]}',
      ]) {
        expect((await paste(column, text)).pasted).toEqual({
          accepted: false,
        });
      }

      expect(await readStoredHex(column)).toMatch(/^0+$/);
    },
  );

  it("keeps pasting \\x text into a text column as that text", async () => {
    expect(await pasteAndSave("label", "\\x0aff")).toBe("\\x0aff");
    expect(await readStoredHex("label")).toBe(
      Buffer.from("\\x0aff").toString("hex"),
    );
  });
});
