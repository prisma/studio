import { isDeepEqual } from "remeda";

import type { TableUiState } from "../../context";

// The numeric editor stages text, but integer and float cells hold numbers:
// retyping the displayed value must clear the staged change instead of
// staging a no-op rewrite of the same value in another representation. A
// typed string therefore also compares equal to a persisted number with the
// same value. The comparison only rounds through Number when the persisted
// number is exactly representable, so a typed value that merely rounds to
// the persisted number cannot discard a real edit.
function isSameCellValue(persisted: unknown, value: unknown) {
  if (isDeepEqual(persisted, value)) {
    return true;
  }

  if (typeof persisted === "number" && typeof value === "string") {
    const parsed = Number(value);

    return (
      Number.isFinite(parsed) &&
      parsed === persisted &&
      (!Number.isInteger(persisted) || Number.isSafeInteger(persisted))
    );
  }

  return false;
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
