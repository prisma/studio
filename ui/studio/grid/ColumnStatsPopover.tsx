import { ChartBar } from "lucide-react";
import { useEffect, useState } from "react";

import type {
  Adapter,
  AdapterColumnStatsResult,
  Column,
  ColumnStats,
} from "@/data";

import { Badge } from "../../components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../components/ui/popover";
import { cn } from "../../lib/utils";

export type ColumnStatsLoader = NonNullable<Adapter["columnStats"]>;

type LoadState =
  | { status: "loading" }
  | { message: string; status: "error" }
  | { result: AdapterColumnStatsResult; status: "ready" };

export interface ColumnStatsPopoverProps {
  column: Column;
  loadColumnStats: ColumnStatsLoader;
  /** Lets the header keep its controls visible while the popover is open. */
  onOpenChange?: (open: boolean) => void;
}

/**
 * The column header's chart button and the popover it opens: the database's
 * own statistics for the column, read once per open, never a table scan.
 */
export function ColumnStatsPopover(props: ColumnStatsPopoverProps) {
  const { column, loadColumnStats, onOpenChange } = props;
  const [isOpen, setIsOpen] = useState(false);
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const controller = new AbortController();
    setState({ status: "loading" });

    void loadColumnStats({ column }, { abortSignal: controller.signal })
      .then(([error, result]) => {
        if (controller.signal.aborted) {
          return;
        }

        setState(
          error
            ? { message: error.message, status: "error" }
            : { result, status: "ready" },
        );
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setState({
            message: error instanceof Error ? error.message : String(error),
            status: "error",
          });
        }
      });

    return () => controller.abort();
  }, [column, isOpen, loadColumnStats]);

  function handleOpenChange(open: boolean) {
    setIsOpen(open);
    onOpenChange?.(open);
  }

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Column stats"
          onClick={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            // The table view's page-wide Enter opens the focused cell's
            // editor and prevents the button's own click.
            if (event.key === "Enter") {
              event.stopPropagation();
            }
          }}
          className={cn(
            "flex h-5 w-5 items-center justify-center rounded-full transition-colors",
            isOpen
              ? "text-foreground"
              : "text-muted-foreground/70 hover:text-foreground",
          )}
        >
          <ChartBar size={12} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={`Column stats for ${column.name}`}
        className="flex w-80 flex-col p-0"
        data-testid="column-stats-popover"
        // React events from the portalled popover still bubble to the header
        // cell, which is a drag handle: pressing here must not start a drag.
        onClick={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <div className="flex items-center justify-between gap-2 px-4 pt-4">
          <span className="min-w-0 truncate font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
            {column.name} · {column.datatype.name}
          </span>
          <Badge variant="secondary">estimate</Badge>
        </div>
        <ColumnStatsBody state={state} />
      </PopoverContent>
    </Popover>
  );
}

function ColumnStatsBody(props: { state: LoadState }) {
  const { state } = props;

  if (state.status === "loading") {
    return (
      <p className="px-4 py-6 text-sm text-muted-foreground" role="status">
        Reading statistics…
      </p>
    );
  }

  if (state.status === "error") {
    return (
      <div className="flex flex-col gap-1 px-4 py-4 text-sm" role="alert">
        <span className="font-medium">Couldn&apos;t read the statistics</span>
        <span className="break-words text-muted-foreground">
          {state.message}
        </span>
        <span className="text-xs text-muted-foreground">
          Close and reopen to try again.
        </span>
      </div>
    );
  }

  const { analyzedAt, isView, stats } = state.result;

  if (!stats) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
        <span className="flex h-9 w-9 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <ChartBar size={16} />
        </span>
        <span className="text-sm font-medium">
          {isView ? "No statistics for views" : "No statistics yet"}
        </span>
        <span className="text-xs text-muted-foreground">
          {isView
            ? "Postgres keeps statistics for tables, not views."
            : "They appear after Postgres next analyses this table."}
        </span>
      </div>
    );
  }

  return (
    <>
      <StatsBreakdown stats={stats} />
      <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
        From Postgres statistics
        {analyzedAt === null
          ? ""
          : `, updated ${formatTimeAgo(analyzedAt, Date.now())}`}
        . Covers the whole table, not the current filter.
      </p>
    </>
  );
}

function StatsBreakdown(props: { stats: ColumnStats }) {
  const { stats } = props;
  const showOtherValues =
    stats.otherValuesFraction > 0 || (stats.otherValuesCount ?? 0) > 0;

  return (
    <div className="flex flex-col gap-4 px-4 pt-2 pb-4">
      <div className="flex flex-col">
        <span
          className="text-3xl font-semibold tabular-nums"
          data-testid="column-stats-distinct"
        >
          {stats.distinctCount === null
            ? "Unknown"
            : formatCount(stats.distinctCount)}
        </span>
        <span className="text-xs text-muted-foreground">
          {stats.isEveryValueUnique
            ? "distinct values, every value is unique"
            : "distinct values"}
        </span>
      </div>
      {(stats.mostCommonValues.length > 0 || showOtherValues) && (
        <ul className="flex flex-col gap-2" aria-label="Most common values">
          {stats.mostCommonValues.map((entry, index) => (
            <ShareRow
              key={index}
              barClassName="bg-chart-1"
              fraction={entry.fraction}
              label={entry.value === "" ? '""' : entry.value}
              monospace
            />
          ))}
          {showOtherValues && (
            <ShareRow
              barClassName="bg-muted-foreground"
              fraction={stats.otherValuesFraction}
              label={formatOtherValues(stats)}
            />
          )}
        </ul>
      )}
      <ul className="flex flex-col border-t border-border pt-3">
        <ShareRow
          barClassName="bg-muted-foreground"
          fraction={stats.nullFraction}
          label="NULL"
          monospace
        />
      </ul>
    </div>
  );
}

function ShareRow(props: {
  barClassName: string;
  fraction: number;
  label: string;
  monospace?: boolean;
}) {
  const { barClassName, fraction, label, monospace } = props;

  return (
    <li className="flex flex-col gap-1" data-testid="column-stats-row">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span
          className={cn("min-w-0 truncate", monospace && "font-mono")}
          title={label}
        >
          {label}
        </span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {formatShare(fraction)}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", barClassName)}
          style={{ width: `${fraction * 100}%` }}
        />
      </div>
    </li>
  );
}

function formatOtherValues(stats: ColumnStats) {
  const count = stats.otherValuesCount;

  // With no common values listed above it, this row holds every value.
  const noun = stats.mostCommonValues.length === 0 ? "" : "other ";

  if (count === null || count === 0) {
    return noun ? "Other values" : "Values";
  }

  return count === 1 ? `1 ${noun}value` : `${formatCount(count)} ${noun}values`;
}

function formatCount(value: number) {
  return new Intl.NumberFormat("en-US").format(value);
}

export function formatShare(fraction: number) {
  if (fraction > 0 && fraction < 0.01) {
    return "<1%";
  }

  return `${Math.round(fraction * 100)}%`;
}

export function formatTimeAgo(timestamp: number, now: number) {
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000);

  if (minutes < 1) {
    return "just now";
  }

  if (minutes < 60) {
    return `${minutes}m ago`;
  }

  const hours = Math.floor(minutes / 60);

  if (hours < 24) {
    return `${hours}h ago`;
  }

  return `${Math.floor(hours / 24)}d ago`;
}
