import { describe, expect, it } from "vitest";

import {
  upsertStagedCellUpdate,
  upsertStagedRowUpdates,
} from "./staged-updates";

function stage(args: {
  columnName?: string;
  row: Record<string, unknown>;
  value: unknown;
}) {
  return upsertStagedCellUpdate([], {
    columnName: args.columnName ?? "count",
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

  it("stages a numeric text change that differs from the persisted number", () => {
    expect(
      stage({
        row: { count: 1 },
        value: "2",
      }),
    ).toEqual([{ changes: { count: "2" }, row: { count: 1 }, rowId: "row-1" }]);
  });

  it("keeps the staged change when the persisted integer is above 2^53", () => {
    // A persisted number above 2^53 is not exactly representable, so a
    // typed value that merely rounds to it may still be a real edit and
    // must stay staged.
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
});

describe("upsertStagedRowUpdates", () => {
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
      ),
    ).toEqual([]);
  });
});
