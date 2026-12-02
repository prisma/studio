import type { GridPasteChange } from "../../grid/cell-selection";

export interface BoundPasteChange<Row> {
  columnId: string;
  row: Row;
  value: string;
}

/**
 * Turns grid paste changes, which point at rows by their index on screen,
 * into changes bound to the row objects themselves. Do this as soon as the
 * paste happens: a paste may wait for confirmation, and if the rows change
 * meanwhile, a stored index would point at a different record.
 */
export function bindPasteChanges<Row>(
  changes: readonly GridPasteChange[],
  rows: readonly Row[],
): BoundPasteChange<Row>[] {
  const bound: BoundPasteChange<Row>[] = [];

  for (const change of changes) {
    const row = rows[change.rowIndex];

    if (row !== undefined) {
      bound.push({ columnId: change.columnId, row, value: change.value });
    }
  }

  return bound;
}
