import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getPastedCellValue } from "../../ui/studio/views/table/paste-cell-value";
import type { Adapter, Table } from "../adapter";
import { createPGLiteExecutor } from "../pglite";
import { createPostgresAdapter } from "./adapter";

/**
 * PRS-2090: pasting `\x0aff` (what copying a bytea cell puts on the
 * clipboard) into a bytea cell staged the text, and saving stored the text's
 * own six bytes. Each case pastes text the way the grid does, saves what the
 * paste stages, and reads the stored bytes back. Real introspection, real
 * writes.
 */
describe("postgres-core paste into bytes", () => {
  let adapter: Adapter;
  let pglite: PGlite;
  let table: Table;

  beforeAll(async () => {
    pglite = new PGlite();
    adapter = createPostgresAdapter({ executor: createPGLiteExecutor(pglite) });

    await pglite.exec(`
      create table "public"."paste_bytes" (
        "id" int primary key,
        "data" bytea,
        "bits" bit(4),
        "label" text
      );
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    table = introspection.schemas.public!.tables.paste_bytes!;
  });

  beforeEach(async () => {
    await pglite.exec(`
      delete from "public"."paste_bytes";
      insert into "public"."paste_bytes" values (1, '\\x00'::bytea, B'0000', 'a');
    `);
  });

  afterAll(async () => {
    await pglite.close();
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

  async function readStored(): Promise<Record<string, unknown>> {
    const { rows } = await pglite.query<Record<string, unknown>>(
      `select encode("data", 'hex') as "data", "bits"::text as "bits", "label" from "public"."paste_bytes"`,
    );

    return rows[0]!;
  }

  /** What a paste of `text` into one cell of the row stages. */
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

  /** Pastes `text` into one cell and saves what the paste staged. */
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

  it("stores the bytes of copied bytea hex, not its text", async () => {
    expect((await paste("data", "\\x0aff")).pasted).toEqual({
      accepted: true,
      value: { data: [0x0a, 0xff], type: "Buffer" },
    });

    await pasteAndSave("data", "\\x0aff");

    expect((await readStored()).data).toBe("0aff");
  });

  it("reads upper-case hex digits and surrounding whitespace", async () => {
    expect(await pasteAndSave("data", " \\x0AFF\n")).toEqual({
      data: [0x0a, 0xff],
      type: "Buffer",
    });

    expect((await readStored()).data).toBe("0aff");
  });

  it("stores no bytes for \\x", async () => {
    expect(await pasteAndSave("data", "\\x")).toEqual({
      data: [],
      type: "Buffer",
    });

    expect((await readStored()).data).toBe("");
  });

  it.each([
    "hello",
    "0aff",
    "\\x0af",
    "\\xzz",
    '{"type":"Buffer","data":[1,2]}',
    "NULL",
  ])("refuses %j, so nothing is staged for the cell", async (text) => {
    expect((await paste("data", text)).pasted).toEqual({ accepted: false });
    expect((await readStored()).data).toBe("00");
  });

  it("keeps pasting a bit string into a bit column as text", async () => {
    expect(await pasteAndSave("bits", "1010")).toBe("1010");
    expect((await readStored()).bits).toBe("1010");
  });

  it("keeps pasting \\x text into a text column as that text", async () => {
    expect(await pasteAndSave("label", "\\x0aff")).toBe("\\x0aff");
    expect((await readStored()).label).toBe("\\x0aff");
  });
});
