import type { DataType } from "../../data/adapter";

/**
 * Bytes shown in a grid cell before the value is cut short. Copy always uses
 * the full value.
 */
export const BYTES_DISPLAY_LIMIT = 64;

// Binary column types per dialect. "char binary"/"varchar binary" are text with
// a binary collation, so they are deliberately absent.
const BYTES_TYPE_NAMES = new Set([
  // PostgreSQL
  "bytea",
  // MySQL / MariaDB
  "binary",
  "bit",
  "blob",
  "longblob",
  "longvarbinary",
  "mediumblob",
  "tinyblob",
  "varbinary",
]);

export type BytesDataTypeLike = Pick<
  DataType,
  "affinity" | "isArray" | "isNative" | "name"
>;

/** True for binary column types (bytea, the MySQL blob/binary family, SQLite BLOB affinity). */
export function isBytesDataType(datatype: BytesDataTypeLike): boolean {
  if (datatype.isArray) {
    return false;
  }

  if (datatype.affinity === "BLOB") {
    return true;
  }

  // A user-defined type can shadow a binary name: a PostgreSQL domain
  // `public.blob AS jsonb` reports name "blob" but arrives as parsed JSON.
  // Only native types match by name.
  return datatype.isNative && BYTES_TYPE_NAMES.has(datatype.name.toLowerCase());
}

/**
 * Formats a binary value as `\x`-prefixed hex, the way psql shows bytea.
 *
 * Returns `null` unless the column is a bytes type AND the value is bytes:
 * a `Uint8Array`/`ArrayBuffer`, or the JSON a Node `Buffer` (`{type:"Buffer",data}`)
 * or `Uint8Array` (`{"0":…,"1":…}`) becomes on its way through the BFF. A JSON
 * column holding a Buffer-shaped object is never touched.
 *
 * With `maxBytes`, longer values are cut to that many bytes and end in `… (N bytes)`.
 */
export function formatBytesAsHex(
  value: unknown,
  datatype: BytesDataTypeLike,
  options?: { maxBytes?: number },
): string | null {
  if (!isBytesDataType(datatype)) {
    return null;
  }

  const bytes = toBytesView(value);

  if (bytes == null) {
    return null;
  }

  const maxBytes = options?.maxBytes;
  const shownCount =
    maxBytes != null ? Math.min(bytes.length, maxBytes) : bytes.length;

  let hex = "\\x";

  for (let index = 0; index < shownCount; index++) {
    hex += bytes.at(index).toString(16).padStart(2, "0");
  }

  return maxBytes != null && bytes.length > maxBytes
    ? `${hex}… (${bytes.length} bytes)`
    : hex;
}

/**
 * Column datatypes by column id, for copy paths that only see row values.
 * Look these up with {@link getColumnDatatype}, which ignores inherited keys.
 */
export type ColumnDatatypesById = Readonly<
  Record<string, { datatype: BytesDataTypeLike } | undefined>
>;

/**
 * Looks up a column datatype, ignoring inherited properties: a metadata-free
 * column named "constructor" or "__proto__" must find nothing, not a value
 * from `Object.prototype`.
 */
export function getColumnDatatype(
  columns: ColumnDatatypesById | undefined,
  columnId: string,
): { datatype: BytesDataTypeLike } | undefined {
  if (columns == null || !Object.hasOwn(columns, columnId)) {
    return undefined;
  }

  return columns[columnId];
}

/** Narrows untyped column `meta` (set to a `Column` by table and SQL views) to one carrying a datatype. */
export function hasColumnDatatype(
  meta: unknown,
): meta is { datatype: BytesDataTypeLike } {
  if (typeof meta !== "object" || meta === null || !("datatype" in meta)) {
    return false;
  }

  const { datatype } = meta;

  return (
    typeof datatype === "object" &&
    datatype !== null &&
    "name" in datatype &&
    typeof datatype.name === "string"
  );
}

/**
 * A validated byte sequence read without materializing it: JSON payloads stay
 * where they are, so showing a preview of a large value never copies it.
 */
interface BytesView {
  length: number;
  at(index: number): number;
}

function toBytesView(value: unknown): BytesView | null {
  if (value instanceof Uint8Array) {
    return { length: value.length, at: (index) => value[index]! };
  }

  if (value instanceof ArrayBuffer) {
    const bytes = new Uint8Array(value);

    return { length: bytes.length, at: (index) => bytes[index]! };
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);

  // JSON of a Node Buffer: exactly { type: "Buffer", data: number[] }.
  if (
    keys.length === 2 &&
    record.type === "Buffer" &&
    Array.isArray(record.data)
  ) {
    const data = record.data as unknown[];

    if (!data.every(isByte)) {
      return null;
    }

    return { length: data.length, at: (index) => data[index] as number };
  }

  // JSON of a Uint8Array: { "0": n, "1": n, … } with consecutive indexes.
  if (
    keys.every((key, index) => key === String(index) && isByte(record[key]))
  ) {
    return {
      length: keys.length,
      at: (index) => record[String(index)] as number,
    };
  }

  return null;
}

function isByte(value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 255
  );
}
