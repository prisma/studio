import { describe, expect, it } from "vitest";

import { getAdjacentEditorTarget } from "./ActiveTableView";

const editableColumnIds = ["id", "name", "tier"];
const rows = [
  { row: {}, rowKey: "draft-a", rowKind: "insert" as const },
  { row: {}, rowKey: "1", rowKind: "persisted" as const },
  { row: {}, rowKey: "2", rowKind: "persisted" as const },
];

function navigate(
  direction: Parameters<typeof getAdjacentEditorTarget>[0]["direction"],
  from: { columnId: string; rowKey: string; rowKind: "insert" | "persisted" },
) {
  return getAdjacentEditorTarget({
    ...from,
    direction,
    editableColumnIds,
    rows,
  });
}

describe("getAdjacentEditorTarget", () => {
  describe("shift-tab", () => {
    it("moves to the previous editable column in the same row", () => {
      expect(
        navigate("shift-tab", {
          columnId: "tier",
          rowKey: "2",
          rowKind: "persisted",
        }),
      ).toEqual({ columnId: "name", rowKey: "2", rowKind: "persisted" });
    });

    it("wraps from the first editable column to the last one of the row above", () => {
      expect(
        navigate("shift-tab", {
          columnId: "id",
          rowKey: "2",
          rowKind: "persisted",
        }),
      ).toEqual({ columnId: "tier", rowKey: "1", rowKind: "persisted" });
    });

    it("wraps from the first persisted row into the insert row above it", () => {
      expect(
        navigate("shift-tab", {
          columnId: "id",
          rowKey: "1",
          rowKind: "persisted",
        }),
      ).toEqual({ columnId: "tier", rowKey: "draft-a", rowKind: "insert" });
    });

    it("has no target from the very first cell", () => {
      expect(
        navigate("shift-tab", {
          columnId: "id",
          rowKey: "draft-a",
          rowKind: "insert",
        }),
      ).toBeNull();
    });
  });

  describe("tab", () => {
    it("moves to the next editable column in the same row", () => {
      expect(
        navigate("tab", {
          columnId: "name",
          rowKey: "1",
          rowKind: "persisted",
        }),
      ).toEqual({ columnId: "tier", rowKey: "1", rowKind: "persisted" });
    });

    it("wraps from the last editable column to the first one of the row below", () => {
      expect(
        navigate("tab", {
          columnId: "tier",
          rowKey: "1",
          rowKind: "persisted",
        }),
      ).toEqual({ columnId: "id", rowKey: "2", rowKind: "persisted" });
    });

    it("has no target from the very last cell", () => {
      expect(
        navigate("tab", {
          columnId: "tier",
          rowKey: "2",
          rowKind: "persisted",
        }),
      ).toBeNull();
    });
  });
});
