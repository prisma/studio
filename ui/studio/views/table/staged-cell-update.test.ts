import { describe, expect, it } from "vitest";

import {
  upsertStagedCellUpdate,
  upsertStagedRowUpdates,
} from "./staged-cell-update";

const row = { __ps_rowid: "row-1", count: 1 };

function stage(args: {
  columnName?: string;
  value: unknown;
  row?: Record<string, unknown>;
}) {
  return upsertStagedCellUpdate([], {
    columnName: args.columnName ?? "count",
    row: args.row ?? row,
    rowId: "row-1",
    value: args.value,
  });
}

describe("upsertStagedCellUpdate", () => {
  it("stages a changed cell value", () => {
    expect(stage({ value: "2" })).toEqual([
      { changes: { count: "2" }, row, rowId: "row-1" },
    ]);
  });

  it("clears the staged change when the cell is edited back to its original numeric value", () => {
    // Numeric editors stage the draft text (PRS-1211), so the revert
    // has to compare against the original number, not the text.
    const stagedOnce = stage({ value: "2" });
    const reverted = upsertStagedCellUpdate(stagedOnce, {
      columnName: "count",
      row,
      rowId: "row-1",
      value: "1",
    });

    expect(reverted).toEqual([]);
  });

  it("clears the staged change when the staged text only spells the original value differently", () => {
    const stagedOnce = stage({ value: "2" });
    const reverted = upsertStagedCellUpdate(stagedOnce, {
      columnName: "count",
      row,
      rowId: "row-1",
      value: "1.0",
    });

    expect(reverted).toEqual([]);
  });

  it("keeps the staged change when the staged text is a different number", () => {
    const stagedOnce = stage({ value: "2" });
    const staged = upsertStagedCellUpdate(stagedOnce, {
      columnName: "count",
      row,
      rowId: "row-1",
      value: "1.5",
    });

    expect(staged).toEqual([
      { changes: { count: "1.5" }, row, rowId: "row-1" },
    ]);
  });

  it("compares bases read back as text exactly, without rounding through Number()", () => {
    // Postgres decimals arrive as strings: equal text clears, different
    // digits stay staged — the number shortcut must not apply to them.
    const decimalRow = {
      __ps_rowid: "row-2",
      price: "0.1234567890123456789",
    };

    expect(
      stage({
        columnName: "price",
        row: decimalRow,
        value: "0.1234567890123456789",
      }),
    ).toEqual([]);
    expect(
      stage({
        columnName: "price",
        row: decimalRow,
        value: "0.12345678901234568",
      }),
    ).toEqual([
      {
        changes: { price: "0.12345678901234568" },
        row: decimalRow,
        rowId: "row-1",
      },
    ]);
  });
});

describe("upsertStagedRowUpdates", () => {
  it("stages one change per cell and drops rows without a row id", () => {
    const updates = [
      { changes: { count: "2" }, row },
      { changes: { count: "3" }, row: { __ps_rowid: "", count: 9 } },
    ];

    expect(upsertStagedRowUpdates([], updates)).toEqual([
      { changes: { count: "2" }, row, rowId: "row-1" },
    ]);
  });
});
