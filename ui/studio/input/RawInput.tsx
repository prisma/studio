import { type FocusEvent, useRef, useState } from "react";

import type { Column } from "../../../data/adapter";
import { Input } from "../../components/ui/input";
import { usePopoverActions } from "../../components/ui/popover-cell";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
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
  const emptyValue =
    context === "insert" && defaultValue != null
      ? undefined
      : nullable
        ? null
        : "";

  const { handleOnChange, value: inputValue } = useInput({
    initialValue: initialDraft ?? valueAsString,
  });
  // Distinguishes an edited cell from an untouched one, so an explicit empty
  // string is staged while an untouched cell stays out of the INSERT.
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
      if (isTouched || inputValue !== valueAsString) {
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
        onChange={(event) => {
          setIsTouched(true);
          handleOnChange(event);
        }}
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
          !inputValue && (isTouched || valueAsString !== "")
            ? `Set to ${emptyValue === null ? "NULL" : emptyValue === undefined ? "default value" : emptyValue === "" ? "empty string" : emptyValue}`
            : undefined
        }
        showSave={showSaveAction}
      />
    </div>
  );
}
