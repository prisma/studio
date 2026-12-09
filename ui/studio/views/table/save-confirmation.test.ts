import { describe, expect, it } from "vitest";

import { getSaveConfirmationPrompt } from "./save-confirmation";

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
      expect(getSaveConfirmationPrompt({ insertCount, updateCount })).toBe(
        prompt,
      );
    },
  );
});
