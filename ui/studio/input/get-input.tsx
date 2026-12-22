import type { Cell } from "@tanstack/react-table";
import { isObjectType } from "remeda";

import type { Column } from "../../../data/adapter";
import { BooleanInput } from "./BooleanInput";
import { editsAsBytes } from "./bytes-draft";
import { ColumnTypeLabel } from "./ColumnTypeLabel";
import { DateInput } from "./DateInput";
import { EnumInput } from "./EnumInput";
import { JsonInput } from "./JsonInput";
import { NumericInput } from "./NumericInput";
import { RawInput } from "./RawInput";
import { TimeInput } from "./TimeInput";

export type CellEditNavigationDirection =
  | "down"
  | "left"
  | "right"
  | "shift-tab"
  | "tab"
  | "up";

export interface GetInputProps {
  cell: Cell<Record<string, unknown>, unknown>;
  column: Column;
  context: "edit" | "insert";
  onSubmit: (value: unknown) => void;
  onNavigate?: (direction: CellEditNavigationDirection) => void;
  readonly: boolean;
  showSaveAction?: boolean;
  /**
   * Text that replaces the value when the editor opens, e.g. the character a
   * user typed on a focused cell. Only text and number editors use it.
   */
  initialDraft?: string;
}

export function getInput(props: GetInputProps) {
  return (
    <ColumnTypeLabel column={props.column}>
      {resolveInput(props)}
    </ColumnTypeLabel>
  );
}

function resolveInput(props: GetInputProps) {
  const {
    cell,
    column,
    context,
    initialDraft,
    onNavigate,
    onSubmit,
    showSaveAction,
  } = props;
  const { datatype, isAutoincrement, isComputed, nullable } = column;
  const { format, group, isArray, options } = datatype;

  const readonly = props.readonly || isAutoincrement || isComputed;

  const value = cell.getValue();
  // An empty draft means Backspace or Delete opened the editor. Text and
  // number inputs take the draft itself; these editors only need to know
  // they should start empty. Pick-list editors (boolean, enum) open as usual.
  const startEmpty = initialDraft === "";

  if (isArray || group === "json") {
    return (
      <JsonInput
        column={column}
        context={context}
        onNavigate={onNavigate}
        onSubmit={onSubmit}
        readonly={readonly}
        showSaveAction={showSaveAction}
        startEmpty={startEmpty}
        value={value}
      />
    );
  }

  if (group === "datetime" && format) {
    return (
      <DateInput
        column={column}
        context={context}
        onNavigate={onNavigate}
        onSubmit={onSubmit}
        readonly={readonly}
        showSaveAction={showSaveAction}
        startEmpty={startEmpty}
        value={value}
      />
    );
  }

  if (group === "time" && format) {
    return (
      <TimeInput
        column={column}
        context={context}
        onNavigate={onNavigate}
        onSubmit={onSubmit}
        readonly={readonly}
        showSaveAction={showSaveAction}
        startEmpty={startEmpty}
        value={value}
      />
    );
  }

  if (group === "boolean") {
    return (
      <BooleanInput
        column={column}
        context={context}
        onNavigate={onNavigate}
        onSubmit={onSubmit}
        readonly={readonly}
        showSaveAction={showSaveAction}
        value={value}
      />
    );
  }

  if (group === "enum" && (nullable || options?.length > 0)) {
    return (
      <EnumInput
        column={column}
        context={context}
        onNavigate={onNavigate}
        onSubmit={onSubmit}
        options={options}
        readonly={readonly}
        showSaveAction={showSaveAction}
        value={value}
      />
    );
  }

  if (group === "numeric") {
    return (
      <NumericInput
        column={column}
        context={context}
        initialDraft={initialDraft}
        onNavigate={onNavigate}
        onSubmit={onSubmit}
        readonly={readonly}
        showSaveAction={showSaveAction}
        value={value}
      />
    );
  }

  if (editsAsBytes(column, value)) {
    return (
      <RawInput
        bytes
        column={column}
        context={context}
        initialDraft={initialDraft}
        onNavigate={onNavigate}
        onSubmit={onSubmit}
        readonly={readonly}
        showSaveAction={showSaveAction}
        value={value}
      />
    );
  }

  return (
    <RawInput
      column={column}
      context={context}
      initialDraft={initialDraft}
      onNavigate={onNavigate}
      onSubmit={onSubmit}
      readonly={readonly}
      showSaveAction={showSaveAction}
      value={isObjectType(value) ? JSON.stringify(value) : value}
    />
  );
}
