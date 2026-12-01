import { describe, expect, it } from "vitest";

import { bindPasteChanges } from "./bind-paste-changes";

describe("bindPasteChanges", () => {
  it("binds each change to the row it was made on, so later row changes can't redirect it", () => {
    const alice = { __ps_rowid: "row-1", email: "alice@example.com" };
    const bob = { __ps_rowid: "row-2", email: "bob@example.com" };
    const rows = [alice, bob];

    const bound = bindPasteChanges(
      [
        { columnId: "email", rowIndex: 0, value: "x@example.com" },
        { columnId: "email", rowIndex: 1, value: "y@example.com" },
      ],
      rows,
    );

    // The visible rows change while a confirmation is open.
    rows.reverse();

    expect(bound).toEqual([
      { columnId: "email", row: alice, value: "x@example.com" },
      { columnId: "email", row: bob, value: "y@example.com" },
    ]);
  });

  it("drops changes that point past the loaded rows", () => {
    const bound = bindPasteChanges(
      [{ columnId: "email", rowIndex: 5, value: "x@example.com" }],
      [{ __ps_rowid: "row-1" }],
    );

    expect(bound).toEqual([]);
  });
});
