import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";

import type { TemporalExecutionDetail } from "@/data/temporal";
import {
  alignRunSpans,
  diffJsonPayloads,
  diffRunInputs,
  type RunInputDiffRow,
} from "@/data/temporal/run-compare";
import { Button } from "@/ui/components/ui/button";
import { Input } from "@/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/components/ui/select";
import { Skeleton } from "@/ui/components/ui/skeleton";
import {
  useTemporalWorkflowDetail,
  useTemporalWorkflows,
} from "@/ui/hooks/use-temporal";
import { cn } from "@/ui/lib/utils";

import { formatDuration, formatRelativeTime } from "./temporal-utils";
import {
  TEMPORAL_SPAN_STATUS,
  TemporalLoadError,
  TemporalRefreshError,
  TemporalSectionLabel,
  TemporalStatusBadge,
} from "./TemporalPrimitives";
import { compactRunId, quoteFilterValue } from "./TemporalRunBreadcrumb";

/**
 * Compares any Workflow run against a chosen baseline: previous run in chain,
 * sibling runs of the same Workflow ID, recent completed runs of the same
 * Workflow Type, or any pasted Run ID. Uses LCS step alignment and recursive
 * JSON path diffing across input, result, memo, Build ID, and each aligned step.
 */
export function TemporalRunCompare(props: {
  detail: TemporalExecutionDetail;
  initialBaseline?: { runId: string; workflowId: string } | null;
  namespace: string;
  onOpenExecution: (workflowId: string, runId?: string) => void;
}) {
  const { detail, initialBaseline, namespace, onOpenExecution } = props;
  const { execution } = detail;

  const siblingsQuery = useTemporalWorkflows({
    followMode: "paused",
    includeCounts: false,
    namespace,
    pageSize: 10,
    query: `WorkflowId = ${quoteFilterValue(execution.workflowId)}`,
  });

  const typeCandidatesQuery = useTemporalWorkflows({
    followMode: "paused",
    includeCounts: false,
    namespace,
    pageSize: 8,
    query: `WorkflowType = ${quoteFilterValue(execution.workflowType)} AND ExecutionStatus = "Completed"`,
  });

  const candidates = useMemo(() => {
    const byKey = new Map<
      string,
      {
        durationMs?: number;
        group: string;
        label: string;
        runId: string;
        startTime?: string;
        workflowId: string;
      }
    >();

    if (initialBaseline && initialBaseline.runId !== execution.runId) {
      byKey.set(`${initialBaseline.workflowId}\n${initialBaseline.runId}`, {
        group: "Selected",
        label: `${initialBaseline.workflowId} · ${compactRunId(initialBaseline.runId)}`,
        runId: initialBaseline.runId,
        workflowId: initialBaseline.workflowId,
      });
    }

    if (
      detail.chain.previousRunId &&
      detail.chain.previousRunId !== execution.runId
    ) {
      byKey.set(`${execution.workflowId}\n${detail.chain.previousRunId}`, {
        group: "Previous in chain",
        label: `Previous run · ${compactRunId(detail.chain.previousRunId)}`,
        runId: detail.chain.previousRunId,
        workflowId: execution.workflowId,
      });
    }

    for (const run of siblingsQuery.data?.executions ?? []) {
      if (run.runId === execution.runId) continue;
      const key = `${run.workflowId}\n${run.runId}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          durationMs: run.durationMs,
          group: "Same Workflow ID",
          label: `${compactRunId(run.runId)} · ${run.status} (${formatRelativeTime(run.startTime)})`,
          runId: run.runId,
          startTime: run.startTime,
          workflowId: run.workflowId,
        });
      }
    }

    for (const run of typeCandidatesQuery.data?.executions ?? []) {
      if (run.runId === execution.runId) continue;
      const key = `${run.workflowId}\n${run.runId}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          durationMs: run.durationMs,
          group: "Completed of same type",
          label: `${run.workflowId} (${formatRelativeTime(run.startTime)})`,
          runId: run.runId,
          startTime: run.startTime,
          workflowId: run.workflowId,
        });
      }
    }

    return Array.from(byKey.values());
  }, [
    detail.chain.previousRunId,
    execution.runId,
    execution.workflowId,
    initialBaseline,
    siblingsQuery.data?.executions,
    typeCandidatesQuery.data?.executions,
  ]);

  const [chosenKey, setChosenKey] = useState<string | null>(() =>
    initialBaseline
      ? `${initialBaseline.workflowId}\n${initialBaseline.runId}`
      : null,
  );
  const [customWorkflowId, setCustomWorkflowId] = useState(
    execution.workflowId,
  );
  const [customRunId, setCustomRunId] = useState("");
  const [customBaseline, setCustomBaseline] = useState<{
    runId: string;
    workflowId: string;
  } | null>(null);
  const [expandedRows, setExpandedRows] = useState<Set<number>>(
    () => new Set(),
  );

  const selectedCandidate =
    customBaseline ??
    (chosenKey
      ? candidates.find((c) => `${c.workflowId}\n${c.runId}` === chosenKey)
      : undefined) ??
    candidates[0] ??
    null;

  const baselineDetail = useTemporalWorkflowDetail({
    enabled: selectedCandidate !== null,
    followMode: "paused",
    namespace,
    runId: selectedCandidate?.runId,
    workflowId: selectedCandidate?.workflowId,
  });

  const isSearchingCandidates =
    !selectedCandidate &&
    (siblingsQuery.isLoading || typeCandidatesQuery.isLoading);

  if (isSearchingCandidates) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }

  const candidateLoadError =
    !selectedCandidate &&
    ((siblingsQuery.isError && !siblingsQuery.data) ||
      (typeCandidatesQuery.isError && !typeCandidatesQuery.data))
      ? siblingsQuery.isError && !siblingsQuery.data
        ? siblingsQuery.error
        : typeCandidatesQuery.error
      : undefined;

  if (candidateLoadError !== undefined) {
    return (
      <TemporalLoadError
        error={candidateLoadError}
        onRetry={() => {
          if (siblingsQuery.isError) {
            void siblingsQuery.refetch();
          }
          if (typeCandidatesQuery.isError) {
            void typeCandidatesQuery.refetch();
          }
        }}
        title={`Could not load candidate runs of ${execution.workflowType}.`}
      />
    );
  }

  const toggleRow = (index: number) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  if (!selectedCandidate) {
    return (
      <div
        className="flex flex-col items-center gap-3 p-8 text-center text-xs text-muted-foreground"
        data-testid="temporal-compare-empty"
      >
        <p>
          No baseline run of{" "}
          <span className="font-mono text-foreground">
            {execution.workflowType}
          </span>{" "}
          was found automatically. Paste a Workflow ID &amp; Run ID to compare:
        </p>
        <form
          className="flex flex-wrap items-center justify-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (customWorkflowId.trim() && customRunId.trim()) {
              setCustomBaseline({
                runId: customRunId.trim(),
                workflowId: customWorkflowId.trim(),
              });
            }
          }}
        >
          <Input
            aria-label="Baseline Workflow ID"
            className="h-7 w-44 font-mono text-xs"
            placeholder="Workflow ID"
            value={customWorkflowId}
            onChange={(e) => setCustomWorkflowId(e.target.value)}
          />
          <Input
            aria-label="Baseline Run ID"
            className="h-7 w-56 font-mono text-xs"
            placeholder="Run ID"
            value={customRunId}
            onChange={(e) => setCustomRunId(e.target.value)}
          />
          <Button
            size="xs"
            type="submit"
            disabled={!customWorkflowId.trim() || !customRunId.trim()}
          >
            Compare
          </Button>
        </form>
      </div>
    );
  }

  if (baselineDetail.isError && !baselineDetail.data) {
    return (
      <TemporalLoadError
        error={baselineDetail.error}
        onRetry={() => void baselineDetail.refetch()}
        title={`Could not load baseline run ${selectedCandidate.workflowId}.`}
      />
    );
  }

  if (baselineDetail.isLoading || !baselineDetail.data) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-8 w-80" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  const refreshError = siblingsQuery.isError
    ? siblingsQuery.error
    : typeCandidatesQuery.isError
      ? typeCandidatesQuery.error
      : baselineDetail.isError
        ? baselineDetail.error
        : undefined;
  const base = baselineDetail.data;
  const inputDiffs = diffRunInputs(detail.input, base.input);
  const changedInputs = inputDiffs.filter((row) => row.kind !== "same");
  const resultDiffs = diffJsonPayloads(detail.result, base.result, {
    includeSame: false,
    rootKey: "result",
  });
  const memoDiffs = diffJsonPayloads(
    detail.execution.memo,
    base.execution.memo,
    {
      includeSame: false,
      rootKey: "memo",
    },
  );
  const alignedSpans = alignRunSpans(detail.spans, base.spans);
  const buildIdDiff =
    detail.workerBuildId &&
    base.workerBuildId &&
    detail.workerBuildId !== base.workerBuildId;

  return (
    <div
      className="flex flex-col gap-5 p-4 text-xs"
      data-testid="temporal-run-compare"
    >
      {refreshError !== undefined ? (
        <TemporalRefreshError
          className="rounded-md border"
          error={refreshError}
          onRetry={() => {
            if (siblingsQuery.isError) {
              void siblingsQuery.refetch();
            }
            if (typeCandidatesQuery.isError) {
              void typeCandidatesQuery.refetch();
            }
            if (baselineDetail.isError) {
              void baselineDetail.refetch();
            }
          }}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted/20 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <span>Baseline</span>
          {candidates.length > 0 ? (
            <Select
              value={`${selectedCandidate.workflowId}\n${selectedCandidate.runId}`}
              onValueChange={(value) => {
                setCustomBaseline(null);
                setChosenKey(value);
              }}
            >
              <SelectTrigger
                aria-label="Baseline run"
                className="h-7 w-auto min-w-52 font-mono text-xs text-foreground"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((c) => {
                  const val = `${c.workflowId}\n${c.runId}`;
                  return (
                    <SelectItem
                      key={val}
                      value={val}
                      className="font-mono text-xs"
                    >
                      [{c.group}] {c.label}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          ) : (
            <span className="font-mono font-medium text-foreground">
              {selectedCandidate.workflowId} (
              {compactRunId(selectedCandidate.runId)})
            </span>
          )}
          <span>
            took{" "}
            <span className="font-mono tabular-nums text-foreground">
              {formatDuration(base.execution.durationMs)}
            </span>{" "}
            vs{" "}
            <span className="font-mono tabular-nums text-foreground">
              {formatDuration(execution.durationMs)}
            </span>
          </span>
          {buildIdDiff ? (
            <span className="rounded-sm bg-amber-500/15 px-1.5 py-0.5 font-mono text-2xs text-amber-700 dark:text-amber-300">
              Build ID: {base.workerBuildId} → {detail.workerBuildId}
            </span>
          ) : null}
        </div>
        <Button
          variant="outline"
          size="xs"
          onClick={() =>
            onOpenExecution(
              selectedCandidate.workflowId,
              selectedCandidate.runId,
            )
          }
        >
          Open Baseline
        </Button>
      </div>

      <DiffTableSection
        currentLabel={`This Run (${execution.status})`}
        baselineLabel={`Baseline (${base.execution.status})`}
        emptyText="Both runs received the same input."
        rows={changedInputs}
        title={`Input Differences (${changedInputs.length})`}
      />

      {resultDiffs.length > 0 ? (
        <DiffTableSection
          currentLabel={`This Run (${execution.status})`}
          baselineLabel={`Baseline (${base.execution.status})`}
          emptyText="Both runs returned the same result."
          rows={resultDiffs}
          title={`Result Differences (${resultDiffs.length})`}
        />
      ) : null}

      {memoDiffs.length > 0 ? (
        <DiffTableSection
          currentLabel="This Run"
          baselineLabel="Baseline"
          emptyText="Memos match."
          rows={memoDiffs}
          title={`Memo Differences (${memoDiffs.length})`}
        />
      ) : null}

      <section className="flex flex-col gap-2">
        <TemporalSectionLabel>
          Aligned Step-by-Step Comparison ({alignedSpans.length})
        </TemporalSectionLabel>
        <div className="overflow-hidden rounded-md border border-border [&>*+*]:border-t [&>*+*]:border-border/60">
          <div className="grid grid-cols-[44px_minmax(0,1fr)_minmax(0,1fr)] gap-3 bg-muted/30 px-3 py-1.5 font-medium text-muted-foreground">
            <span>#</span>
            <span>This Run</span>
            <span>Baseline</span>
          </div>
          {alignedSpans.map((row) => {
            const isDiff = row.kind !== "match";
            const hasStepDiffs =
              Boolean(row.inputDiffs?.length) ||
              Boolean(row.outputDiffs?.length) ||
              Boolean(row.errorChanged);
            const isExpanded = expandedRows.has(row.index);
            const isSlow =
              row.durationRatio !== undefined &&
              row.durationRatio >= 2 &&
              (row.durationDeltaMs ?? 0) >= 250;

            return (
              <div
                key={row.index}
                className={cn("flex flex-col", isDiff && "bg-destructive/5")}
              >
                <div className="grid grid-cols-[44px_minmax(0,1fr)_minmax(0,1fr)] items-center gap-3 px-3 py-2">
                  <div className="flex items-center gap-1">
                    {hasStepDiffs ? (
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        aria-label={`Inspect step ${row.index + 1} payload diffs`}
                        className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                        onClick={() => toggleRow(row.index)}
                      >
                        <ChevronRight
                          className={cn(
                            "size-3 transition-transform",
                            isExpanded && "rotate-90",
                          )}
                        />
                      </button>
                    ) : (
                      <span className="inline-block w-4" />
                    )}
                    <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                      {row.index + 1}
                    </span>
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <SpanCell span={row.current} />
                    {isSlow && row.durationDeltaMs !== undefined ? (
                      <span className="rounded-sm bg-amber-500/15 px-1 py-0 font-mono text-2xs tabular-nums text-amber-700 dark:text-amber-300">
                        +{formatDuration(row.durationDeltaMs)} ·{" "}
                        {row.durationRatio}×
                      </span>
                    ) : null}
                    {hasStepDiffs ? (
                      <button
                        type="button"
                        className="rounded-sm border border-border px-1 py-0 font-mono text-2xs text-muted-foreground hover:text-foreground"
                        onClick={() => toggleRow(row.index)}
                      >
                        {(row.inputDiffs?.length ?? 0) +
                          (row.outputDiffs?.length ?? 0) +
                          (row.errorChanged ? 1 : 0)}{" "}
                        diff
                      </button>
                    ) : null}
                  </div>
                  <SpanCell span={row.baseline} />
                </div>

                {isExpanded && hasStepDiffs ? (
                  <div className="flex flex-col gap-2 border-t border-border/50 bg-muted/20 px-4 py-2.5 text-2xs">
                    {row.inputDiffs && row.inputDiffs.length > 0 ? (
                      <DiffTableSection
                        baselineLabel="Baseline input"
                        currentLabel="This run input"
                        emptyText=""
                        rows={row.inputDiffs}
                        title="Step Input Diff"
                      />
                    ) : null}
                    {row.outputDiffs && row.outputDiffs.length > 0 ? (
                      <DiffTableSection
                        baselineLabel="Baseline output"
                        currentLabel="This run output"
                        emptyText=""
                        rows={row.outputDiffs}
                        title="Step Output Diff"
                      />
                    ) : null}
                    {row.errorChanged ? (
                      <div className="grid grid-cols-2 gap-3 font-mono">
                        <div className="flex flex-col gap-0.5">
                          <span className="text-muted-foreground">
                            This run error
                          </span>
                          <span className="break-words text-destructive">
                            {row.current?.error?.message ?? "None"}
                          </span>
                        </div>
                        <div className="flex flex-col gap-0.5">
                          <span className="text-muted-foreground">
                            Baseline error
                          </span>
                          <span className="break-words text-foreground">
                            {row.baseline?.error?.message ?? "None"}
                          </span>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function DiffTableSection(props: {
  baselineLabel: string;
  currentLabel: string;
  emptyText: string;
  rows: readonly RunInputDiffRow[];
  title: string;
}) {
  const { baselineLabel, currentLabel, emptyText, rows, title } = props;

  return (
    <section className="flex flex-col gap-2">
      <TemporalSectionLabel>{title}</TemporalSectionLabel>
      {rows.length === 0 ? (
        <p className="text-muted-foreground">{emptyText}</p>
      ) : (
        <div className="overflow-hidden rounded-md border border-border [&>*+*]:border-t [&>*+*]:border-border/60">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 bg-muted/30 px-3 py-1.5 font-medium text-muted-foreground">
            <span>Path</span>
            <span>{currentLabel}</span>
            <span>{baselineLabel}</span>
          </div>
          {rows.map((row) => (
            <div
              key={row.key}
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 px-3 py-1.5 font-mono"
            >
              <span className="truncate font-medium text-foreground">
                {row.key}
              </span>
              <span
                className={cn(
                  "truncate",
                  row.kind === "only-baseline" || row.kind === "not-comparable"
                    ? "text-muted-foreground"
                    : "text-destructive",
                )}
                title={
                  row.kind === "only-baseline" || row.kind === "not-comparable"
                    ? undefined
                    : JSON.stringify(row.current)
                }
              >
                {row.kind === "only-baseline"
                  ? "—"
                  : row.kind === "not-comparable"
                    ? "Encoded (not comparable)"
                    : JSON.stringify(row.current)}
              </span>
              <span
                className={cn(
                  "truncate",
                  row.kind === "only-current" || row.kind === "not-comparable"
                    ? "text-muted-foreground"
                    : "text-foreground",
                )}
                title={
                  row.kind === "only-current" || row.kind === "not-comparable"
                    ? undefined
                    : JSON.stringify(row.baseline)
                }
              >
                {row.kind === "only-current"
                  ? "—"
                  : row.kind === "not-comparable"
                    ? "Encoded (not comparable)"
                    : JSON.stringify(row.baseline)}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function SpanCell(props: { span?: TemporalExecutionDetail["spans"][number] }) {
  const { span } = props;

  if (!span) {
    return <span className="text-muted-foreground">Did not reach</span>;
  }

  const status = TEMPORAL_SPAN_STATUS[span.status];

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="truncate font-mono font-medium text-foreground">
        {span.userSummary ?? span.label}
      </span>
      <TemporalStatusBadge icon={status.icon} tone={status.tone}>
        {status.label}
      </TemporalStatusBadge>
      {span.attempt && span.attempt > 1 ? (
        <span className="font-mono text-2xs tabular-nums text-muted-foreground">
          ×{span.attempt}
        </span>
      ) : null}
      <span className="font-mono text-2xs tabular-nums text-muted-foreground">
        {formatDuration(span.durationMs)}
      </span>
    </div>
  );
}
