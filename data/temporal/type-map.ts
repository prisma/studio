import { formatTimerLength } from "./history-grouping";
import type {
  TemporalExecutionDetail,
  TemporalGroupedSpan,
  TemporalHistoryEvent,
  TemporalRunRef,
  TemporalTypeMap,
  TemporalTypeMapEdge,
  TemporalTypeMapMessage,
  TemporalTypeMapNode,
  TemporalTypeMapResponse,
  TemporalWorkflowExecution,
} from "./types";

/**
 * The Worker version that started a run, separated by kind and parts so legacy
 * Build IDs such as `"orders:v2"` or `"unversioned"` cannot collide with
 * deployment versions or runs without a Build ID.
 */
export interface TemporalRunVersion {
  buildId: string;
  /** Unambiguous grouping key combining version kind and component parts. */
  key: string;
  kind: "deployment" | "deployment-version" | "legacy";
  /** Display label for the UI (e.g. `billing:v2` or `v1`). */
  label: string;
  name?: string;
}

/**
 * Extracts the structured Worker version that started a run from its first
 * `WorkflowTaskCompleted` event (`deploymentVersion`, `deployment`,
 * `workerVersion` or `workerVersionStamp`).
 */
export function extractRunVersion(
  rawEvents: readonly TemporalHistoryEvent[],
): TemporalRunVersion | undefined {
  for (const event of rawEvents) {
    if (event.eventType !== "WorkflowTaskCompleted") {
      continue;
    }

    const attrs = event.attributes as {
      deployment?: { buildId?: unknown; seriesName?: unknown };
      deploymentVersion?: { buildId?: unknown; deploymentName?: unknown };
      workerVersion?: { buildId?: unknown };
      workerVersionStamp?: { buildId?: unknown };
    };
    const depVersion = attrs.deploymentVersion;
    if (typeof depVersion?.buildId === "string" && depVersion.buildId) {
      const name =
        typeof depVersion.deploymentName === "string" &&
        depVersion.deploymentName
          ? depVersion.deploymentName
          : undefined;
      return {
        buildId: depVersion.buildId,
        key: JSON.stringify([
          "deployment-version",
          name ?? "",
          depVersion.buildId,
        ]),
        kind: "deployment-version",
        label: name ? `${name}:${depVersion.buildId}` : depVersion.buildId,
        ...(name ? { name } : {}),
      };
    }

    const dep = attrs.deployment;
    if (typeof dep?.buildId === "string" && dep.buildId) {
      const name =
        typeof dep.seriesName === "string" && dep.seriesName
          ? dep.seriesName
          : undefined;
      return {
        buildId: dep.buildId,
        key: JSON.stringify(["deployment", name ?? "", dep.buildId]),
        kind: "deployment",
        label: name ? `${name}:${dep.buildId}` : dep.buildId,
        ...(name ? { name } : {}),
      };
    }

    const stamp = attrs.workerVersion ?? attrs.workerVersionStamp;
    if (typeof stamp?.buildId === "string" && stamp.buildId) {
      return {
        buildId: stamp.buildId,
        key: JSON.stringify(["legacy", stamp.buildId]),
        kind: "legacy",
        label: stamp.buildId,
      };
    }

    return undefined;
  }

  return undefined;
}

/** Grouping key for a run's Worker version, keeping unversioned runs distinct from legacy `"unversioned"`. */
export function runVersionKey(version: TemporalRunVersion | undefined): string {
  return version?.key ?? JSON.stringify(["unversioned"]);
}

/**
 * The Worker Build ID label that started a run: the first one recorded on its
 * `WorkflowTaskCompleted` events (`deploymentVersion`, `deployment`,
 * `workerVersion` or `workerVersionStamp`). A run keeps the steps of the code
 * that started it, even after a newer Worker takes it over.
 */
export function extractRunBuildId(
  rawEvents: readonly TemporalHistoryEvent[],
): string | undefined {
  return extractRunVersion(rawEvents)?.label;
}

export { formatTimerLength };

export const TYPE_MAP_START_ID = "start";

/** With more distinct unnamed Timers than this, a type's unnamed Timers are one step. */
const MAX_TIMER_STEPS = 4;
const MAX_EXAMPLE_RUNS = 5;
/**
 * An Activity with more distinct summaries than this in the sample is one
 * node: its summaries name single executions (an order ID), not business steps.
 */
export const MAX_SUMMARIES_PER_STEP = 6;
/** The result fields that can name a business outcome, in the order they are tried. */
const OUTCOME_FIELDS = ["outcome", "status", "stage"] as const;
const MAX_OUTCOMES = 5;
const MAX_OUTCOME_LENGTH = 40;

type RunForTypeMap = Pick<TemporalExecutionDetail, "execution" | "spans"> &
  Partial<Pick<TemporalExecutionDetail, "historyTruncated" | "result">>;

/** How the spans of runs become nodes; stored on a diagram, so one run is drawn the same way. */
interface TypeMapRules {
  legacySplitIds?: boolean;
  legacyTimerIds?: boolean;
  outcomeField?: string;
  splitSteps: Set<string>;
  timersMerged: boolean;
}

function rulesOf(
  map: Pick<TemporalTypeMap, "outcomeField" | "splitSteps" | "timersMerged"> &
    Partial<Pick<TemporalTypeMap, "nodes">>,
): TypeMapRules {
  const nodes = map.nodes ?? [];
  const legacyTimerIds = nodes.some(
    (node) =>
      node.kind === "timer" &&
      node.id !== "timer:Timer" &&
      !node.id.startsWith("timer:summary:") &&
      !node.id.startsWith("timer:ms:"),
  );
  const legacySplitIds = nodes.some(
    (node) => Boolean(node.implementation) && !node.id.startsWith("split:"),
  );

  return {
    ...(legacySplitIds ? { legacySplitIds: true } : {}),
    ...(legacyTimerIds ? { legacyTimerIds: true } : {}),
    ...(map.outcomeField ? { outcomeField: map.outcomeField } : {}),
    // A diagram from an older server has no split steps.
    splitSteps: new Set(map.splitSteps ?? []),
    timersMerged: map.timersMerged,
  };
}

function edgeKey(from: string, to: string): string {
  return JSON.stringify([from, to]);
}

function edgeIdFor(from: string, to: string): string {
  return from.includes("\n") || to.includes("\n")
    ? edgeKey(from, to)
    : `${from}\n${to}`;
}

function isStep(span: TemporalGroupedSpan): boolean {
  return span.kind !== "workflow" && span.kind !== "workflow-task";
}

/** A Signal or an Update: something a run receives, not a step it takes. */
function isMessage(span: TemporalGroupedSpan): boolean {
  return span.kind === "signal" || span.kind === "update";
}

function isFlowStep(span: TemporalGroupedSpan): boolean {
  return isStep(span) && !isMessage(span);
}

/** A summary on one line, so it can be part of an ID. */
/** The summary the Workflow code gave a span, with its whitespace collapsed. */
export function summaryOf(span: TemporalGroupedSpan): string | undefined {
  const text = span.userSummary?.replace(/\s+/g, " ").trim();

  return text ? text : undefined;
}

/**
 * What tells one Timer of a Workflow from another: the summary the Workflow
 * code gave it, or the time it waits. A Timer's own ID is a sequence number.
 */
export function timerLabel(span: TemporalGroupedSpan): string {
  return (
    summaryOf(span) ??
    (span.timerMs ? `Timer ${formatTimerLength(span.timerMs)}` : "Timer")
  );
}

/** The node of an Activity or Child Workflow before any split by summary. */
function baseStepId(span: TemporalGroupedSpan): string {
  return `${span.kind}:${span.label}`;
}

/** The step of a diagram that a span of a run belongs to. */
function stepOf(
  span: TemporalGroupedSpan,
  rules: TypeMapRules,
): { id: string; implementation?: string; label: string } {
  if (span.kind === "timer") {
    const summary = summaryOf(span);

    if (summary !== undefined) {
      return {
        id: rules.legacyTimerIds
          ? `timer:${summary}`
          : `timer:summary:${summary}`,
        label: summary,
      };
    }

    if (rules.timersMerged) {
      return { id: "timer:Timer", label: "Timer" };
    }

    const label = timerLabel(span);

    if (span.timerMs) {
      return {
        id: rules.legacyTimerIds
          ? `timer:${label}`
          : `timer:ms:${span.timerMs}`,
        label,
      };
    }

    return { id: "timer:Timer", label: "Timer" };
  }

  const summary = summaryOf(span);
  const base = baseStepId(span);

  if (summary && rules.splitSteps.has(base)) {
    return {
      id: rules.legacySplitIds
        ? `${base}:${summary}`
        : `split:${span.kind}:${encodeURIComponent(span.label)}:${encodeURIComponent(summary)}`,
      implementation: span.label.replace(/^Child: /, ""),
      label: summary,
    };
  }

  return { id: base, label: span.label };
}

/** The end node of a closed run: its status, and its business outcome when the diagram splits by one. */
function endOf(
  run: RunForTypeMap,
  rules: TypeMapRules,
): { id: string; outcome?: string } {
  const { status } = run.execution;
  const outcome =
    status === "Completed" && rules.outcomeField
      ? outcomeValue(run.result, rules.outcomeField)
      : undefined;

  return outcome
    ? { id: `end:${status}:${outcome}`, outcome }
    : { id: `end:${status}` };
}

/**
 * How a run's result says it ended: the first of `outcome`, `status` and
 * `stage` that holds a short string.
 */
export function resultOutcome(
  result: unknown,
): { field: string; value: string } | undefined {
  for (const field of OUTCOME_FIELDS) {
    const value = outcomeValue(result, field);

    if (value) {
      return { field, value };
    }
  }

  return undefined;
}

function outcomeValue(result: unknown, field: string): string | undefined {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return undefined;
  }

  const value = (result as Record<string, unknown>)[field];

  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_OUTCOME_LENGTH &&
    !/\s{2,}|\n/.test(value)
    ? value
    : undefined;
}

/** The rules a sample of runs is drawn with. */
function rulesFor(runs: RunForTypeMap[]): TypeMapRules {
  const unnamedTimers = new Set<string>();
  const summaries = new Map<string, Set<string>>();

  for (const run of runs) {
    for (const span of run.spans) {
      if (span.kind === "timer") {
        if (!summaryOf(span)) {
          unnamedTimers.add(span.timerMs ? `ms:${span.timerMs}` : "unnamed");
        }
      } else if (isFlowStep(span)) {
        const summary = summaryOf(span);

        if (summary) {
          const base = baseStepId(span);
          const set = summaries.get(base) ?? new Set<string>();

          set.add(summary);
          summaries.set(base, set);
        }
      }
    }
  }

  const completed = runs.filter((run) => run.execution.status === "Completed");
  const outcomeField = OUTCOME_FIELDS.find((field) => {
    const values = completed
      .map((run) => outcomeValue(run.result, field))
      .filter((value): value is string => value !== undefined);
    const distinct = new Set(values).size;

    // Most completed runs name an outcome, and there are a few outcomes to tell apart.
    return (
      values.length * 2 >= completed.length &&
      distinct >= 2 &&
      distinct <= MAX_OUTCOMES
    );
  });

  return {
    ...(outcomeField ? { outcomeField } : {}),
    splitSteps: new Set(
      [...summaries]
        .filter(([, set]) => set.size <= MAX_SUMMARIES_PER_STEP)
        .map(([base]) => base),
    ),
    timersMerged: unnamedTimers.size > MAX_TIMER_STEPS,
  };
}

function median(values: number[]): number | undefined {
  if (values.length === 0) {
    return undefined;
  }

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/**
 * The step a run was at when a span started: the step open then (the latest
 * to start), or else the last one that had ended. Null before the first step.
 */
function stepAtStart(
  steps: Array<{ end: number; id: string; start: number }>,
  start: number,
): string | null {
  let latestOpen: { end: number; id: string; start: number } | null = null;
  let latestClosed: { end: number; id: string; start: number } | null = null;

  for (const step of steps) {
    if (step.start < start && step.end > start) {
      latestOpen = step;
    } else if (
      step.end < start &&
      (!latestClosed || step.end >= latestClosed.end)
    ) {
      latestClosed = step;
    }
  }

  return (latestOpen ?? latestClosed)?.id ?? null;
}

/**
 * Draws one diagram of a Workflow Type from the histories of several of its
 * runs. Temporal stores no definition of a Workflow, so the steps and their
 * order are the ones these runs took.
 *
 * A step is every execution of one Activity Type, Child Workflow Type or
 * Timer, or of one summary of it: an Activity called for several business
 * steps, such as four different emails, is a node per summary. Signals and
 * Updates are inputs, not steps: they are listed on the step the run was at
 * when they arrived. Step B follows step A when A ended before B started and
 * no other step ran wholly between them. Two steps that ran at the same time
 * therefore both follow the step before them, and neither follows the other.
 * The order is that of the history's event IDs, which is exact where clock
 * times of the same millisecond are not.
 */
export function buildTypeMap(
  runs: RunForTypeMap[],
  options: {
    /** The rules of a diagram that exists already, to draw one run the same way. */
    rules?: TypeMapRules;
  } = {},
): TemporalTypeMap {
  const rules = options.rules ?? rulesFor(runs);
  const nodes = new Map<
    string,
    TemporalTypeMapNode & {
      durations: number[];
      /** Runs that received each Signal or Update while at this step. */
      messageRuns: Map<string, TemporalTypeMapMessage>;
      order: number;
      /** How often each summary text was given to the step. */
      summaries: Map<string, number>;
    }
  >();
  const edges = new Map<string, TemporalTypeMapEdge>();
  const during = new Map<
    string,
    { at: string; runCount: number; starts: string }
  >();
  const messages = new Map<string, TemporalTypeMapMessage>();
  const statusCounts: TemporalTypeMap["statusCounts"] = {};
  const nodeOf = (
    id: string,
    kind: TemporalTypeMapNode["kind"],
    label: string,
    order: number,
  ) => {
    let node = nodes.get(id);

    if (!node) {
      node = {
        durations: [],
        failedRunCount: 0,
        failedRuns: [],
        id,
        kind,
        label,
        messageRuns: new Map(),
        order,
        retriedRunCount: 0,
        runCount: 0,
        spanCount: 0,
        summaries: new Map(),
        waitingRunCount: 0,
        waitingRuns: [],
      };
      nodes.set(id, node);
    }

    node.order = Math.min(node.order, order);

    return node;
  };
  const addExample = (list: TemporalRunRef[], ref: TemporalRunRef) => {
    if (list.length < MAX_EXAMPLE_RUNS) {
      list.push(ref);
    }
  };

  nodeOf(TYPE_MAP_START_ID, "start", "Start", -1).runCount = runs.length;

  for (const run of runs) {
    const { status } = run.execution;
    const ref = {
      runId: run.execution.runId,
      workflowId: run.execution.workflowId,
    };
    const isOpen = status === "Running" || status === "Paused";
    const steps = run.spans
      .filter(isFlowStep)
      .map((span) => ({
        ...stepOf(span, rules),
        end: span.closedEventId ?? Number.POSITIVE_INFINITY,
        span,
        start: span.startedEventId,
      }))
      .sort((a, b) => a.start - b.start);
    const runEdges = new Map<string, { from: string; to: string }>();
    const runDuring = new Map<string, { at: string; starts: string }>();
    const runMessages = new Set<string>();
    const runMessagesAt = new Set<string>();
    const followed = new Set<number>();
    const seen = new Set<string>();
    const failed = new Set<string>();
    const retried = new Set<string>();
    const addEdge = (from: string, to: string) => {
      // A step that follows itself is a repeat of the step, not a path.
      if (from !== to) {
        const key = edgeKey(from, to);

        if (!runEdges.has(key)) {
          runEdges.set(key, { from, to });
        }
      }
    };
    const addDuring = (at: string, starts: string) => {
      if (at !== starts) {
        const key = edgeKey(at, starts);

        if (!runDuring.has(key)) {
          runDuring.set(key, { at, starts });
        }
      }
    };

    statusCounts[status] = (statusCounts[status] ?? 0) + 1;

    // Indices of closed steps sorted by close event ID for event-order sweep.
    const closedOrder: number[] = [];

    for (let i = 0; i < steps.length; i++) {
      if (Number.isFinite(steps[i]!.end)) {
        closedOrder.push(i);
      }
    }

    closedOrder.sort((a, b) => steps[a]!.end - steps[b]!.end);

    const closedQueue: number[] = [];
    let closePtr = 0;
    let eligibleHead = 0;
    let maxClosedStart = Number.NEGATIVE_INFINITY;
    const openIndices = new Set<number>();
    let openClosePtr = 0;
    let openAddPtr = 0;

    steps.forEach((step, index) => {
      const node = nodeOf(step.id, step.span.kind as never, step.label, index);

      if (step.implementation) {
        node.implementation = step.implementation;
      }

      node.spanCount++;
      seen.add(step.id);

      const summary = summaryOf(step.span);

      if (step.span.kind !== "timer" && summary) {
        node.summaries.set(summary, (node.summaries.get(summary) ?? 0) + 1);
      }

      if (step.span.closedEventId !== undefined) {
        node.durations.push(step.span.durationMs);
      }

      if (step.span.status === "failed" || step.span.status === "timed-out") {
        failed.add(step.id);
      }

      if ((step.span.attempt ?? 1) > 1) {
        retried.add(step.id);
      }

      // Advance closed predecessors strictly before `step.start`.
      while (
        closePtr < closedOrder.length &&
        steps[closedOrder[closePtr]!]!.end < step.start
      ) {
        const closedIdx = closedOrder[closePtr]!;

        closedQueue.push(closedIdx);
        if (steps[closedIdx]!.start > maxClosedStart) {
          maxClosedStart = steps[closedIdx]!.start;
        }
        closePtr++;
      }

      // Prune predecessors that ended strictly before the latest-started prior step.
      while (
        eligibleHead < closedQueue.length &&
        steps[closedQueue[eligibleHead]!]!.end < maxClosedStart
      ) {
        eligibleHead++;
      }

      if (closedQueue.length === 0) {
        addEdge(TYPE_MAP_START_ID, step.id);
      } else {
        for (let k = eligibleHead; k < closedQueue.length; k++) {
          const beforeIndex = closedQueue[k]!;

          followed.add(beforeIndex);
          addEdge(steps[beforeIndex]!.id, step.id);
        }
      }

      // Track spans open at `step.start` (started before and ending after).
      while (
        openClosePtr < closedOrder.length &&
        steps[closedOrder[openClosePtr]!]!.end <= step.start
      ) {
        openIndices.delete(closedOrder[openClosePtr]!);
        openClosePtr++;
      }

      while (
        openAddPtr < steps.length &&
        steps[openAddPtr]!.start < step.start
      ) {
        if (steps[openAddPtr]!.end > step.start) {
          openIndices.add(openAddPtr);
        }
        openAddPtr++;
      }

      for (const openIdx of openIndices) {
        addDuring(steps[openIdx]!.id, step.id);
      }
    });

    // Signals and Updates: counted once per run, and on the step the run was at.
    for (const span of run.spans.filter(isMessage)) {
      const kind = span.kind as TemporalTypeMapMessage["kind"];
      const name = span.label.replace(/^(?:Signal|Update): /, "");
      const key = JSON.stringify([kind, name]);
      const at = stepAtStart(steps, span.startedEventId) ?? TYPE_MAP_START_ID;

      if (!runMessages.has(key)) {
        runMessages.add(key);
        const total = messages.get(key) ?? { kind, name, runCount: 0 };

        total.runCount++;
        messages.set(key, total);
      }

      const atKey = JSON.stringify([at, kind, name]);

      if (!runMessagesAt.has(atKey)) {
        runMessagesAt.add(atKey);
        const node = nodes.get(at);

        if (node) {
          const onNode = node.messageRuns.get(key) ?? {
            kind,
            name,
            runCount: 0,
          };

          onNode.runCount++;
          node.messageRuns.set(key, onNode);
        }
      }
    }

    const last = steps.filter((_, index) => !followed.has(index));

    if (isOpen) {
      // An open run is at its genuinely open steps, or else the single step
      // that closed last (greatest close event ID).
      const open = last.filter((step) => step.end === Number.POSITIVE_INFINITY);
      let currentSteps: typeof last;

      if (open.length > 0) {
        currentSteps = open;
      } else if (last.length > 0) {
        let latestClosed = last[0]!;

        for (let i = 1; i < last.length; i++) {
          if (last[i]!.end > latestClosed.end) {
            latestClosed = last[i]!;
          }
        }

        currentSteps = [latestClosed];
      } else {
        currentSteps = [];
      }

      const at = new Set(currentSteps.map((step) => step.id));

      for (const id of at.size > 0 ? at : [TYPE_MAP_START_ID]) {
        const node = nodes.get(id)!;

        node.waitingRunCount++;
        addExample(node.waitingRuns, ref);
      }
    } else {
      const endAt = endOf(run, rules);
      const end = nodeOf(endAt.id, "end", status, Number.MAX_SAFE_INTEGER);

      end.status = status;

      if (endAt.outcome) {
        end.outcome = endAt.outcome;
      }

      end.runCount++;

      // Omit inferred terminal edges when the end of the run's history was not read.
      if (!run.historyTruncated) {
        for (const step of last) {
          addEdge(step.id, endAt.id);
        }

        if (steps.length === 0) {
          addEdge(TYPE_MAP_START_ID, endAt.id);
        }
      }
    }

    for (const id of seen) {
      const node = nodes.get(id)!;

      node.runCount++;

      if (failed.has(id)) {
        node.failedRunCount++;
        addExample(node.failedRuns, ref);
      }

      if (retried.has(id)) {
        node.retriedRunCount++;
      }
    }

    for (const [key, pair] of runDuring) {
      const existing = during.get(key) ?? {
        at: pair.at,
        runCount: 0,
        starts: pair.starts,
      };

      existing.runCount++;
      during.set(key, existing);
    }

    for (const [key, pair] of runEdges) {
      const edge = edges.get(key) ?? {
        from: pair.from,
        id: edgeIdFor(pair.from, pair.to),
        runCount: 0,
        to: pair.to,
      };

      edge.runCount++;
      edges.set(key, edge);
    }
  }

  const byRuns = (a: TemporalTypeMapMessage, b: TemporalTypeMapMessage) =>
    b.runCount - a.runCount || a.name.localeCompare(b.name);

  return {
    during: [...during.values()],
    edges: [...edges.values()],
    ...(messages.size > 0
      ? { messages: [...messages.values()].sort(byRuns) }
      : {}),
    nodes: [...nodes.values()]
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .map(({ durations, messageRuns, order: _order, summaries, ...node }) => ({
        ...node,
        ...(messageRuns.size > 0
          ? { messages: [...messageRuns.values()].sort(byRuns) }
          : {}),
        ...(summaries.size > 0
          ? {
              summary: [...summaries].sort(
                (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
              )[0]![0],
            }
          : {}),
        ...(durations.length > 0
          ? { medianDurationMs: median(durations) }
          : {}),
      })),
    ...(rules.outcomeField ? { outcomeField: rules.outcomeField } : {}),
    runCount: runs.length,
    splitSteps: [...rules.splitSteps].sort(),
    statusCounts,
    timersMerged: rules.timersMerged,
  };
}

/** Where one run is on the diagram of its Workflow Type. */
export interface TypeMapRunPath {
  /** The arrows this run took, by the `id` of the diagram's edges. */
  edgeIds: string[];
  /** The steps this run took, by the `id` of the diagram's nodes. */
  steps: Record<
    string,
    {
      /** The first span of this run that is open at the step now. */
      openSpan?: TemporalGroupedSpan;
      /** All spans of this run that are open at the step now. */
      openSpans?: TemporalGroupedSpan[];
      state: "done" | "failed" | "now";
      /** How often the run took the step. */
      times: number;
    }
  >;
  /** Steps of this run that the diagram does not have: no sampled run took them. */
  unknownStepCount: number;
}

/**
 * Finds the steps and arrows of a diagram that one run took. The run is drawn
 * by the same rules as the diagram, so its steps have the same IDs.
 */
export function runPathOnTypeMap(
  run: RunForTypeMap,
  map: Pick<
    TemporalTypeMap,
    "nodes" | "outcomeField" | "splitSteps" | "timersMerged"
  >,
): TypeMapRunPath {
  const rules = rulesOf(map);
  const own = buildTypeMap([run], { rules });
  const known = new Set(map.nodes.map((node) => node.id));
  const path: TypeMapRunPath = { edgeIds: [], steps: {}, unknownStepCount: 0 };

  for (const node of own.nodes) {
    if (!known.has(node.id)) {
      path.unknownStepCount++;
      continue;
    }

    const openSpans =
      node.waitingRunCount > 0
        ? run.spans.filter(
            (span) =>
              span.closedEventId === undefined &&
              isFlowStep(span) &&
              stepOf(span, rules).id === node.id,
          )
        : [];

    path.steps[node.id] = {
      openSpan: openSpans[0],
      ...(openSpans.length > 0 ? { openSpans } : {}),
      state:
        node.waitingRunCount > 0
          ? "now"
          : node.failedRunCount > 0
            ? "failed"
            : "done",
      times: node.kind === "start" || node.kind === "end" ? 1 : node.spanCount,
    };
  }

  path.edgeIds = own.edges.map((edge) => edge.id);

  return path;
}

const fullRunPathCache = new WeakMap<
  RunForTypeMap,
  WeakMap<object, TypeMapRunPath>
>();

function cachedRunPathOnTypeMap(
  run: RunForTypeMap,
  map: Pick<
    TemporalTypeMap,
    "nodes" | "outcomeField" | "splitSteps" | "timersMerged"
  >,
): TypeMapRunPath {
  let byMap = fullRunPathCache.get(run);
  const cached = byMap?.get(map);

  if (cached) {
    return cached;
  }

  const built = runPathOnTypeMap(run, map);

  if (!byMap) {
    byMap = new WeakMap();
    fullRunPathCache.set(run, byMap);
  }

  byMap.set(map, built);

  return built;
}

/**
 * The spans of a run that are steps of its history, in the order they started:
 * the run page steps through these, Signals and Updates included.
 */
export function runSteps(run: RunForTypeMap): TemporalGroupedSpan[] {
  return run.spans
    .filter(isStep)
    .sort((a, b) => a.startedEventId - b.startedEventId);
}

/** A step that can follow the step a run is at. */
export interface TypeMapNextStep {
  /** True when this run went there next. */
  isTaken: boolean;
  /** How many sampled runs took the step the run is at. */
  ofRuns: number;
  /** How many of them went here next. */
  runCount: number;
}

/** Where a run was on the diagram at one step of its history. */
export interface TypeMapRunMoment extends TypeMapRunPath {
  /** Steps the run takes after this moment, by node ID. */
  laterStepIds: string[];
  /**
   * The steps that can follow the step the run is at, by node ID: the steps
   * that sampled runs took next, and the one this run took.
   */
  next: Record<string, TypeMapNextStep>;
  /** The arrows from the step the run is at to those steps. */
  nextEdgeIds: string[];
  /** The arrows from the step(s) the run is at that this run actually took next. */
  takenNextEdgeIds: string[];
}

/**
 * Where a run was on the diagram when its step number `position` started, or
 * where it is at the end of its history when `position` is null. At an
 * earlier step, the steps that had not started yet are left out and a step
 * that was still open counts as open, so the diagram shows that moment.
 */
export function runMomentOnTypeMap(
  run: RunForTypeMap,
  map: Pick<
    TemporalTypeMap,
    | "during"
    | "edges"
    | "nodes"
    | "outcomeField"
    | "splitSteps"
    | "timersMerged"
  >,
  position: number | null,
): TypeMapRunMoment {
  const rules = rulesOf(map);
  const steps = runSteps(run);
  const full = cachedRunPathOnTypeMap(run, map);
  const isAtEnd = position === null || position >= steps.length;
  const cursor = isAtEnd ? null : steps[position]!.startedEventId;
  const path =
    cursor === null
      ? full
      : runPathOnTypeMap(
          {
            execution: { ...run.execution, status: "Running" },
            spans: run.spans
              .filter((span) => span.startedEventId <= cursor)
              .map((span) =>
                span.closedEventId === undefined || span.closedEventId <= cursor
                  ? span
                  : // It closed later, so at this moment it is open.
                    {
                      ...span,
                      closedEventId: undefined,
                      error: undefined,
                      status: "running" as const,
                    },
              ),
          },
          map,
        );
  const isOpen =
    run.execution.status === "Running" || run.execution.status === "Paused";
  // What the run did next: the next real step (not a Signal or an Update), or how it closed.
  const nextStep = isAtEnd
    ? undefined
    : steps.slice(position + 1).find(isFlowStep);
  const takenNextId = isAtEnd
    ? undefined
    : nextStep
      ? stepOf(nextStep, rules).id
      : isOpen || run.historyTruncated
        ? undefined
        : endOf(run, rules).id;
  const nodes = new Map(map.nodes.map((node) => [node.id, node]));
  const nowIds = Object.entries(path.steps)
    .filter(([, step]) => step.state === "now")
    .map(([id]) => id);
  const next: TypeMapRunMoment["next"] = {};
  const nextEdgeIds: string[] = [];
  const takenNextEdgeIds: string[] = [];

  // Identify which current node(s) in `nowIds` actually preceded `takenNextId`
  // in this run so parallel open branches do not all highlight as taken.
  const takenFromIds = new Set<string>();

  if (takenNextId !== undefined && nowIds.length > 0) {
    if (nextStep) {
      const priorFlowSteps = run.spans
        .filter(
          (span) =>
            isFlowStep(span) &&
            span.closedEventId !== undefined &&
            span.closedEventId < nextStep.startedEventId,
        )
        .map((span) => ({
          end: span.closedEventId!,
          id: stepOf(span, rules).id,
          start: span.startedEventId,
        }));

      if (priorFlowSteps.length === 0) {
        if (nowIds.includes(TYPE_MAP_START_ID)) {
          takenFromIds.add(TYPE_MAP_START_ID);
        }
      } else {
        let latestStart = Number.NEGATIVE_INFINITY;

        for (const s of priorFlowSteps) {
          if (s.start > latestStart) {
            latestStart = s.start;
          }
        }

        for (const s of priorFlowSteps) {
          if (s.end >= latestStart && nowIds.includes(s.id)) {
            takenFromIds.add(s.id);
          }
        }
      }
    } else {
      const fullEdgeIdSet = new Set(full.edgeIds);

      for (const edge of map.edges) {
        if (
          nowIds.includes(edge.from) &&
          edge.to === takenNextId &&
          (fullEdgeIdSet.has(edge.id) ||
            fullEdgeIdSet.has(edgeIdFor(edge.from, edge.to)))
        ) {
          takenFromIds.add(edge.from);
        }
      }
    }
  }

  // A closed run at the end of its history has no next step.
  if (!isAtEnd || isOpen) {
    for (const edge of map.edges) {
      if (!nowIds.includes(edge.from) || nowIds.includes(edge.to)) {
        continue;
      }

      const known = next[edge.to];

      nextEdgeIds.push(edge.id);

      if (edge.to === takenNextId && takenFromIds.has(edge.from)) {
        takenNextEdgeIds.push(edge.id);
      }

      if (!known || edge.runCount > known.runCount) {
        next[edge.to] = {
          isTaken: edge.to === takenNextId,
          ofRuns: nodes.get(edge.from)?.runCount ?? edge.runCount,
          runCount: edge.runCount,
        };
      }
    }

    // A step that sampled runs started while this one was open can also come
    // next: allow a repeated occurrence when it is the actual `takenNextId`.
    for (const pair of map.during) {
      if (
        nowIds.includes(pair.at) &&
        (!(pair.starts in path.steps) || pair.starts === takenNextId) &&
        !(pair.starts in next)
      ) {
        next[pair.starts] = {
          isTaken: pair.starts === takenNextId,
          ofRuns: nodes.get(pair.at)?.runCount ?? pair.runCount,
          runCount: pair.runCount,
        };
      }
    }

    // Consecutive repeats (e.g. Charge -> Charge) have no self-edge in the
    // aggregate graph; fall back to the actual next occurrence so it is marked.
    if (
      takenNextId !== undefined &&
      !(takenNextId in next) &&
      nodes.has(takenNextId)
    ) {
      const fromNode = nowIds.length === 1 ? nodes.get(nowIds[0]!) : undefined;
      const targetNode = nodes.get(takenNextId)!;

      next[takenNextId] = {
        isTaken: true,
        ofRuns: fromNode?.runCount ?? targetNode.runCount,
        runCount: 0,
      };
    }
  }

  return {
    ...path,
    laterStepIds: Object.keys(full.steps).filter((id) => !(id in path.steps)),
    next,
    nextEdgeIds,
    takenNextEdgeIds,
  };
}

/**
 * The step of a diagram that a span of a run belongs to, or null for a span
 * that is no step: a Signal or Update is an input, and has no node.
 */
export function typeMapStepId(
  span: TemporalGroupedSpan,
  map: Pick<TemporalTypeMap, "outcomeField" | "splitSteps" | "timersMerged">,
): string | null {
  return isFlowStep(span) ? stepOf(span, rulesOf(map)).id : null;
}

/**
 * The node to show for a span of a run: its own step, or for a Signal or an
 * Update the step the run was at when it arrived.
 */
export function typeMapNodeIdOfSpan(
  run: RunForTypeMap,
  span: TemporalGroupedSpan,
  map: Pick<TemporalTypeMap, "outcomeField" | "splitSteps" | "timersMerged">,
): string | null {
  if (!isMessage(span)) {
    return typeMapStepId(span, map);
  }

  const rules = rulesOf(map);
  const steps = run.spans
    .filter(isFlowStep)
    .map((step) => ({
      end: step.closedEventId ?? Number.POSITIVE_INFINITY,
      id: stepOf(step, rules).id,
      start: step.startedEventId,
    }))
    .sort((a, b) => a.start - b.start);

  return stepAtStart(steps, span.startedEventId) ?? TYPE_MAP_START_ID;
}

/**
 * The steps that sampled runs took right before and right after a step, the
 * most common first: what the step does in the Workflow.
 */
export function typeMapNeighbours(
  map: Pick<TemporalTypeMap, "edges" | "nodes">,
  nodeId: string,
): {
  after: Array<{ node: TemporalTypeMapNode; runCount: number }>;
  before: Array<{ node: TemporalTypeMapNode; runCount: number }>;
} {
  const byId = new Map(map.nodes.map((node) => [node.id, node]));
  const side = (from: "from" | "to", other: "from" | "to") =>
    map.edges
      .filter((edge) => edge[from] === nodeId && byId.has(edge[other]))
      .sort((a, b) => b.runCount - a.runCount)
      .map((edge) => ({
        node: byId.get(edge[other])!,
        runCount: edge.runCount,
      }));

  return { after: side("from", "to"), before: side("to", "from") };
}

/** How far a Timer is, at the time `nowMs`. Null for a span without a length. */
export function timerProgress(
  span: Pick<TemporalGroupedSpan, "timerMs" | "timestamp">,
  nowMs: number,
): {
  firesAtMs: number;
  leftMs: number;
  lengthMs: number;
  share: number;
} | null {
  const startedMs = Date.parse(span.timestamp);

  if (!span.timerMs || span.timerMs <= 0 || !Number.isFinite(startedMs)) {
    return null;
  }

  const firesAtMs = startedMs + span.timerMs;
  const elapsedMs = Math.min(span.timerMs, Math.max(0, nowMs - startedMs));

  return {
    firesAtMs,
    leftMs: span.timerMs - elapsedMs,
    lengthMs: span.timerMs,
    share: elapsedMs / span.timerMs,
  };
}

/**
 * Ensures every step, transition, and overlap relation that `run` actually took
 * exists in `map`. Items added solely from `run` carry `runCount: 0` so sampled
 * counts stay accurate. Returns `map` unchanged when nothing is missing.
 */
export function mergeRunIntoTypeMap<T extends TemporalTypeMap>(
  map: T,
  run: RunForTypeMap,
): T {
  const own = buildTypeMap([run], { rules: rulesOf(map) });
  const knownNodes = new Set(map.nodes.map((node) => node.id));
  const knownEdges = new Set(
    map.edges.map((edge) => edgeKey(edge.from, edge.to)),
  );
  const knownDuring = new Set(
    map.during.map((pair) => edgeKey(pair.at, pair.starts)),
  );
  const missingNodes = own.nodes
    .filter((node) => !knownNodes.has(node.id))
    .map((node): TemporalTypeMapNode => {
      const { medianDurationMs: _median, messages: _messages, ...rest } = node;

      return {
        ...rest,
        failedRunCount: 0,
        failedRuns: [],
        retriedRunCount: 0,
        runCount: 0,
        spanCount: 0,
        waitingRunCount: 0,
        waitingRuns: [],
      };
    });
  const missingEdges = own.edges
    .filter((edge) => !knownEdges.has(edgeKey(edge.from, edge.to)))
    .map((edge): TemporalTypeMapEdge => ({ ...edge, runCount: 0 }));
  const missingDuring = own.during
    .filter((pair) => !knownDuring.has(edgeKey(pair.at, pair.starts)))
    .map((pair) => ({ ...pair, runCount: 0 }));

  if (
    missingNodes.length === 0 &&
    missingEdges.length === 0 &&
    missingDuring.length === 0
  ) {
    return map;
  }

  const missingSteps = missingNodes.filter((node) => node.kind !== "end");
  const missingEnds = missingNodes.filter((node) => node.kind === "end");
  const firstEndIndex = map.nodes.findIndex((node) => node.kind === "end");
  const nodes =
    firstEndIndex === -1
      ? [...map.nodes, ...missingSteps, ...missingEnds]
      : [
          ...map.nodes.slice(0, firstEndIndex),
          ...missingSteps,
          ...map.nodes.slice(firstEndIndex),
          ...missingEnds,
        ];

  return {
    ...map,
    during: [...map.during, ...missingDuring],
    edges: [...map.edges, ...missingEdges],
    nodes,
  };
}

/** A sample has at least this many runs of every status that the type has. */
const MIN_RUNS_PER_STATUS = 3;

/** Whether a run with this status has not closed yet. */
export function isOpenStatus(
  status: TemporalWorkflowExecution["status"],
): boolean {
  return status === "Running" || status === "Paused";
}

function activityTime(run: TemporalWorkflowExecution): string {
  return run.closeTime ?? run.startTime;
}

/**
 * The runs to draw a Workflow Type from: recent runs of every status (ordered
 * by close time when closed, else start time), progressed open runs so
 * long-lived workflows show their later steps, and a balance of recent closed
 * and open runs so newly started open runs cannot crowd out finished paths.
 */
export function pickTypeMapSample(
  runs: TemporalWorkflowExecution[],
  limit: number,
): TemporalWorkflowExecution[] {
  if (limit <= 0 || runs.length === 0) {
    return [];
  }

  const byActivity = [...runs].sort((a, b) => {
    const timeDiff = activityTime(b).localeCompare(activityTime(a));

    return timeDiff !== 0 ? timeDiff : b.startTime.localeCompare(a.startTime);
  });
  const statuses = [...new Set(byActivity.map((run) => run.status))];
  const openByProgress = byActivity
    .filter((run) => isOpenStatus(run.status))
    .sort(
      (a, b) =>
        b.historyLength - a.historyLength ||
        activityTime(b).localeCompare(activityTime(a)),
    );
  const progressedOpenQuota = Math.min(
    Math.floor(limit / 4),
    openByProgress.length,
  );
  const statusLimit = limit - progressedOpenQuota;
  const runsByStatus = new Map<
    TemporalWorkflowExecution["status"],
    TemporalWorkflowExecution[]
  >();

  for (const run of byActivity) {
    const list = runsByStatus.get(run.status) ?? [];

    list.push(run);
    runsByStatus.set(run.status, list);
  }

  const sample = new Set<TemporalWorkflowExecution>();
  const allStatusesFit = statuses.length <= limit;
  const representativeLimit = allStatusesFit ? limit : statusLimit;
  const preferProgressedRepresentative =
    allStatusesFit &&
    progressedOpenQuota > Math.max(0, limit - statuses.length);

  // First take one representative per status: up to `limit` when all statuses
  // fit (preferring the furthest-progressed open run when no extra slots remain
  // for the progressed-open reservation), or up to `statusLimit` when not all
  // statuses fit so progressed open runs still retain their reserved slot.
  for (const status of statuses) {
    if (sample.size >= representativeLimit) {
      break;
    }

    const candidate =
      preferProgressedRepresentative && isOpenStatus(status)
        ? openByProgress.find((run) => run.status === status)
        : runsByStatus.get(status)?.[0];

    if (candidate) {
      sample.add(candidate);
    }
  }

  // Take the second and third runs per status while keeping reserved slots for
  // progressed open runs.
  for (
    let slot = 1;
    slot < MIN_RUNS_PER_STATUS && sample.size < statusLimit;
    slot++
  ) {
    for (const status of statuses) {
      if (sample.size >= statusLimit) {
        break;
      }

      const candidate = runsByStatus
        .get(status)
        ?.find((run) => !sample.has(run));

      if (candidate) {
        sample.add(candidate);
      }
    }
  }

  // Reserve up to a quarter of the sample for the furthest-progressed open
  // runs so long-lived workflows draw steps beyond their initial Timer/wait.
  let progressedAdded = 0;

  for (const run of openByProgress) {
    if (sample.size >= limit || progressedAdded >= progressedOpenQuota) {
      break;
    }

    if (!sample.has(run)) {
      sample.add(run);
      progressedAdded++;
    }
  }

  // When both closed and open runs exist, give recent closed runs up to half
  // the sample so finished paths are not drowned out by newborn open runs.
  const closedByActivity = byActivity.filter(
    (run) => !isOpenStatus(run.status),
  );
  const closedTarget = Math.floor(limit / 2);
  let closedCount = [...sample].filter(
    (run) => !isOpenStatus(run.status),
  ).length;

  for (const run of closedByActivity) {
    if (sample.size >= limit || closedCount >= closedTarget) {
      break;
    }

    if (!sample.has(run)) {
      sample.add(run);
      closedCount++;
    }
  }

  // Fill remaining slots with the most recently active runs of any status.
  for (const run of byActivity) {
    if (sample.size >= limit) {
      break;
    }

    sample.add(run);
  }

  return byActivity.filter((run) => sample.has(run)).slice(0, limit);
}

/** The sample sizes a redraw of a type's diagram steps through: each run costs one or two history reads. */
export const TYPE_MAP_SAMPLE_STEPS = [40, 100, 200];

/** How many runs the next redraw reads: the next step, or the same number when the type has no more runs. */
export function nextTypeMapSampleSize(
  map: Pick<
    TemporalTypeMapResponse,
    "candidateCount" | "candidatesComplete" | "runCount" | "sampleSize"
  >,
): number {
  const current = map.sampleSize ?? TYPE_MAP_SAMPLE_STEPS[0]!;
  const hasMoreRuns = !map.candidatesComplete || map.candidateCount > current;
  const next = TYPE_MAP_SAMPLE_STEPS.find((size) => size > current);

  return hasMoreRuns && next ? next : current;
}
