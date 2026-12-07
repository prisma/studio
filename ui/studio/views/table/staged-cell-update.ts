import { isDeepEqual } from "remeda";

import type { TableUiState } from "../../context";

// Numeric editors stage the draft text (PRS-1211). When the base cell
// holds a number (SQLite numerics, Postgres/MySQL floats and ints),
// compare the text against that number so editing a cell back to its
// original value still clears the change: the base is already a 64-bit
// float, so parsing the text adds no rounding beyond what the database
// round-tripped. Bases read back as text (Postgres/MySQL decimals)
// compare exactly via `isDeepEqual`.
function isSameCellValue(baseValue: unknown, stagedValue: unknown) {
  if (isDeepEqual(baseValue, stagedValue)) {
    return true;
  }

  return (
    typeof baseValue === "number" &&
    typeof stagedValue === "string" &&
    stagedValue.trim() !== "" &&
    Number(stagedValue) === baseValue
  );
}

export function upsertStagedCellUpdate(
  stagedUpdates: NonNullable<TableUiState["stagedUpdates"]>,
  args: {
    columnName: string;
    row: Record<string, unknown>;
    rowId: string;
    value: unknown;
  },
) {
  const { columnName, row, rowId, value } = args;
  const nextStagedUpdates = [...stagedUpdates];
  const existingIndex = nextStagedUpdates.findIndex(
    (stagedUpdate) => stagedUpdate.rowId === rowId,
  );
  const existing = nextStagedUpdates[existingIndex];
  const baseRow = existing?.row ?? row;
  const nextChanges = { ...(existing?.changes ?? {}) };

  if (isSameCellValue(baseRow[columnName], value)) {
    delete nextChanges[columnName];
  } else {
    nextChanges[columnName] = value;
  }

  if (Object.keys(nextChanges).length === 0) {
    if (existingIndex !== -1) {
      nextStagedUpdates.splice(existingIndex, 1);
    }

    return nextStagedUpdates;
  }

  const nextStagedUpdate = {
    changes: nextChanges,
    row: baseRow,
    rowId,
  };

  if (existingIndex === -1) {
    nextStagedUpdates.push(nextStagedUpdate);
    return nextStagedUpdates;
  }

  nextStagedUpdates[existingIndex] = nextStagedUpdate;
  return nextStagedUpdates;
}

export function upsertStagedRowUpdates(
  stagedUpdates: NonNullable<TableUiState["stagedUpdates"]>,
  updates: Array<{
    changes: Record<string, unknown>;
    row: Record<string, unknown>;
  }>,
) {
  let nextStagedUpdates = stagedUpdates;

  for (const update of updates) {
    const rowId = String(update.row.__ps_rowid ?? "");

    if (!rowId) {
      continue;
    }

    for (const [columnName, value] of Object.entries(update.changes)) {
      nextStagedUpdates = upsertStagedCellUpdate(nextStagedUpdates, {
        columnName,
        row: update.row,
        rowId,
        value,
      });
    }
  }

  return nextStagedUpdates;
}
