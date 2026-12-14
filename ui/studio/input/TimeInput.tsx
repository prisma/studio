import dayjs from "dayjs";
import localizedFormat from "dayjs/plugin/localizedFormat";
import { useMemo, useRef } from "react";

import type { Column } from "../../../data/adapter";
import { getDate0 } from "../../../data/defaults";
import { Input } from "../../components/ui/input";
import { usePopoverActions } from "../../components/ui/popover-cell";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
import {
  InsertExplicitValueActions,
  prefillsRequiredPlaceholder,
} from "./insert-empty-value";
import { useInput } from "./use-input";

dayjs.extend(localizedFormat);

export interface TimeInputProps {
  column: Column;
  context: "edit" | "insert";
  onNavigate?: (direction: CellEditNavigationDirection) => void;
  onSubmit: (value: string | null | undefined) => void;
  readonly: boolean;
  showSaveAction?: boolean;
  /**
   * Open with an empty draft instead of the stored value. Set when the user
   * pressed Backspace or Delete on the cell, so confirming clears it.
   */
  startEmpty?: boolean;
  value: unknown;
}

export function TimeInput(props: TimeInputProps) {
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
  const { datatype, isRequired } = column;
  const { format } = datatype;

  if (!format) {
    throw new Error("TimeInput requires a format in the datatype.");
  }

  const prefill = prefillsRequiredPlaceholder(column, context);

  const valueAsString =
    value == null ? (prefill ? getDate0(format) : "") : String(value);

  const emptyValue =
    context === "insert" ? undefined : prefill ? getDate0(format) : null;

  const { handleOnChange, value: inputValue } = useInput({
    initialValue: startEmpty ? "" : valueAsString,
  });
  // An explicit NULL shows as an empty input. Emptying it after an edit
  // returns the insert cell to untouched; confirming it without an edit
  // keeps the NULL. Backspace and Delete open the editor already edited.
  const editedRef = useRef(startEmpty === true);
  const handleChange: typeof handleOnChange = (event) => {
    editedRef.current = true;
    handleOnChange(event);
  };

  // TODO: simplify this function OR remove the feature entirely.
  const formattedTime = useMemo(() => {
    try {
      if (!inputValue.includes(":")) return inputValue;

      const hasTimezone = /[+-]\d{2}(:\d{2})?$/.test(inputValue);
      const date = dayjs(`2000-01-01 ${inputValue}`);
      if (date.isValid()) {
        return (
          date.format("h:mm A") + (hasTimezone ? ` (${date.format("Z")})` : "")
        );
      }

      const timeRegex =
        /(\d{1,2}):(\d{2}):(\d{2})(?:\.\d+)?([+-]\d{2}(?::\d{2})?)?/;
      const match = inputValue.match(timeRegex);
      if (match) {
        const hours = parseInt(match[1] || "12", 10);
        const minutes = match[2] || "00";
        const tzOffset = match[4] || "";
        const period = hours >= 12 ? "PM" : "AM";
        const hour12 = hours % 12 === 0 ? 12 : hours % 12;

        return `${hour12}:${minutes} ${period}${tzOffset ? ` (${tzOffset})` : ""}`;
      }

      return inputValue;
    } catch {
      return inputValue;
    }
  }, [inputValue]);

  const { handleCancel, handleKeyDown, handleSave } = usePopoverActions({
    onNavigate,
    onSave: () => {
      // An empty draft on an optional column means "no value". Decide that
      // before formatting: an empty time formats as midnight, which would
      // make clearing a stored 00:00:00 look like no change.
      if (!inputValue && !prefill) {
        if (value === undefined) {
          return false;
        }

        // An empty edit of an explicit NULL in the insert row goes back to
        // untouched; anywhere else an empty NULL is no change.
        if (value === null && (context !== "insert" || !editedRef.current)) {
          return false;
        }

        onSubmit(emptyValue);

        return true;
      }

      // In the insert row, with no stored value any typed time is a change,
      // including midnight, which an empty value would otherwise format as.
      if (context === "insert" && inputValue && value == null) {
        onSubmit(inputValue);

        return true;
      }

      const formattedInputValue =
        !inputValue && prefill
          ? getDate0(format)
          : formatTime(inputValue, format);
      const formattedValue = formatTime(valueAsString, format);

      if (formattedInputValue !== formattedValue) {
        onSubmit(!inputValue ? emptyValue : inputValue);

        return true;
      }

      return false;
    },
  });

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div onKeyDown={handleKeyDown}>
      {/* TODO: add a timepicker to help - similarly to how DateInput has input AND calendar. */}
      <Input
        aria-required={isRequired}
        className="cell-input-leading border-none shadow-none focus-visible:ring-0 resize-none px-(--studio-cell-spacing)"
        onChange={handleChange}
        placeholder={format}
        required={isRequired}
        type="text"
        value={inputValue}
      />
      {inputValue && inputValue !== formattedTime ? (
        <div className="flex flex-col gap-1 p-2 border-t border-table-border">
          <div className="text-xs text-muted-foreground">Formatted value</div>
          <div className="text-xs font-mono text-foreground">
            {formattedTime}
          </div>
        </div>
      ) : null}
      <InputActions
        disabled={readonly}
        onCancel={handleCancel}
        onSave={handleSave}
        saveText={
          !inputValue
            ? `Set to ${emptyValue === null ? "NULL" : emptyValue === undefined ? "default value" : emptyValue}`
            : undefined
        }
        showSave={showSaveAction}
      >
        {!inputValue ? (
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

function formatTime(value: string, format: string): string {
  return dayjs(`${new Date(0).toDateString()} ${value}`).format(format);
}
