import { describe, expect, it } from "vitest";

import type { Column, DataTypeGroup } from "../../../../data/adapter";
import {
  upsertStagedCellUpdate,
  upsertStagedRowUpdates,
} from "./staged-updates";

function createColumn(group: DataTypeGroup, name = "count"): Column {
  return {
    datatype: {
      group,
      isArray: false,
      isNative: true,
      name,
      options: [],
      schema: "pg_catalog",
    },
    defaultValue: null,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: false,
    name,
    nullable: true,
    pkPosition: null,
    schema: "public",
    table: "decimals",
  };
}

function stage(args: {
  column?: Column;
  columnName?: string;
  row: Record<string, unknown>;
  value: unknown;
}) {
  const columnName = args.columnName ?? "count";

  return upsertStagedCellUpdate([], {
    column: args.column ?? createColumn("numeric", columnName),
    columnName,
    row: args.row,
    rowId: "row-1",
    value: args.value,
  });
}

describe("upsertStagedCellUpdate", () => {
  it("stages a change that differs from the row", () => {
    expect(
      stage({
        row: { count: 1 },
        value: "2",
      }),
    ).toEqual([{ changes: { count: "2" }, row: { count: 1 }, rowId: "row-1" }]);
  });

  it("clears a staged change when the value matches the row again", () => {
    expect(
      stage({
        row: { count: "1" },
        value: "1",
      }),
    ).toEqual([]);
  });

  it("clears a staged numeric text change that matches the persisted number", () => {
    // The numeric editor stages text while persisted integer and float
    // cells hold numbers, so retyping the displayed value must clear the
    // staged change instead of leaving a phantom rewrite behind.
    expect(
      stage({
        row: { count: 1 },
        value: "1",
      }),
    ).toEqual([]);

    expect(
      stage({
        row: { count: 1 },
        value: "1.0",
      }),
    ).toEqual([]);

    expect(
      stage({
        columnName: "price",
        row: { price: 1.5 },
        value: "1.5",
      }),
    ).toEqual([]);
  });

  it("keeps a JSON type change staged instead of treating it as a numeric no-op", () => {
    // Editing a JSON cell holding the number 1 to the JSON text "1"
    // submits the primitive string "1" through JSON.parse. That type
    // change is a real edit, so only numeric columns may treat a string
    // as equal to a persisted number.
    expect(
      stage({
        column: createColumn("json", "data"),
        columnName: "data",
        row: { data: 1 },
        value: "1",
      }),
    ).toEqual([{ changes: { data: "1" }, row: { data: 1 }, rowId: "row-1" }]);
  });

  it("stages a numeric text change that differs from the persisted number", () => {
    expect(
      stage({
        row: { count: 1 },
        value: "2",
      }),
    ).toEqual([{ changes: { count: "2" }, row: { count: 1 }, rowId: "row-1" }]);
  });

  it("keeps the staged change when the persisted integer is above 2^53", () => {
    // The comparison is exact, so a distinct typed value stays staged even
    // though a 64-bit float cannot hold the difference. The database gets
    // the final say.
    expect(
      stage({
        row: { count: 9007199254740992 },
        value: "9007199254740993",
      }),
    ).toEqual([
      {
        changes: { count: "9007199254740993" },
        row: { count: 9007199254740992 },
        rowId: "row-1",
      },
    ]);
  });

  it("keeps a staged change when the values do not denote the same number", () => {
    // Paste can submit arbitrary text: a draft that does not denote the
    // persisted number must stay staged so the database gets the final say.
    expect(
      stage({
        row: { count: 1 },
        value: "0x1F",
      }),
    ).toEqual([
      { changes: { count: "0x1F" }, row: { count: 1 }, rowId: "row-1" },
    ]);
  });
  it("keeps a staged change whose draft differs beyond the persisted number's precision", () => {
    // Number("1.0000000000000001") is 1, so a comparison through Number
    // once cleared this real edit over a persisted 1. The texts are
    // compared as exact decimal values instead, so the draft stays staged
    // and the database gets the final say.
    expect(
      stage({
        row: { count: 1 },
        value: "1.0000000000000001",
      }),
    ).toEqual([
      {
        changes: { count: "1.0000000000000001" },
        row: { count: 1 },
        rowId: "row-1",
      },
    ]);

    expect(
      stage({
        columnName: "price",
        row: { price: 1.5 },
        value: "1.5000000000000001",
      }),
    ).toEqual([
      {
        changes: { price: "1.5000000000000001" },
        row: { price: 1.5 },
        rowId: "row-1",
      },
    ]);
  });

  it("clears staged alternate spellings of the persisted number", () => {
    expect(
      stage({
        row: { count: 1000 },
        value: "1e3",
      }),
    ).toEqual([]);

    expect(
      stage({
        row: { count: 1 },
        value: "+1",
      }),
    ).toEqual([]);

    expect(
      stage({
        columnName: "price",
        row: { price: 0.5 },
        value: ".5",
      }),
    ).toEqual([]);

    expect(
      stage({
        row: { count: 0 },
        value: `0e${"9".repeat(400)}`,
      }),
    ).toEqual([]);
  });
});

describe("upsertStagedRowUpdates", () => {
  const columns = {
    count: createColumn("numeric", "count"),
    price: createColumn("numeric", "price"),
  };

  it("stages each cell change for rows with an id", () => {
    expect(
      upsertStagedRowUpdates(
        [],
        [
          {
            changes: { count: "2", price: "1.5" },
            row: { __ps_rowid: 1, count: 1, price: 0 },
          },
          {
            changes: { count: "3" },
            row: { count: 1 },
          },
        ],
        columns,
      ),
    ).toEqual([
      {
        changes: { count: "2", price: "1.5" },
        row: { __ps_rowid: 1, count: 1, price: 0 },
        rowId: "1",
      },
    ]);
  });

  it("clears a staged change when a later update restages the row value", () => {
    expect(
      upsertStagedRowUpdates(
        [{ changes: { count: "2" }, row: { count: 1 }, rowId: "1" }],
        [
          {
            changes: { count: "1" },
            row: { __ps_rowid: 1, count: 1 },
          },
        ],
        columns,
      ),
    ).toEqual([]);
  });
});
