import { describe, expect, it } from "vitest";

import type { Column, Table } from "../../../data/adapter";
import { addRowIdToResult } from "./add-row-id-to-result";

function createTableWithoutPrimaryKey(): Table {
  const column = (name: string) =>
    ({ name, pkPosition: null }) as unknown as Column;

  return {
    columns: { v: column("v") },
    name: "metrics_plain",
    schema: "public",
  };
}

// `label` is not a column of the table, so it doesn't change the key; it only
// tells the test which row is which.
function keysByLabel(rows: Record<string, unknown>[]) {
  const result = addRowIdToResult({ rows }, createTableWithoutPrimaryKey());

  return Object.fromEntries(
    result.rows.map((row) => [String(row.label), row.__ps_rowid]),
  );
}

describe("addRowIdToResult for a table without a primary key", () => {
  it.each([
    ["Infinity", Infinity, null],
    ["-Infinity", -Infinity, null],
    ["NaN", NaN, null],
    ["[Infinity]", [Infinity], [null]],
  ])(
    "keeps a row holding %s apart from one holding NULL when their order changes",
    (_label, value, nullValue) => {
      const special = { label: "special", v: value };
      const missing = { label: "missing", v: nullValue };

      expect(keysByLabel([special, missing])).toEqual(
        keysByLabel([missing, special]),
      );
    },
  );
});
