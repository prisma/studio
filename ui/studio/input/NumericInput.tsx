import { type FocusEvent, useRef, useState } from "react";

import type { Column } from "../../../data/adapter";
import { Label } from "../../components/ui/label";
import { usePopoverActions } from "../../components/ui/popover-cell";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
import { useInput } from "./use-input";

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

  // The editor starts empty: an untouched cell is omitted from the INSERT so
  // the database applies its own default (or rejects the insert), so there is
  // no pre-filled value that could silently be saved.
  const valueAsString = value == null ? "" : String(value);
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
  // Distinguishes an edited cell from an untouched one, so an explicit 0 is
  // staged while an untouched cell stays out of the INSERT.
  const [isTouched, setIsTouched] = useState(false);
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
      if (currentValue === "") {
        // An untouched cell stages nothing; an edited cell stages the empty
        // value: 0 for required columns, NULL for nullable ones, and the
        // database default for defaulted columns.
        if (!isTouched && valueAsString === "") {
          return false;
        }

        onSubmit(emptyValue);

        return true;
      }

      if (currentValue !== valueAsString) {
        const trimmedValue = currentValue.trim();
        const parsed = Number(trimmedValue);

        // Only a finite number is staged: staging NaN once reached the
        // database as NULL (PRS-1221), and passing raw text through either
        // made the database reject it with a cryptic error or had SQLite
        // affinity rules silently store it as TEXT. The editor stays open
        // with a validation message until the value is a valid number.
        if (trimmedValue === "" || !Number.isFinite(parsed)) {
          setValidationError("Enter a valid number");

          return "block";
        }

        onSubmit(parsed);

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
            setIsTouched(true);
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
          currentValue === "" && (isTouched || valueAsString !== "")
            ? `Set to ${emptyValue === null ? "NULL" : emptyValue === undefined ? "default value" : emptyValue}`
            : undefined
        }
        showSave={showSaveAction}
      />
    </div>
  );
}
