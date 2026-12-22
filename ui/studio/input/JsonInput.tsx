import { useId, useMemo, useRef, useState } from "react";

import type { Column } from "../../../data/adapter";
import { DEFAULT_ARRAY_DISPLAY, DEFAULT_JSON } from "../../../data/defaults";
import { usePopoverActions } from "../../components/ui/popover-cell";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
import {
  InsertExplicitValueActions,
  prefillsRequiredPlaceholder,
} from "./insert-empty-value";
import { useInput } from "./use-input";

export interface JsonInputProps {
  column: Column;
  context: "edit" | "insert";
  onNavigate?: (direction: CellEditNavigationDirection) => void;
  onSubmit: (value: unknown) => void;
  value: unknown;
  readonly: boolean;
  showSaveAction?: boolean;
  /**
   * Open with an empty draft instead of the stored value. Set when the user
   * pressed Backspace or Delete on the cell, so confirming clears it.
   */
  startEmpty?: boolean;
}

export function JsonInput(props: JsonInputProps) {
  const {
    column,
    context,
    onNavigate,
    onSubmit,
    readonly,
    showSaveAction,
    startEmpty,
    value,
  } = props;
  const { datatype, isRequired, nullable } = column;
  const prefill = prefillsRequiredPlaceholder(column, context);
  const { isArray } = datatype;

  const valueAsString = useMemo(
    () => (value == null ? "" : JSON.stringify(value, null, 2)),
    [value],
  );
  const emptyValue =
    context === "insert"
      ? undefined
      : nullable
        ? null
        : isArray
          ? DEFAULT_ARRAY_DISPLAY
          : DEFAULT_JSON;

  const { handleOnChange, value: currentValue } = useInput({
    initialValue: startEmpty ? "" : valueAsString,
  });
  // An explicit NULL shows as an empty input. Emptying it after an edit
  // returns the insert cell to untouched; confirming it without an edit
  // keeps the NULL. Backspace and Delete open the editor already edited.
  const editedRef = useRef(startEmpty === true);
  const [validationError, setValidationError] = useState<string | null>(null);
  const validationErrorId = useId();
  const handleChange: typeof handleOnChange = (event) => {
    editedRef.current = true;
    setValidationError(null);
    handleOnChange(event);
  };

  const { handleSave, handleCancel, handleKeyDown } = usePopoverActions({
    keepOpenOnBlockedOutsideInteraction: true,
    onNavigate,
    onSave: () => {
      const currentValueForComparison =
        !currentValue && prefill
          ? isArray
            ? DEFAULT_ARRAY_DISPLAY
            : DEFAULT_JSON
          : currentValue;

      const clearsExplicitValue =
        context === "insert" &&
        value !== undefined &&
        !currentValue &&
        editedRef.current;

      if (currentValueForComparison !== valueAsString || clearsExplicitValue) {
        if (!currentValue) {
          onSubmit(emptyValue ? (isArray ? [] : {}) : emptyValue);

          return true;
        }

        let parsedValue: unknown;

        try {
          parsedValue = JSON.parse(currentValue);
        } catch (error) {
          setValidationError(
            error instanceof Error
              ? `Not valid JSON: ${error.message}`
              : "Not valid JSON",
          );

          return "block";
        }

        onSubmit(parsedValue);

        return true;
      }

      return false;
    },
  });

  return (
    <div onKeyDown={handleKeyDown}>
      <div className="flex flex-row items-center gap-4 py-0">
        <textarea
          aria-describedby={validationError ? validationErrorId : undefined}
          aria-disabled={readonly}
          aria-invalid={validationError ? true : undefined}
          aria-required={isRequired}
          className="cell-input-base appearance-none w-full border-none outline-none shadow-none bg-transparent focus-visible:ring-0 resize px-(--studio-cell-spacing)"
          disabled={readonly}
          lang="en_EN"
          onChange={handleChange}
          required={isRequired}
          rows={5}
          value={currentValue}
        />
      </div>
      {validationError && (
        <p
          className="w-0 min-w-full px-(--studio-cell-spacing) pb-2 text-xs break-words text-destructive"
          id={validationErrorId}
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
          !currentValue
            ? emptyValue === null
              ? "Set null"
              : emptyValue === undefined
                ? "Set default"
                : `Set '${emptyValue}'`
            : undefined
        }
        showSave={showSaveAction}
      >
        {!currentValue ? (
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
