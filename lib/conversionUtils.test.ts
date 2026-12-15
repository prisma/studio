import { describe, expect, it } from "vitest";

import type { Column } from "@/data";

import { coerceToString, coerceToValue } from "./conversionUtils";

function createColumn(datatype: Partial<Column["datatype"]>): Column {
  return {
    datatype: {
      group: "numeric",
      isArray: false,
      isNative: true,
      name: "NUMERIC",
      options: [],
      schema: "main",
      ...datatype,
    },
    defaultValue: null,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: false,
    name: "value",
    nullable: true,
    pkPosition: null,
    schema: "main",
    table: "things",
  } as Column;
}

describe("coerceToValue", () => {
  it("coerces numeric text to a number for numeric columns", () => {
    const column = createColumn({ affinity: "NUMERIC" });

    expect(coerceToValue(column, "=", "42.5")).toBe(42.5);
  });

  it("coerces empty input to null for numeric columns", () => {
    const column = createColumn({ affinity: "NUMERIC" });

    expect(coerceToValue(column, "=", "")).toBeNull();
  });

  // `Number` reads these as Infinity / -Infinity, which a JSON request body
  // carries as `null`: pasting a cell's own "Infinity" back, or filtering by
  // it, wrote or matched NULL (PRS-1220). They stay text, as "NaN" does, and
  // the database reads the text with its own rules.
  it.each(["Infinity", "-Infinity", "+Infinity", "1e999", "-1e999"])(
    "keeps %s as text instead of a non-finite number",
    (value) => {
      const column = createColumn({ affinity: "NUMERIC" });

      expect(coerceToValue(column, "=", value)).toBe(value);
    },
  );

  it("keeps non-numeric text as-is instead of producing NaN", () => {
    // SQLite `datetime` columns get NUMERIC affinity, but their values are
    // date strings. Coercion must never produce NaN; non-numeric text stays
    // text, matching SQLite's own NUMERIC affinity semantics.
    const column = createColumn({ affinity: "NUMERIC", name: "datetime" });

    expect(coerceToValue(column, "=", "2021-11-01 22:30:00")).toBe(
      "2021-11-01 22:30:00",
    );
  });

  // A 64-bit float holds integers exactly only up to 2^53, so `Number` would
  // turn 9007199254740993 into 9007199254740992 and filter by a different
  // row (PRS-1253). Such integers keep their typed digits.
  it.each([
    "9007199254740993",
    "9223372036854775807",
    "-9007199254740993",
    "-9223372036854775808",
    "12345678901234567890123",
  ])("keeps the exact digits of %s", (value) => {
    const column = createColumn({ name: "int8" });

    expect(coerceToValue(column, "=", value)).toBe(value);
    expect(coerceToValue(column, ">", value)).toBe(value);
  });

  it("trims surrounding whitespace from a large integer", () => {
    const column = createColumn({ name: "int8" });

    expect(coerceToValue(column, "=", " 9007199254740993 ")).toBe(
      "9007199254740993",
    );
  });

  it("keeps integers that a number holds exactly as numbers", () => {
    const column = createColumn({ name: "int8" });

    expect(coerceToValue(column, "=", "9007199254740991")).toBe(
      9007199254740991,
    );
    expect(coerceToValue(column, "=", "-9007199254740991")).toBe(
      -9007199254740991,
    );
    expect(coerceToValue(column, "=", "42")).toBe(42);
  });

  it("shows a large integer filter value exactly as typed", () => {
    const column = createColumn({ name: "int8" });
    const value = coerceToValue(column, "=", "9007199254740993");

    expect(coerceToString(column, "=", value)).toBe("9007199254740993");
  });
});
