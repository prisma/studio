import { ArrowUp10, Asterisk, Calculator } from "lucide-react";
import type { ReactNode } from "react";

import { Column } from "../../../data/adapter";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../components/ui/tooltip";
import { describeColumnType } from "../../lib/datatype-display";
import { ColumnBadge } from "../ColumnBadge";

function HeaderTooltipIcon(props: { children: ReactNode; tooltip: ReactNode }) {
  const { children, tooltip } = props;

  return (
    <TooltipProvider delayDuration={120}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0 items-center justify-center">
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="text-xs">
          {tooltip}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * The column's type next to its name: the declared type, with SQLite's
 * affinity in a tooltip when it differs (see {@link describeColumnType}).
 */
function ColumnTypeText(props: { datatype: Column["datatype"] }) {
  const { affinity, declaredType, label } = describeColumnType(props.datatype);
  // `flex-1` (flex-basis 0) gives the type only the width the column name
  // leaves over, so a long declared type (`character varying(64)`) truncates
  // first and never takes width from the name.
  const text = (
    <span
      data-column-type-label=""
      className="min-w-0 flex-1 truncate lowercase text-muted-foreground"
    >
      {label}
    </span>
  );

  if (!affinity) {
    return text;
  }

  return (
    <TooltipProvider delayDuration={120}>
      <Tooltip>
        <TooltipTrigger asChild>{text}</TooltipTrigger>
        <TooltipContent side="bottom" className="text-xs">
          <p className={declaredType ? "font-mono" : undefined}>
            {declaredType ?? "No declared type"}
          </p>
          <p className="text-muted-foreground">SQLite affinity: {affinity}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function DataGridHeaderCell({ column }: { column: Column }) {
  const {
    datatype,
    fkColumn,
    fkSchema,
    fkTable,
    isAutoincrement,
    isComputed,
    isRequired,
    name,
    pkPosition,
  } = column;

  return (
    <div className="flex min-w-0 items-center gap-1 overflow-hidden">
      {pkPosition != null && (
        <HeaderTooltipIcon tooltip={<span>Primary key</span>}>
          <ColumnBadge kind="primary-key" size="sm" />
        </HeaderTooltipIcon>
      )}
      {fkColumn != null && (
        <HeaderTooltipIcon
          tooltip={
            <span>
              Foreign key - references{" "}
              {[fkSchema, fkTable, fkColumn].filter(Boolean).join(".")}
            </span>
          }
        >
          <ColumnBadge kind="foreign-key" size="sm" />
        </HeaderTooltipIcon>
      )}
      {isAutoincrement && (
        <HeaderTooltipIcon tooltip={<span>Auto-increment</span>}>
          <ArrowUp10 size={12} className="text-muted-foreground" />
        </HeaderTooltipIcon>
      )}
      {isComputed && (
        <HeaderTooltipIcon tooltip={<span>Computed</span>}>
          <Calculator size={12} className="text-muted-foreground" />
        </HeaderTooltipIcon>
      )}
      {isRequired && (
        <HeaderTooltipIcon
          tooltip={
            <span>
              Required - not nullable, computed, auto-incrementing, and has no
              default value
            </span>
          }
        >
          <Asterisk size={12} className="text-destructive" />
        </HeaderTooltipIcon>
      )}
      <span className="min-w-0 truncate font-medium">{name}</span>
      <ColumnTypeText datatype={datatype} />
    </div>
  );
}
