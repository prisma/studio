import { type FocusEvent, useRef } from "react";

import type { Column } from "../../../data/adapter";
import { Input } from "../../components/ui/input";
import { usePopoverActions } from "../../components/ui/popover-cell";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
import { InsertExplicitValueActions } from "./insert-empty-value";
import { useInput } from "./use-input";

export interface RawInputProps {
  column: Column;
  context: "edit" | "insert";
  initialDraft?: string;
  onNavigate?: (direction: CellEditNavigationDirection) => void;
  onSubmit: (value: string | null | undefined) => void;
  readonly: boolean;
  showSaveAction?: boolean;
  value: unknown;
}

export function RawInput(props: RawInputProps) {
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
  const { defaultValue, isRequired, nullable } = column;

  const valueAsString = value == null ? "" : String(value);
  // In the insert row an emptied cell goes back to untouched: the database
  // decides (default, NULL or an error). An empty string is an explicit
  // action there (see `InsertExplicitValueActions`).
  const emptyValue = context === "insert" ? undefined : nullable ? null : "";

  const { handleOnChange, value: inputValue } = useInput({
    initialValue: initialDraft ?? valueAsString,
  });
  // An explicit empty string or NULL shows as an empty input. Emptying it
  // after an edit returns the insert cell to untouched; confirming it
  // without an edit keeps the explicit value.
  const editedRef = useRef(initialDraft !== undefined);
  const handleChange: typeof handleOnChange = (event) => {
    editedRef.current = true;
    handleOnChange(event);
  };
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
      const clearsExplicitValue =
        context === "insert" &&
        value !== undefined &&
        !inputValue &&
        editedRef.current;

      if (inputValue !== valueAsString || clearsExplicitValue) {
        onSubmit(!inputValue ? emptyValue : inputValue);

        return true;
      }

      return false;
    },
  });

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div onKeyDown={handleKeyDown}>
      <Input
        aria-required={isRequired}
        className="cell-input-leading border-none shadow-none focus-visible:ring-0 resize-none px-(--studio-cell-spacing)"
        disabled={readonly}
        onChange={handleChange}
        required={isRequired}
        onFocus={handleFocus}
        type="text"
        value={inputValue}
      />
      <InputActions
        disabled={readonly}
        onCancel={handleCancel}
        onSave={handleSave}
        saveText={
          !inputValue
            ? `Set to ${emptyValue === null ? "NULL" : emptyValue === undefined ? (defaultValue != null ? "default value" : "untouched") : emptyValue === "" ? "empty string" : emptyValue}`
            : undefined
        }
        showSave={showSaveAction}
      >
        {!inputValue ? (
          <InsertExplicitValueActions
            allowEmptyString={column.datatype.group === "string"}
            column={column}
            context={context}
            disabled={readonly}
            onSubmit={onSubmit}
            value={value}
          />
        ) : null}
      </InputActions>
    </div>
  );
}
