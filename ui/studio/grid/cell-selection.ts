import {
  type ColumnDatatypesById,
  formatBytesAsHex,
  getColumnDatatype,
} from "../../lib/format-bytes";

export interface GridCellCoordinate {
  rowIndex: number;
  columnId: string;
  columnIndex: number;
}

export interface GridSelectionRange {
  rowStart: number;
  rowEnd: number;
  columnStart: number;
  columnEnd: number;
}

export interface GridPasteChange {
  rowIndex: number;
  columnId: string;
  value: string;
}

export function normalizeSelectionRange(args: {
  start: GridCellCoordinate;
  end: GridCellCoordinate;
}): GridSelectionRange {
  const { end, start } = args;

  return {
    rowStart: Math.min(start.rowIndex, end.rowIndex),
    rowEnd: Math.max(start.rowIndex, end.rowIndex),
    columnStart: Math.min(start.columnIndex, end.columnIndex),
    columnEnd: Math.max(start.columnIndex, end.columnIndex),
  };
}

export function isCellInRange(args: {
  range: GridSelectionRange;
  rowIndex: number;
  columnIndex: number;
}): boolean {
  const { columnIndex, range, rowIndex } = args;

  return (
    rowIndex >= range.rowStart &&
    rowIndex <= range.rowEnd &&
    columnIndex >= range.columnStart &&
    columnIndex <= range.columnEnd
  );
}

/**
 * Reads tab-separated clipboard text into rows of cells, the way spreadsheets
 * write it: a field that starts with `"` and contains a tab, a line break or a
 * doubled quote (`""`) is a quoted field, where those characters belong to
 * the value and `""` is one `"`. Spreadsheets only quote cells like that, so
 * any other text keeps its quotes: `"hello"`, `{"a":1}`, `He said "hi"`, and a
 * quote that never closes, are read as plain text, never cut short or merged
 * with the cells after them. Outside quoted fields, `\r` is dropped, so `\r\n`
 * rows read like `\n` rows, and one line break at the end adds no empty row.
 */
export function parseClipboardMatrix(text: string): string[][] {
  if (/^\r*$/.test(text)) {
    return [];
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let index = 0;

  for (;;) {
    const quoted = text[index] === '"' ? readQuotedField(text, index) : null;
    const { end, value } =
      typeof quoted === "object" && quoted !== null
        ? quoted
        : readPlainField(text, index);

    row.push(value);
    index = end;

    if (index >= text.length) {
      rows.push(row);
      break;
    }

    index++;

    if (text[index - 1] === "\t") {
      continue;
    }

    rows.push(row);
    row = [];

    // Only `\r` left after a line break is no row, as `\r` is dropped.
    let rest = index;

    while (text[rest] === "\r") {
      rest++;
    }

    if (rest >= text.length) {
      break;
    }
  }

  return rows;
}

interface ClipboardField {
  /** Index of the tab or `\n` after the field, or the text's length. */
  end: number;
  value: string;
}

function readPlainField(text: string, start: number): ClipboardField {
  let end = start;

  while (end < text.length && text[end] !== "\t" && text[end] !== "\n") {
    end++;
  }

  return { end, value: text.slice(start, end).replace(/\r/g, "") };
}

/**
 * Reads the quoted field that starts at `start`. When the text there is not
 * one, returns `"plain"` if the text itself settles that (the closing quote
 * is followed by something other than a tab, a line break or the end, or
 * nothing in the field needed quotes), or `"unclosed"` if no quote closes it
 * before the end of the text, so text after it could still close it. The
 * search stops at the first quote that isn't doubled, so reading a paste
 * takes time in proportion to its length.
 */
function readQuotedField(
  text: string,
  start: number,
): ClipboardField | "plain" | "unclosed" {
  let value = "";
  let from = start + 1;
  let hasEscapedQuote = false;

  for (;;) {
    const quote = text.indexOf('"', from);

    if (quote === -1) {
      return "unclosed";
    }

    value += text.slice(from, quote);

    if (text[quote + 1] === '"') {
      value += '"';
      hasEscapedQuote = true;
      from = quote + 2;
      continue;
    }

    let end = quote + 1;

    while (text[end] === "\r") {
      end++;
    }

    if (end < text.length && text[end] !== "\t" && text[end] !== "\n") {
      return "plain";
    }

    if (!hasEscapedQuote && !/[\t\n\r]/.test(value)) {
      return "plain";
    }

    return { end, value };
  }
}

/**
 * Number of cells `buildClipboardText` serializes for a range: rows and columns
 * the range names but the grid no longer has are not counted.
 */
export function getRangeCellCount(args: {
  range: GridSelectionRange;
  rowCount: number;
  columnCount: number;
}): number {
  const { columnCount, range, rowCount } = args;
  const rows =
    Math.min(range.rowEnd, rowCount - 1) - Math.max(range.rowStart, 0) + 1;
  const columns =
    Math.min(range.columnEnd, columnCount - 1) -
    Math.max(range.columnStart, 0) +
    1;

  return Math.max(rows, 0) * Math.max(columns, 0);
}

export function buildClipboardText(args: {
  range: GridSelectionRange;
  rows: Record<string, unknown>[];
  columnIds: string[];
  /** Lets bytes columns copy as hex, matching what the cell shows. */
  columns?: ColumnDatatypesById;
}): string {
  const { columnIds, columns, range, rows } = args;
  const lines: string[] = [];

  for (let rowIndex = range.rowStart; rowIndex <= range.rowEnd; rowIndex++) {
    const row = rows[rowIndex];

    if (!row) {
      continue;
    }

    const values: string[] = [];

    for (
      let columnIndex = range.columnStart;
      columnIndex <= range.columnEnd;
      columnIndex++
    ) {
      const columnId = columnIds[columnIndex];

      if (!columnId) {
        continue;
      }

      values.push(
        toClipboardField(
          stringifyCellValue(
            row[columnId],
            getColumnDatatype(columns, columnId),
          ),
        ),
      );
    }

    lines.push(values.join("\t"));
  }

  return lines.join("\n");
}

export function buildPasteChanges(args: {
  range: GridSelectionRange;
  matrix: string[][];
  rowCount: number;
  columnIds: string[];
  canWrite?(params: { rowIndex: number; columnId: string }): boolean;
}): GridPasteChange[] {
  const { columnIds, matrix, range, rowCount } = args;

  if (matrix.length === 0) {
    return [];
  }

  const matrixRowCount = matrix.length;
  const matrixColumnCount = Math.max(
    1,
    ...matrix.map((row) => Math.max(1, row.length)),
  );

  const selectionRowCount = range.rowEnd - range.rowStart + 1;
  const selectionColumnCount = range.columnEnd - range.columnStart + 1;

  const fillSelectedRange = matrixRowCount === 1 && matrixColumnCount === 1;

  const targetRowCount = fillSelectedRange ? selectionRowCount : matrixRowCount;
  const targetColumnCount = fillSelectedRange
    ? selectionColumnCount
    : matrixColumnCount;

  const changes: GridPasteChange[] = [];

  for (let rowOffset = 0; rowOffset < targetRowCount; rowOffset++) {
    const rowIndex = range.rowStart + rowOffset;

    if (rowIndex < 0 || rowIndex >= rowCount) {
      continue;
    }

    for (
      let columnOffset = 0;
      columnOffset < targetColumnCount;
      columnOffset++
    ) {
      const columnIndex = range.columnStart + columnOffset;
      const columnId = columnIds[columnIndex];

      if (!columnId) {
        continue;
      }

      if (args.canWrite && !args.canWrite({ columnId, rowIndex })) {
        continue;
      }

      const sourceRow = matrix[fillSelectedRange ? 0 : rowOffset] ?? [];
      const rawValue =
        sourceRow[fillSelectedRange ? 0 : columnOffset] ?? sourceRow[0] ?? "";

      changes.push({
        columnId,
        rowIndex,
        value: rawValue,
      });
    }
  }

  return changes;
}

/**
 * Writes a value as one field of tab-separated clipboard text. A value with a
 * tab or line break becomes a quoted field with its `"` doubled, the way
 * spreadsheets write it, so it stays one cell when pasted into a spreadsheet
 * or back into Studio. A value that starts with `"` is quoted too unless the
 * value alone shows it reads back as plain text (`"hello"`, `"a" b`): one
 * that `parseClipboardMatrix` would unquote (`"say ""hi"""`), or whose quote
 * is still open at its end (`"hello`) and would run on into the next cells,
 * must be quoted. Any other value is written as it is, so JSON and text with
 * quotes copy unchanged into an editor.
 */
function toClipboardField(value: string): string {
  const needsQuotes =
    /[\t\n\r]/.test(value) ||
    (value.startsWith('"') && readQuotedField(value, 0) !== "plain");

  return needsQuotes ? `"${value.replaceAll('"', '""')}"` : value;
}

function stringifyCellValue(
  value: unknown,
  column?: ColumnDatatypesById[string],
): string {
  if (value == null) {
    return "";
  }

  const bytesHex = column ? formatBytesAsHex(value, column.datatype) : null;

  if (bytesHex != null) {
    return bytesHex;
  }

  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  return String(value);
}
