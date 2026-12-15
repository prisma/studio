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

  it.each([
    [
      "Infinity next to an object shaped like a number",
      { n: Infinity },
      { n: { $number: "Infinity" } },
    ],
    ["a bigint next to an object shaped like one", 12n, { $bigint: "12" }],
    ["a number next to the same digits as text", 12, "12"],
    ["true next to the text true", true, "true"],
  ])("keeps %s apart when their order changes", (_label, first, second) => {
    const a = { label: "a", v: first };
    const b = { label: "b", v: second };

    expect(keysByLabel([a, b])).toEqual(keysByLabel([b, a]));
  });

  it("gives identical rows distinct keys", () => {
    const keys = Object.values(
      keysByLabel([
        { label: "a", v: { n: 1 } },
        { label: "b", v: { n: 1 } },
      ]),
    );

    expect(new Set(keys).size).toBe(2);
  });
});
