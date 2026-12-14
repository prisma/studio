import type { CheckedState } from "@radix-ui/react-checkbox";
import { useState } from "react";

import { Checkbox } from "@/ui/components/ui/checkbox";
import { useStableUiStateKey, useUiState } from "@/ui/hooks/use-ui-state";

import type { Column } from "../../../data/adapter";
import { DEFAULT_BOOLEAN } from "../../../data/defaults";
import { Label } from "../../components/ui/label";
import { usePopoverActions } from "../../components/ui/popover-cell";
import type { CellEditNavigationDirection } from "./get-input";
import { InputActions } from "./InputActions";
import {
  describeUntouchedInsertValue,
  InsertExplicitValueActions,
  prefillsRequiredPlaceholder,
} from "./insert-empty-value";

export interface BooleanInputProps {
  column: Column;
  context: "edit" | "insert";
  onNavigate?: (direction: CellEditNavigationDirection) => void;
  onSubmit: (value: boolean | null | undefined) => void;
  value: unknown;
  readonly: boolean;
  showSaveAction?: boolean;
}

export function BooleanInput(props: BooleanInputProps) {
  const {
    column,
    context,
    onNavigate,
    onSubmit,
    readonly,
    showSaveAction,
    value,
  } = props;
  const { isRequired } = column;

  // In the insert row "indeterminate" means untouched: the database decides.
  const indeterminateValue = context === "insert" ? undefined : null;

  const valueWithDefaults =
    value == null
      ? prefillsRequiredPlaceholder(column, context)
        ? DEFAULT_BOOLEAN
        : "indeterminate"
      : Boolean(value);

  const inputStateKey = useStableUiStateKey("boolean-input");
  const [inputValue, setInputValue] = useUiState<CheckedState>(
    inputStateKey,
    valueWithDefaults,
    { cleanupOnUnmount: true },
  );

  // An explicit NULL and an untouched insert cell both show as
  // "indeterminate". Cycling an explicit NULL back to it returns the cell to
  // untouched; confirming it without a click keeps the NULL.
  const [edited, setEdited] = useState(false);
  const isExplicitNull = context === "insert" && value === null && !edited;

  const { handleCancel, handleKeyDown, handleSave } = usePopoverActions({
    onNavigate,
    onSave: () => {
      const clearsExplicitNull =
        context === "insert" &&
        value === null &&
        edited &&
        inputValue === "indeterminate";

      if (clearsExplicitNull) {
        onSubmit(undefined);

        return true;
      }

      if (inputValue === valueWithDefaults) {
        return false;
      }

      onSubmit(
        inputValue === "indeterminate" ? indeterminateValue : inputValue,
      );

      return true;
    },
  });

  return (
    <div onKeyDown={handleKeyDown}>
      <div className="flex flex-row items-center h-(--studio-cell-height) gap-4 py-0 px-2">
        <Checkbox
          aria-checked={inputValue === "indeterminate" ? "mixed" : inputValue}
          aria-disabled={readonly}
          checked={inputValue}
          disabled={readonly}
          id="boolean-input"
          onCheckedChange={() => {
            setEdited(true);
            // In the insert row any column can go back to untouched (the
            // database decides); when editing, only a nullable one can be
            // set to NULL.
            setInputValue((prev) =>
              (context === "insert" || !isRequired) && prev === true
                ? "indeterminate"
                : !prev,
            );
          }}
        />
        <Label htmlFor="boolean-input">
          {inputValue === "indeterminate"
            ? context === "insert" && !isExplicitNull
              ? describeUntouchedInsertValue(column)
              : "NULL"
            : String(inputValue)}
        </Label>
      </div>
      <InputActions
        disabled={readonly}
        onCancel={handleCancel}
        onSave={handleSave}
        showSave={showSaveAction}
      >
        {inputValue === "indeterminate" ? (
          <InsertExplicitValueActions
            column={column}
            context={context}
            disabled={readonly}
            value={isExplicitNull ? null : undefined}
            onSubmit={() => onSubmit(null)}
          />
        ) : null}
      </InputActions>
    </div>
  );
}
