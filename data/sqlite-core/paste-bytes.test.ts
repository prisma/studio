import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getPastedCellValue } from "../../ui/studio/views/table/paste-cell-value";
import type { Adapter, Table } from "../adapter";
import { createNodeSQLiteExecutor } from "../node-sqlite";
import { createSQLiteAdapter } from "./adapter";

/**
 * PRS-2090: pasting `\x0aff` (what copying a binary cell puts on the
 * clipboard) into a BLOB cell staged the text, and saving stored that text.
 * Each case pastes text the way the grid does, saves what the paste stages,
 * and reads the stored value back. Real introspection, real writes.
 */
describe("sqlite-core paste into bytes", () => {
  let adapter: Adapter;
  let database: DatabaseSync;
  let table: Table;

  beforeAll(async () => {
    database = new DatabaseSync(":memory:");
    adapter = createSQLiteAdapter({
      executor: createNodeSQLiteExecutor(database),
    });

    // "loose" is declared without a type, so it holds any kind of value.
    database.exec(`
      create table "paste_bytes" (
        "id" integer primary key,
        "data" BLOB,
        "loose",
        "label" text
      );
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    table = introspection.schemas.main!.tables.paste_bytes!;
  });

  beforeEach(() => {
    database.exec(`
      delete from "paste_bytes";
      insert into "paste_bytes" values (1, X'00', 'text', 'a');
    `);
  });

  afterAll(() => {
    database.close();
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

  /** Each column's stored value: its SQLite type and its bytes as hex. */
  function readStored(column: string): string {
    const row = database
      .prepare(
        `select typeof("${column}") || ':' || lower(hex("${column}")) as "stored" from "paste_bytes"`,
      )
      .get() as { stored: string };

    return row.stored;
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

  it("stores the bytes of copied hex as a blob, not its text", async () => {
    expect(await pasteAndSave("data", "\\x0aff")).toEqual({
      data: [0x0a, 0xff],
      type: "Buffer",
    });
    expect(readStored("data")).toBe("blob:0aff");
  });

  it.each(["hello", "\\x0af", '{"type":"Buffer","data":[1,2]}', "NULL"])(
    "refuses %j, so nothing is staged for the cell",
    async (text) => {
      expect((await paste("data", text)).pasted).toEqual({ accepted: false });
      expect(readStored("data")).toBe("blob:00");
    },
  );

  // An untyped column holding text edits as text, so a paste stays text.
  it("keeps pasting \\x text into an untyped column holding text", async () => {
    expect(await pasteAndSave("loose", "\\x0aff")).toBe("\\x0aff");
    expect(readStored("loose")).toBe(
      `text:${Buffer.from("\\x0aff").toString("hex")}`,
    );
  });

  it("keeps pasting \\x text into a text column as that text", async () => {
    expect(await pasteAndSave("label", "\\x0aff")).toBe("\\x0aff");
    expect(readStored("label")).toBe(
      `text:${Buffer.from("\\x0aff").toString("hex")}`,
    );
  });
});
