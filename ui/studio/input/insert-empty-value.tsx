import type { Column } from "../../../data/adapter";
import { EDITOR_ACTION_ATTRIBUTE } from "../../components/ui/popover-cell";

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

  const actionProps = { [EDITOR_ACTION_ATTRIBUTE]: "" };

  return (
    <div className="flex flex-row gap-1.5 items-start">
      {/* The down arrow moves from the empty input to these actions
          (`usePopoverActions`); Tab keeps moving between cells. */}
      <kbd
        aria-hidden
        className="inline-flex justify-center items-center h-5 min-w-5 rounded-sm border border-border-weak bg-secondary px-1 font-sans text-[10px] leading-none font-medium text-muted-foreground"
        title="Press the down arrow to reach these actions"
      >
        ↓
      </kbd>
      <div className="flex flex-col gap-1 items-end">
        {offersNull ? (
          <button
            {...actionProps}
            className="cursor-pointer transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:underline outline-none"
            disabled={disabled}
            onClick={() => onSubmit(null)}
            type="button"
          >
            Set to NULL
          </button>
        ) : null}
        {allowEmptyString ? (
          <button
            {...actionProps}
            className="cursor-pointer transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:underline outline-none"
            disabled={disabled}
            onClick={() => onSubmit("")}
            type="button"
          >
            Set to empty string
          </button>
        ) : null}
      </div>
    </div>
  );
}
