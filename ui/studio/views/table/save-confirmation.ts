/** What a save will write: new draft rows and edits to existing rows. */
export interface StagedSave {
  /** Draft rows from "Insert row"; each one becomes an insert. */
  stagedRows: readonly unknown[];
  /** One entry per edited existing row, however many of its cells changed. */
  stagedUpdates: readonly unknown[];
}

function countRows(count: number): string {
  return `${count} ${count === 1 ? "row" : "rows"}`;
}

/**
 * The question the save confirmation dialog asks before writing staged rows.
 * It names inserts and updates separately so a new row is never described as
 * an update.
 */
export function getSaveConfirmationPrompt(staged: StagedSave): string {
  const insertCount = staged.stagedRows.length;
  const updateCount = staged.stagedUpdates.length;

  if (insertCount > 0 && updateCount > 0) {
    return `Insert ${countRows(insertCount)} and update ${countRows(updateCount)} in the database?`;
  }

  if (insertCount > 0) {
    return `Insert ${insertCount} new ${insertCount === 1 ? "row" : "rows"} into the database?`;
  }

  return `Update ${countRows(updateCount)} in the database?`;
}
