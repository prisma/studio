import { ArrowUpRight, ChevronRight, Database, Waves } from "lucide-react";

import {
  type CorrelatedDatabaseEntity,
  formatPayloadPath,
  type TemporalGroupedSpan,
  type TemporalWorkflowExecution,
} from "@/data/temporal";
import { createUrl } from "@/ui/hooks/use-navigation";
import { cn } from "@/ui/lib/utils";

import { useOptionalStudio } from "../../context";
import {
  TEMPORAL_SPAN_STATUS,
  TemporalSectionLabel,
  TemporalSpanStatusIcon,
  WorkflowStatusIcon,
} from "./TemporalPrimitives";

interface RelatedChildEntry {
  caption: string;
  id: string;
  runId?: string;
  status: TemporalGroupedSpan["status"];
  workflowId?: string;
}

function childrenOf(
  execution: TemporalWorkflowExecution,
  spans: TemporalGroupedSpan[],
): RelatedChildEntry[] {
  const fromSpans: RelatedChildEntry[] = spans
    .filter((span) => span.kind === "child-workflow")
    .map((span) => ({
      caption: `Child · ${span.label.replace(/^Child: /, "")} · ${TEMPORAL_SPAN_STATUS[span.status].label}`,
      id: span.id,
      runId: span.childRunId,
      status: span.status,
      workflowId: span.childWorkflowId,
    }));

  const seenKeys = new Set(
    fromSpans.map((c) => `${c.workflowId ?? ""}\n${c.runId ?? ""}`),
  );

  // Merge pendingChildren from DescribeWorkflowExecution so children started in
  // the middle gap of a >2,000-event truncated history still appear.
  for (const pending of execution.pendingChildren ?? []) {
    const key = `${pending.workflowId}\n${pending.runId}`;
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    fromSpans.push({
      caption: `Child · ${pending.workflowType} · Running`,
      id: `pending-child-${pending.initiatedId}-${pending.runId}`,
      runId: pending.runId || undefined,
      status: "running",
      workflowId: pending.workflowId || undefined,
    });
  }

  return fromSpans;
}

/** The root of the tree, when it is neither this run nor its parent. */
function rootOf(execution: TemporalWorkflowExecution): string | undefined {
  return execution.rootWorkflowId &&
    execution.rootRunId !== execution.runId &&
    execution.rootRunId !== execution.parentRunId
    ? execution.rootWorkflowId
    : undefined;
}

function uniqueCorrelatedEntities(
  entities: readonly CorrelatedDatabaseEntity[],
): CorrelatedDatabaseEntity[] {
  const byRow = new Map<string, CorrelatedDatabaseEntity>();
  for (const entity of entities) {
    const key = `${entity.schema}.${entity.table}.${entity.column}=${entity.value}`;
    const existing = byRow.get(key);
    // Prefer a match with a jsonPath so the caption shows the exact payload field.
    if (!existing || (!existing.jsonPath && entity.jsonPath)) {
      byRow.set(key, entity);
    }
  }
  return Array.from(byRow.values());
}

/**
 * How many other Workflows the Related tab leads to: the root, the parent and
 * the Child Workflows. The other runs of the same Workflow ID are in the Runs tab.
 */
export function relatedRunCount(args: {
  correlatedEntities?: readonly CorrelatedDatabaseEntity[];
  execution: TemporalWorkflowExecution;
  spans: TemporalGroupedSpan[];
}): number {
  const { correlatedEntities = [], execution, spans } = args;

  return (
    (rootOf(execution) ? 1 : 0) +
    (execution.parentWorkflowId ? 1 : 0) +
    childrenOf(execution, spans).length +
    uniqueCorrelatedEntities(correlatedEntities).length
  );
}

/** One Workflow in the tree. Without `onOpen` it is the run on screen. */
function TreeRow(props: {
  caption: string;
  depth: number;
  icon?: React.ReactNode;
  onOpen?: () => void;
  title: string;
}) {
  const { caption, depth, icon, onOpen, title } = props;
  const content = (
    <>
      {icon}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-mono text-foreground">{title}</span>
        <span className="text-2xs text-muted-foreground">{caption}</span>
      </span>
      {onOpen ? (
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      ) : null}
    </>
  );
  const className = "flex w-full items-center gap-2 px-2.5 py-2 text-left";

  return (
    // The indent and the line at its left show which Workflow started which.
    <li
      className={cn(depth > 0 && "border-l border-border")}
      style={{ marginLeft: depth * 14 }}
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className={cn(
            className,
            "rounded-md hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
          )}
        >
          {content}
        </button>
      ) : (
        <div
          aria-current="true"
          className={cn(className, "rounded-md bg-muted/60")}
        >
          {content}
        </div>
      )}
    </li>
  );
}

/**
 * The Workflows that started each other: the root, the parent, this run, and
 * the Child Workflows it started, plus correlated Database rows & Streams.
 */
export function TemporalRelatedPanel(props: {
  correlatedEntities?: readonly CorrelatedDatabaseEntity[];
  execution: TemporalWorkflowExecution;
  onOpenExecution: (workflowId: string, runId?: string) => void;
  searchStreamName?: string;
  spans: TemporalGroupedSpan[];
  streamsUrl?: string;
}) {
  const {
    correlatedEntities = [],
    execution,
    onOpenExecution,
    searchStreamName,
    spans,
    streamsUrl,
  } = props;
  const uniqueEntities = uniqueCorrelatedEntities(correlatedEntities);
  const children = childrenOf(execution, spans);
  const studio = useOptionalStudio();
  const canViewTable = studio?.isViewAllowed
    ? studio.isViewAllowed("table")
    : true;
  const canViewStream = studio?.isViewAllowed
    ? studio.isViewAllowed("stream")
    : true;
  const visibleEntities = canViewTable ? uniqueEntities : [];
  const showStreamsLink = canViewStream && Boolean(streamsUrl);
  const root = rootOf(execution);
  const parent = execution.parentWorkflowId;
  const ownDepth = (root ? 1 : 0) + (parent ? 1 : 0);

  return (
    <div className="flex flex-col gap-5 text-xs" data-testid="temporal-related">
      <section className="flex flex-col gap-1.5">
        <TemporalSectionLabel>Parent and Child Workflows</TemporalSectionLabel>
        {!root && !parent && children.length === 0 ? (
          <p className="text-muted-foreground">
            No Workflow started this run, and it started no Child Workflow.
          </p>
        ) : (
          <>
            <ul
              className="flex flex-col gap-0.5"
              data-testid="temporal-related-tree"
            >
              {root ? (
                <TreeRow
                  caption="Root: started the first Workflow of this tree"
                  depth={0}
                  onOpen={() => onOpenExecution(root, execution.rootRunId)}
                  title={root}
                />
              ) : null}
              {parent ? (
                <TreeRow
                  caption="Parent: started this run"
                  depth={root ? 1 : 0}
                  onOpen={() => onOpenExecution(parent, execution.parentRunId)}
                  title={parent}
                />
              ) : null}
              <TreeRow
                caption={`This run · ${execution.workflowType}`}
                depth={ownDepth}
                icon={<WorkflowStatusIcon status={execution.status} />}
                title={execution.workflowId}
              />
              {children.map((child) => (
                <TreeRow
                  key={child.id}
                  caption={child.caption}
                  depth={ownDepth + 1}
                  icon={<TemporalSpanStatusIcon status={child.status} />}
                  onOpen={
                    child.workflowId
                      ? () => onOpenExecution(child.workflowId!, child.runId)
                      : undefined
                  }
                  title={child.workflowId ?? "Not started"}
                />
              ))}
            </ul>
            {children.length === 0 ? (
              <p className="text-2xs text-muted-foreground">
                This run started no Child Workflow.
              </p>
            ) : null}
          </>
        )}
      </section>

      {visibleEntities.length > 0 || showStreamsLink ? (
        <section
          className="flex flex-col gap-2 border-t border-border pt-4"
          data-testid="temporal-correlated-data"
        >
          <TemporalSectionLabel>
            Correlated Data &amp; Streams
          </TemporalSectionLabel>
          <ul className="flex flex-col gap-1">
            {visibleEntities.map((entity) => {
              const filter = JSON.stringify({
                after: "and",
                filters: [
                  {
                    after: "and",
                    column: entity.column,
                    id: `temporal-entity-${entity.column}`,
                    kind: "ColumnFilter",
                    operator: entity.operator,
                    value: entity.value,
                  },
                ],
                id: "temporal-entity-group",
                kind: "FilterGroup",
              });
              const href = createUrl({
                filterParam: filter,
                schemaParam: entity.schema,
                tableParam: entity.table,
                viewParam: "table",
              });
              const formattedPath = entity.jsonPath
                ? formatPayloadPath(entity.jsonPath)
                : undefined;
              const matchedFromLabel = formattedPath
                ? formattedPath.startsWith("[")
                  ? `${entity.source}${formattedPath}`
                  : `${entity.source}.${formattedPath}`
                : entity.source;
              return (
                <li
                  key={`${entity.schema}.${entity.table}.${entity.column}=${entity.value}`}
                >
                  <a
                    href={href}
                    className="flex items-center gap-2 rounded-md border border-border/70 px-2.5 py-2 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <Database
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate font-mono text-foreground">
                        {entity.schema}.{entity.table}.{entity.column} ={" "}
                        {entity.value}
                      </span>
                      <span className="text-2xs text-muted-foreground">
                        Matched from {matchedFromLabel}
                      </span>
                    </span>
                    <ArrowUpRight
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                  </a>
                </li>
              );
            })}
            {showStreamsLink ? (
              <li>
                <a
                  href={createUrl({
                    searchParam: execution.workflowId,
                    ...(searchStreamName
                      ? { streamParam: searchStreamName }
                      : {}),
                    viewParam: "stream",
                  })}
                  className="flex items-center gap-2 rounded-md border border-border/70 px-2.5 py-2 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <Waves
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate font-mono text-foreground">
                      Search Streams for {execution.workflowId}
                    </span>
                    <span className="text-2xs text-muted-foreground">
                      Inspect matching Durable Streams / WAL events
                    </span>
                  </span>
                  <ArrowUpRight
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                </a>
              </li>
            ) : null}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
