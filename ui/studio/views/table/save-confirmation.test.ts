import { describe, expect, it } from "vitest";

import { getSaveConfirmationPrompt } from "./save-confirmation";
import { upsertStagedCellUpdate } from "./staged-updates";

const items = (count: number) =>
  Array.from({ length: count }, (_, index) => index);

describe("getSaveConfirmationPrompt", () => {
  it.each([
    [1, 0, "Insert 1 new row into the database?"],
    [3, 0, "Insert 3 new rows into the database?"],
    [0, 1, "Update 1 row in the database?"],
    [0, 2, "Update 2 rows in the database?"],
    [1, 1, "Insert 1 row and update 1 row in the database?"],
    [1, 2, "Insert 1 row and update 2 rows in the database?"],
    [2, 1, "Insert 2 rows and update 1 row in the database?"],
    [3, 4, "Insert 3 rows and update 4 rows in the database?"],
  ])(
    "%i inserted and %i updated rows: %s",
    (insertCount, updateCount, prompt) => {
      expect(
        getSaveConfirmationPrompt({
          stagedRows: items(insertCount),
          stagedUpdates: items(updateCount),
        }),
      ).toBe(prompt);
    },
  );

  it("counts an existing row once however many of its cells were edited", () => {
    const row = { email: "alice@example.com", id: "user_1", name: "Alice" };
    let stagedUpdates = upsertStagedCellUpdate([], {
      column: undefined,
      columnName: "email",
      row,
      rowId: "row-1",
      value: "alice+new@example.com",
    });
    stagedUpdates = upsertStagedCellUpdate(stagedUpdates, {
      column: undefined,
      columnName: "name",
      row,
      rowId: "row-1",
      value: "Alicia",
    });

    expect(getSaveConfirmationPrompt({ stagedRows: [], stagedUpdates })).toBe(
      "Update 1 row in the database?",
    );
  });
});
