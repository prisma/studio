/** How many staged rows a save will insert and how many it will update. */
export interface StagedSaveCounts {
  insertCount: number;
  updateCount: number;
}

function countRows(count: number): string {
  return `${count} ${count === 1 ? "row" : "rows"}`;
}

/**
 * The question the save confirmation dialog asks before writing staged rows.
 * It names inserts and updates separately so a new row is never described as
 * an update.
 */
export function getSaveConfirmationPrompt(counts: StagedSaveCounts): string {
  const { insertCount, updateCount } = counts;

  if (insertCount > 0 && updateCount > 0) {
    return `Insert ${countRows(insertCount)} and update ${countRows(updateCount)} in the database?`;
  }

  if (insertCount > 0) {
    return `Insert ${insertCount} new ${insertCount === 1 ? "row" : "rows"} into the database?`;
  }

  return `Update ${countRows(updateCount)} in the database?`;
}
