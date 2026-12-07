import type {
  ColumnPinningState,
  RowSelectionState,
} from "@tanstack/react-table";

import {
  type ColumnDatatypesById,
  formatBytesAsHex,
  getColumnDatatype,
} from "../../lib/format-bytes";
import type { GridSelectionRange } from "./cell-selection";

const ROW_SELECTION_COLUMN_ID = "__ps_select";

export type SelectionExportFormat = "csv" | "json" | "markdown";

export interface SelectionExportTable {
  columnIds: string[];
  rows: unknown[][];
  columns?: ColumnDatatypesById;
}

export function buildCellSelectionExportTable(args: {
  range: GridSelectionRange;
  rows: Record<string, unknown>[];
  columnIds: string[];
  columns?: ColumnDatatypesById;
}): SelectionExportTable {
  const { columnIds, columns, range, rows } = args;
  const selectedColumnIds: string[] = [];
  const selectedRows: unknown[][] = [];

  for (
    let columnIndex = range.columnStart;
    columnIndex <= range.columnEnd;
    columnIndex++
  ) {
    const columnId = columnIds[columnIndex];

    if (!columnId) {
      continue;
    }

    selectedColumnIds.push(columnId);
  }

  if (selectedColumnIds.length === 0) {
    return {
      columnIds: [],
      rows: [],
    };
  }

  for (let rowIndex = range.rowStart; rowIndex <= range.rowEnd; rowIndex++) {
    const row = rows[rowIndex];

    if (!row) {
      continue;
    }

    selectedRows.push(selectedColumnIds.map((columnId) => row[columnId]));
  }

  return {
    columnIds: selectedColumnIds,
    rows: selectedRows,
    columns,
  };
}

export function buildRowSelectionExportTable(args: {
  rows: Record<string, unknown>[];
  rowSelectionState: RowSelectionState;
  columnIds: string[];
  columns?: ColumnDatatypesById;
}): SelectionExportTable {
  const { columnIds, columns, rowSelectionState, rows } = args;

  if (columnIds.length === 0) {
    return {
      columnIds: [],
      rows: [],
    };
  }

  const selectedRows = rows
    .filter((row) => {
      const rowId = row.__ps_rowid;

      return typeof rowId === "string" && rowSelectionState[rowId] === true;
    })
    .map((row) => columnIds.map((columnId) => row[columnId]));

  return {
    columnIds: [...columnIds],
    rows: selectedRows,
    columns,
  };
}

export function serializeSelectionExport(args: {
  table: SelectionExportTable;
  format: SelectionExportFormat;
  includeColumnHeader: boolean;
}): string {
  const { format, includeColumnHeader, table } = args;

  if (table.columnIds.length === 0) {
    return "";
  }

  if (format === "csv") {
    return serializeSelectionExportCsv({ includeColumnHeader, table });
  }

  if (format === "json") {
    return serializeSelectionExportJson(table);
  }

  return serializeSelectionExportMarkdown({ includeColumnHeader, table });
}

export function buildSelectionExportFilename(args: {
  base: string;
  format: SelectionExportFormat;
}): string {
  const extension =
    args.format === "csv" ? "csv" : args.format === "json" ? "json" : "md";

  return `${args.base}-selection.${extension}`;
}

export function getSelectionExportColumnIds(args: {
  defaultColumnIds: string[];
  columnOrder: string[];
  columnPinning: ColumnPinningState;
}): string[] {
  const { columnOrder, columnPinning, defaultColumnIds } = args;
  const validColumnIds = new Set(defaultColumnIds);
  const isExportableColumnId = (columnId: string) =>
    columnId !== ROW_SELECTION_COLUMN_ID && validColumnIds.has(columnId);
  const leftPinnedColumnIds = (columnPinning.left ?? []).filter(
    isExportableColumnId,
  );
  const rightPinnedColumnIds = (columnPinning.right ?? []).filter(
    isExportableColumnId,
  );
  const pinnedColumnIds = new Set([
    ...leftPinnedColumnIds,
    ...rightPinnedColumnIds,
  ]);
  // Same order as the grid renders: left-pinned, then the visible order, then
  // right-pinned.
  const orderedColumnIds = [
    ...columnOrder.filter(isExportableColumnId),
    ...defaultColumnIds.filter(
      (columnId) =>
        isExportableColumnId(columnId) && !columnOrder.includes(columnId),
    ),
  ].filter((columnId) => !pinnedColumnIds.has(columnId));
  const seen = new Set<string>();

  return [
    ...leftPinnedColumnIds,
    ...orderedColumnIds,
    ...rightPinnedColumnIds,
  ].filter((columnId) => {
    if (seen.has(columnId)) {
      return false;
    }

    seen.add(columnId);
    return true;
  });
}

export function downloadSelectionExport(args: {
  content: string;
  filename: string;
  format: SelectionExportFormat;
}) {
  const { content, filename, format } = args;

  const blob = new Blob([content], {
    type:
      format === "csv"
        ? "text/csv;charset=utf-8"
        : format === "json"
          ? "application/json;charset=utf-8"
          : "text/markdown;charset=utf-8",
  });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = objectUrl;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

function serializeSelectionExportJson(table: SelectionExportTable): string {
  const records = table.rows.map((row) =>
    Object.fromEntries(
      row.map((value, index) => [
        table.columnIds[index],
        normalizeSelectionExportJsonValue(value),
      ]),
    ),
  );

  return JSON.stringify(records.length === 1 ? records[0] : records, null, 2);
}

function serializeSelectionExportCsv(args: {
  table: SelectionExportTable;
  includeColumnHeader: boolean;
}): string {
  const { includeColumnHeader, table } = args;
  const lines: string[] = [];

  if (includeColumnHeader) {
    lines.push(serializeCsvRow(table.columnIds));
  }

  for (const row of table.rows) {
    lines.push(
      serializeCsvRow(
        row.map((value, index) =>
          stringifySelectionExportValue(
            value,
            getColumnDatatype(table.columns, table.columnIds[index] ?? ""),
          ),
        ),
      ),
    );
  }

  return lines.join("\n");
}

function serializeCsvRow(values: string[]): string {
  return values.map(escapeCsvValue).join(",");
}

function escapeCsvValue(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }

  return value;
}

function serializeSelectionExportMarkdown(args: {
  table: SelectionExportTable;
  includeColumnHeader: boolean;
}): string {
  const { includeColumnHeader, table } = args;
  const lines: string[] = [];

  if (includeColumnHeader) {
    lines.push(serializeMarkdownRow(table.columnIds));
    lines.push(`| ${table.columnIds.map(() => "---").join(" | ")} |`);
  }

  for (const row of table.rows) {
    lines.push(
      serializeMarkdownRow(
        row.map((value, index) =>
          stringifySelectionExportValue(
            value,
            getColumnDatatype(table.columns, table.columnIds[index] ?? ""),
          ),
        ),
      ),
    );
  }

  return lines.join("\n");
}

function serializeMarkdownRow(values: string[]): string {
  return `| ${values.map(escapeMarkdownValue).join(" | ")} |`;
}

function escapeMarkdownValue(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("\r\n", "<br />")
    .replaceAll("\n", "<br />")
    .replaceAll("\r", "<br />");
}

function normalizeSelectionExportJsonValue(value: unknown): unknown {
  if (value === undefined) {
    return null;
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (Array.isArray(value)) {
    return value.map(normalizeSelectionExportJsonValue);
  }

  if (value instanceof Date) {
    return value.toJSON();
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entryValue]) => [
        key,
        normalizeSelectionExportJsonValue(entryValue),
      ]),
    );
  }

  return value;
}

function stringifySelectionExportValue(
  value: unknown,
  column?: ColumnDatatypesById[string],
): string {
  const bytesHex =
    column == null ? null : formatBytesAsHex(value, column.datatype);

  if (bytesHex != null) {
    return bytesHex;
  }

  if (value == null) {
    return "";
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
