import type { Column } from "../../../data/adapter";

/**
 * Whether an editor starts an empty NOT NULL column from a neutral placeholder
 * (`0`, `false`, `Date(0)`, `{}`).
 *
 * Never in the insert row: there an empty cell means "leave it to the
 * database", which applies its default, stores NULL, or rejects the row.
 * Showing a placeholder there would suggest Studio fills the column in, and
 * Studio never invents a value for a column the user did not touch
 * (PRS-1370).
 */
export function prefillsRequiredPlaceholder(
  column: Column,
  context: "edit" | "insert",
): boolean {
  return context !== "insert" && column.isRequired && !column.fkColumn;
}

/**
 * What an emptied insert-row cell will do once the row is saved.
 */
export function describeUntouchedInsertValue(column: Column): string {
  if (column.defaultValue != null) {
    return "(default value)";
  }

  return column.nullable ? "NULL" : "(required)";
}

export interface InsertExplicitValueActionsProps {
  /** Offer an explicit empty string. Only for text editors. */
  allowEmptyString?: boolean;
  column: Column;
  context: "edit" | "insert";
  disabled?: boolean;
  onSubmit: (value: "" | null) => void;
  /** The cell's current draft value; an action that would not change it is hidden. */
  value?: unknown;
}

/**
 * Insert-row actions that store an explicit value where an empty cell would
 * otherwise be left to the database: NULL for a nullable column that has a
 * default, and an empty string for text columns.
 */
export function InsertExplicitValueActions(
  props: InsertExplicitValueActionsProps,
) {
  const { column, context, disabled, onSubmit, value } = props;

  if (context !== "insert") {
    return null;
  }

  const offersNull =
    column.nullable && column.defaultValue != null && value !== null;
  const allowEmptyString = props.allowEmptyString && value !== "";

  if (!offersNull && !allowEmptyString) {
    return null;
  }

  return (
    <>
      {offersNull ? (
        <button
          className="cursor-pointer transition-colors hover:text-foreground"
          disabled={disabled}
          onClick={() => onSubmit(null)}
          type="button"
        >
          Set to NULL
        </button>
      ) : null}
      {allowEmptyString ? (
        <button
          className="cursor-pointer transition-colors hover:text-foreground"
          disabled={disabled}
          onClick={() => onSubmit("")}
          type="button"
        >
          Set to empty string
        </button>
      ) : null}
    </>
  );
}
