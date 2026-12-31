import { isDeepEqual } from "remeda";

import type { Column } from "../../../../data/adapter";
import type { TableUiState } from "../../context";

// Parses decimal text into a canonical "±significant digits × 10^exponent"
// key at the string level. Leading and trailing zeros are stripped and the
// decimal point's position becomes the exponent, so alternate spellings of
// one value share a key ("1", "1.0", "1e0", "0.5", ".5" all differ only in
// representation). Digits never convert through Number, so values beyond
// the 64-bit float's precision keep their exact value, and the exponent is
// only ever compared, never expanded into a string. Every zero spelling
// ("-0", "0.000", "0e999…9") is "0". Returns null for non-decimal text.
function canonicalDecimalKey(text: string): string | null {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);

  if (match === null) {
    return null;
  }

  const [, sign, intPart = "", fracPart = "", exponentPart] = match;

  if (intPart === "" && fracPart === "") {
    return null;
  }

  const digits = intPart + fracPart;
  const point =
    intPart.length + (exponentPart === undefined ? 0 : Number(exponentPart));
  const withoutLeadingZeros = digits.replace(/^0+/, "");

  if (withoutLeadingZeros === "") {
    return "0";
  }

  const significant = withoutLeadingZeros.replace(/0+$/, "");
  const leadingDropped = digits.length - withoutLeadingZeros.length;

  return `${sign === "-" ? "-" : ""}${significant}e${point - leadingDropped - significant.length}`;
}

// The numeric editor stages text, but integer and float cells hold numbers:
// retyping the displayed value must clear the staged change instead of
// staging a no-op rewrite of the same value in another representation. A
// typed string therefore also compares equal to a persisted number with the
// same value — but only in numeric columns: JSON cells can legitimately
// change their type (editing the number 1 to the JSON text "1" submits the
// string "1" through JSON.parse), and that edit must stay staged. The texts
// are compared as exact decimal values, never through Number: rounding the
// draft first would clear real edits such as "1.0000000000000001" staged
// over a persisted 1.
export function isSameCellValue(
  persisted: unknown,
  value: unknown,
  column: Column | undefined,
) {
  if (isDeepEqual(persisted, value)) {
    return true;
  }

  if (
    column?.datatype.group === "numeric" &&
    typeof persisted === "number" &&
    typeof value === "string"
  ) {
    const persistedKey = canonicalDecimalKey(String(persisted));

    return persistedKey !== null && persistedKey === canonicalDecimalKey(value);
  }

  return false;
}

export function upsertStagedCellUpdate(
  stagedUpdates: NonNullable<TableUiState["stagedUpdates"]>,
  args: {
    column: Column | undefined;
    columnName: string;
    row: Record<string, unknown>;
    rowId: string;
    value: unknown;
  },
) {
  const { column, columnName, row, rowId, value } = args;
  const nextStagedUpdates = [...stagedUpdates];
  const existingIndex = nextStagedUpdates.findIndex(
    (stagedUpdate) => stagedUpdate.rowId === rowId,
  );
  const existing = nextStagedUpdates[existingIndex];
  const baseRow = existing?.row ?? row;
  const nextChanges = { ...(existing?.changes ?? {}) };

  if (isSameCellValue(baseRow[columnName], value, column)) {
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
  columns: Record<string, Column>,
) {
  let nextStagedUpdates = stagedUpdates;

  for (const update of updates) {
    const rowId = String(update.row.__ps_rowid ?? "");

    if (!rowId) {
      continue;
    }

    for (const [columnName, value] of Object.entries(update.changes)) {
      nextStagedUpdates = upsertStagedCellUpdate(nextStagedUpdates, {
        column: columns[columnName],
        columnName,
        row: update.row,
        rowId,
        value,
      });
    }
  }

  return nextStagedUpdates;
}
