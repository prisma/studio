import type {
  TemporalExecutionDetail,
  TemporalNamespaceUsage,
  TemporalUsageSummary,
} from "./types";

/**
 * Temporal Cloud public list pricing (reference equivalent for economics comparison):
 * - $25 per 1,000,000 Actions
 * - $0.042 per GB-hour Active storage
 * - $0.00042 per GB-hour Retained storage
 */
export const TEMPORAL_CLOUD_USD_PER_MILLION_ACTIONS = 25;
export const TEMPORAL_CLOUD_USD_PER_ACTIVE_GB_HOUR = 0.042;
export const TEMPORAL_CLOUD_USD_PER_RETAINED_GB_HOUR = 0.00042;

/** Continue-As-New thresholds (`slate-temporal-next` compatibility/inventory.md). */
export const CONTINUE_AS_NEW_SUGGEST_EVENTS = 4_096;
export const CONTINUE_AS_NEW_SUGGEST_BYTES = 4 * 1024 * 1024;
export const HISTORY_HARD_CAP_EVENTS = 51_200;
export const HISTORY_HARD_CAP_BYTES = 50 * 1024 * 1024;

export interface RunPayloadHotspot {
  bytes: number;
  field: "input" | "output" | "error";
  label: string;
  sharePct: number;
  spanId: string;
}

export interface RunMeteringSummary {
  actionBreakdown: Array<{ count: number; kind: string; label: string }>;
  bytesHeadroomRatio: number;
  continueAsNewSuggested: boolean;
  eventsHeadroomRatio: number;
  isPartial: boolean;
  payloadHotspots: RunPayloadHotspot[];
  totalActions: number;
}

function approxJsonBytes(value: unknown): number {
  if (value === undefined) return 0;
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
}

const ACTION_LABELS: Record<string, string> = {
  activity: "Activities",
  activity_retry: "Activity Retries",
  child_workflow: "Child Workflows",
  continue_as_new: "Continue-As-New",
  local_activity: "Local Activities",
  search_attribute_upsert: "Search Attr Upserts",
  signal: "Signals",
  timer: "Timers",
  update_accepted: "Updates",
  workflow_start: "Workflow Start",
};

/**
 * Computes per-run billable Temporal Actions (following `docs/metering.md` §2),
 * top payload byte hotspots, and Continue-As-New headroom ratios from the
 * already-loaded execution detail (zero network calls).
 */
export function computeRunMetering(
  detail: TemporalExecutionDetail,
): RunMeteringSummary {
  const counts: Record<string, number> = {};
  const add = (kind: string, n = 1) => {
    if (n <= 0) return;
    counts[kind] = (counts[kind] ?? 0) + n;
  };
  const localActivityTasks = new Set<string>();

  for (const evt of detail.rawEvents) {
    switch (evt.eventType) {
      case "WorkflowExecutionStarted":
        add("workflow_start", 1);
        break;
      case "ActivityTaskScheduled":
        add("activity", 1);
        break;
      case "ActivityTaskStarted": {
        const attempt = Number(evt.attributes.attempt ?? 1);
        if (attempt > 1) {
          add("activity_retry", attempt - 1);
        }
        break;
      }
      case "TimerStarted":
        add("timer", 1);
        break;
      case "StartChildWorkflowExecutionInitiated":
        // Per Temporal Cloud metering, child start bills 1 action on parent + 1 on child.
        add("child_workflow", 2);
        break;
      case "WorkflowExecutionSignaled":
      case "SignalExternalWorkflowExecutionInitiated":
        add("signal", 1);
        break;
      case "WorkflowExecutionUpdateAccepted":
        add("update_accepted", 1);
        break;
      case "MarkerRecorded": {
        const markerName = String(evt.attributes.markerName ?? "");
        if (
          markerName === "core_local_activity" ||
          markerName === "LocalActivity"
        ) {
          // Temporal Cloud bills one action per Workflow Task completion that
          // records one or more local activity markers.
          const wftCompletedId = evt.attributes.workflowTaskCompletedEventId;
          const taskKey =
            wftCompletedId !== undefined &&
            wftCompletedId !== null &&
            String(wftCompletedId).trim() !== ""
              ? `wft:${String(wftCompletedId).trim()}`
              : `evt:${evt.eventId}`;
          if (!localActivityTasks.has(taskKey)) {
            localActivityTasks.add(taskKey);
            add("local_activity", 1);
          }
        }
        break;
      }
      case "UpsertWorkflowSearchAttributes":
        add("search_attribute_upsert", 1);
        break;
      case "WorkflowExecutionContinuedAsNew":
        add("continue_as_new", 1);
        break;
      default:
        break;
    }
  }

  // Also include in-flight activity retries that have not written ActivityTaskStarted yet.
  for (const pending of detail.execution.pendingActivities ?? []) {
    if (pending.attempt > 1) {
      add("activity_retry", pending.attempt - 1);
    }
  }

  const actionBreakdown = Object.entries(counts)
    .map(([kind, count]) => ({
      count,
      kind,
      label: ACTION_LABELS[kind] ?? kind,
    }))
    .sort((a, b) => b.count - a.count);

  const totalActions = actionBreakdown.reduce((sum, r) => sum + r.count, 0);

  // Measure top payload hotspots across spans.
  const candidates: Array<Omit<RunPayloadHotspot, "sharePct">> = [];
  for (const span of detail.spans) {
    const inBytes = approxJsonBytes(span.input);
    if (inBytes >= 256) {
      candidates.push({
        bytes: inBytes,
        field: "input",
        label: span.userSummary ?? span.label,
        spanId: span.id,
      });
    }
    const outBytes = approxJsonBytes(span.output);
    if (outBytes >= 256) {
      candidates.push({
        bytes: outBytes,
        field: "output",
        label: span.userSummary ?? span.label,
        spanId: span.id,
      });
    }
    const errBytes = approxJsonBytes(span.error);
    if (errBytes >= 512) {
      candidates.push({
        bytes: errBytes,
        field: "error",
        label: span.userSummary ?? span.label,
        spanId: span.id,
      });
    }
  }

  const denomBytes = Math.max(
    detail.execution.historySizeBytes || 0,
    candidates.reduce((sum, c) => sum + c.bytes, 0),
    1,
  );

  const payloadHotspots: RunPayloadHotspot[] = candidates
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 3)
    .map((c) => ({
      ...c,
      sharePct: Math.min(100, Math.round((c.bytes / denomBytes) * 100)),
    }));

  const eventsHeadroomRatio =
    detail.execution.historyLength / CONTINUE_AS_NEW_SUGGEST_EVENTS;
  const bytesHeadroomRatio =
    detail.execution.historySizeBytes / CONTINUE_AS_NEW_SUGGEST_BYTES;

  return {
    actionBreakdown,
    bytesHeadroomRatio,
    continueAsNewSuggested:
      eventsHeadroomRatio >= 0.5 || bytesHeadroomRatio >= 0.5,
    eventsHeadroomRatio,
    isPartial: Boolean(detail.historyTruncated),
    payloadHotspots,
    totalActions,
  };
}

/** Raw row shape returned by `slate-temporal-next`'s `GET /v1/usage`. */
export interface RawUsageRow {
  actions?: Record<string, number>;
  closed_byte_seconds?: number;
  namespace?: string;
  open_byte_seconds?: number;
  project_id?: string;
}

const BYTE_SECONDS_PER_GB_HOUR = 1e9 * 3600; // 3.6e12 (SI GB-hours)

export function estimateTemporalCloudCostUsd(args: {
  activeGbHours: number;
  retainedGbHours: number;
  totalActions: number;
}): number {
  const actionsUsd =
    (args.totalActions / 1_000_000) * TEMPORAL_CLOUD_USD_PER_MILLION_ACTIONS;
  const activeUsd = args.activeGbHours * TEMPORAL_CLOUD_USD_PER_ACTIVE_GB_HOUR;
  const retainedUsd =
    args.retainedGbHours * TEMPORAL_CLOUD_USD_PER_RETAINED_GB_HOUR;
  return Number((actionsUsd + activeUsd + retainedUsd).toFixed(4));
}

/**
 * Aggregates cumulative per-shard `/v1/usage` rows (including carried retired
 * shards) by `(project_id, namespace)`.
 */
export function aggregateClusterUsage(
  rows: readonly RawUsageRow[],
  atMs: number,
): TemporalUsageSummary {
  const byNs = new Map<
    string,
    {
      actions: Record<string, number>;
      closedByteSeconds: number;
      namespace: string;
      openByteSeconds: number;
      projectId: string;
    }
  >();

  for (const row of rows) {
    const projectId = row.project_id ?? "default";
    const namespace = row.namespace ?? "default";
    const key = `${projectId}\n${namespace}`;
    let entry = byNs.get(key);
    if (!entry) {
      entry = {
        actions: {},
        closedByteSeconds: 0,
        namespace,
        openByteSeconds: 0,
        projectId,
      };
      byNs.set(key, entry);
    }
    entry.openByteSeconds += Number(row.open_byte_seconds ?? 0);
    entry.closedByteSeconds += Number(row.closed_byte_seconds ?? 0);
    for (const [kind, rawCount] of Object.entries(row.actions ?? {})) {
      const count = Number(rawCount ?? 0);
      if (count > 0) {
        entry.actions[kind] = (entry.actions[kind] ?? 0) + count;
      }
    }
  }

  const namespaces: TemporalNamespaceUsage[] = Array.from(byNs.values())
    .map((entry) => {
      const totalActions = Object.values(entry.actions).reduce(
        (sum, n) => sum + n,
        0,
      );
      const activeGbHours = Number(
        (entry.openByteSeconds / BYTE_SECONDS_PER_GB_HOUR).toFixed(6),
      );
      const retainedGbHours = Number(
        (entry.closedByteSeconds / BYTE_SECONDS_PER_GB_HOUR).toFixed(6),
      );
      const estimatedTemporalCloudCostUsd = estimateTemporalCloudCostUsd({
        activeGbHours,
        retainedGbHours,
        totalActions,
      });
      return {
        actions: entry.actions,
        activeGbHours,
        estimatedTemporalCloudCostUsd,
        namespace: entry.namespace,
        projectId: entry.projectId,
        retainedGbHours,
        totalActions,
      };
    })
    .sort((a, b) => b.totalActions - a.totalActions);

  const totalActions = namespaces.reduce((sum, n) => sum + n.totalActions, 0);
  const totalActiveGbHours = Number(
    namespaces.reduce((sum, n) => sum + n.activeGbHours, 0).toFixed(6),
  );
  const totalRetainedGbHours = Number(
    namespaces.reduce((sum, n) => sum + n.retainedGbHours, 0).toFixed(6),
  );
  const totalEstimatedTemporalCloudCostUsd = estimateTemporalCloudCostUsd({
    activeGbHours: totalActiveGbHours,
    retainedGbHours: totalRetainedGbHours,
    totalActions,
  });

  return {
    atMs,
    namespaces,
    totalActions,
    totalActiveGbHours,
    totalEstimatedTemporalCloudCostUsd,
    totalRetainedGbHours,
  };
}
