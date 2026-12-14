import { ArrowUp10, Asterisk, Calculator } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Column } from "../../../data/adapter";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../components/ui/tooltip";
import { useIsTruncated } from "../../hooks/use-is-truncated";
import {
  describeColumnType,
  getColumnTypeTooltip,
} from "../../lib/datatype-display";
import { cn } from "../../lib/utils";
import { ColumnBadge } from "../ColumnBadge";

// Header details are hover tooltips; keyboard users reach the same tooltips by
// tabbing to these triggers. The ring is inset because the header clips
// anything drawn outside its content.
const HEADER_TOOLTIP_TRIGGER_FOCUS =
  "rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

function HeaderTooltipIcon(props: { children: ReactNode; label: string }) {
  const { children, label } = props;

  return (
    <TooltipProvider delayDuration={120}>
      <Tooltip>
        <TooltipTrigger asChild>
          {/* An icon, not a button: it has no action. It is focusable only so
              keyboard users can open its tooltip (see
              Architecture/non-standard-ui.md). */}
          <span
            role="img"
            aria-label={label}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            className={cn(
              "inline-flex shrink-0 items-center justify-center",
              HEADER_TOOLTIP_TRIGGER_FOCUS,
            )}
          >
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-80 text-xs">
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * The column name and its type: the declared type, with a tooltip when it adds
 * something the label can't show (see {@link getColumnTypeTooltip}): SQLite's
 * affinity when it differs, or the full type when the label is cut off.
 *
 * The name and type together are the tooltip trigger, and its one tab stop.
 * A cut-off type sits at the header's right edge, where the pin/sort pill
 * covers it on hover, so the name is what a pointer can reliably reach.
 */
function ColumnNameAndType(props: {
  datatype: Column["datatype"];
  name: string;
}) {
  const { datatype, name } = props;
  const description = describeColumnType(datatype);
  const [labelRef, isTruncated] = useIsTruncated<HTMLSpanElement>(
    description.label,
  );
  const tooltip = getColumnTypeTooltip(description, isTruncated);
  const hasTooltip = tooltip != null;
  // Controlled so the trigger can stop showing a tooltip (the column was
  // widened) without switching Radix between controlled and uncontrolled.
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    if (!hasTooltip) {
      setIsOpen(false);
    }
  }, [hasTooltip]);

  return (
    <TooltipProvider delayDuration={120}>
      <Tooltip open={hasTooltip && isOpen} onOpenChange={setIsOpen}>
        <TooltipTrigger asChild>
          {/* Plain text, not a button: it has no action. It is focusable only
              while it has a tooltip, so keyboard users can open it (see
              Architecture/non-standard-ui.md). */}
          <span
            data-column-type-trigger=""
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={hasTooltip ? 0 : undefined}
            className={cn(
              "flex min-w-0 flex-1 items-center gap-1",
              hasTooltip && HEADER_TOOLTIP_TRIGGER_FOCUS,
            )}
          >
            <span className="min-w-0 truncate font-medium">{name}</span>
            {/* `flex-1` (flex-basis 0) gives the type only the width the
                column name leaves over, so a long type truncates first and
                never takes width from the name. */}
            <span
              ref={labelRef}
              data-column-type-label=""
              className="min-w-0 flex-1 truncate lowercase text-muted-foreground"
            >
              {description.label}
            </span>
          </span>
        </TooltipTrigger>
        {tooltip && (
          <TooltipContent side="bottom" className="max-w-80 text-xs">
            {/* Types come from the database and can be any length (SQLite
                accepts any declared type), so long ones wrap and stop after
                a few lines instead of filling the screen. */}
            <p
              className={cn(
                "line-clamp-6 break-all",
                tooltip.type != null && "font-mono",
              )}
            >
              {tooltip.type ?? "No declared type"}
            </p>
            {tooltip.affinity && (
              <p className="text-muted-foreground">
                SQLite affinity: {tooltip.affinity}
              </p>
            )}
          </TooltipContent>
        )}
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
        <HeaderTooltipIcon label="Primary key">
          <ColumnBadge kind="primary-key" size="sm" />
        </HeaderTooltipIcon>
      )}
      {fkColumn != null && (
        <HeaderTooltipIcon
          label={`Foreign key - references ${[fkSchema, fkTable, fkColumn]
            .filter(Boolean)
            .join(".")}`}
        >
          <ColumnBadge kind="foreign-key" size="sm" />
        </HeaderTooltipIcon>
      )}
      {isAutoincrement && (
        <HeaderTooltipIcon label="Auto-increment">
          <ArrowUp10 size={12} className="text-muted-foreground" />
        </HeaderTooltipIcon>
      )}
      {isComputed && (
        <HeaderTooltipIcon label="Computed">
          <Calculator size={12} className="text-muted-foreground" />
        </HeaderTooltipIcon>
      )}
      {isRequired && (
        <HeaderTooltipIcon label="Required - not nullable, computed, auto-incrementing, and has no default value">
          <Asterisk size={12} className="text-destructive" />
        </HeaderTooltipIcon>
      )}
      <ColumnNameAndType datatype={datatype} name={name} />
    </div>
  );
}
