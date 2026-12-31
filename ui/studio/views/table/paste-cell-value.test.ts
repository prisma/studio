import { describe, expect, it } from "vitest";

import type { Column, DataType } from "@/data/adapter";

import {
  getPastedCellValue,
  getRefusedBytesPasteMessage,
} from "./paste-cell-value";

/**
 * PRS-2090: a paste into a binary cell staged the clipboard text, and saving
 * wrote that text's bytes to the column. Binary cells now take a paste the
 * way the cell editor takes a draft: `\x` and hex digit pairs, or nothing.
 */

function createColumn(
  datatype: Partial<DataType> & Pick<DataType, "group" | "name">,
): Column {
  return {
    datatype: {
      isArray: false,
      isNative: true,
      options: [],
      schema: "public",
      ...datatype,
    },
    defaultValue: null,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: false,
    name: "payload",
    nullable: true,
    pkPosition: null,
    schema: "public",
    table: "files",
  } as Column;
}

const BYTES = { data: [0x0a, 0xff], type: "Buffer" };
const STORED = { data: [0x00], type: "Buffer" };

const binaryColumns = [
  ["PostgreSQL bytea", createColumn({ group: "string", name: "bytea" })],
  ["MySQL blob", createColumn({ group: "string", name: "blob" })],
  ["MySQL binary", createColumn({ group: "string", name: "binary" })],
  ["MySQL varbinary", createColumn({ group: "string", name: "varbinary" })],
  [
    "SQLite BLOB",
    createColumn({ affinity: "BLOB", group: "raw", name: "BLOB" }),
  ],
] as const;

describe("getPastedCellValue", () => {
  describe.each(binaryColumns)("into a %s cell", (_, column) => {
    it.each([null, STORED])(
      "stages the bytes of \\x hex (cell holding %j)",
      (currentValue) => {
        expect(
          getPastedCellValue({ column, currentValue, text: "\\x0aff" }),
        ).toEqual({ accepted: true, value: BYTES });
      },
    );

    it("stages no bytes for \\x", () => {
      expect(
        getPastedCellValue({ column, currentValue: STORED, text: "\\x" }),
      ).toEqual({ accepted: true, value: { data: [], type: "Buffer" } });
    });

    it.each([
      "hello",
      "0aff",
      "\\x0af",
      "\\x0g",
      "x0aff",
      '{"type":"Buffer","data":[1,2]}',
      "NULL",
      " ",
    ])("refuses %j", (text) => {
      expect(
        getPastedCellValue({ column, currentValue: STORED, text }),
      ).toEqual({ accepted: false });
    });

    // A copied NULL cell is empty text. What it stages is unchanged.
    it("stages an empty paste as it did before", () => {
      expect(
        getPastedCellValue({ column, currentValue: STORED, text: "" }),
      ).toEqual({ accepted: true, value: "" });
    });
  });

  describe("columns that hold more than bytes keep text", () => {
    const sqliteUntyped = createColumn({
      affinity: "BLOB",
      group: "raw",
      name: "",
    });
    const postgresBit = createColumn({ group: "raw", name: "bit" });

    it.each([
      ["an empty untyped SQLite cell", sqliteUntyped, null, "hello"],
      ["an untyped SQLite cell holding text", sqliteUntyped, "a", "\\x0aff"],
      ["a PostgreSQL bit cell", postgresBit, "1010", "0101"],
      ["an empty PostgreSQL bit cell", postgresBit, null, "0101"],
    ])("pastes into %s as text", (_, column, currentValue, text) => {
      expect(getPastedCellValue({ column, currentValue, text })).toEqual({
        accepted: true,
        value: text,
      });
    });

    it("pastes bytes into an untyped SQLite cell holding bytes", () => {
      expect(
        getPastedCellValue({
          column: sqliteUntyped,
          currentValue: STORED,
          text: "\\x0aff",
        }),
      ).toEqual({ accepted: true, value: BYTES });
      expect(
        getPastedCellValue({
          column: sqliteUntyped,
          currentValue: STORED,
          text: "hello",
        }),
      ).toEqual({ accepted: false });
    });
  });

  describe("other columns are unchanged", () => {
    it.each([
      [createColumn({ group: "string", name: "text" }), "\\x0aff", "\\x0aff"],
      [createColumn({ group: "string", name: "varchar" }), "hello", "hello"],
      [createColumn({ group: "numeric", name: "int4" }), "42", 42],
      [createColumn({ group: "numeric", name: "int4" }), "", null],
      [createColumn({ group: "boolean", name: "bool" }), "true", true],
      [createColumn({ group: "json", name: "jsonb" }), '{"a":1}', { a: 1 }],
      [
        createColumn({ group: "json", name: "jsonb" }),
        '{"type":"Buffer","data":[1]}',
        { data: [1], type: "Buffer" },
      ],
      [createColumn({ group: "raw", name: "tsvector" }), "\\x00", "\\x00"],
    ])("pastes into %#: %j", (column, text, value) => {
      expect(getPastedCellValue({ column, currentValue: null, text })).toEqual({
        accepted: true,
        value,
      });
    });
  });
});

describe("getRefusedBytesPasteMessage", () => {
  it("says nothing when no cell was refused", () => {
    expect(getRefusedBytesPasteMessage(new Map())).toBeNull();
  });

  it("names the column and how to write bytes", () => {
    expect(getRefusedBytesPasteMessage(new Map([["data", 1]]))).toBe(
      'Couldn\'t paste into 1 binary cell in "data". Binary cells take bytes as \\x followed by two hex digits per byte, like \\x48656c6c6f.',
    );
  });

  it("counts cells across columns", () => {
    expect(
      getRefusedBytesPasteMessage(
        new Map([
          ["data", 2],
          ["thumb", 1],
          ["hash", 1],
        ]),
      ),
    ).toBe(
      'Couldn\'t paste into 4 binary cells in "data", "thumb", and "hash". Binary cells take bytes as \\x followed by two hex digits per byte, like \\x48656c6c6f.',
    );
  });
});
