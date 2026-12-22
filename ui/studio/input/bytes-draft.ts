import type { Column } from "../../../data/adapter";
import { isBytesDataType, readBytes } from "../../../data/bytes";

export const INVALID_BYTES_DRAFT_MESSAGE =
  "Enter bytes as \\x followed by two hex digits per byte, like \\x48656c6c6f.";

export const NOT_NULL_BYTES_MESSAGE =
  "This column can't be NULL. Enter \\x for no bytes.";

/**
 * The JSON of a Node `Buffer`: how the editor stages bytes. It is the shape a
 * binary value reaches the grid in, so the staged cell shows as hex, and the
 * data layer writes it to a binary column as exactly these bytes.
 */
export interface BufferJson {
  data: number[];
  type: "Buffer";
}

/**
 * Whether a cell edits as `\x…` hex: a binary column holding bytes, or an
 * empty cell of a column that only holds bytes.
 *
 * Without a value, two kinds of column keep the text editor, because what
 * they hold is not always bytes: a SQLite column declared without a type
 * (BLOB affinity) holds any kind of value, and `bit` is a bit string in
 * PostgreSQL.
 */
export function editsAsBytes(column: Column, value: unknown): boolean {
  const { datatype } = column;

  if (!isBytesDataType(datatype)) {
    return false;
  }

  if (value == null) {
    return datatype.name !== "" && datatype.name.toLowerCase() !== "bit";
  }

  return readBytes(value) != null;
}

const BYTES_DRAFT_PATTERN = /^\\x((?:[0-9a-fA-F]{2})*)$/;

/**
 * Reads a draft written the way the grid shows bytes: `\x` and two hex digits
 * per byte. Returns `null` for anything else, so text is never taken for bytes.
 */
export function parseBytesDraft(draft: string): BufferJson | null {
  const match = BYTES_DRAFT_PATTERN.exec(draft.trim());

  if (match === null) {
    return null;
  }

  const digits = match[1]!;
  const data = new Array<number>(digits.length / 2);

  for (let index = 0; index < data.length; index++) {
    data[index] = Number.parseInt(digits.slice(index * 2, index * 2 + 2), 16);
  }

  return { data, type: "Buffer" };
}
