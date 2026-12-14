import type { DataType } from "../../data/adapter";

/**
 * Common SQL spellings for PostgreSQL catalog type names.
 *
 * The catalog (`pg_type.typname`) stores internal names like `int8`, but
 * users generally know these types by the SQL aliases they write in DDL.
 * Short catalog names that are themselves in common use (e.g. `timestamptz`,
 * `varchar`, `numeric`) are intentionally left as-is for readability.
 */
const POSTGRES_DISPLAY_ALIASES: Record<string, string> = {
  bool: "boolean",
  bpchar: "char",
  float4: "real",
  float8: "double precision",
  int2: "smallint",
  int4: "integer",
  int8: "bigint",
};

/**
 * Returns the user-facing spelling of a column datatype name.
 *
 * Only native PostgreSQL catalog types (schema `pg_catalog`) are aliased;
 * user-defined types (enums, composites) and other dialects are displayed
 * unchanged. Array types keep their `[]` suffix around the aliased element
 * type, and the raw catalog array spelling (leading underscore, e.g.
 * `_int8`) is handled as well.
 *
 * Display-only: never use the returned value for type logic or SQL.
 */
export function formatDatatypeName(
  datatype: Pick<DataType, "name" | "schema">,
): string {
  const { name, schema } = datatype;

  if (schema !== "pg_catalog") {
    return name;
  }

  let base = name;
  let isArray = false;

  if (base.endsWith("[]")) {
    isArray = true;
    base = base.slice(0, -2);
  } else if (base.startsWith("_")) {
    isArray = true;
    base = base.slice(1);
  }

  const alias = POSTGRES_DISPLAY_ALIASES[base];

  if (!alias) {
    return name;
  }

  return isArray ? `${alias}[]` : alias;
}

export interface ColumnTypeDescription {
  /**
   * The storage affinity, set only when it tells the user something the
   * label does not: the declared type maps to a different affinity, or the
   * column has no declared type. `null` otherwise.
   */
  affinity: string | null;
  /** The declared type exactly as written, or `null` for untyped columns. */
  declaredType: string | null;
  /** The type to show next to the column name. */
  label: string;
}

/**
 * Describes a column's type for display, preferring what the user declared.
 *
 * In SQLite a column's declared type (`datetime`, `varchar(255)`) differs
 * from the affinity SQLite derives from it (`NUMERIC`, `TEXT`). The declared
 * type is what the user wrote, so it is the label; the affinity is secondary
 * and only returned when it differs. SQLite columns declared without a type
 * have no declared type, so they fall back to their affinity (`BLOB`).
 *
 * Dialects that don't set an affinity get {@link formatDatatypeName} as
 * before. Display-only: never use the returned values for type logic or SQL.
 */
export function describeColumnType(
  datatype: Pick<DataType, "affinity" | "name" | "schema">,
): ColumnTypeDescription {
  // Only "" means untyped: SQLite reports a declared type of spaces as written.
  const declaredType = datatype.name === "" ? null : datatype.name;
  const affinity = datatype.affinity?.trim() || null;

  if (!declaredType) {
    return { affinity, declaredType: null, label: affinity ?? "" };
  }

  return {
    affinity:
      affinity && affinity.toLowerCase() !== declaredType.toLowerCase()
        ? affinity
        : null,
    declaredType,
    label: formatDatatypeName(datatype),
  };
}

/** What a column type tooltip shows; see {@link getColumnTypeTooltip}. */
export interface ColumnTypeTooltip {
  /** The SQLite affinity line, when it differs from the declared type. */
  affinity: string | null;
  /** The column name, when the header cuts it off. */
  name: string | null;
  /** The full type, or `null` for a column with no declared type. */
  type: string | null;
}

/** What the header could show of a column: whether its name and type fit. */
export interface ColumnHeaderLayout {
  /** Whether the type label is cut off (narrow column, long type). */
  isTypeTruncated: boolean;
  /** The column name when the header cuts it off, otherwise `null`. */
  truncatedName: string | null;
}

/**
 * Decides whether a column's name and type get a tooltip, and what it says.
 *
 * A tooltip only appears when it adds something the header can't show: the
 * affinity when it differs from the declared type (SQLite), or the full type
 * and, if that is cut off too, the column name, when the column is too narrow
 * (every dialect). It is always one tooltip. A header whose name and type fit
 * and that has no differing affinity gets no tooltip.
 */
export function getColumnTypeTooltip(
  description: ColumnTypeDescription,
  layout: ColumnHeaderLayout,
): ColumnTypeTooltip | null {
  const { isTypeTruncated, truncatedName } = layout;

  if (description.affinity) {
    return {
      affinity: description.affinity,
      name: truncatedName,
      type: description.declaredType,
    };
  }

  if ((isTypeTruncated && description.label) || truncatedName) {
    return {
      affinity: null,
      name: truncatedName,
      type: description.label || null,
    };
  }

  return null;
}
