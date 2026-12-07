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

export function parseClipboardMatrix(text: string): string[][] {
  const normalized = text.replace(/\r/g, "");

  if (normalized === "") {
    return [];
  }

  const lines = normalized.split("\n");

  if (lines[lines.length - 1] === "") {
    lines.pop();
  }

  return lines.map((line) => line.split("\t"));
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
        stringifyCellValue(row[columnId], getColumnDatatype(columns, columnId)),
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
