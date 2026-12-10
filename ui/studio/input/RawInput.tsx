import { type FocusEvent, useLayoutEffect, useRef } from "react";

import type { Column } from "../../../data/adapter";
import { Input } from "../../components/ui/input";
import { usePopoverActions } from "../../components/ui/popover-cell";
import { Textarea } from "../../components/ui/textarea";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
import {
  hasLineBreak,
  normalizeLineBreaks,
  restoreLineBreaks,
} from "./line-breaks";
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

const FIELD_CLASS_NAME =
  "border-none shadow-none focus-visible:ring-0 px-(--studio-cell-spacing)";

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
  const { datatype, defaultValue, isRequired, nullable } = column;

  const valueAsString = value == null ? "" : String(value);
  // A browser reports a textarea's line breaks as `\n`, so the draft is kept
  // that way and compared against the value written the same way.
  const normalizedValue = normalizeLineBreaks(valueAsString);
  const emptyValue =
    context === "insert" && defaultValue != null
      ? undefined
      : nullable
        ? null
        : "";

  // Text edits in a multi-line box. Other types (uuid, inet, ...) keep a
  // single-line input unless their value already has a line break, which a
  // single-line input would silently drop. Decided once, when the editor
  // opens, so the field never swaps (and loses focus) mid-edit.
  const isMultilineRef = useRef(
    datatype.group === "string" || hasLineBreak(valueAsString),
  );
  const isMultiline = isMultilineRef.current;

  const { handleOnChange, value: inputValue } = useInput({
    initialValue: initialDraft ?? normalizedValue,
  });
  // A typed first character opens the editor; keep the caret after it so
  // the next keystrokes add to it instead of replacing the selected text.
  // The multi-line box always opens with the caret at the end, so a stray
  // keystroke can't replace a whole note.
  const moveCaretToEndRef = useRef(initialDraft !== undefined || isMultiline);
  const handleFocus = (
    event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (!moveCaretToEndRef.current) {
      return;
    }

    moveCaretToEndRef.current = false;
    const field = event.currentTarget;
    requestAnimationFrame(() => {
      const end = field.value.length;
      field.setSelectionRange(end, end);
    });
  };

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const textarea = textareaRef.current;

    if (!textarea) {
      return;
    }

    // Grow with the content; the max height in the class name caps it, and
    // the rest scrolls.
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [inputValue]);

  const { handleSave, handleCancel, handleKeyDown } = usePopoverActions({
    onNavigate,
    onSave: () => {
      if (inputValue !== normalizedValue) {
        onSubmit(
          !inputValue
            ? emptyValue
            : restoreLineBreaks(valueAsString, inputValue),
        );

        return true;
      }

      return false;
    },
  });

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div onKeyDown={handleKeyDown}>
      {isMultiline ? (
        <Textarea
          aria-required={isRequired}
          className={`${FIELD_CLASS_NAME} cell-input-base block min-h-(--studio-cell-height) max-h-64 min-w-72 resize-none overflow-y-auto rounded-none`}
          disabled={readonly}
          onChange={handleOnChange}
          onFocus={handleFocus}
          ref={textareaRef}
          required={isRequired}
          rows={1}
          value={inputValue}
        />
      ) : (
        <Input
          aria-required={isRequired}
          className={`${FIELD_CLASS_NAME} cell-input-leading`}
          disabled={readonly}
          onChange={handleOnChange}
          onFocus={handleFocus}
          required={isRequired}
          type="text"
          value={inputValue}
        />
      )}
      <InputActions
        disabled={readonly}
        onCancel={handleCancel}
        onSave={handleSave}
        saveText={
          !inputValue
            ? `Set to ${emptyValue === null ? "NULL" : emptyValue === undefined ? "default value" : emptyValue === "" ? "empty string" : emptyValue}`
            : undefined
        }
        showSave={showSaveAction}
      />
    </div>
  );
}
