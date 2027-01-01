import { type Header } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, Pin } from "lucide-react";
import { type MouseEvent as ReactMouseEvent, useState } from "react";

import { Column } from "@/data";

import { cn } from "../../lib/utils";
import {
  type ColumnStatsLoader,
  ColumnStatsPopover,
} from "./ColumnStatsPopover";
import { DataGridHeaderCell } from "./DataGridHeaderCell";

export interface HeaderProps<TData> {
  column: Column;
  header: Header<TData, unknown>;
  className?: string;
  isSortDisabled?: boolean;
  onBlockedSortInteraction?: () => void;
  /**
   * Reads the column's database statistics. The stats button appears only
   * when it is given (the table view, on adapters that keep statistics).
   */
  loadColumnStats?: ColumnStatsLoader;
}

export function DataGridHeader<TData>(props: HeaderProps<TData>) {
  const {
    column,
    header,
    className,
    isSortDisabled = false,
    onBlockedSortInteraction,
    loadColumnStats,
  } = props;
  const [isStatsOpen, setIsStatsOpen] = useState(false);
  const isPinned = header.column.getIsPinned() !== false;
  const sortedState = header.column.getIsSorted();
  const isSorted = sortedState !== false;
  const shouldKeepControlsVisible = isPinned || isSorted;
  // Active (sorted/pinned) columns keep only their indicator visible at rest; the
  // full pill appears on hover or focus, like every other column.
  const controlsClassName = isStatsOpen
    ? "opacity-100 pointer-events-auto border-table-border bg-background/95 shadow-sm"
    : shouldKeepControlsVisible
      ? "opacity-100 pointer-events-auto border-transparent bg-transparent shadow-none group-hover:border-table-border group-hover:bg-background/95 group-hover:shadow-sm focus-within:border-table-border focus-within:bg-background/95 focus-within:shadow-sm"
      : "opacity-0 pointer-events-none border-table-border bg-background/95 shadow-sm group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto";

  const isSortAsc = sortedState === "asc";
  const isSortDesc = sortedState === "desc";

  function handlePinToggle() {
    header.column.pin(isPinned ? false : "left");
  }

  function handleSortToggle() {
    if (isSortDisabled) {
      onBlockedSortInteraction?.();
      return;
    }

    if (!header.column.getCanSort()) {
      return;
    }

    if (sortedState === false) {
      header.column.toggleSorting(false);
      return;
    }

    if (sortedState === "asc") {
      header.column.toggleSorting(true);
      return;
    }

    header.column.clearSorting();
  }

  function handleSortMouseDown(event: ReactMouseEvent<HTMLButtonElement>) {
    event.stopPropagation();

    if (!isSortDisabled) {
      return;
    }

    event.preventDefault();
    onBlockedSortInteraction?.();
  }

  return (
    <div
      className={cn(
        "group relative flex h-full w-full items-center justify-between min-w-0 px-2",
        className,
      )}
    >
      <div className="flex items-center justify-between w-full min-w-0 pr-2">
        <div className="flex items-center gap-2 overflow-hidden text-ellipsis font-mono text-xs">
          {header.isPlaceholder ? null : (
            <span className="flex min-w-0">
              <span className="min-w-0 overflow-hidden text-ellipsis text-foreground/90">
                <DataGridHeaderCell column={column} />
              </span>
            </span>
          )}
        </div>
      </div>
      <span
        data-testid="column-header-controls"
        data-active={shouldKeepControlsVisible || undefined}
        className={cn(
          "absolute right-1 top-1/2 -translate-y-1/2 z-10 inline-flex items-center gap-0.5 rounded-full border px-1 py-0.5 transition-[opacity,background-color,box-shadow] duration-150",
          controlsClassName,
        )}
      >
        {header.column.getCanPin() && header.column.id !== "__ps_select" && (
          <button
            type="button"
            aria-label={isPinned ? "Unpin column" : "Pin column"}
            onClick={(event) => {
              event.stopPropagation();
              handlePinToggle();
            }}
            onMouseDown={(event) => event.stopPropagation()}
            className={cn(
              "flex h-5 w-5 items-center justify-center rounded-full transition-colors",
              isPinned
                ? "text-foreground"
                : "text-muted-foreground/70 hover:text-foreground",
              // On a sorted column the pin is a hover action, not a resting mark.
              !isPinned &&
                shouldKeepControlsVisible &&
                "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
            )}
          >
            <Pin size={12} />
          </button>
        )}
        {header.column.getCanSort() && (
          <button
            type="button"
            aria-disabled={isSortDisabled || undefined}
            aria-label={
              isSortAsc
                ? "Sort descending"
                : isSortDesc
                  ? "Clear sorting"
                  : "Sort ascending"
            }
            onClick={(event) => {
              event.stopPropagation();
              handleSortToggle();
            }}
            onMouseDown={handleSortMouseDown}
            className={cn(
              "flex h-5 w-5 items-center justify-center rounded-full transition-colors",
              isSortDisabled && "opacity-60",
              isSorted
                ? "text-foreground"
                : "text-muted-foreground/70 hover:text-foreground",
            )}
          >
            {isSortDesc ? <ArrowDown size={12} /> : <ArrowUp size={12} />}
          </button>
        )}
        {loadColumnStats && (
          <span
            className={cn(
              "flex",
              // Like the pin, a hover action on a sorted or pinned column.
              shouldKeepControlsVisible &&
                !isStatsOpen &&
                "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
            )}
          >
            <ColumnStatsPopover
              column={column}
              loadColumnStats={loadColumnStats}
              onOpenChange={setIsStatsOpen}
            />
          </span>
        )}
      </span>
      {header.column.getCanResize() && (
        <button
          type="button"
          tabIndex={0}
          onMouseDown={(e) => {
            e.stopPropagation();
            header.getResizeHandler()(e);
          }}
          onTouchStart={(e) => {
            e.stopPropagation();
            header.getResizeHandler()(e);
          }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              header.getResizeHandler()(e);
            }
          }}
          className={cn(
            "absolute inset-y-0 -right-2 z-20 block w-4 cursor-col-resize before:absolute before:inset-y-0 before:left-2 before:w-px before:bg-transparent hover:before:bg-table-border focus-visible:outline-none focus-visible:before:bg-table-border",
          )}
          aria-label="Resize column"
        />
      )}
    </div>
  );
}
