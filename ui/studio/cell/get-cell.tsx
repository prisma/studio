import { Cell } from "@tanstack/react-table";
import { isObjectType } from "remeda";

import type { Column } from "../../../data/adapter";
import { DEFAULT_ARRAY_DISPLAY, DEFAULT_JSON } from "../../../data/defaults";
import { BYTES_DISPLAY_LIMIT, formatBytesAsHex } from "../../lib/format-bytes";
import { DefaultValueCell, RequiredValueCell } from "./DefaultValueCell";
import { HighlightSearchMatch } from "./highlight-search-match";
import { StringCell } from "./StringCell";

export interface GetCellProps {
  cell: Cell<Record<string, unknown>, unknown>;
  column: Column;
  searchTerm?: string;
}

export function getCell(props: GetCellProps) {
  const { cell, column, searchTerm } = props;
  const { datatype, defaultValue, nullable } = column;
  const { group, isArray } = datatype;

  const value = cell.getValue();

  // `undefined` only appears in the insert row, for a cell the user has not
  // touched. Studio leaves such a column out of the INSERT, so show what the
  // database will do with it, never a value Studio would invent.
  if (value === undefined) {
    if (defaultValue != null) {
      return <DefaultValueCell defaultValue={defaultValue} />;
    }

    if (nullable) {
      return <NullCell />;
    }

    return <RequiredValueCell />;
  }

  if (value === null) {
    return <NullCell />;
  }

  // Binary values arrive as Buffer JSON; show them as hex like psql does.
  const bytesHex = formatBytesAsHex(value, datatype, {
    maxBytes: BYTES_DISPLAY_LIMIT,
  });

  if (bytesHex != null) {
    return <HighlightSearchMatch searchTerm={searchTerm} text={bytesHex} />;
  }

  if (isArray && value === DEFAULT_JSON) {
    return (
      <HighlightSearchMatch
        searchTerm={searchTerm}
        text={DEFAULT_ARRAY_DISPLAY}
      />
    );
  }

  if (isArray || group === "json") {
    return (
      <HighlightSearchMatch
        searchTerm={searchTerm}
        text={
          isObjectType(value) ? JSON.stringify(value, null, 2) : String(value)
        }
      />
    );
  }

  if (group === "string") {
    if (value === "") {
      return <EmptyStringCell />;
    }

    return <StringCell searchTerm={searchTerm} value={String(value)} />;
  }

  if (group === "boolean") {
    return (
      <HighlightSearchMatch
        searchTerm={searchTerm}
        text={String(Boolean(value))}
      />
    );
  }

  if (group === "raw") {
    return (
      <HighlightSearchMatch
        searchTerm={searchTerm}
        text={
          isObjectType(value) ? JSON.stringify(value, null, 2) : String(value)
        }
      />
    );
  }

  group satisfies "datetime" | "enum" | "numeric" | "time";

  return <HighlightSearchMatch searchTerm={searchTerm} text={String(value)} />;
}

function NullCell() {
  return <code className="text-muted-foreground/60">NULL</code>;
}

function EmptyStringCell() {
  return (
    <span className="italic text-muted-foreground select-none">
      (empty string)
    </span>
  );
}
