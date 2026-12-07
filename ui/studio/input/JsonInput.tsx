import { useEffect, useMemo, useRef } from "react";

import type { Column } from "../../../data/adapter";
import { DEFAULT_ARRAY_DISPLAY, DEFAULT_JSON } from "../../../data/defaults";
import { usePopoverActions } from "../../components/ui/popover-cell";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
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
  const { datatype, defaultValue, fkColumn, isRequired, nullable } = column;
  const { isArray } = datatype;

  const valueAsString = useMemo(
    () =>
      value == null
        ? context === "insert" && isRequired && !fkColumn
          ? isArray
            ? DEFAULT_ARRAY_DISPLAY
            : DEFAULT_JSON
          : ""
        : JSON.stringify(value, null, 2),
    [context, fkColumn, isArray, isRequired, value],
  );
  const emptyValue =
    context === "insert" && defaultValue != null
      ? undefined
      : nullable
        ? null
        : isArray
          ? DEFAULT_ARRAY_DISPLAY
          : DEFAULT_JSON;

  const { handleOnChange, value: currentValue } = useInput({
    initialValue: startEmpty ? "" : valueAsString,
  });

  // The required placeholder ("{}"/"[]") cannot distinguish an untouched
  // editor from one where the user typed the placeholder back, so a touched
  // flag decides whether confirming stages a value at all. Backspace-open
  // (startEmpty) counts as touched: confirming is meant to clear the cell.
  const isPlaceholderRequired =
    context === "insert" &&
    value == null &&
    isRequired &&
    !fkColumn &&
    defaultValue == null;
  const touchedRef = useRef(Boolean(startEmpty));
  // React suppresses synthetic change events whose target value did not
  // change, but pasting the placeholder back is still an explicit entry,
  // so touched is tracked by the native input event the browser fires
  // for every edit operation, value unchanged or not.
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const textarea = textareaRef.current;

    if (!textarea) {
      return;
    }

    const markTouched = () => {
      touchedRef.current = true;
    };

    textarea.addEventListener("input", markTouched);

    return () => {
      textarea.removeEventListener("input", markTouched);
    };
  }, []);

  const { handleSave, handleCancel, handleKeyDown } = usePopoverActions({
    onNavigate,
    onSave: () => {
      if (
        isPlaceholderRequired
          ? touchedRef.current
          : currentValue !== valueAsString
      ) {
        onSubmit(
          !currentValue
            ? emptyValue
              ? isArray
                ? []
                : {}
              : emptyValue
            : (JSON.parse(currentValue) as object),
        );

        return true;
      }

      return false;
    },
  });

  return (
    <div onKeyDown={handleKeyDown}>
      <div className="flex flex-row items-center gap-4 py-0">
        <textarea
          aria-disabled={readonly}
          aria-required={isRequired}
          className="cell-input-base appearance-none w-full border-none outline-none shadow-none bg-transparent focus-visible:ring-0 resize px-(--studio-cell-spacing)"
          disabled={readonly}
          lang="en_EN"
          onChange={handleOnChange}
          ref={textareaRef}
          required={isRequired}
          rows={5}
          value={currentValue}
        />
      </div>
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
      />
    </div>
  );
}
