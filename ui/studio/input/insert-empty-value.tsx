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

  const actionClassName =
    "cursor-pointer text-foreground underline-offset-2 outline-none transition-colors hover:underline focus-visible:underline disabled:cursor-default disabled:text-muted-foreground";
  const actionProps = { [EDITOR_ACTION_ATTRIBUTE]: "" };

  // One line: "↓ Set to NULL or empty string". The value words are the
  // buttons; each is named in full for assistive technology.
  return (
    <div className="flex flex-row items-center gap-1.5 whitespace-nowrap">
      {/* The down arrow moves from the empty input to these actions
          (`usePopoverActions`); Tab keeps moving between cells. */}
      <kbd
        aria-hidden
        className="inline-flex justify-center items-center h-5 min-w-5 rounded-sm border border-border-weak bg-secondary px-1 font-sans text-[10px] leading-none font-medium text-muted-foreground"
        title="Press the down arrow to reach these actions"
      >
        ↓
      </kbd>
      <span aria-hidden>Set to</span>
      {offersNull ? (
        <button
          {...actionProps}
          aria-label="Set to NULL"
          className={actionClassName}
          disabled={disabled}
          onClick={() => onSubmit(null)}
          type="button"
        >
          NULL
        </button>
      ) : null}
      {offersNull && allowEmptyString ? <span aria-hidden>or</span> : null}
      {allowEmptyString ? (
        <button
          {...actionProps}
          aria-label="Set to empty string"
          className={actionClassName}
          disabled={disabled}
          onClick={() => onSubmit("")}
          type="button"
        >
          empty string
        </button>
      ) : null}
    </div>
  );
}
