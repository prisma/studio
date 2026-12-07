import { Cell } from "@tanstack/react-table";
import { isObjectType } from "remeda";

import type { Column } from "../../../data/adapter";
import { BYTES_DISPLAY_LIMIT, formatBytesAsHex } from "../../lib/format-bytes";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../components/ui/tooltip";
import { DefaultValueCell } from "./DefaultValueCell";
import { HighlightSearchMatch } from "./highlight-search-match";
import { StringCell } from "./StringCell";

export interface GetCellProps {
  cell: Cell<Record<string, unknown>, unknown>;
  column: Column;
  searchTerm?: string;
}

export function getCell(props: GetCellProps) {
  const { cell, column, searchTerm } = props;
  const { datatype } = column;
  const { group, isArray } = datatype;

  const value = cell.getValue();

  if (value === undefined) {
    if (column.defaultValue != null) {
      return <DefaultValueCell defaultValue={column.defaultValue} />;
    }

    if (column.nullable) {
      return <NullCell />;
    }

    // we don't attempt to input anything for foreign keys, as it'll probably fail
    // due to referential integrity checks!
    if (column.fkColumn) {
      return null;
    }

    return <RequiredCell />;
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

function RequiredCell() {
  return (
    <TooltipProvider delayDuration={120}>
      <Tooltip>
        <TooltipTrigger>
          <span className="italic text-muted-foreground select-none">
            (required)
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="text-xs">
          <span>
            Not nullable and has no database default. Provide a value or the
            database will reject the insert.
          </span>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function EmptyStringCell() {
  return (
    <span className="italic text-muted-foreground select-none">
      (empty string)
    </span>
  );
}
