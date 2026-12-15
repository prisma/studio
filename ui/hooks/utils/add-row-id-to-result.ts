import { Table } from "@/data";
import { inferFilterObject } from "@/data/query";

function hasPrimaryKey(table: Table) {
  return Object.values(table.columns).some(
    (column) => column.pkPosition != null,
  );
}

/**
 * Writes a value as text in which every value starts with a letter for its
 * type, so values of different types never read the same. JSON can't do
 * this: it writes NaN and ±Infinity as null, has no bigint, and any tag put
 * into it could also be the content of a JSON column.
 */
function encodeValue(value: unknown, parents: Set<object>): string {
  if (value == null) {
    return "n";
  }

  switch (typeof value) {
    case "string":
      return "s" + JSON.stringify(value);
    case "number":
      return "d" + String(value);
    case "bigint":
      return "b" + value.toString();
    case "boolean":
      return value ? "t" : "f";
    case "object":
      break;
    default:
      return "u" + typeof value;
  }

  if (parents.has(value)) {
    return "c";
  }

  if (value instanceof Date) {
    return (
      "D" + (Number.isNaN(value.getTime()) ? "invalid" : value.toISOString())
    );
  }

  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(
      value.buffer,
      value.byteOffset,
      value.byteLength,
    );
    return "x[" + bytes.join(",") + "]";
  }

  parents.add(value);
  let text: string;

  if (Array.isArray(value)) {
    text = "[";
    for (const item of value) {
      text += encodeValue(item, parents) + ",";
    }
    text += "]";
  } else {
    text = "{";
    for (const key in value) {
      if (Object.hasOwn(value, key)) {
        text +=
          JSON.stringify(key) +
          ":" +
          encodeValue((value as Record<string, unknown>)[key], parents) +
          ",";
      }
    }
    text += "}";
  }

  parents.delete(value);

  return text;
}

/**
 * A 53-bit hash of a row's values (cyrb53), so a key stays short however
 * large the row is.
 */
function hashRowValues(row: Record<string, unknown>, table: Table) {
  const parents = new Set<object>();
  let text = "";

  for (const columnName of Object.keys(table.columns)) {
    text += encodeValue(row[columnName], parents) + ",";
  }
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;

  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }

  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);

  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

function getRowId(row: Record<string, unknown>, table: Table) {
  const id = {
    filter: inferFilterObject(row, table.columns),
    table: `${table.schema}.${table.name}`,
  };

  return JSON.stringify(id);
}

/**
 * Keys the rows of a table without a primary key. Nothing but its values
 * identifies such a row, and two rows can hold the same values, so the key is
 * a hash of the values plus how many earlier rows of the result share that
 * hash. Every row gets its own key, so none is dropped from the rows
 * collection, and a key follows its row when the rows are sorted or
 * refetched, so a row selection stays on the row it was made on.
 */
function getRowIdsWithoutPrimaryKey(
  rows: Record<string, unknown>[],
  table: Table,
) {
  const seen = new Map<string, number>();

  return rows.map((row) => {
    const hash = hashRowValues(row, table);
    const occurrence = seen.get(hash) ?? 0;
    seen.set(hash, occurrence + 1);

    return JSON.stringify({
      occurrence,
      table: `${table.schema}.${table.name}`,
      values: hash,
    });
  });
}

function addRowIdToRow(args: {
  row: Record<string, unknown>;
  rowId: string;
  orderIndex?: number;
}) {
  const { row, rowId, orderIndex } = args;

  return {
    ...row,
    __ps_rowid: rowId,
    ...(orderIndex == null ? {} : { __ps_order: orderIndex }),
  };
}

type AdapterResult = {
  row?: Record<string, unknown>;
  rows?: Record<string, unknown>[];
};

export function addRowIdToResult<T extends AdapterResult>(
  result: T,
  table: Table,
) {
  const { row, rows } = result;

  if (row !== undefined) {
    return {
      ...result,
      row: addRowIdToRow({ row, rowId: getRowId(row, table) }),
    };
  }

  if (rows !== undefined) {
    const rowIds = hasPrimaryKey(table)
      ? rows.map((currentRow) => getRowId(currentRow, table))
      : getRowIdsWithoutPrimaryKey(rows, table);

    return {
      ...result,
      rows: rows.map((currentRow, orderIndex) =>
        addRowIdToRow({
          row: currentRow,
          rowId: rowIds[orderIndex]!,
          orderIndex,
        }),
      ),
    };
  }

  return result;
}
