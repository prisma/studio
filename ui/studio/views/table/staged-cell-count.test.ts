import { describe, expect, it } from "vitest";

import { getStagedCellCount } from "./ActiveTableView";

describe("getStagedCellCount", () => {
  it("doesn't count a new-row cell that was cleared back to untouched", () => {
    // Clearing a new-row cell sets it to `undefined` (the database decides),
    // so "Discard edits to N cells?" must not count it.
    expect(
      getStagedCellCount({
        stagedRows: [{ __ps_draft_id: "a", name: "Ada", note: undefined }],
        stagedUpdates: [],
      }),
    ).toBe(1);
  });

  it("still counts an untouched new row as one edit", () => {
    expect(
      getStagedCellCount({
        stagedRows: [{ __ps_draft_id: "a", note: undefined }],
        stagedUpdates: [{ changes: { name: "Bob" } }],
      }),
    ).toBe(2);
  });
});
