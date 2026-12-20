import type { DataType } from "./adapter";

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
 * A validated byte sequence read without materializing it: JSON payloads stay
 * where they are, so showing a preview of a large value never copies it.
 */
export interface BytesView {
  length: number;
  at(index: number): number;
}

/**
 * Reads a value as bytes: a `Uint8Array`/`ArrayBuffer`, or the JSON a Node
 * `Buffer` (`{type:"Buffer",data}`) or `Uint8Array` (`{"0":…,"1":…}`) becomes
 * on its way through the BFF. Returns `null` for anything else.
 *
 * Only call this for a column where {@link isBytesDataType} holds: a JSON
 * column can hold a Buffer-shaped object that is just JSON.
 */
export function readBytes(value: unknown): BytesView | null {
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

/** Lowercase hex digits of the first `count` bytes (all by default), no prefix. */
export function bytesToHexDigits(bytes: BytesView, count = bytes.length) {
  let hex = "";

  for (let index = 0; index < count; index++) {
    hex += bytes.at(index).toString(16).padStart(2, "0");
  }

  return hex;
}

const HEX_DIGITS_PATTERN = /^(?:[0-9a-f]{2})*$/;

/**
 * Throws unless `hex` is lowercase hex digit pairs. Dialects that put the
 * digits into SQL text (SQLite's `X'…'`) check them first, so no other
 * character can ever reach the statement.
 */
export function assertHexDigits(hex: string): void {
  if (!HEX_DIGITS_PATTERN.test(hex)) {
    throw new Error("Bytes must be written as pairs of lowercase hex digits");
  }
}

function isByte(value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 255
  );
}
