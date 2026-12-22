import {
  type BytesDataTypeLike,
  bytesToHexDigits,
  isBytesDataType,
  readBytes,
} from "../../data/bytes";

export { type BytesDataTypeLike, isBytesDataType };

/**
 * Bytes shown in a grid cell before the value is cut short. Copy always uses
 * the full value.
 */
export const BYTES_DISPLAY_LIMIT = 64;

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

  const bytes = readBytes(value);

  if (bytes == null) {
    return null;
  }

  const maxBytes = options?.maxBytes;
  const shownCount =
    maxBytes != null ? Math.min(bytes.length, maxBytes) : bytes.length;
  const hex = `\\x${bytesToHexDigits(bytes, shownCount)}`;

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
