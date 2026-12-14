import { type FocusEvent, useRef, useState } from "react";

import type { Column } from "../../../data/adapter";
import { DEFAULT_NUMERIC } from "../../../data/defaults";
import { Label } from "../../components/ui/label";
import { usePopoverActions } from "../../components/ui/popover-cell";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
import {
  InsertExplicitValueActions,
  prefillsRequiredPlaceholder,
} from "./insert-empty-value";
import { useInput } from "./use-input";

// `\d+\.?\d*` would let `\d+` and `\d*` divide the same digits between
// them, so rejecting a long invalid draft (thousands of digits followed by
// a stray character) backtracked quadratically and blocked the editor for
// seconds. Making the dot group own the dot accepts the same literals but
// backtracks linearly.
const DECIMAL_LITERAL_PATTERN = /^[+-]?(\d+(?:\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

// Rewrites a validated draft that denotes an integer into plain digits by
// moving the decimal point exactly ("1e3" → "1000", "1000.0" → "1000").
// PostgreSQL's integer input rejects exponent and decimal-point forms, and
// the rewrite never converts through Number, so digits beyond the 64-bit
// float's precision keep their value. Returns null for drafts that denote
// a fraction.
function getPlainIntegerText(draft: string): string | null {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(draft);

  if (match === null) {
    return null;
  }

  const [, sign, intPart = "", fracPart = "", exponentPart] = match;

  if (intPart === "" && fracPart === "") {
    return null;
  }

  const digits = intPart + fracPart;

  // Zero with any exponent is zero. Checking before expanding the exponent
  // keeps a draft like "0e999…9" from building an enormous string, where
  // Number(exponent) overflows to Infinity and "0".repeat throws.
  if (/^0*$/.test(digits)) {
    return `${sign}0`;
  }

  const point =
    intPart.length + (exponentPart === undefined ? 0 : Number(exponentPart));

  if (point < 0) {
    return null;
  }

  const whole =
    point >= digits.length
      ? digits + "0".repeat(point - digits.length)
      : digits.slice(0, point);
  const fraction = point >= digits.length ? "" : digits.slice(point);

  if (/[^0]/.test(fraction)) {
    return null;
  }

  return `${sign}${whole === "" ? "0" : whole}`;
}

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
  const { isRequired } = column;
  const prefill = prefillsRequiredPlaceholder(column, context);

  const valueAsString =
    value == null ? (prefill ? String(DEFAULT_NUMERIC) : "") : String(value);
  const emptyValue = context === "insert" ? undefined : prefill ? 0 : null;

  const { setValue: setCurrentValue, value: currentValue } = useInput({
    initialValue: initialDraft ?? valueAsString,
  });
  const [validationError, setValidationError] = useState<string | null>(null);
  // An explicit NULL shows as an empty input. Emptying it after an edit
  // returns the insert cell to untouched; confirming it without an edit
  // keeps the NULL.
  const editedRef = useRef(initialDraft !== undefined);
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
        !currentValue && prefill ? String(DEFAULT_NUMERIC) : currentValue;

      const clearsExplicitValue =
        context === "insert" &&
        value !== undefined &&
        currentValue === "" &&
        editedRef.current;

      if (currentValueForComparison !== valueAsString || clearsExplicitValue) {
        if (currentValue === "") {
          onSubmit(emptyValue);

          return true;
        }

        const trimmedValue = currentValue.trim();

        // Only a finite decimal literal is staged: staging NaN once reached
        // the database as NULL (PRS-1221), and passing raw text through
        // either made the database reject it with a cryptic error or had
        // SQLite affinity rules silently store it as TEXT. `Number` also
        // accepts hex, octal and binary forms like "0x1F", which a numeric
        // column must not receive as text. The editor stays open with a
        // validation message until the value is a valid number.
        if (
          trimmedValue === "" ||
          !DECIMAL_LITERAL_PATTERN.test(trimmedValue) ||
          !Number.isFinite(Number(trimmedValue))
        ) {
          setValidationError("Enter a valid number");

          return "block";
        }

        // The validated text is staged as-is: converting it through Number
        // would round decimals beyond the 64-bit float's ~15-17 significant
        // digits (PRS-1211) and BigInts above 2^53 (PRS-1210). The database
        // applies the column's own scale. Drafts that denote an integer are
        // rewritten to plain digits because PostgreSQL's integer columns
        // reject exponent and decimal-point forms ("1e3", "1000.0").
        const submitted = getPlainIntegerText(trimmedValue) ?? trimmedValue;

        // MySQL reads the string '0' in a YEAR column as the two-digit year
        // 2000, while numeric 0 stores 0000. A YEAR zero draft is therefore
        // submitted as the number 0; the YEAR range (0-2155) fits a 64-bit
        // float exactly, so the submission loses nothing.
        if (
          column.datatype.group === "numeric" &&
          column.datatype.format === "YYYY" &&
          /^-?0$/.test(submitted)
        ) {
          onSubmit(0);

          return true;
        }

        onSubmit(submitted);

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
            editedRef.current = true;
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
      >
        {currentValue === "" ? (
          <InsertExplicitValueActions
            column={column}
            context={context}
            disabled={readonly}
            value={value}
            onSubmit={onSubmit}
          />
        ) : null}
      </InputActions>
    </div>
  );
}
