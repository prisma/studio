import { Info } from "lucide-react";
import type { PropsWithChildren } from "react";

import type { Column } from "../../../data/adapter";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../components/ui/tooltip";
import { formatDatatypeName } from "../../lib/datatype-display";
import { cn } from "../../lib/utils";
import { useOptionalStudio } from "../context";

export interface ColumnTypeLabelProps {
  column: Column;
}

/**
 * Surfaces the DB column type Studio believes a cell has, directly inside the
 * cell editor popover.
 *
 * Why: introspection is cached, so when the live schema drifts (e.g. a column
 * changed from boolean to varchar after Studio loaded) the editor can render
 * the wrong widget. Showing the cached type makes that drift visible to the
 * user instead of producing a silently wrong input. The refresh-schema action
 * and the write-error self-heal path keep this label accurate.
 *
 * Composition: standard ShadCN `Tooltip` triggered by a small muted text
 * label, so it stays unobtrusive but discoverable. The readable type string
 * comes from {@link formatDatatypeName}, which maps internal catalog names to
 * common SQL aliases. Native types are shown in lowercase; user-defined types
 * (PostgreSQL enums such as Prisma's "OrderStatus") keep the casing they were
 * named with, as they do in the column header and the schema visualizer.
 */
export function ColumnTypeLabel(
  props: PropsWithChildren<ColumnTypeLabelProps>,
) {
  const { children, column } = props;
  const studio = useOptionalStudio();

  if (studio?.chrome?.columnTypes === false) {
    return <>{children}</>;
  }
  const showRefreshSchema = studio?.chrome?.refreshSchema ?? true;
  const typeName = formatDatatypeName(column.datatype);
  const isArray = column.datatype.isArray;

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border-weak px-3 py-1.5 text-[11px] text-muted-foreground">
        <TooltipProvider delayDuration={200}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={`Column type: ${typeName}`}
                // Keep this label out of the tab order: PopoverCellContent does
                // not override `onOpenAutoFocus` and no editor input uses
                // `autoFocus`, so Radix focuses the first tabbable element on
                // popover open and would steal focus from the editor input.
                tabIndex={-1}
                className="inline-flex items-center gap-1 rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <Info size={11} className="text-muted-foreground/70" />
                <span
                  className={cn(
                    "font-mono",
                    column.datatype.isNative && "lowercase",
                  )}
                >
                  type: {typeName}
                  {isArray ? " (array)" : ""}
                </span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="start">
              <p className="font-sans">
                Database column type Studio uses for this editor.
              </p>
              {showRefreshSchema ? (
                <p className="mt-1 font-sans text-muted-foreground">
                  If this no longer matches the live schema, use “Refresh
                  schema”.
                </p>
              ) : null}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
        {column.nullable ? (
          <span className="font-mono lowercase text-muted-foreground">
            nullable
          </span>
        ) : null}
      </div>
      {children}
    </div>
  );
}
