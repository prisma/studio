import {
  type FocusEvent,
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { Column } from "../../../data/adapter";
import { Input } from "../../components/ui/input";
import { usePopoverActions } from "../../components/ui/popover-cell";
import { Textarea } from "../../components/ui/textarea";
import { formatBytesAsHex } from "../../lib/format-bytes";
import {
  type BufferJson,
  INVALID_BYTES_DRAFT_MESSAGE,
  NOT_NULL_BYTES_MESSAGE,
  parseBytesDraft,
} from "./bytes-draft";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
import { InsertExplicitValueActions } from "./insert-empty-value";
import {
  hasLineBreak,
  normalizeLineBreaks,
  restoreLineBreaks,
} from "./line-breaks";
import { useInput } from "./use-input";

export interface RawInputProps {
  /**
   * Edit the value as bytes: shown as `\x…` hex like the grid shows it, and
   * staged as {@link BufferJson} only when the draft is valid hex.
   */
  bytes?: boolean;
  column: Column;
  context: "edit" | "insert";
  initialDraft?: string;
  onNavigate?: (direction: CellEditNavigationDirection) => void;
  onSubmit: (value: BufferJson | string | null | undefined) => void;
  readonly: boolean;
  showSaveAction?: boolean;
  value: unknown;
}

// The multi-line box grows to 16rem, or less when the window is short: the
// popover's available height minus room for the type label and the actions
// above and below the box, but never below one cell.
const MULTILINE_MAX_HEIGHT =
  "max-h-[max(var(--studio-cell-height),min(16rem,calc(var(--radix-popover-content-available-height,100vh)-5rem)))]";

const FIELD_CLASS_NAME =
  "border-none shadow-none focus-visible:ring-0 px-(--studio-cell-spacing)";

const MULTILINE_CLASS_NAME = `${FIELD_CLASS_NAME} cell-input-base block min-h-(--studio-cell-height) ${MULTILINE_MAX_HEIGHT} min-w-72 resize-none overflow-y-auto rounded-none`;

// React writes a textarea's whole text (its `defaultValue`, the element's
// text node) when it mounts the element, whenever it updates it, and after
// every `input` event that reaches it, controlled or not. On a large value
// each write restyles the field (about 16 ms on 300 KB in Chrome). So the
// multi-line box is uncontrolled, memoized and rendered once without text.
// RawInput puts the draft in it through `value`, which creates no text node,
// and reads typing from its own `input` listener, which stops the event
// before React sees it.
const MultilineField = memo(Textarea);

export function RawInput(props: RawInputProps) {
  const {
    bytes = false,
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

  const valueAsString = useMemo(
    () =>
      value == null
        ? ""
        : bytes
          ? (formatBytesAsHex(value, datatype) ?? "")
          : String(value),
    [bytes, datatype, value],
  );
  // A browser reports a textarea's line breaks as `\n`, so the draft is kept
  // that way and compared against the value written the same way. Worked out
  // once, not on every keystroke.
  const normalizedValue = useMemo(
    () => normalizeLineBreaks(valueAsString),
    [valueAsString],
  );
  // In the insert row an emptied cell goes back to untouched: the database
  // decides (default, NULL or an error). An empty string is an explicit
  // action there (see `InsertExplicitValueActions`).
  const emptyValue = context === "insert" ? undefined : nullable ? null : "";

  // Text edits in a multi-line box. Other types (uuid, inet, ...) keep a
  // single-line input unless their value already has a line break, which a
  // single-line input would silently drop. Decided once, when the editor
  // opens, so the field never swaps (and loses focus) mid-edit.
  const [isMultiline] = useState(
    () => bytes || datatype.group === "string" || hasLineBreak(valueAsString),
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  const initialValue = initialDraft ?? normalizedValue;
  const {
    handleOnChange,
    setValue,
    value: inputValue,
  } = useInput({ initialValue });
  // An explicit empty string or NULL shows as an empty field. Emptying it
  // after an edit returns the insert cell to untouched; confirming it
  // without an edit keeps the explicit value.
  const editedRef = useRef(initialDraft !== undefined);
  const handleChange: typeof handleOnChange = (event) => {
    editedRef.current = true;
    handleOnChange(event);
  };
  // Where the caret goes when the editor opens. After a typed first
  // character, at the end, so the next keystrokes add to it. In a value that
  // has line breaks, also at the end, so a stray keystroke can't replace a
  // whole note. Otherwise the whole value is selected, so typing replaces it:
  // Radix does that itself for an input, but not for a textarea.
  const [initialSelection] = useState<"all" | "end" | null>(() =>
    initialDraft !== undefined || hasLineBreak(valueAsString)
      ? "end"
      : isMultiline
        ? "all"
        : null,
  );
  const openSelectionRef = useRef(initialSelection);
  const handleFocus = useCallback(
    (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const openSelection = openSelectionRef.current;

      if (!openSelection) {
        return;
      }

      openSelectionRef.current = null;
      const field = event.currentTarget;
      requestAnimationFrame(() => {
        if (openSelection === "all") {
          field.select();
          return;
        }

        const end = field.value.length;
        field.setSelectionRange(end, end);
      });
    },
    [],
  );

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const textarea = textareaRef.current;

    if (!textarea) {
      return;
    }

    const handleInput = (event: Event) => {
      // See MultilineField: React must not see this event.
      event.stopPropagation();
      editedRef.current = true;
      setValue(textarea.value);
      setValidationError(null);
    };

    textarea.addEventListener("input", handleInput);

    return () => textarea.removeEventListener("input", handleInput);
  }, [setValue]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;

    if (!textarea) {
      return;
    }

    // Puts the draft in the field when it opens. Typing already puts it
    // there, so after that this only copies a draft that changed another way
    // (it resets when the stored value changes).
    if (textarea.value !== inputValue) {
      textarea.value = inputValue;
    }

    // Grow with the content; the max height in the class name caps it (see
    // MULTILINE_MAX_HEIGHT), and the rest scrolls. While the text is taller
    // than the box, `scrollHeight` already is its height. Only when it may
    // have got shorter than the box is the box reset to measure it, so typing
    // in a long value that scrolls changes no style, which on a large value
    // would lay the whole text out again.
    if (textarea.scrollHeight <= textarea.clientHeight) {
      textarea.style.height = "auto";
    }

    const height = `${textarea.scrollHeight}px`;

    if (textarea.style.height !== height) {
      textarea.style.height = height;
    }
  }, [inputValue]);

  const { handleSave, handleCancel, handleKeyDown } = usePopoverActions({
    onNavigate,
    onSave: () => {
      const clearsExplicitValue =
        context === "insert" &&
        value !== undefined &&
        !inputValue &&
        editedRef.current;

      if (bytes && (inputValue !== normalizedValue || clearsExplicitValue)) {
        // Only valid hex becomes bytes: staging the draft as text would
        // write the text's own bytes to the column (PRS-1463).
        if (!inputValue) {
          if (emptyValue === "") {
            setValidationError(NOT_NULL_BYTES_MESSAGE);

            return "block";
          }

          onSubmit(emptyValue);

          return true;
        }

        const parsed = parseBytesDraft(inputValue);

        if (parsed === null) {
          setValidationError(INVALID_BYTES_DRAFT_MESSAGE);

          return "block";
        }

        onSubmit(parsed);

        return true;
      }

      if (inputValue !== normalizedValue || clearsExplicitValue) {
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
        <MultilineField
          aria-describedby={
            validationError ? "raw-input-validation-error" : undefined
          }
          aria-invalid={validationError ? true : undefined}
          aria-required={isRequired}
          className={
            bytes
              ? `${MULTILINE_CLASS_NAME} font-mono break-all`
              : MULTILINE_CLASS_NAME
          }
          disabled={readonly}
          onFocus={handleFocus}
          ref={textareaRef}
          required={isRequired}
          rows={1}
        />
      ) : (
        <Input
          aria-required={isRequired}
          className={`${FIELD_CLASS_NAME} cell-input-leading`}
          disabled={readonly}
          onChange={handleChange}
          onFocus={handleFocus}
          required={isRequired}
          type="text"
          value={inputValue}
        />
      )}
      {validationError && (
        <p
          className="px-(--studio-cell-spacing) text-xs text-destructive"
          id="raw-input-validation-error"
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
          // A NOT NULL binary cell has no empty value to set: `\x` is.
          !inputValue && !(bytes && emptyValue === "")
            ? `Set to ${emptyValue === null ? "NULL" : emptyValue === undefined ? (defaultValue != null ? "default value" : "untouched") : emptyValue === "" ? "empty string" : emptyValue}`
            : undefined
        }
        showSave={showSaveAction}
      >
        {!inputValue ? (
          <InsertExplicitValueActions
            allowEmptyString={!bytes && column.datatype.group === "string"}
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
