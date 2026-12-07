import { type FocusEvent, useRef, useState } from "react";

import type { Column } from "../../../data/adapter";
import { DEFAULT_NUMERIC } from "../../../data/defaults";
import { Label } from "../../components/ui/label";
import { usePopoverActions } from "../../components/ui/popover-cell";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
import { useInput } from "./use-input";

// A draft must be decimal text to stage: `Number()` also accepts forms
// like "0x1F" that SQLite affinity rules silently store as TEXT in a
// numeric column.
const DECIMAL_TEXT_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export interface NumericInputProps {
  column: Column;
  context: "edit" | "insert";
  initialDraft?: string;
  onNavigate?: (direction: CellEditNavigationDirection) => void;
  onSubmit: (value: number | string | null | undefined) => void;
  readonly: boolean;
  showSaveAction?: boolean;
  value: unknown;
}

export function NumericInput(props: NumericInputProps) {
  const {
    column,
    context,
    initialDraft,
    onNavigate,
    onSubmit,
    readonly,
    showSaveAction,
    value,
  } = props;
  const { defaultValue, fkColumn, isRequired } = column;

  const valueAsString =
    value == null
      ? isRequired && !fkColumn
        ? String(DEFAULT_NUMERIC)
        : ""
      : String(value);
  const emptyValue =
    context === "insert" && defaultValue != null
      ? undefined
      : isRequired && !fkColumn
        ? 0
        : null;

  const { setValue: setCurrentValue, value: currentValue } = useInput({
    initialValue: initialDraft ?? valueAsString,
  });
  const [validationError, setValidationError] = useState<string | null>(null);
  // A typed first character opens the editor; keep the caret after it so
  // the next keystrokes add to it instead of replacing the selected text.
  const keepCaretAfterDraftRef = useRef(initialDraft !== undefined);
  const handleFocus = (event: FocusEvent<HTMLInputElement>) => {
    if (!keepCaretAfterDraftRef.current) {
      return;
    }

    keepCaretAfterDraftRef.current = false;
    const input = event.currentTarget;
    requestAnimationFrame(() => {
      const end = input.value.length;
      input.setSelectionRange(end, end);
    });
  };

  const { handleSave, handleCancel, handleKeyDown } = usePopoverActions({
    onNavigate,
    onSave: () => {
      const currentValueForComparison =
        !currentValue && isRequired && !fkColumn
          ? String(DEFAULT_NUMERIC)
          : currentValue;

      if (currentValueForComparison !== valueAsString) {
        if (currentValue === "") {
          onSubmit(emptyValue);

          return true;
        }

        const trimmedValue = currentValue.trim();
        const parsed = Number(trimmedValue);

        // A changed draft is staged only when it is finite decimal
        // text: staging NaN once reached the database as NULL
        // (PRS-1221), and `Number()` also accepts drafts like "0x1F"
        // that SQLite affinity rules silently store as TEXT. The
        // editor stays open with a validation message until the value
        // is a valid number.
        //
        // The validated text itself is staged, not `parsed`: `Number()`
        // is a 64-bit float and rounds digits away beyond ~15 significant
        // digits (PRS-1211). The database applies the column's own scale.
        if (
          trimmedValue === "" ||
          !Number.isFinite(parsed) ||
          !DECIMAL_TEXT_PATTERN.test(trimmedValue)
        ) {
          setValidationError("Enter a valid number");

          return "block";
        }

        onSubmit(trimmedValue);

        return true;
      }

      return false;
    },
  });

  return (
    <div onKeyDown={handleKeyDown}>
      <div className="flex flex-row items-center h-(--studio-cell-height) gap-4 py-0">
        <Label htmlFor="numeric-input" className="sr-only">
          Numeric
        </Label>
        {/* TODO: limit to ints when int */}
        {/* TODO: limit to datatype min/max and precision dynamically */}
        <input
          aria-describedby={
            validationError ? "numeric-input-validation-error" : undefined
          }
          aria-invalid={validationError ? true : undefined}
          aria-required={isRequired}
          className="cell-input-leading appearance-none w-full border-none outline-none shadow-none bg-transparent focus-visible:ring-0 resize-none px-(--studio-cell-spacing)"
          disabled={readonly}
          inputMode="numeric"
          lang="en_EN"
          onChange={(event) => {
            setCurrentValue(event.target.value);
            setValidationError(null);
          }}
          pattern="\d*"
          required={isRequired}
          step="any"
          onFocus={handleFocus}
          type="text"
          value={currentValue}
        />
      </div>
      {validationError && (
        <p
          className="px-(--studio-cell-spacing) text-xs text-destructive"
          id="numeric-input-validation-error"
          role="alert"
        >
          {validationError}
        </p>
      )}
      <InputActions
        disabled={readonly}
        onCancel={handleCancel}
        onSave={handleSave}
        saveText={
          currentValue === ""
            ? `Set to ${emptyValue === null ? "NULL" : emptyValue === undefined ? "default value" : emptyValue}`
            : undefined
        }
        showSave={showSaveAction}
      />
    </div>
  );
}
