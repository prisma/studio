import { describe, expect, it } from "vitest";

import {
  describeColumnType,
  formatDatatypeName,
  getColumnTypeTooltip,
} from "./datatype-display";

/**
 * Acceptance criteria for displaying PostgreSQL datatype aliases
 * (https://github.com/prisma/studio/issues/1416):
 *
 * 1. Native PostgreSQL catalog names are displayed as their common SQL
 *    aliases (int8 -> bigint, int4 -> integer, int2 -> smallint,
 *    float8 -> double precision, float4 -> real, bool -> boolean,
 *    bpchar -> char).
 * 2. Array types keep the `[]` suffix around the aliased element type
 *    (int8[] -> bigint[]); the raw catalog spelling `_int8` is also handled.
 * 3. Catalog names that are already in common use (timestamptz, varchar,
 *    text, numeric, ...) are displayed unchanged.
 * 4. User-defined types and non-Postgres dialects (datatype schema other
 *    than `pg_catalog`) are displayed unchanged, even if their name
 *    collides with a catalog name.
 * 5. The mapping is display-only: it lives in the UI layer and does not
 *    alter the datatype metadata used for filtering, editing, or SQL.
 */
describe("formatDatatypeName", () => {
  it.each([
    { name: "int8", expected: "bigint" },
    { name: "int4", expected: "integer" },
    { name: "int2", expected: "smallint" },
    { name: "float8", expected: "double precision" },
    { name: "float4", expected: "real" },
    { name: "bool", expected: "boolean" },
    { name: "bpchar", expected: "char" },
  ])(
    "aliases the native catalog name $name to $expected",
    ({ name, expected }) => {
      expect(formatDatatypeName({ name, schema: "pg_catalog" })).toBe(expected);
    },
  );

  it.each([
    { name: "int8[]", expected: "bigint[]" },
    { name: "float4[]", expected: "real[]" },
    { name: "_int8", expected: "bigint[]" },
    { name: "text[]", expected: "text[]" },
  ])("handles the array type $name as $expected", ({ name, expected }) => {
    expect(formatDatatypeName({ name, schema: "pg_catalog" })).toBe(expected);
  });

  it.each([
    "timestamptz",
    "timetz",
    "timestamp",
    "varchar",
    "text",
    "numeric",
    "uuid",
    "jsonb",
    "date",
  ])("keeps the commonly used catalog name %s unchanged", (name) => {
    expect(formatDatatypeName({ name, schema: "pg_catalog" })).toBe(name);
  });

  it("keeps user-defined types unchanged, even on a name collision", () => {
    expect(formatDatatypeName({ name: "int8", schema: "public" })).toBe("int8");
    expect(formatDatatypeName({ name: "mood", schema: "public" })).toBe("mood");
  });

  it("keeps non-Postgres dialect types unchanged", () => {
    // MySQL and SQLite adapters set the datatype schema to the table
    // schema (e.g. the database name or `main`), never `pg_catalog`.
    expect(formatDatatypeName({ name: "bigint", schema: "mydb" })).toBe(
      "bigint",
    );
    expect(formatDatatypeName({ name: "INT8", schema: "main" })).toBe("INT8");
  });
});

/**
 * Acceptance criteria for SQLite declared types vs affinity
 * (https://github.com/prisma/studio/issues/1386):
 *
 * 1. The label is the declared type, kept exactly as written.
 * 2. The affinity is only returned when it differs from the declared type
 *    (ignoring case).
 * 3. Untyped columns fall back to their affinity as the label.
 * 4. Columns without an affinity (Postgres, MySQL) keep the existing label.
 * 5. SQL view result columns, whose affinity is their inferred type name,
 *    get no secondary affinity.
 */
describe("describeColumnType", () => {
  it.each([
    ["datetime", "NUMERIC", "datetime", "NUMERIC"],
    ["DateTime", "NUMERIC", "DateTime", "NUMERIC"],
    ["varchar(255)", "TEXT", "varchar(255)", "TEXT"],
    ["decimal(10,2)", "NUMERIC", "decimal(10,2)", "NUMERIC"],
    ["boolean", "NUMERIC", "boolean", "NUMERIC"],
    ["integer", "INTEGER", "integer", null],
    ["TEXT", "TEXT", "TEXT", null],
    ["blob", "BLOB", "blob", null],
  ])(
    "labels SQLite %s (%s affinity) as %s with affinity %s",
    (name, affinity, label, expectedAffinity) => {
      expect(describeColumnType({ affinity, name, schema: "main" })).toEqual({
        affinity: expectedAffinity,
        declaredType: name,
        label,
      });
    },
  );

  it("falls back to the affinity for untyped SQLite columns", () => {
    expect(
      describeColumnType({ affinity: "BLOB", name: "", schema: "main" }),
    ).toEqual({ affinity: "BLOB", declaredType: null, label: "BLOB" });
  });

  it("keeps a whitespace-only declared type, which SQLite reports apart from an untyped column", () => {
    // CREATE TABLE t (w "   ") reports type "   "; an untyped column reports "".
    expect(
      describeColumnType({ affinity: "NUMERIC", name: "   ", schema: "main" }),
    ).toEqual({ affinity: "NUMERIC", declaredType: "   ", label: "   " });
  });

  it("keeps the existing label for dialects without an affinity", () => {
    expect(describeColumnType({ name: "int8", schema: "pg_catalog" })).toEqual({
      affinity: null,
      declaredType: "int8",
      label: "bigint",
    });
    expect(describeColumnType({ name: "varchar", schema: "studio" })).toEqual({
      affinity: null,
      declaredType: "varchar",
      label: "varchar",
    });
  });

  it("adds no affinity for SQL view result columns", () => {
    expect(
      describeColumnType({ affinity: "text", name: "text", schema: "sql" }),
    ).toEqual({ affinity: null, declaredType: "text", label: "text" });
  });
});

describe("getColumnTypeTooltip", () => {
  const sqliteDatetime = describeColumnType({
    affinity: "NUMERIC",
    name: "DateTime",
    schema: "main",
  });
  const postgresMultirange = describeColumnType({
    name: "datemultirange",
    schema: "pg_catalog",
  });
  const mysqlVarchar = describeColumnType({ name: "varchar", schema: "shop" });
  const fits = { isTypeTruncated: false, truncatedName: null };
  const typeCutOff = { isTypeTruncated: true, truncatedName: null };

  it("adds nothing when the name and label fit and there is no differing affinity", () => {
    expect(getColumnTypeTooltip(postgresMultirange, fits)).toBeNull();
    expect(getColumnTypeTooltip(mysqlVarchar, fits)).toBeNull();
    expect(
      getColumnTypeTooltip(
        describeColumnType({
          affinity: "INTEGER",
          name: "integer",
          schema: "main",
        }),
        fits,
      ),
    ).toBeNull();
  });

  it("shows the full type when the label is truncated, in every dialect", () => {
    expect(getColumnTypeTooltip(postgresMultirange, typeCutOff)).toEqual({
      affinity: null,
      name: null,
      type: "datemultirange",
    });
    expect(getColumnTypeTooltip(mysqlVarchar, typeCutOff)).toEqual({
      affinity: null,
      name: null,
      type: "varchar",
    });
  });

  it("shows the declared type as written and the affinity when they differ", () => {
    expect(getColumnTypeTooltip(sqliteDatetime, fits)).toEqual({
      affinity: "NUMERIC",
      name: null,
      type: "DateTime",
    });
  });

  it("shows one tooltip, not two, when the label is truncated and has an affinity", () => {
    expect(getColumnTypeTooltip(sqliteDatetime, typeCutOff)).toEqual({
      affinity: "NUMERIC",
      name: null,
      type: "DateTime",
    });
  });

  it("includes the column name when the name is cut off too", () => {
    expect(
      getColumnTypeTooltip(postgresMultirange, {
        isTypeTruncated: true,
        truncatedName: "a_rather_long_column_name",
      }),
    ).toEqual({
      affinity: null,
      name: "a_rather_long_column_name",
      type: "datemultirange",
    });
    expect(
      getColumnTypeTooltip(sqliteDatetime, {
        isTypeTruncated: true,
        truncatedName: "created_at_in_the_customers_timezone",
      }),
    ).toEqual({
      affinity: "NUMERIC",
      name: "created_at_in_the_customers_timezone",
      type: "DateTime",
    });
  });

  it("says an untyped column has no declared type", () => {
    expect(
      getColumnTypeTooltip(
        describeColumnType({ affinity: "BLOB", name: "", schema: "main" }),
        fits,
      ),
    ).toEqual({ affinity: "BLOB", name: null, type: null });
  });

  it("uses the label shown in the header for Postgres catalog aliases", () => {
    expect(
      getColumnTypeTooltip(
        describeColumnType({
          name: "timestamptz",
          schema: "pg_catalog",
        }),
        typeCutOff,
      ),
    ).toEqual({
      affinity: null,
      name: null,
      type: formatDatatypeName({ name: "timestamptz", schema: "pg_catalog" }),
    });
  });
});
