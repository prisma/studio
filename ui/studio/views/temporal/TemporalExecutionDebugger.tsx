import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpLeft,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Database,
  Download,
  FileCode2,
  History,
  Link2,
  ListFilter,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  StopCircle,
  Terminal,
  Waves,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import {
  ancestorsOfPayloadPath,
  buildTemporalCliStartCommand,
  buildTsReplayTestSnippet,
  buildTsSdkStartSnippet,
  containsPayloadMarker,
  type HistorySearchMatch,
  matchPayloadEntities,
  searchExecutionHistory,
  type TemporalActivityOperation,
  type TemporalExecutionDetail,
  type TemporalFollowMode,
  type TemporalGroupedSpan,
  type TemporalPendingActivity,
  type TemporalTypeMapResponse,
  type TemporalWorkflowTaskFailure,
} from "@/data/temporal";
import {
  extractRunBuildId,
  mergeRunIntoTypeMap,
  runSteps,
  timerProgress,
  typeMapNodeIdOfSpan,
  typeMapStepId,
} from "@/data/temporal/type-map";
import { Badge } from "@/ui/components/ui/badge";
import { Button } from "@/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/components/ui/dropdown-menu";
import { Input } from "@/ui/components/ui/input";
import { Skeleton } from "@/ui/components/ui/skeleton";
import {} from "@/ui/components/ui/tooltip";
import { useIntrospection } from "@/ui/hooks/use-introspection";
import { useNavigation } from "@/ui/hooks/use-navigation";
import { useStreams } from "@/ui/hooks/use-streams";
import {
  temporalFullHistoryUrl,
  useTemporalActions,
  useTemporalCapabilities,
  useTemporalTypeMap,
  useTemporalWorkflowCounts,
  useTemporalWorkflowDetail,
  useTemporalWorkflowMetadata,
  useTemporalWorkflows,
  useTemporalWorkflowStack,
} from "@/ui/hooks/use-temporal";
import { useUiState } from "@/ui/hooks/use-ui-state";
import { cn } from "@/ui/lib/utils";

import { useStudio } from "../../context";
import { StudioHeader } from "../../StudioHeader";
import {
  markTemporalListStep,
  temporalListPosition,
  useTemporalListContext,
} from "./temporal-list-context";
import {
  formatDuration,
  formatFailureMessage,
  formatTimeLeft,
  safeJsonPretty,
} from "./temporal-utils";
import { TemporalFailurePanel } from "./TemporalFailurePanel";
import { TemporalInteractPanel } from "./TemporalInteractPanel";
import { TemporalListPosition } from "./TemporalListPosition";
import {
  type PayloadEntityLink,
  type PayloadRevealRequest,
  payloadSizeText,
  TemporalPayloadView,
} from "./TemporalPayloadView";
import { TemporalPendingActivityCard } from "./TemporalPendingActivityCard";
import {
  TEMPORAL_SPAN_STATUS,
  TemporalConfirmDialog,
  TemporalFollowControl,
  temporalIconScale,
  TemporalLoadError,
  TemporalRefreshError,
  TemporalSectionLabel,
  TemporalSegmentedControl,
  TemporalStatusBadge,
  TemporalTime,
  useNow,
} from "./TemporalPrimitives";
import { relatedRunCount, TemporalRelatedPanel } from "./TemporalRelatedPanel";
import {
  quoteFilterValue,
  TemporalCopyButton,
  TemporalRunBreadcrumb,
} from "./TemporalRunBreadcrumb";
import { TemporalRunCompare } from "./TemporalRunCompare";
import {
  TemporalRunDiagram,
  TemporalRunDiagramInfo,
  TemporalTimerDetail,
} from "./TemporalRunDiagram";
import { TemporalRunStatus } from "./TemporalRunStatus";
import { TemporalRunStepper } from "./TemporalRunStepper";
import type { TemporalStartPreset } from "./TemporalStartSheet";
import { TemporalTimeline } from "./TemporalTimeline";
import { TemporalWorkflowRuns } from "./TemporalWorkflowRuns";

type InspectorTab = "interact" | "pending" | "related" | "stack" | "meta";

const FAILED_SPAN_KIND_LABEL: Record<TemporalGroupedSpan["kind"], string> = {
  activity: "Activity",
  "child-workflow": "Child Workflow",
  signal: "Signal",
  timer: "Timer",
  update: "Update",
  workflow: "Workflow",
  "workflow-task": "Workflow Task",
};

/** Quotes one argument for POSIX shells (sh/bash/zsh) using single quotes. */
function quotePosixShellArg(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
interface TemporalExecutionDebuggerProps {
  followMode: TemporalFollowMode;
  /**
   * A run read from a history file. The page then shows that file and offers
   * no action, because the run may not exist on this server.
   */
  imported?: TemporalExecutionDetail;
  namespace: string;
  onClone: (preset: TemporalStartPreset) => void;
  onFollowModeChange: (mode: TemporalFollowMode) => void;
  onOpenExecution: (
    workflowId: string,
    runId?: string,
    targetNamespace?: string,
  ) => void;
  runId?: string;
  workflowId: string;
}

export function TemporalExecutionDebugger(
  props: TemporalExecutionDebuggerProps,
) {
  const {
    imported,
    namespace,
    workflowId,
    runId,
    followMode,
    onClone,
    onFollowModeChange,
    onOpenExecution,
  } = props;

  const fetched = useTemporalWorkflowDetail({
    enabled: !imported,
    followMode,
    namespace,
    runId,
    workflowId,
  });
  // While another run loads, the query still holds the run shown before. That
  // run must not appear under this one's ID.
  const fetchedIsThisRun =
    fetched.data?.execution.workflowId === workflowId &&
    (!runId || fetched.data.execution.runId === runId);
  const data = imported ?? (fetchedIsThisRun ? fetched.data : undefined);
  const { error, isError, isFetching, refetch } = fetched;
  const isLoading =
    !imported && (fetched.isLoading || (!data && fetched.isFetching));
  const { data: capabilities } = useTemporalCapabilities();
  // Every run of this Workflow ID, newest first: the path in the header and
  // the Related tab both show them. A server finds them by ID without a scan.
  // Stop polling sibling runs once a pinned inspected run has closed.
  // An unpinned route follows the latest run and keeps polling while Live.
  const isOpenRun =
    !data ||
    data.execution.status === "Running" ||
    data.execution.status === "Paused";
  const runsFollowMode =
    followMode === "paused" || (Boolean(runId) && !isOpenRun)
      ? "paused"
      : "live";
  const runsFilter = `WorkflowId = ${quoteFilterValue(workflowId)}`;
  const runsQuery = useTemporalWorkflows({
    enabled: !imported,
    followMode: runsFollowMode,
    includeCounts: false,
    namespace,
    pageSize: 100,
    query: runsFilter,
    sort:
      capabilities?.nativeListOrder === "workflow-id"
        ? { direction: "desc", field: "StartTime" }
        : undefined,
  });
  const runsOfId = imported ? undefined : runsQuery.data?.executions;
  const hasMoreRuns = !imported && Boolean(runsQuery.data?.nextPageToken);
  // One page does not hold every run of a long chain, so the server counts them.
  const runCounts = useTemporalWorkflowCounts({
    enabled: hasMoreRuns,
    followMode: runsFollowMode,
    namespace,
    query: runsFilter,
  });
  const runCount = hasMoreRuns ? runCounts.data?.totalCount : runsOfId?.length;
  // Most Workflow IDs have one run; only an ID with several has a Runs tab.
  const hasSeveralRuns = hasMoreRuns || (runsOfId?.length ?? 0) > 1;
  const {
    createUrl,
    schemaParam,
    setTemporalEventParam,
    setTemporalRunParam,
    setTemporalWfParam,
    streamParam,
    tableParam,
    temporalEventParam,
    temporalFollowParam,
  } = useNavigation();
  const listContext = useTemporalListContext({
    namespace,
    runId,
    workflowId,
  });
  const listPosition =
    listContext && !imported
      ? temporalListPosition(listContext, workflowId, runId, namespace)
      : -1;
  const openListItem = (index: number) => {
    const item = listContext?.items[index];

    if (!item) {
      return;
    }

    markTemporalListStep(namespace, item.workflowId, item.runId);
    const replace = { history: "replace" } as const;
    // Replace the current history entry so Back returns to the originating list.
    void setTemporalWfParam(item.workflowId, replace);
    void setTemporalRunParam(item.runId ?? null, replace);
    void setTemporalEventParam(null, replace);
  };

  const { hasDatabase, isViewAllowed, streamsUrl, temporalUrl } = useStudio();
  const canViewStream = isViewAllowed ? isViewAllowed("stream") : true;
  const canViewTable = isViewAllowed ? isViewAllowed("table") : true;
  const introspection = useIntrospection();
  const { streams } = useStreams();
  const targetStream =
    streamParam ??
    streams.find((stream) => stream.observability?.request?.eventsStream)
      ?.observability?.request?.eventsStream ??
    streams[0]?.name;
  const {
    activityOperation,
    cancelWorkflow,
    resetStickyTaskQueue,
    resetWorkflow,
    setWorkflowPaused,
    terminateWorkflow,
  } = useTemporalActions(namespace);
  // Only open runs have a live worker to answer `__temporal_workflow_metadata`.
  const isMetadataLive =
    Boolean(data) &&
    (data?.execution.status === "Running" ||
      data?.execution.status === "Paused") &&
    !imported;
  const metadata = useTemporalWorkflowMetadata({
    enabled: isMetadataLive,
    namespace,
    runId: data?.execution.runId,
    workflowId,
  });

  const [historyTab, setHistoryTab] = useState<
    "compare" | "diagram" | "grouped" | "raw" | "runs"
  >("grouped");
  const [diagramNodeId, setDiagramNodeId] = useState<string | null>(null);
  const [pendingDiagramSpanId, setPendingDiagramSpanId] = useState<
    string | null
  >(null);
  const [diagramSpanIds, setDiagramSpanIds] = useState<string[]>([]);
  // The span the run page is on, in every history view and on the timeline: the stepper moves it.
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const [typeMapDraw, setTypeMapDraw] = useState<{
    redraw: number;
    sampleSize?: number;
  }>({ redraw: 0 });
  // The diagram of the type is read only when something on screen shows it:
  // the Diagram tab, or the open row of a Timer.
  const needsTypeMap =
    !imported &&
    (historyTab === "diagram" ||
      data?.spans.some(
        (span) => span.id === selectedSpanId && span.kind === "timer",
      ) === true);
  const typeMap = useTemporalTypeMap({
    followMode,
    namespace,
    redraw: typeMapDraw.redraw,
    sampleSize: typeMapDraw.sampleSize,
    workflowType: needsTypeMap ? (data?.execution.workflowType ?? null) : null,
  });
  // The diagram of the code version this run ran on, when the sample spans several.
  const versionTypeMap = useMemo(() => {
    const version =
      typeMap.data && data
        ? typeMap.data.versions?.find(
            (item) =>
              item.buildId ===
              (extractRunBuildId(data.rawEvents) ?? "unversioned"),
          )
        : undefined;

    return version && typeMap.data
      ? { ...typeMap.data, ...version.map }
      : typeMap.data;
  }, [data, typeMap.data]);
  // The type's diagram with this run's own steps added, so every step of the run has a node.
  const runTypeMap = useMemo(
    () =>
      versionTypeMap && data ? mergeRunIntoTypeMap(versionTypeMap, data) : null,
    [data, versionTypeMap],
  );
  const steps = useMemo(() => (data ? runSteps(data) : []), [data]);
  const stepIndex = selectedSpanId
    ? steps.findIndex((span) => span.id === selectedSpanId)
    : -1;
  const stepPosition = stepIndex >= 0 ? stepIndex : null;
  /** Puts the run page on a span: its row, its events, its node on the diagram. */
  const selectSpan = (spanId: string | null) => {
    setSelectedSpanId(spanId);

    if (!spanId) {
      setPendingDiagramSpanId(null);
      setDiagramNodeId(null);
      return;
    }

    const span = spans.find((item) => item.id === spanId);
    if (!span) {
      setPendingDiagramSpanId(null);
      return;
    }

    if (!runTypeMap || !data) {
      // Clear any stale diagram node and resolve this span once the type map arrives.
      setDiagramNodeId(null);
      setPendingDiagramSpanId(spanId);
      return;
    }

    setPendingDiagramSpanId(null);
    // A Signal or Update has no node; the diagram shows the step the run was at.
    const nodeId = typeMapNodeIdOfSpan(data, span, runTypeMap);

    if (nodeId) {
      setDiagramNodeId(nodeId);
    }
  };
  const [rawFilter, setRawFilter] = useState("");
  const [hiddenEventTypes, setHiddenEventTypes] = useState<string[]>([]);
  const [historySearch, setHistorySearch] = useState("");
  const [searchMatchIndex, setSearchMatchIndex] = useState<number | null>(null);
  const [payloadReveal, setPayloadReveal] = useState<
    (PayloadRevealRequest & { target: string }) | null
  >(null);
  const payloadRevealNonceRef = useRef(0);
  const [compareBaseline, setCompareBaseline] = useState<{
    runId: string;
    workflowId: string;
  } | null>(null);
  // The open event is in the URL, so the page's link points at it.
  const expandedRawId = temporalEventParam ? Number(temporalEventParam) : null;
  const localEventToggleRef = useRef<number | null | undefined>(undefined);
  const setExpandedRawId = (eventId: number | null) => {
    localEventToggleRef.current = eventId;
    void setTemporalEventParam(eventId === null ? null : String(eventId));
  };
  const [dismissedBanners, setDismissedBanners] = useState<string[]>([]);
  const [terminateTargetRunId, setTerminateTargetRunId] = useState<
    string | null
  >(null);
  const [cancelTargetRunId, setCancelTargetRunId] = useState<string | null>(
    null,
  );
  const [resetStickyTargetRunId, setResetStickyTargetRunId] = useState<
    string | null
  >(null);
  const [resetTarget, setResetTarget] = useState<{
    eventId: number;
    runId: string;
  } | null>(null);
  const [resetActivityTarget, setResetActivityTarget] = useState<{
    activityId: string;
    runId?: string;
  } | null>(null);
  const actionsButtonRef = useRef<HTMLButtonElement>(null);
  const historyListRef = useRef<HTMLDivElement>(null);
  // A dialog that code opens has no trigger to give focus back to, so the page remembers where focus was.
  const dialogOpenerRef = useRef<HTMLElement | null>(null);
  const rememberDialogOpener = () => {
    dialogOpenerRef.current = document.activeElement as HTMLElement | null;
  };
  const restoreFocusAfterDialog = () =>
    requestAnimationFrame(() => {
      const opener = dialogOpenerRef.current;

      // A menu item is gone once its menu has closed; the menu's button stands in for it.
      (opener?.isConnected ? opener : actionsButtonRef.current)?.focus();
    });

  const [chosenTab, setInspectorTab] = useState<InspectorTab | null>(null);
  // The side panel of Interact, Related and Input & Result; the browser remembers whether it is open.
  const [isInspectorOpen, setIsInspectorOpen] = useUiState(
    "temporal:inspector-open",
    true,
    { persistent: true },
  );

  const showInspectorTab = (tab: InspectorTab) => {
    setIsInspectorOpen(true);
    setInspectorTab(tab);
    // On a narrow page the inspector is under the history, out of view.
    requestAnimationFrame(() =>
      document
        .getElementById("temporal-inspector-panel")
        ?.scrollIntoView({ block: "nearest" }),
    );
  };

  const execution = data?.execution;
  const spans = useMemo(() => data?.spans ?? [], [data?.spans]);
  const rawEvents = useMemo(() => data?.rawEvents ?? [], [data?.rawEvents]);
  const loadedEventIds = useMemo(
    () => new Set(rawEvents.map((evt) => evt.eventId)),
    [rawEvents],
  );
  const totalDurationMs = data?.totalDurationMs ?? 1;

  const revealRawEvent = (eventId: number) => {
    const targetEvent = rawEvents.find((evt) => evt.eventId === eventId);
    if (targetEvent) {
      if (hiddenEventTypes.includes(targetEvent.eventType)) {
        setHiddenEventTypes((prev) =>
          prev.filter((type) => type !== targetEvent.eventType),
        );
      }
      const q = rawFilter.trim().toLowerCase();
      if (
        q &&
        !(
          targetEvent.eventType.toLowerCase().includes(q) ||
          String(targetEvent.eventId).includes(q) ||
          JSON.stringify(targetEvent.attributes).toLowerCase().includes(q)
        )
      ) {
        setRawFilter("");
      }
    }
    setHistoryTab("raw");
    setExpandedRawId(eventId);
    requestAnimationFrame(() => {
      document
        .querySelector(`[data-temporal-event="${eventId}"]`)
        ?.scrollIntoView({ block: "center" });
    });
  };

  const searchResult = useMemo(
    () =>
      data && historySearch.trim()
        ? searchExecutionHistory(data, historySearch)
        : null,
    [data, historySearch],
  );
  const searchMatches = searchResult?.matches ?? [];
  const clampedSearchIndex =
    searchMatches.length > 0 && searchMatchIndex !== null
      ? ((searchMatchIndex % searchMatches.length) + searchMatches.length) %
        searchMatches.length
      : null;
  const activeSearchMatch =
    clampedSearchIndex !== null ? searchMatches[clampedSearchIndex] : undefined;

  const jumpToSearchMatch = (nextIndex: number) => {
    if (searchMatches.length === 0) return;
    const normalized =
      ((nextIndex % searchMatches.length) + searchMatches.length) %
      searchMatches.length;
    setSearchMatchIndex(normalized);
    const match = searchMatches[normalized];
    if (!match) return;
    const revealTarget = payloadTargetForSearchMatch(match, spans);
    if (revealTarget && match.jsonPath) {
      setPayloadReveal({
        nonce: ++payloadRevealNonceRef.current,
        paths: new Set(ancestorsOfPayloadPath(match.jsonPath)),
        target: revealTarget,
      });
    }
    if (match.scope === "span" && match.spanId) {
      setHistoryTab("grouped");
      selectSpan(match.spanId);
    } else if (match.scope === "raw-event" && match.eventId !== undefined) {
      revealRawEvent(match.eventId);
    } else if (match.scope === "workflow") {
      showInspectorTab("meta");
    }
  };

  const revealRequestFor = (
    target: string,
  ): PayloadRevealRequest | undefined =>
    payloadReveal?.target === target ? payloadReveal : undefined;

  const correlatedEntities = useMemo(() => {
    if (!hasDatabase || !data || !execution) {
      return [];
    }
    const values: Array<{ source: string; value: unknown }> = [];
    if (data.input !== undefined) {
      values.push({ source: "input", value: data.input });
    }
    if (data.result !== undefined) {
      values.push({ source: "result", value: data.result });
    }
    if (Object.keys(execution.memo).length > 0) {
      values.push({ source: "memo", value: execution.memo });
    }
    for (const span of spans.slice(0, 60)) {
      if (span.input !== undefined) {
        values.push({ source: `span:${span.id}:input`, value: span.input });
      }
      if (span.output !== undefined) {
        values.push({ source: `span:${span.id}:output`, value: span.output });
      }
    }
    return matchPayloadEntities({
      introspection: introspection.data,
      values,
      workflowId: execution.workflowId,
    });
  }, [data, execution, hasDatabase, introspection.data, spans]);

  const entityLinksBySource = useMemo(() => {
    const bySource = new Map<string, Map<string, PayloadEntityLink>>();
    if (!canViewTable) {
      return bySource;
    }
    for (const entity of correlatedEntities) {
      if (!entity.jsonPath) continue;
      let pathMap = bySource.get(entity.source);
      if (!pathMap) {
        pathMap = new Map<string, PayloadEntityLink>();
        bySource.set(entity.source, pathMap);
      }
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
      pathMap.set(entity.jsonPath, {
        href: createUrl({
          filterParam: filter,
          schemaParam: entity.schema,
          tableParam: entity.table,
          viewParam: "table",
        }),
        label: `${entity.table}.${entity.column}`,
      });
    }
    return bySource;
  }, [canViewTable, correlatedEntities, createUrl]);

  const workflowTaskFailure = data?.workflowTaskFailure ?? null;
  const fullHistoryDownloadUrl =
    !imported && temporalUrl && execution
      ? temporalFullHistoryUrl({
          baseUrl: temporalUrl,
          namespace,
          runId: execution.runId,
          workflowId: execution.workflowId,
        })
      : null;

  const isRunning = execution?.status === "Running";
  const isPaused = execution?.status === "Paused";
  const canAct = !imported;
  const eventTypes = useMemo(
    () => Array.from(new Set(rawEvents.map((evt) => evt.eventType))).sort(),
    [rawEvents],
  );
  // A reset continues from a completed Workflow Task.
  const resetPoints = useMemo(
    () =>
      rawEvents
        .filter((evt) => evt.eventType === "WorkflowTaskCompleted")
        .map((evt) => evt.eventId),
    [rawEvents],
  );
  const canReset =
    canAct && capabilities?.supportsReset === true && resetPoints.length > 0;

  const hasExpandedRawEvent =
    expandedRawId !== null &&
    rawEvents.some((evt) => evt.eventId === expandedRawId);

  useEffect(() => {
    if (expandedRawId === null) {
      if (localEventToggleRef.current === null) {
        localEventToggleRef.current = undefined;
      }
      return;
    }

    if (localEventToggleRef.current === expandedRawId) {
      localEventToggleRef.current = undefined;
      return;
    }

    if (!hasExpandedRawEvent) {
      return;
    }

    // A URL-driven link to one event opens the raw list at that event.
    setHistoryTab("raw");
    const frame = requestAnimationFrame(() => {
      document
        .querySelector(`[data-temporal-event="${expandedRawId}"]`)
        ?.scrollIntoView({ block: "start" });
    });

    return () => cancelAnimationFrame(frame);
  }, [expandedRawId, hasExpandedRawEvent]);

  useEffect(() => {
    if (!pendingDiagramSpanId || !runTypeMap || !data) {
      return;
    }

    const span = spans.find((item) => item.id === pendingDiagramSpanId);
    const nodeId = span ? typeMapNodeIdOfSpan(data, span, runTypeMap) : null;

    setPendingDiagramSpanId(null);
    if (nodeId) {
      setDiagramNodeId(nodeId);
    }
  }, [data, pendingDiagramSpanId, runTypeMap, spans]);

  useEffect(() => {
    if (!selectedSpanId || (historyTab !== "grouped" && historyTab !== "raw")) {
      return;
    }

    // The span the page moved to may be far down the list: its row, or its first event.
    const firstEventId = spans.find((span) => span.id === selectedSpanId)
      ?.eventIds[0];
    const rows = Array.from(
      historyListRef.current?.querySelectorAll<HTMLElement>(
        historyTab === "grouped"
          ? "[data-temporal-span]"
          : "[data-temporal-event]",
      ) ?? [],
    );

    rows
      .find((row) =>
        historyTab === "grouped"
          ? row.dataset.temporalSpan === selectedSpanId
          : row.dataset.temporalEvent === String(firstEventId),
      )
      // A span's events go to the middle, so the ones after the first show too.
      ?.scrollIntoView({ block: historyTab === "raw" ? "center" : "nearest" });
  }, [historyTab, selectedSpanId, spans]);

  const sendActivityOperation = (
    activityId: string,
    operation: TemporalActivityOperation,
    targetRunId?: string,
  ) =>
    activityOperation
      .mutateAsync({
        activityId,
        operation,
        runId: targetRunId ?? execution?.runId,
        workflowId,
      })
      .then(() => toast.success(`Activity ${activityId}: ${operation} done`))
      .catch((e) => {
        toast.error(e instanceof Error ? e.message : String(e));
        throw e;
      });
  const runActivityOperation = (
    activityId: string,
    operation: TemporalActivityOperation,
  ) => {
    // A reset drops the attempts made so far and runs the Activity at once, so it asks first.
    if (operation === "reset") {
      rememberDialogOpener();
      setResetActivityTarget({ activityId, runId: execution?.runId });
      return;
    }

    void sendActivityOperation(activityId, operation).catch(() => undefined);
  };
  // The arrow keys step through the rows of the span list and the event list.
  const moveBetweenHistoryRows = (
    event: React.KeyboardEvent<HTMLButtonElement>,
  ) => {
    const rows = Array.from(
      historyListRef.current?.querySelectorAll<HTMLElement>(
        "[data-history-row]",
      ) ?? [],
    );
    const index = rows.indexOf(event.currentTarget);
    const target =
      event.key === "ArrowDown"
        ? rows[index + 1]
        : event.key === "ArrowUp"
          ? rows[index - 1]
          : undefined;

    if (target) {
      event.preventDefault();
      target.focus();
    }
  };
  const currentRunKey = `${workflowId}:${execution?.runId ?? runId ?? ""}`;
  const dismissBanner = (key: string) =>
    setDismissedBanners((prev) => (prev.includes(key) ? prev : [...prev, key]));
  const isBannerDismissed = (key: string | null) =>
    key !== null && dismissedBanners.includes(key);
  const pendingActivities = execution?.pendingActivities ?? [];
  const retryingActivities = pendingActivities.filter(
    (pa) => pa.lastFailure != null,
  );
  const retryKeyOf = (pa: TemporalPendingActivity) =>
    `${currentRunKey}|retry|${pa.activityId}|${pa.attempt}|${pa.lastFailure?.message ?? ""}`;
  const retryingActivityKeys = retryingActivities.map(retryKeyOf);
  const undismissedRetryingActivities = retryingActivities.filter(
    (pa) => !dismissedBanners.includes(retryKeyOf(pa)),
  );
  const isRetryBannerDismissed =
    retryingActivityKeys.length > 0 &&
    undismissedRetryingActivities.length === 0;
  const retryingActivity =
    undismissedRetryingActivities[0] ?? retryingActivities[0] ?? null;
  const extraRetryingCount = Math.max(0, retryingActivities.length - 1);
  const nextAttemptTime =
    retryingActivity?.nextAttemptScheduleTime &&
    Date.parse(retryingActivity.nextAttemptScheduleTime) > Date.now()
      ? retryingActivity.nextAttemptScheduleTime
      : undefined;
  const failedSpans = spans.filter((span) => span.status === "failed");
  const lastFailedSpan = failedSpans.at(-1) ?? null;
  const extraFailedSpanCount = Math.max(0, failedSpans.length - 1);
  const failedSpan = isRunning && !retryingActivity ? lastFailedSpan : null;
  const wftBannerKey = workflowTaskFailure
    ? `${currentRunKey}|wft|${workflowTaskFailure.eventId}|${workflowTaskFailure.cause}`
    : null;
  const failureBannerKey = data?.failure
    ? `${currentRunKey}|failure|${data.failure.type ?? ""}|${data.failure.message}`
    : null;
  const failedSpanBannerKey = failedSpan
    ? `${currentRunKey}|span|${failedSpan.id}`
    : null;
  const inspectSpan = (spanId: string) => {
    setHistoryTab("grouped");
    selectSpan(spanId);
  };
  const selectedEventIds = useMemo(
    () =>
      new Set(spans.find((span) => span.id === selectedSpanId)?.eventIds ?? []),
    [selectedSpanId, spans],
  );
  // The time between an event and the one before it. An offset from the start is too coarse after a long wait.
  const eventGaps = useMemo(
    () =>
      new Map(
        rawEvents.slice(1).map((evt, index) => [
          evt.eventId,
          {
            afterEventId: rawEvents[index]!.eventId,
            ms: Math.max(0, evt.offsetMs - rawEvents[index]!.offsetMs),
          },
        ]),
      ),
    [rawEvents],
  );

  const filteredRawEvents = useMemo(() => {
    const q = rawFilter.trim().toLowerCase();
    const shown = rawEvents.filter(
      (evt) => !hiddenEventTypes.includes(evt.eventType),
    );
    if (!q) return shown;
    return shown.filter(
      (evt) =>
        evt.eventType.toLowerCase().includes(q) ||
        String(evt.eventId).includes(q) ||
        JSON.stringify(evt.attributes).toLowerCase().includes(q),
    );
  }, [hiddenEventTypes, rawEvents, rawFilter]);

  const handleDownloadReplayJson = () => {
    if (!data) return;
    if (data.historyTruncated && fullHistoryDownloadUrl) {
      const a = document.createElement("a");
      a.href = fullHistoryDownloadUrl;
      a.download = `${workflowId}-${execution?.runId?.slice(0, 8) ?? "history"}.history.json`;
      a.click();
      toast.success("Downloading full replay history JSON");
      return;
    }
    if (data.replayHistoryUnavailableReason) return;
    const blob = new Blob([JSON.stringify(data.rawHistoryJson, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${workflowId}-${execution?.runId?.slice(0, 8) ?? "history"}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Downloaded replay history JSON");
  };

  const handleCopyCli = async () => {
    const cmd = `temporal workflow show --namespace ${quotePosixShellArg(namespace)} --workflow-id ${quotePosixShellArg(workflowId)}${execution?.runId ? ` --run-id ${quotePosixShellArg(execution.runId)}` : ""}`;
    try {
      await navigator.clipboard.writeText(cmd);
      toast.success("Copied Temporal CLI command (POSIX sh/bash/zsh)");
    } catch {
      toast.error("Failed to copy to clipboard");
    }
  };

  const canonicalInputArgs = useMemo<unknown[]>(
    () =>
      data?.inputArgs !== undefined
        ? data.inputArgs
        : data?.input === undefined
          ? []
          : Array.isArray(data.input)
            ? (data.input as unknown[])
            : [data.input],
    [data?.input, data?.inputArgs],
  );
  const hasNonJsonInputArgs = useMemo(
    () => containsPayloadMarker(canonicalInputArgs),
    [canonicalInputArgs],
  );
  const startSnippetUnavailableReason = hasNonJsonInputArgs
    ? "Original arguments contain binary or encoded payloads that could not be decoded."
    : undefined;

  const handleCopyStartCli = async () => {
    if (!execution || !data || hasNonJsonInputArgs) return;
    const cmd = buildTemporalCliStartCommand({
      input: canonicalInputArgs,
      memo: execution.memo,
      namespace,
      taskQueue: execution.taskQueue,
      timeouts: data.timeouts,
      workflowId: `${execution.workflowId}-copy`,
      workflowType: execution.workflowType,
    });
    try {
      await navigator.clipboard.writeText(cmd);
      toast.success("Copied Temporal CLI start command");
    } catch {
      toast.error("Failed to copy to clipboard");
    }
  };

  const handleCopyTsSdk = async () => {
    if (!execution || !data || hasNonJsonInputArgs) return;
    const code = buildTsSdkStartSnippet({
      input: canonicalInputArgs,
      memo: execution.memo,
      namespace,
      taskQueue: execution.taskQueue,
      timeouts: data.timeouts,
      workflowId: `${execution.workflowId}-copy`,
      workflowType: execution.workflowType,
    });
    try {
      await navigator.clipboard.writeText(code);
      toast.success("Copied TypeScript SDK start snippet");
    } catch {
      toast.error("Failed to copy to clipboard");
    }
  };

  const handleCopyReplayTest = async () => {
    if (!execution) return;
    const code = buildTsReplayTestSnippet({
      runId: execution.runId,
      workflowId: execution.workflowId,
      workflowType: execution.workflowType,
    });
    try {
      await navigator.clipboard.writeText(code);
      toast.success("Copied Vitest replay test snippet");
    } catch {
      toast.error("Failed to copy to clipboard");
    }
  };

  const handleClone = () => {
    if (!execution) return;
    if (hasNonJsonInputArgs) {
      toast.info(
        "Original arguments contain binary or encoded payloads and were not pre-filled.",
      );
    }
    onClone({
      args: hasNonJsonInputArgs ? [] : canonicalInputArgs,
      clonedFromWorkflowId: execution.workflowId,
      ...(Object.keys(execution.memo).length > 0
        ? { memo: execution.memo }
        : {}),
      taskQueue: execution.taskQueue,
      ...(data?.timeouts ? { timeouts: data.timeouts } : {}),
      workflowType: execution.workflowType,
    });
  };

  // A closed run has no pending Activity and no call stack, and its result is what people open it for.
  const isClosed = Boolean(execution) && !isRunning && !isPaused;
  const inspectorTabs: Array<{ id: InspectorTab; label: string }> = imported
    ? [{ id: "meta", label: isClosed ? "Input & Result" : "Input" }]
    : [
        { id: "interact", label: "Interact" },
        ...(isClosed
          ? []
          : [
              {
                id: "pending" as const,
                label: `Pending ${pendingActivities.length}`,
              },
            ]),
        {
          id: "related",
          label: execution
            ? `Related ${relatedRunCount({ correlatedEntities, execution, spans })}`
            : "Related",
        },
        ...(isClosed ? [] : [{ id: "stack" as const, label: "Stack" }]),
        { id: "meta", label: isClosed ? "Input & Result" : "Input" },
      ];
  const inspectorTab: InspectorTab =
    chosenTab && !imported && inspectorTabs.some((tab) => tab.id === chosenTab)
      ? chosenTab
      : isClosed || imported
        ? "meta"
        : "interact";
  const eventDetails = useMemo(() => describeRawEvents(rawEvents), [rawEvents]);

  return (
    <div
      className={cn(
        "@container flex h-full min-h-0 flex-col bg-background",
        temporalIconScale,
      )}
      data-testid="temporal-execution-debugger"
    >
      <StudioHeader
        endContent={
          <>
            {imported ? (
              <Badge variant="secondary" className="font-normal">
                From a history file
              </Badge>
            ) : (
              <TemporalFollowControl
                value={followMode}
                onChange={onFollowModeChange}
              />
            )}
            <Button
              variant="outline"
              size="sm"
              className={cn("w-8 px-0", imported && "hidden")}
              onClick={() => void refetch()}
              aria-label="Refresh workflow"
            >
              <RefreshCw
                className={cn(isFetching && "motion-safe:animate-spin")}
              />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={actionsButtonRef}
                  variant="outline"
                  size="sm"
                  className="w-8 px-0"
                  aria-label="Workflow actions"
                  data-testid="temporal-debugger-actions"
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-60 [&_[role=menuitem]]:text-xs"
              >
                {/* Rare, so it is in the menu rather than a button of its own. */}
                <DropdownMenuItem
                  disabled={!execution}
                  onClick={handleClone}
                  data-testid="temporal-clone-btn"
                >
                  <Play />
                  Clone &amp; Start…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={
                    !data ||
                    (Boolean(data.replayHistoryUnavailableReason) &&
                      !(data.historyTruncated && fullHistoryDownloadUrl))
                  }
                  title={
                    data?.historyTruncated && fullHistoryDownloadUrl
                      ? undefined
                      : data?.replayHistoryUnavailableReason
                  }
                  onClick={handleDownloadReplayJson}
                >
                  <Download />
                  {data?.historyTruncated && fullHistoryDownloadUrl
                    ? "Download Full Replay JSON"
                    : "Download Replay JSON"}
                </DropdownMenuItem>
                <DropdownMenuItem
                  title="Copies a POSIX shell (sh/bash/zsh) command"
                  onClick={() => void handleCopyCli()}
                >
                  <Terminal />
                  Copy Temporal CLI Command
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!execution || !data || hasNonJsonInputArgs}
                  title={startSnippetUnavailableReason}
                  onClick={() => void handleCopyStartCli()}
                >
                  <Terminal />
                  <span className="flex flex-col">
                    <span>Copy CLI Start Command</span>
                    {hasNonJsonInputArgs ? (
                      <span className="text-2xs text-muted-foreground">
                        Unavailable for undecoded input
                      </span>
                    ) : null}
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!execution || !data || hasNonJsonInputArgs}
                  title={startSnippetUnavailableReason}
                  onClick={() => void handleCopyTsSdk()}
                >
                  <Code2 />
                  <span className="flex flex-col">
                    <span>Copy TypeScript SDK Start</span>
                    {hasNonJsonInputArgs ? (
                      <span className="text-2xs text-muted-foreground">
                        Unavailable for undecoded input
                      </span>
                    ) : null}
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!execution}
                  onClick={() => void handleCopyReplayTest()}
                >
                  <FileCode2 />
                  Copy Replay Test Snippet
                </DropdownMenuItem>
                {execution?.parentWorkflowId ? (
                  <DropdownMenuItem
                    onClick={() =>
                      onOpenExecution(
                        execution.parentWorkflowId!,
                        execution.parentRunId,
                      )
                    }
                  >
                    <ArrowUpLeft />
                    Open Parent Run
                  </DropdownMenuItem>
                ) : null}
                {execution &&
                canViewStream &&
                typeof streamsUrl === "string" ? (
                  <DropdownMenuItem asChild>
                    <a
                      href={createUrl({
                        searchParam: execution.workflowId,
                        ...(targetStream ? { streamParam: targetStream } : {}),
                        viewParam: "stream",
                      })}
                    >
                      <Waves />
                      Search Streams
                    </a>
                  </DropdownMenuItem>
                ) : null}
                {execution && canViewTable && hasDatabase ? (
                  <DropdownMenuItem asChild>
                    <a
                      href={createUrl({
                        schemaParam,
                        searchParam: execution.workflowId,
                        tableParam,
                        viewParam: "table",
                      })}
                    >
                      <Database />
                      Search Tables
                    </a>
                  </DropdownMenuItem>
                ) : null}
                {canReset && execution ? (
                  <>
                    <DropdownMenuItem
                      onClick={() => {
                        rememberDialogOpener();
                        setResetTarget({
                          eventId: resetPoints.at(-1)!,
                          runId: execution.runId,
                        });
                      }}
                    >
                      <History />
                      Reset to Last Workflow Task
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => {
                        rememberDialogOpener();
                        setResetTarget({
                          eventId: resetPoints[0]!,
                          runId: execution.runId,
                        });
                      }}
                    >
                      <History />
                      Reset to First Workflow Task
                    </DropdownMenuItem>
                  </>
                ) : null}
                {canAct &&
                capabilities?.supportsWorkflowPause &&
                execution &&
                (isRunning || isPaused) ? (
                  <DropdownMenuItem
                    disabled={setWorkflowPaused.isPending}
                    onClick={() =>
                      void setWorkflowPaused
                        .mutateAsync({
                          paused: !isPaused,
                          runId: execution.runId,
                          workflowId,
                        })
                        .then(() =>
                          toast.success(
                            `${isPaused ? "Resumed" : "Paused"} ${workflowId}`,
                          ),
                        )
                        .catch((e) =>
                          toast.error(
                            e instanceof Error ? e.message : String(e),
                          ),
                        )
                    }
                  >
                    {isPaused ? <Play /> : <Pause />}
                    {isPaused ? "Resume Workflow" : "Pause Workflow"}
                  </DropdownMenuItem>
                ) : null}
                {/* Only an open run has Workflow Tasks left to route. */}
                {canAct && execution && (isRunning || isPaused) ? (
                  <DropdownMenuItem
                    onClick={() => {
                      rememberDialogOpener();
                      setResetStickyTargetRunId(execution.runId);
                    }}
                  >
                    <RotateCcw />
                    Reset Sticky Queue
                  </DropdownMenuItem>
                ) : null}
                {canAct && (isRunning || isPaused) && execution ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => {
                        rememberDialogOpener();
                        setCancelTargetRunId(execution.runId);
                      }}
                    >
                      <XCircle />
                      Request Cancel
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-destructive focus:text-destructive"
                      onClick={() => {
                        rememberDialogOpener();
                        setTerminateTargetRunId(execution.runId);
                      }}
                    >
                      <StopCircle />
                      Terminate Workflow
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              aria-label={
                isInspectorOpen ? "Close the side panel" : "Open the side panel"
              }
              aria-controls="temporal-inspector"
              aria-expanded={isInspectorOpen}
              title={
                isInspectorOpen ? "Close the side panel" : "Open the side panel"
              }
              onClick={() => setIsInspectorOpen(!isInspectorOpen)}
              data-testid="temporal-inspector-toggle"
            >
              {isInspectorOpen ? <PanelRightClose /> : <PanelRightOpen />}
            </Button>
          </>
        }
      >
        <div className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
          {listContext && listPosition >= 0 ? (
            <TemporalListPosition
              context={listContext}
              onOpenItem={openListItem}
              position={listPosition}
            />
          ) : null}
          {execution ? (
            <>
              {/* A narrow page has no room for the path in the header; the row under it shows it. */}
              <TemporalRunBreadcrumb
                className="@max-4xl:hidden"
                execution={execution}
                isImported={Boolean(imported)}
                namespace={namespace}
                onOpenRun={(runId) => onOpenExecution(workflowId, runId)}
                onOpenRuns={
                  hasSeveralRuns ? () => setHistoryTab("runs") : undefined
                }
                hasMoreRuns={hasMoreRuns}
                runCount={runCount}
                runs={runsOfId}
              />
              {/* A narrow header has no room for the status either; the row under it shows it. */}
              <TemporalRunStatus
                className="@max-4xl:hidden"
                currentDetails={metadata.data?.currentDetails}
                detail={data}
                isImported={Boolean(imported)}
                run={execution}
              />
            </>
          ) : (
            <h1 className="truncate font-mono text-xs font-normal text-muted-foreground">
              {workflowId}
            </h1>
          )}
        </div>
      </StudioHeader>

      {isLoading ? (
        <div
          aria-label="Loading the run"
          className="flex flex-col gap-3 p-4"
          role="status"
        >
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : !data || !execution ? (
        <div className="flex flex-1 flex-col justify-center">
          <TemporalLoadError
            error={error}
            onRetry={() => void refetch()}
            title={
              <>
                Could not load this run of{" "}
                <span className="font-mono">{workflowId}</span>.
              </>
            }
          >
            <Button asChild variant="outline" size="sm">
              <a
                href={createUrl({
                  temporalNsParam: namespace,
                  temporalSectionParam: "workflows",
                  viewParam: "temporal",
                })}
              >
                Open Workflows
              </a>
            </Button>
          </TemporalLoadError>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {isError ? (
            <TemporalRefreshError
              error={error}
              onRetry={() => void refetch()}
            />
          ) : null}

          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-1.5 @4xl:hidden"
            data-testid="temporal-debugger-identity"
          >
            <TemporalRunBreadcrumb
              className="flex-wrap"
              execution={execution}
              isImported={Boolean(imported)}
              namespace={namespace}
              onOpenRun={(runId) => onOpenExecution(workflowId, runId)}
              onOpenRuns={
                hasSeveralRuns ? () => setHistoryTab("runs") : undefined
              }
              hasMoreRuns={hasMoreRuns}
              runCount={runCount}
              runs={runsOfId}
            />
            <TemporalRunStatus
              currentDetails={metadata.data?.currentDetails}
              detail={data}
              isImported={Boolean(imported)}
              run={execution}
            />
          </div>

          {data.codec && (data.codec.encoded > 0 || data.codec.error) ? (
            <p
              className="border-b border-border bg-amber-500/10 px-4 py-1.5 text-2xs text-foreground"
              data-testid="temporal-codec-notice"
            >
              {data.codec.error
                ? `The Codec Server could not decode this run's payloads: ${data.codec.error}.`
                : `${data.codec.encoded} payloads of this run are encoded. Set a Codec Server for Studio's Temporal connection to read them.`}
            </p>
          ) : null}

          {workflowTaskFailure && !isBannerDismissed(wftBannerKey) ? (
            <WorkflowTaskFailureCallout
              attempt={execution.pendingWorkflowTask?.attempt}
              failure={workflowTaskFailure}
              isClosed={isClosed}
              loadedEventIds={loadedEventIds}
              onCopyReplayTest={() => void handleCopyReplayTest()}
              onDismiss={() => {
                if (wftBannerKey) dismissBanner(wftBannerKey);
              }}
              onJumpToEvent={revealRawEvent}
            />
          ) : null}

          {data.failure && !isBannerDismissed(failureBannerKey) ? (
            <div
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs"
              data-testid="temporal-failure-callout"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="size-3.5 shrink-0 text-destructive" />
                <span
                  className="truncate font-medium text-foreground"
                  title={formatFailureMessage(data.failure)}
                >
                  {formatFailureMessage(data.failure)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {lastFailedSpan ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => inspectSpan(lastFailedSpan.id)}
                  >
                    Inspect Span
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  aria-label="Dismiss failure banner"
                  onClick={() => {
                    if (failureBannerKey) dismissBanner(failureBannerKey);
                  }}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>
          ) : !data.failure && retryingActivity && !isRetryBannerDismissed ? (
            <div
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs"
              data-testid="temporal-retry-callout"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="size-3.5 shrink-0 text-amber-700 dark:text-amber-300" />
                <span className="truncate text-foreground">
                  <span className="font-medium">Retrying activity</span>{" "}
                  <code className="font-mono">
                    {retryingActivity.activityType}
                  </code>{" "}
                  (attempt {retryingActivity.attempt}
                  {retryingActivity.maximumAttempts > 0
                    ? `/${retryingActivity.maximumAttempts}`
                    : ""}
                  {nextAttemptTime ? (
                    <>
                      , next <TemporalTime iso={nextAttemptTime} />
                    </>
                  ) : null}
                  ): {retryingActivity.lastFailure?.message}
                </span>
                {extraRetryingCount > 0 ? (
                  <Badge variant="warning" className="shrink-0 text-2xs">
                    +{extraRetryingCount} more
                  </Badge>
                ) : null}
              </div>
              <div className="flex items-center gap-1.5">
                {(metadata.data?.signals?.length ?? 0) > 0 ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => showInspectorTab("interact")}
                  >
                    Send Signal
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => showInspectorTab("pending")}
                >
                  Inspect Pending
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  aria-label="Dismiss retrying activity banner"
                  onClick={() => {
                    setDismissedBanners((prev) => {
                      const next = new Set(prev);
                      for (const key of retryingActivityKeys) {
                        next.add(key);
                      }
                      return Array.from(next);
                    });
                  }}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>
          ) : !data.failure &&
            !retryingActivity &&
            failedSpan &&
            !isBannerDismissed(failedSpanBannerKey) ? (
            <div
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs"
              data-testid="temporal-failed-activity-callout"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="size-3.5 shrink-0 text-destructive" />
                <span className="truncate text-foreground">
                  <span className="font-medium">
                    {FAILED_SPAN_KIND_LABEL[failedSpan.kind]} failed
                  </span>{" "}
                  <code className="font-mono">{failedSpan.label}</code>
                  {failedSpan.error ? `: ${failedSpan.error.message}` : ""}
                </span>
                {extraFailedSpanCount > 0 ? (
                  <Badge variant="destructive" className="shrink-0 text-2xs">
                    +{extraFailedSpanCount} more
                  </Badge>
                ) : null}
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => inspectSpan(failedSpan.id)}
                >
                  Inspect Span
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  aria-label="Dismiss failed activity banner"
                  onClick={() => {
                    if (failedSpanBannerKey) dismissBanner(failedSpanBannerKey);
                  }}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>
          ) : null}

          {/* On a narrow page the panels stack and the page scrolls as one. */}
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col overflow-y-auto @4xl:grid @4xl:overflow-visible",
              isInspectorOpen
                ? "@4xl:grid-cols-[minmax(0,1fr)_340px]"
                : "@4xl:grid-cols-[minmax(0,1fr)]",
            )}
          >
            <div className="flex min-h-0 min-w-0 flex-col @max-4xl:shrink-0">
              {spans.length > 0 ? (
                <TemporalTimeline
                  highlightedSpanIds={
                    searchResult && searchResult.matchingSpanIds.size > 0
                      ? Array.from(searchResult.matchingSpanIds)
                      : historyTab === "diagram" && !selectedSpanId
                        ? diagramSpanIds
                        : undefined
                  }
                  namespace={namespace}
                  onOpenExecution={onOpenExecution}
                  onSelectSpan={(spanId) => {
                    // Compare has no span of its own to show.
                    if (historyTab === "compare") {
                      setHistoryTab("grouped");
                    }

                    selectSpan(spanId);
                  }}
                  selectedSpanId={selectedSpanId}
                  spans={spans}
                  startTime={execution.startTime}
                  totalDurationMs={totalDurationMs}
                />
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <TemporalSegmentedControl
                    ariaLabel="History view"
                    // Four views do not fit a narrow page at their full padding.
                    className="@max-lg:gap-0 @max-lg:[&>button]:px-1.5"
                    onChange={setHistoryTab}
                    options={[
                      {
                        count: spans.length,
                        label: "Grouped Spans",
                        value: "grouped",
                      },
                      {
                        count: rawEvents.length,
                        label: "Raw Events",
                        value: "raw",
                      },
                      // A run from a history file has no type on the server to draw.
                      ...(imported
                        ? []
                        : [
                            {
                              label: "Diagram",
                              title:
                                "The steps of this Workflow Type, with this run marked",
                              value: "diagram" as const,
                            },
                          ]),
                      ...(hasSeveralRuns
                        ? [
                            {
                              ...(runCount !== undefined
                                ? { count: runCount }
                                : {}),
                              label: "Runs",
                              title: "Every run of this Workflow ID",
                              value: "runs" as const,
                            },
                          ]
                        : []),
                      ...(!imported
                        ? [
                            {
                              label: "Compare",
                              title:
                                "Compare this run against a previous, sibling, or recent completed run",
                              value: "compare" as const,
                            },
                          ]
                        : []),
                    ]}
                    value={historyTab}
                  />
                  {historyTab === "diagram" && runTypeMap && versionTypeMap ? (
                    <TemporalRunDiagramInfo
                      detail={data}
                      isRedrawing={typeMap.isFetching && typeMapDraw.redraw > 0}
                      map={versionTypeMap}
                      onRedraw={(sampleSize) =>
                        setTypeMapDraw((draw) => ({
                          redraw: draw.redraw + 1,
                          sampleSize,
                        }))
                      }
                      typeUrl={createUrl({
                        temporalNsParam: namespace,
                        temporalSectionParam: "types",
                        temporalTypeParam: execution.workflowType,
                        viewParam: "temporal",
                      })}
                    />
                  ) : null}
                  {historyTab !== "compare" && historyTab !== "runs" ? (
                    <TemporalRunStepper
                      isOpen={isRunning || isPaused}
                      onChange={(position) =>
                        selectSpan(
                          position === null
                            ? null
                            : (steps[position]?.id ?? null),
                        )
                      }
                      position={stepPosition}
                      steps={steps}
                    />
                  ) : null}
                </div>
                {historyTab === "grouped" ||
                historyTab === "raw" ||
                historyTab === "diagram" ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <div
                      className="flex items-center gap-1"
                      data-testid="temporal-history-search"
                    >
                      <div className="relative flex items-center">
                        <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
                        <Input
                          aria-label="Search run history and payloads"
                          value={historySearch}
                          onChange={(e) => {
                            setHistorySearch(e.target.value);
                            setSearchMatchIndex(null);
                            setPayloadReveal(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && searchMatches.length > 0) {
                              e.preventDefault();
                              jumpToSearchMatch(
                                clampedSearchIndex === null
                                  ? e.shiftKey
                                    ? searchMatches.length - 1
                                    : 0
                                  : e.shiftKey
                                    ? clampedSearchIndex - 1
                                    : clampedSearchIndex + 1,
                              );
                            }
                          }}
                          placeholder="Search payloads, errors, events…"
                          className="h-8 w-56 pl-7 pr-7 text-xs @max-lg:w-44"
                        />
                        {historySearch ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label="Clear history search"
                            onClick={() => {
                              setHistorySearch("");
                              setSearchMatchIndex(null);
                              setPayloadReveal(null);
                            }}
                            className="absolute right-1 size-6 text-muted-foreground hover:text-foreground"
                          >
                            <X className="size-3" />
                          </Button>
                        ) : null}
                      </div>
                      {historySearch.trim() ? (
                        <div className="flex items-center gap-1">
                          <span
                            className="font-mono text-2xs tabular-nums text-muted-foreground"
                            data-testid="temporal-history-search-count"
                          >
                            {searchMatches.length === 0
                              ? "0 matches"
                              : clampedSearchIndex === null
                                ? `${searchMatches.length} ${searchMatches.length === 1 ? "match" : "matches"}`
                                : `${clampedSearchIndex + 1}/${searchMatches.length}`}
                          </span>
                          <Button
                            variant="outline"
                            size="xs"
                            className="w-6 px-0"
                            disabled={searchMatches.length === 0}
                            aria-label="Previous search match"
                            onClick={() =>
                              jumpToSearchMatch(
                                clampedSearchIndex === null
                                  ? searchMatches.length - 1
                                  : clampedSearchIndex - 1,
                              )
                            }
                          >
                            <ArrowUp className="size-3" />
                          </Button>
                          <Button
                            variant="outline"
                            size="xs"
                            className="w-6 px-0"
                            disabled={searchMatches.length === 0}
                            aria-label="Next search match"
                            onClick={() =>
                              jumpToSearchMatch(
                                clampedSearchIndex === null
                                  ? 0
                                  : clampedSearchIndex + 1,
                              )
                            }
                          >
                            <ArrowDown className="size-3" />
                          </Button>
                        </div>
                      ) : null}
                    </div>
                    {historyTab === "raw" ? (
                      <>
                        {filteredRawEvents.length < rawEvents.length ? (
                          <span
                            className="font-mono text-2xs text-muted-foreground tabular-nums"
                            data-testid="temporal-raw-shown"
                          >
                            {filteredRawEvents.length.toLocaleString("en-US")}{" "}
                            of {rawEvents.length.toLocaleString("en-US")} shown
                          </span>
                        ) : null}
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="outline"
                              size="sm"
                              data-testid="temporal-event-type-filter"
                            >
                              <ListFilter />
                              Event Types
                              {hiddenEventTypes.length > 0
                                ? ` (${eventTypes.length - hiddenEventTypes.length}/${eventTypes.length})`
                                : ""}
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="end"
                            className="max-h-80 w-[22rem] overflow-y-auto [&_[role=menuitem]]:text-xs"
                          >
                            <DropdownMenuItem
                              onSelect={(event) => {
                                event.preventDefault();
                                setHiddenEventTypes(
                                  hiddenEventTypes.length > 0 ? [] : eventTypes,
                                );
                              }}
                            >
                              {hiddenEventTypes.length > 0
                                ? "Show All"
                                : "Hide All"}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            {eventTypes.map((type) => (
                              <DropdownMenuCheckboxItem
                                key={type}
                                checked={!hiddenEventTypes.includes(type)}
                                className="font-mono text-xs"
                                // Keep the menu open, so several types can be changed at once.
                                onSelect={(event) => event.preventDefault()}
                                onCheckedChange={(checked) =>
                                  setHiddenEventTypes((hidden) =>
                                    checked
                                      ? hidden.filter((item) => item !== type)
                                      : [...hidden, type],
                                  )
                                }
                              >
                                {type}
                              </DropdownMenuCheckboxItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                        <Input
                          aria-label="Filter raw events"
                          value={rawFilter}
                          onChange={(e) => setRawFilter(e.target.value)}
                          placeholder="Filter raw events"
                          className="h-8 w-56 text-xs @max-lg:w-40"
                        />
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {data.historyTruncated ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-amber-500/10 px-4 py-1.5 text-2xs text-foreground">
                  <p>
                    This run has{" "}
                    {execution.historyLength.toLocaleString("en-US")} events.{" "}
                    {data.historyTailIncluded
                      ? `Studio shows the first events and the latest events (${rawEvents.length.toLocaleString("en-US")} loaded).`
                      : `Studio shows the first ${rawEvents.length.toLocaleString("en-US")}.`}
                  </p>
                  {fullHistoryDownloadUrl ? (
                    <a
                      href={fullHistoryDownloadUrl}
                      download={`${workflowId}-${execution.runId.slice(0, 8)}.history.json`}
                      className="inline-flex items-center gap-1 font-medium underline underline-offset-2 hover:text-foreground"
                    >
                      <Download className="size-3" />
                      Download full replay JSON
                    </a>
                  ) : null}
                </div>
              ) : null}

              <div
                ref={historyListRef}
                className="min-h-0 flex-1 overflow-y-auto @max-4xl:max-h-[28rem] @max-4xl:flex-none"
              >
                {historyTab === "runs" && !imported ? (
                  <TemporalWorkflowRuns
                    currentRunId={execution.runId}
                    followMode={followMode}
                    namespace={namespace}
                    onCompareRun={(baselineRunId) => {
                      setCompareBaseline({
                        runId: baselineRunId,
                        workflowId,
                      });
                      setHistoryTab("compare");
                    }}
                    onOpenExecution={onOpenExecution}
                    workflowId={workflowId}
                  />
                ) : historyTab === "compare" && !imported ? (
                  <TemporalRunCompare
                    detail={data}
                    initialBaseline={compareBaseline}
                    namespace={namespace}
                    onOpenExecution={onOpenExecution}
                  />
                ) : historyTab === "diagram" ? (
                  <TemporalRunDiagram
                    detail={data}
                    error={typeMap.error}
                    isError={typeMap.isError}
                    map={versionTypeMap}
                    onActiveSpanIdsChange={setDiagramSpanIds}
                    onRetry={() => void typeMap.refetch()}
                    onSelectNode={(nodeId) => {
                      setPendingDiagramSpanId(null);
                      setDiagramNodeId(nodeId);

                      // A step this run took moves the run to its latest visit.
                      const visit =
                        nodeId && runTypeMap
                          ? [...steps]
                              .reverse()
                              .find(
                                (span) =>
                                  typeMapStepId(span, runTypeMap) === nodeId,
                              )
                          : undefined;

                      if (visit) {
                        setSelectedSpanId(visit.id);
                      }
                    }}
                    position={stepPosition}
                    selectedNodeId={diagramNodeId}
                  />
                ) : historyTab === "grouped" ? (
                  spans.length === 0 ? (
                    <p className="p-10 text-center text-xs text-muted-foreground">
                      {isClosed
                        ? "This run closed without an Activity, a Timer, a Signal or a Child Workflow."
                        : "No Activity, Timer, Signal or Child Workflow so far."}{" "}
                      Raw Events shows the lifecycle events.
                    </p>
                  ) : (
                    <div className="[&>*+*]:border-t [&>*+*]:border-border/60">
                      {spans.map((span) => {
                        const matchingPending =
                          span.kind === "activity" &&
                          span.activityId &&
                          span.closedEventId === undefined
                            ? pendingActivities.find(
                                (pa) => pa.activityId === span.activityId,
                              )
                            : undefined;
                        return (
                          <GroupedSpanRow
                            key={span.id}
                            canAct={canAct}
                            highlightQuery={historySearch.trim() || undefined}
                            inputEntityLinks={entityLinksBySource.get(
                              `span:${span.id}:input`,
                            )}
                            inputForceOpenPaths={searchResult?.pathsByTarget.get(
                              `span:${span.id}:input`,
                            )}
                            inputRevealRequest={revealRequestFor(
                              `span:${span.id}:input`,
                            )}
                            isExpanded={selectedSpanId === span.id}
                            isPendingAction={activityOperation.isPending}
                            isSearchMatch={
                              searchResult?.matchingSpanIds.has(span.id) ===
                              true
                            }
                            onActivityOperation={runActivityOperation}
                            onKeyDown={moveBetweenHistoryRows}
                            onShowInDiagram={
                              imported
                                ? undefined
                                : () => {
                                    selectSpan(span.id);
                                    setHistoryTab("diagram");
                                  }
                            }
                            onToggle={() =>
                              selectSpan(
                                selectedSpanId === span.id ? null : span.id,
                              )
                            }
                            outputEntityLinks={entityLinksBySource.get(
                              `span:${span.id}:output`,
                            )}
                            outputForceOpenPaths={searchResult?.pathsByTarget.get(
                              `span:${span.id}:output`,
                            )}
                            outputRevealRequest={revealRequestFor(
                              `span:${span.id}:output`,
                            )}
                            pendingActivity={matchingPending}
                            span={span}
                            supportsActivityOperations={
                              capabilities?.supportsActivityOperations === true
                            }
                            typeMap={imported ? null : versionTypeMap}
                          />
                        );
                      })}
                    </div>
                  )
                ) : filteredRawEvents.length === 0 ? (
                  <p className="p-10 text-center text-xs text-muted-foreground">
                    No events match this filter.
                  </p>
                ) : (
                  <div className="[&>*+*]:border-t [&>*+*]:border-border/60">
                    {filteredRawEvents.map((evt) => {
                      const isExpanded = expandedRawId === evt.eventId;
                      const gap = eventGaps.get(evt.eventId);

                      return (
                        <div
                          key={evt.eventId}
                          className={cn(
                            "text-xs",
                            // The events of the span the page is on. A shadow, because the list's dividers set the border colour.
                            selectedEventIds.has(evt.eventId) &&
                              "shadow-[inset_2px_0_0_var(--prism-cyan-500)]",
                            searchResult?.matchingEventIds.has(evt.eventId) &&
                              "bg-amber-500/10",
                            activeSearchMatch?.eventId === evt.eventId &&
                              "ring-1 ring-inset ring-amber-500/60",
                          )}
                          data-temporal-event={evt.eventId}
                        >
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            data-history-row
                            onClick={() =>
                              setExpandedRawId(isExpanded ? null : evt.eventId)
                            }
                            onKeyDown={moveBetweenHistoryRows}
                            className="grid w-full grid-cols-[16px_48px_minmax(0,1fr)_auto_auto] items-center gap-3 px-4 py-2 text-left hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @max-lg:grid-cols-[16px_36px_minmax(0,1fr)_auto] @max-lg:gap-2"
                          >
                            {isExpanded ? (
                              <ChevronDown className="size-3.5 text-muted-foreground" />
                            ) : (
                              <ChevronRight className="size-3.5 text-muted-foreground" />
                            )}
                            <span className="font-mono text-2xs text-muted-foreground">
                              #{evt.eventId}
                            </span>
                            <span className="flex min-w-0 items-baseline gap-2">
                              {/* The detail gives way first: the event type is cut only when it alone does not fit. */}
                              <span
                                className="max-w-full shrink-0 truncate font-mono font-medium text-foreground"
                                title={evt.eventType}
                              >
                                {evt.eventType}
                              </span>
                              {eventDetails.get(evt.eventId) ? (
                                <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
                                  {eventDetails.get(evt.eventId)}
                                </span>
                              ) : null}
                            </span>
                            <span
                              className="text-right font-mono text-2xs tabular-nums text-muted-foreground @max-lg:hidden"
                              title={
                                gap
                                  ? `${formatDuration(gap.ms)} after event #${gap.afterEventId}`
                                  : undefined
                              }
                            >
                              {gap ? `gap ${formatDuration(gap.ms)}` : ""}
                            </span>
                            <span
                              className="text-right font-mono text-2xs tabular-nums text-muted-foreground"
                              title="Time since the run started"
                            >
                              +{formatDuration(evt.offsetMs)}
                            </span>
                          </button>
                          {isExpanded ? (
                            <div className="border-t border-border/60 bg-muted/20 py-3 pr-4 pl-11">
                              <div className="mb-2 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                                <TemporalTime iso={evt.eventTime} />
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  className="text-muted-foreground"
                                  onClick={() => {
                                    const hash = createUrl({
                                      ...(temporalFollowParam
                                        ? { temporalFollowParam }
                                        : {}),
                                      temporalEventParam: String(evt.eventId),
                                      temporalNsParam: namespace,
                                      temporalRunParam: execution.runId,
                                      temporalWfParam: execution.workflowId,
                                      viewParam: "temporal",
                                    });
                                    const eventUrl = `${window.location.origin}${window.location.pathname}${window.location.search}${hash}`;
                                    void navigator.clipboard
                                      .writeText(eventUrl)
                                      .then(
                                        () =>
                                          toast.success(
                                            `Copied a link to event ${evt.eventId}`,
                                          ),
                                        () =>
                                          toast.error(
                                            "Failed to copy link to clipboard",
                                          ),
                                      );
                                  }}
                                >
                                  <Link2 />
                                  Copy Link
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  className="text-muted-foreground"
                                  onClick={() => {
                                    void navigator.clipboard
                                      .writeText(safeJsonPretty(evt.attributes))
                                      .then(
                                        () =>
                                          toast.success(
                                            `Copied the attributes of event ${evt.eventId}`,
                                          ),
                                        () =>
                                          toast.error(
                                            "Failed to copy JSON to clipboard",
                                          ),
                                      );
                                  }}
                                >
                                  <Copy />
                                  Copy JSON
                                </Button>
                                {canReset &&
                                evt.eventType === "WorkflowTaskCompleted" ? (
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    onClick={() => {
                                      rememberDialogOpener();
                                      setResetTarget({
                                        eventId: evt.eventId,
                                        runId: execution.runId,
                                      });
                                    }}
                                  >
                                    <History />
                                    Reset to Here
                                  </Button>
                                ) : null}
                              </div>
                              <pre className="max-h-80 overflow-auto font-mono text-xs text-foreground">
                                {safeJsonPretty(evt.attributes)}
                              </pre>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {isInspectorOpen ? (
              <aside
                id="temporal-inspector"
                className="flex min-h-0 min-w-0 flex-col border-t border-border bg-card @max-4xl:min-h-80 @max-4xl:shrink-0 @4xl:border-t-0 @4xl:border-l"
              >
                <div
                  role="tablist"
                  aria-label="Execution inspector"
                  className="flex border-b border-border text-xs"
                >
                  {inspectorTabs.map((tab, index) => {
                    const isActive = inspectorTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        id={`temporal-inspector-tab-${tab.id}`}
                        aria-controls="temporal-inspector-panel"
                        aria-selected={isActive}
                        tabIndex={isActive ? 0 : -1}
                        onClick={() => setInspectorTab(tab.id)}
                        onKeyDown={(e) => {
                          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") {
                            return;
                          }
                          e.preventDefault();
                          const step = e.key === "ArrowRight" ? 1 : -1;
                          const next =
                            inspectorTabs[
                              (index + step + inspectorTabs.length) %
                                inspectorTabs.length
                            ]!;
                          setInspectorTab(next.id);
                          document
                            .getElementById(`temporal-inspector-tab-${next.id}`)
                            ?.focus();
                        }}
                        className={cn(
                          "-mb-px h-10 flex-1 whitespace-nowrap border-b-2 px-1 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isActive
                            ? "border-foreground font-medium text-foreground"
                            : "border-transparent text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <div
                  role="tabpanel"
                  id="temporal-inspector-panel"
                  aria-labelledby={`temporal-inspector-tab-${inspectorTab}`}
                  className="min-h-0 flex-1 overflow-y-auto p-4"
                >
                  {imported && inspectorTab !== "meta" ? (
                    <p className="text-xs text-muted-foreground">
                      This run comes from a history file. Queries, Signals and
                      related runs need the server it ran on. The Input &amp;
                      Result tab shows what the file holds.
                    </p>
                  ) : inspectorTab === "interact" ? (
                    <TemporalInteractPanel
                      isRunning={isRunning}
                      namespace={namespace}
                      runId={execution.runId}
                      spans={spans}
                      workflowId={workflowId}
                      workflowType={execution.workflowType}
                    />
                  ) : inspectorTab === "pending" ? (
                    pendingActivities.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        No pending activities.
                      </p>
                    ) : (
                      <div className="flex flex-col gap-3">
                        {pendingActivities.map((pa) => {
                          const matchingSpan = spans.find(
                            (span) =>
                              span.kind === "activity" &&
                              span.activityId === pa.activityId &&
                              span.closedEventId === undefined,
                          );
                          return (
                            <TemporalPendingActivityCard
                              key={pa.activityId}
                              canAct={canAct}
                              isPendingAction={activityOperation.isPending}
                              onActivityOperation={runActivityOperation}
                              pending={pa}
                              policy={matchingSpan?.activityPolicy}
                              scheduledTimestamp={matchingSpan?.timestamp}
                              supportsActivityOperations={
                                capabilities?.supportsActivityOperations ===
                                true
                              }
                            />
                          );
                        })}
                      </div>
                    )
                  ) : inspectorTab === "related" ? (
                    <TemporalRelatedPanel
                      correlatedEntities={correlatedEntities}
                      execution={execution}
                      onOpenExecution={onOpenExecution}
                      searchStreamName={targetStream}
                      spans={spans}
                      streamsUrl={
                        typeof streamsUrl === "string" ? streamsUrl : undefined
                      }
                    />
                  ) : inspectorTab === "stack" ? (
                    <StackPanel
                      namespace={namespace}
                      runId={execution.runId}
                      workflowId={workflowId}
                    />
                  ) : (
                    <div className="flex flex-col gap-4">
                      {data.details ? (
                        <MetaBlock label="Details">{data.details}</MetaBlock>
                      ) : null}
                      <PayloadBlock
                        emptyText="This run was started with no input."
                        entityLinksByPath={entityLinksBySource.get("input")}
                        forceOpenPaths={searchResult?.pathsByTarget.get(
                          "workflow:input",
                        )}
                        highlightQuery={historySearch.trim() || undefined}
                        label="Workflow Input"
                        name="the Workflow input"
                        revealRequest={revealRequestFor("workflow:input")}
                        viewClassName={META_VIEW_CLASS}
                        value={data.input}
                      />
                      {data.result !== undefined ? (
                        <PayloadBlock
                          emptyText=""
                          entityLinksByPath={entityLinksBySource.get("result")}
                          forceOpenPaths={searchResult?.pathsByTarget.get(
                            "workflow:result",
                          )}
                          highlightQuery={historySearch.trim() || undefined}
                          label="Workflow Result"
                          name="the Workflow result"
                          revealRequest={revealRequestFor("workflow:result")}
                          viewClassName={META_VIEW_CLASS}
                          value={data.result}
                        />
                      ) : null}
                      {data.failure ? (
                        <div className="flex min-w-0 flex-col gap-1.5">
                          <TemporalSectionLabel>Failure</TemporalSectionLabel>
                          <TemporalFailurePanel failure={data.failure} />
                        </div>
                      ) : null}
                      {Object.keys(execution.memo).length > 0 ? (
                        <PayloadBlock
                          emptyText=""
                          entityLinksByPath={entityLinksBySource.get("memo")}
                          forceOpenPaths={searchResult?.pathsByTarget.get(
                            "workflow:memo",
                          )}
                          highlightQuery={historySearch.trim() || undefined}
                          label="Memo"
                          name="the memo"
                          revealRequest={revealRequestFor("workflow:memo")}
                          viewClassName={META_VIEW_CLASS}
                          value={execution.memo}
                        />
                      ) : null}
                    </div>
                  )}
                </div>
              </aside>
            ) : null}
          </div>
        </div>
      )}

      <TemporalConfirmDialog
        confirmLabel="Terminate Workflow"
        defaultReason="Terminated via Prisma Studio"
        description={`This stops ${workflowId} immediately, without running cleanup logic.`}
        isPending={terminateWorkflow.isPending}
        onConfirm={async (reason) => {
          if (!terminateTargetRunId) return;

          try {
            await terminateWorkflow.mutateAsync({
              reason: reason || "Terminated via Prisma Studio",
              runId: terminateTargetRunId,
              workflowId,
            });
            toast.success(`Terminated ${workflowId}`);
          } catch (e) {
            toast.error(e instanceof Error ? e.message : String(e));
            throw e;
          }
        }}
        onOpenChange={(open) => {
          if (open) {
            return;
          }

          setTerminateTargetRunId(null);
          restoreFocusAfterDialog();
        }}
        open={terminateTargetRunId !== null}
        reasonLabel="Termination reason"
        showReasonInput
        title="Terminate workflow?"
      />

      <TemporalConfirmDialog
        confirmLabel="Reset Execution"
        defaultReason="Reset via Prisma Studio"
        description={`This starts a new run of ${workflowId} from the history up to event ${resetTarget?.eventId ?? ""}, and terminates this run if it is still open. Activities after that event run again.`}
        isPending={resetWorkflow.isPending}
        onConfirm={async (reason) => {
          if (!resetTarget) return;

          try {
            const result = await resetWorkflow.mutateAsync({
              eventId: resetTarget.eventId,
              reason,
              runId: resetTarget.runId,
              workflowId,
            });
            toast.success(`Reset ${workflowId}. Opened the new run.`);
            onOpenExecution(workflowId, result.runId);
          } catch (e) {
            toast.error(e instanceof Error ? e.message : String(e));
            throw e;
          }
        }}
        onOpenChange={(open) => {
          if (open) {
            return;
          }

          setResetTarget(null);
          restoreFocusAfterDialog();
        }}
        open={resetTarget !== null}
        reasonLabel="Reset reason"
        showReasonInput
        title="Reset workflow execution?"
        variant="default"
      />

      <TemporalConfirmDialog
        confirmLabel="Request Cancel"
        description={`This asks ${workflowId} to cancel. The Workflow decides what happens next: it can run its cleanup code first, and it can ignore the request.`}
        isPending={cancelWorkflow.isPending}
        onConfirm={async () => {
          if (!cancelTargetRunId) return;

          try {
            await cancelWorkflow.mutateAsync({
              runId: cancelTargetRunId,
              workflowId,
            });
            toast.success(`Cancel requested for ${workflowId}`);
          } catch (e) {
            toast.error(e instanceof Error ? e.message : String(e));
            throw e;
          }
        }}
        onOpenChange={(open) => {
          if (open) {
            return;
          }

          setCancelTargetRunId(null);
          restoreFocusAfterDialog();
        }}
        open={cancelTargetRunId !== null}
        title="Request cancellation of this run?"
        variant="default"
      />

      <TemporalConfirmDialog
        confirmLabel="Reset Sticky Queue"
        description={`This clears the sticky Worker cache for ${workflowId} so the next Workflow Task can be picked up by any Worker on its Task Queue.`}
        isPending={resetStickyTaskQueue.isPending}
        onConfirm={async () => {
          if (!resetStickyTargetRunId) return;

          try {
            await resetStickyTaskQueue.mutateAsync({
              runId: resetStickyTargetRunId,
              workflowId,
            });
            toast.success(`Sticky queue reset for ${workflowId}`);
          } catch (e) {
            toast.error(e instanceof Error ? e.message : String(e));
            throw e;
          }
        }}
        onOpenChange={(open) => {
          if (open) {
            return;
          }

          setResetStickyTargetRunId(null);
          restoreFocusAfterDialog();
        }}
        open={resetStickyTargetRunId !== null}
        title="Reset sticky task queue?"
        variant="default"
      />

      <TemporalConfirmDialog
        confirmLabel="Reset Activity"
        description={`This drops the attempts Activity ${resetActivityTarget?.activityId ?? ""} has made, starts them from one again and runs it now, without waiting for the next retry.`}
        isPending={activityOperation.isPending}
        onConfirm={async () => {
          if (resetActivityTarget !== null) {
            await sendActivityOperation(
              resetActivityTarget.activityId,
              "reset",
              resetActivityTarget.runId,
            );
          }
        }}
        onOpenChange={(open) => {
          if (open) {
            return;
          }

          setResetActivityTarget(null);
          restoreFocusAfterDialog();
        }}
        open={resetActivityTarget !== null}
        title="Reset this Activity?"
        variant="default"
      />
    </div>
  );
}

/**
 * One short fact per raw event that tells it apart from others of its type:
 * the Activity, Workflow, Signal or Timer it belongs to, or the failure message.
 */
function describeRawEvents(
  events: TemporalExecutionDetail["rawEvents"],
): Map<number, string> {
  const names = new Map<number, string>();
  const details = new Map<number, string>();
  const text = (value: unknown) =>
    typeof value === "string" && value ? value : undefined;
  const nameOf = (value: unknown) =>
    value && typeof value === "object"
      ? text((value as { name?: unknown }).name)
      : undefined;

  const toEventId = (value: unknown): number | undefined => {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && /^\d+$/.test(value)) {
      const parsed = Number(value);
      return Number.isSafeInteger(parsed) ? parsed : undefined;
    }
    return undefined;
  };

  for (const event of events) {
    const eventId = toEventId(event.eventId) ?? event.eventId;
    const attributes = event.attributes ?? {};
    const ownName =
      nameOf(attributes.activityType) ??
      nameOf(attributes.workflowType) ??
      text(attributes.signalName) ??
      text(attributes.markerName) ??
      (text(attributes.timerId)
        ? `Timer ${String(attributes.timerId)}`
        : undefined);
    const name =
      ownName ??
      [
        attributes.scheduledEventId,
        attributes.initiatedEventId,
        attributes.startedEventId,
      ]
        .map((id) => {
          const numericId = toEventId(id);
          return numericId !== undefined ? names.get(numericId) : undefined;
        })
        .find(Boolean);
    const failure = attributes.failure as { message?: unknown } | undefined;
    const detail = [name, text(failure?.message)].filter(Boolean).join(" · ");

    if (name) {
      names.set(eventId, name);
    }

    if (detail) {
      details.set(eventId, detail);
    }
  }

  return details;
}

function StackPanel(props: {
  namespace: string;
  runId: string;
  workflowId: string;
}) {
  const stack = useTemporalWorkflowStack(props);
  const stackError =
    stack.error instanceof Error
      ? stack.error.message
      : String(stack.error ?? "");

  return (
    <div className="flex flex-col gap-3 text-xs" data-testid="temporal-stack">
      <div className="flex items-center justify-between gap-2">
        <TemporalSectionLabel>Call Stack</TemporalSectionLabel>
        <Button
          variant="outline"
          size="xs"
          disabled={stack.isFetching}
          onClick={() => void stack.refetch()}
        >
          <RefreshCw
            className={cn(stack.isFetching && "motion-safe:animate-spin")}
          />
          Refresh
        </Button>
      </div>
      {stack.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : stack.data !== undefined ? (
        <>
          {stack.isError ? (
            <TemporalRefreshError
              className="rounded-md border"
              error={stack.error}
              onRetry={() => void stack.refetch()}
            />
          ) : null}
          {stack.data ? (
            <pre className="overflow-auto whitespace-pre-wrap rounded-md border border-border bg-muted/30 p-3 font-mono text-xs text-foreground">
              {stack.data}
            </pre>
          ) : (
            <p className="text-muted-foreground">
              The Workflow is not waiting on anything.
            </p>
          )}
        </>
      ) : stack.isError ? (
        /not enabled/i.test(stackError) ? (
          <p className="text-muted-foreground">
            The Worker that answered does not record call stacks. The TypeScript
            SDK records them on Node.js only, so a Worker on Bun cannot answer
            this.
          </p>
        ) : (
          <p className="text-muted-foreground">
            No Worker answered the call stack Query:{" "}
            <span className="text-foreground">{stackError}</span>
          </p>
        )
      ) : (
        <p className="text-muted-foreground">
          The Workflow is not waiting on anything.
        </p>
      )}
    </div>
  );
}

function MetaBlock(props: {
  children: React.ReactNode;
  label: string;
  tone?: "danger";
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <TemporalSectionLabel>{props.label}</TemporalSectionLabel>
      <p
        className={cn(
          "max-h-44 overflow-auto whitespace-pre-wrap rounded-md border px-3 py-2.5 text-xs leading-5 text-foreground",
          props.tone === "danger"
            ? "border-destructive/30 bg-destructive/10"
            : "border-border bg-background",
        )}
      >
        {props.children}
      </p>
    </div>
  );
}

const META_VIEW_CLASS = "max-h-72";

const SPAN_VIEW_CLASS = "max-h-56 bg-card";

function payloadTargetForSearchMatch(
  match: HistorySearchMatch,
  spans: readonly TemporalGroupedSpan[],
): string | null {
  if (!match.jsonPath) {
    return null;
  }
  if (match.scope === "workflow") {
    for (const key of ["input", "result", "memo"] as const) {
      if (
        match.field === key ||
        match.field.startsWith(`${key}.`) ||
        match.field.startsWith(`${key}[`)
      ) {
        return `workflow:${key}`;
      }
    }
    return null;
  }
  if (match.scope === "span" && match.spanId) {
    const span = spans.find((s) => s.id === match.spanId);
    if (!span) {
      return null;
    }
    for (const kind of ["input", "output"] as const) {
      const prefix = `${span.label} ${kind}`;
      if (
        match.field === prefix ||
        match.field.startsWith(`${prefix}.`) ||
        match.field.startsWith(`${prefix}[`)
      ) {
        return `span:${span.id}:${kind}`;
      }
    }
  }
  return null;
}

/** A payload as JSON with a button that copies it, or a sentence when there is none. */
function PayloadBlock(props: {
  emptyText: string;
  entityLinksByPath?: ReadonlyMap<string, PayloadEntityLink>;
  forceOpenPaths?: ReadonlySet<string>;
  highlightQuery?: string;
  label: React.ReactNode;
  /** What the copy button names, such as "the Workflow input". */
  name: string;
  revealRequest?: PayloadRevealRequest;
  value: unknown;
  viewClassName: string;
}) {
  const {
    emptyText,
    entityLinksByPath,
    forceOpenPaths,
    highlightQuery,
    label,
    name,
    revealRequest,
    value,
    viewClassName,
  } = props;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <TemporalSectionLabel>{label}</TemporalSectionLabel>
          {typeof value === "object" && value !== null ? (
            <span className="shrink-0 text-2xs text-muted-foreground">
              {payloadSizeText(value as Record<string, unknown>)}
            </span>
          ) : null}
        </div>
        {value === undefined ? null : (
          <TemporalCopyButton
            label={`Copy ${name}`}
            toastText={`Copied ${name}`}
            value={safeJsonPretty(value)}
          />
        )}
      </div>
      {value === undefined ? (
        <p className="text-xs text-muted-foreground">{emptyText}</p>
      ) : (
        <TemporalPayloadView
          className={viewClassName}
          entityLinksByPath={entityLinksByPath}
          forceOpenPaths={forceOpenPaths}
          highlightQuery={highlightQuery}
          revealRequest={revealRequest}
          value={value}
        />
      )}
    </div>
  );
}

const WORKFLOW_TASK_CAUSE_LABELS: Record<string, string> = {
  BAD_BINARY: "Bad worker binary",
  NON_DETERMINISTIC_ERROR: "Non-deterministic workflow replay",
  TIMEOUT_SCHEDULE_TO_START: "Workflow Task timed out waiting for worker",
  TIMEOUT_START_TO_CLOSE: "Workflow Task timed out",
  UNHANDLED_COMMAND: "Unhandled command",
  WORKFLOW_TASK_TIMED_OUT: "Workflow Task timed out",
  WORKFLOW_WORKER_UNHANDLED_FAILURE: "Unhandled workflow code failure",
};

function WorkflowTaskFailureCallout(props: {
  attempt?: number;
  failure: TemporalWorkflowTaskFailure;
  isClosed: boolean;
  loadedEventIds: ReadonlySet<number>;
  onCopyReplayTest: () => void;
  onDismiss: () => void;
  onJumpToEvent: (eventId: number) => void;
}) {
  const {
    attempt,
    failure,
    isClosed,
    loadedEventIds,
    onCopyReplayTest,
    onDismiss,
    onJumpToEvent,
  } = props;
  const normalizedCause = failure.cause.replace(
    /^WORKFLOW_TASK_FAILED_CAUSE_/,
    "",
  );
  const causeLabel =
    WORKFLOW_TASK_CAUSE_LABELS[normalizedCause] ??
    normalizedCause.replaceAll("_", " ").toLowerCase();
  const hasBuildDrift =
    Boolean(failure.previousBuildId) &&
    Boolean(failure.workerBuildId) &&
    failure.previousBuildId !== failure.workerBuildId;
  const isReferencedLoaded =
    failure.referencedEventId !== undefined &&
    loadedEventIds.has(failure.referencedEventId);
  const isFailureEventLoaded =
    failure.eventId !== undefined && loadedEventIds.has(failure.eventId);
  const missingEventId =
    failure.referencedEventId !== undefined && !isReferencedLoaded
      ? failure.referencedEventId
      : failure.referencedEventId === undefined &&
          failure.eventId !== undefined &&
          !isFailureEventLoaded
        ? failure.eventId
        : undefined;

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs"
      data-testid="temporal-wft-failure-callout"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <AlertTriangle className="size-3.5 shrink-0 text-destructive" />
          <span className="font-medium text-foreground">
            {isClosed ? "Workflow Task Failed" : "Workflow Task Blocked"} ·{" "}
            {causeLabel}
          </span>
          {attempt && attempt > 1 ? (
            <Badge variant="destructive" className="text-2xs">
              Attempt {attempt}
            </Badge>
          ) : null}
          {hasBuildDrift ? (
            <Badge
              variant="warning"
              className="font-mono text-2xs"
              data-testid="temporal-build-drift-badge"
            >
              Build drift: {failure.previousBuildId} → {failure.workerBuildId}
            </Badge>
          ) : failure.workerBuildId ? (
            <Badge variant="secondary" className="font-mono text-2xs">
              Build {failure.workerBuildId}
            </Badge>
          ) : null}
        </div>
        {failure.failure?.message ? (
          <p className="truncate font-mono text-2xs text-foreground/90">
            {failure.failure.message}
          </p>
        ) : null}
        {missingEventId !== undefined ? (
          <p className="text-2xs text-muted-foreground">
            Event #{missingEventId} is not in the loaded history slice; download
            the full history to inspect it.
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5">
        {isReferencedLoaded && failure.referencedEventId !== undefined ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onJumpToEvent(failure.referencedEventId!)}
          >
            Jump to Event #{failure.referencedEventId}
          </Button>
        ) : isFailureEventLoaded && failure.eventId !== undefined ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onJumpToEvent(failure.eventId)}
          >
            Inspect Event #{failure.eventId}
          </Button>
        ) : null}
        <Button variant="outline" size="sm" onClick={onCopyReplayTest}>
          <FileCode2 />
          Copy Replay Test
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 text-muted-foreground hover:text-foreground"
          aria-label="Dismiss Workflow Task banner"
          onClick={onDismiss}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

function GroupedSpanRow(props: {
  canAct: boolean;
  highlightQuery?: string;
  inputEntityLinks?: ReadonlyMap<string, PayloadEntityLink>;
  inputForceOpenPaths?: ReadonlySet<string>;
  inputRevealRequest?: PayloadRevealRequest;
  isExpanded: boolean;
  isPendingAction: boolean;
  isSearchMatch?: boolean;
  onActivityOperation: (
    activityId: string,
    operation: TemporalActivityOperation,
  ) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  onShowInDiagram?: (nodeId: string) => void;
  onToggle: () => void;
  outputEntityLinks?: ReadonlyMap<string, PayloadEntityLink>;
  outputForceOpenPaths?: ReadonlySet<string>;
  outputRevealRequest?: PayloadRevealRequest;
  pendingActivity?: TemporalPendingActivity;
  span: TemporalGroupedSpan;
  supportsActivityOperations: boolean;
  typeMap?: TemporalTypeMapResponse | null;
}) {
  const {
    canAct,
    highlightQuery,
    inputEntityLinks,
    inputForceOpenPaths,
    inputRevealRequest,
    span,
    isExpanded,
    isPendingAction,
    isSearchMatch,
    onActivityOperation,
    onKeyDown,
    onShowInDiagram,
    onToggle,
    outputEntityLinks,
    outputForceOpenPaths,
    outputRevealRequest,
    pendingActivity,
    supportsActivityOperations,
    typeMap,
  } = props;
  const isTimer = span.kind === "timer";
  const isOpenTimer = isTimer && span.status === "running";
  // An open Timer counts down, so its row reads the time again every second.
  const now = useNow(1_000, isOpenTimer);
  const timer = isTimer ? timerProgress(span, now) : null;
  const eventRange =
    span.closedEventId && span.closedEventId !== span.startedEventId
      ? `#${span.startedEventId}–${span.closedEventId}`
      : `#${span.startedEventId}`;
  const status = TEMPORAL_SPAN_STATUS[span.status];

  return (
    <div
      className={cn(
        "text-xs",
        isExpanded && "shadow-[inset_2px_0_0_var(--prism-cyan-500)]",
        isSearchMatch && "bg-amber-500/10",
      )}
      data-temporal-span={span.id}
    >
      <button
        type="button"
        aria-expanded={isExpanded}
        data-history-row
        onClick={onToggle}
        onKeyDown={onKeyDown}
        className={cn(
          // A narrow page drops the event numbers and sizes the status and the duration by their text.
          "grid w-full grid-cols-[16px_64px_minmax(0,1fr)_104px_84px] items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @max-lg:grid-cols-[16px_minmax(0,1fr)_auto_auto] @max-lg:gap-2",
          isExpanded && "bg-muted/40",
        )}
      >
        {isExpanded ? (
          <ChevronDown className="size-3.5 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3.5 text-muted-foreground" />
        )}
        <span className="font-mono text-2xs text-muted-foreground @max-lg:hidden">
          {eventRange}
        </span>
        <span className="flex min-w-0 items-baseline gap-2">
          {/* The summaries give way first: the name is cut only when it alone does not fit. */}
          <span
            className="max-w-full shrink-0 truncate font-mono font-medium text-foreground"
            title={span.label}
          >
            {span.label}
          </span>
          {span.userSummary ? (
            <span className="min-w-0 truncate text-foreground">
              {span.userSummary}
            </span>
          ) : null}
          {isOpenTimer && timer ? (
            <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
              {timer.leftMs > 0
                ? `fires in ${formatTimeLeft(timer.leftMs)}`
                : "due now"}
            </span>
          ) : span.summary ? (
            <span
              className="min-w-0 truncate font-mono text-2xs text-muted-foreground"
              title={span.summary}
            >
              {span.summary}
            </span>
          ) : null}
        </span>
        <TemporalStatusBadge
          className="justify-self-start"
          icon={status.icon}
          tone={status.tone}
        >
          {status.label}
        </TemporalStatusBadge>
        <span className="text-right font-mono tabular-nums text-muted-foreground">
          {isOpenTimer && timer
            ? `${formatTimeLeft(timer.leftMs)} left`
            : formatDuration(span.durationMs)}
        </span>
      </button>

      {isExpanded && isTimer ? (
        <TemporalTimerDetail
          map={typeMap}
          onShowInDiagram={onShowInDiagram}
          span={span}
        />
      ) : isExpanded ? (
        <div className="flex flex-col gap-4 border-t border-border/60 bg-muted/20 py-3 pr-4 pl-11">
          {pendingActivity ? (
            <TemporalPendingActivityCard
              canAct={canAct}
              isPendingAction={isPendingAction}
              onActivityOperation={onActivityOperation}
              pending={pendingActivity}
              policy={span.activityPolicy}
              scheduledTimestamp={span.timestamp}
              supportsActivityOperations={supportsActivityOperations}
            />
          ) : null}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <PayloadBlock
              emptyText="No input."
              entityLinksByPath={inputEntityLinks}
              forceOpenPaths={inputForceOpenPaths}
              highlightQuery={highlightQuery}
              label={`Input${
                span.queueWaitMs != null
                  ? ` · queue wait ${formatDuration(span.queueWaitMs)}`
                  : ""
              }`}
              name={`the input of ${span.label}`}
              revealRequest={inputRevealRequest}
              viewClassName={SPAN_VIEW_CLASS}
              value={span.input}
            />
            {span.error ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                <div className="flex min-h-6 items-center">
                  <TemporalSectionLabel>Failure</TemporalSectionLabel>
                </div>
                <TemporalFailurePanel
                  attempt={span.kind === "activity" ? span.attempt : undefined}
                  failure={span.error}
                />
              </div>
            ) : (
              <PayloadBlock
                emptyText={
                  span.status === "running" || span.status === "retrying"
                    ? "No output so far."
                    : "No output."
                }
                entityLinksByPath={outputEntityLinks}
                forceOpenPaths={outputForceOpenPaths}
                highlightQuery={highlightQuery}
                label="Output"
                name={`the output of ${span.label}`}
                revealRequest={outputRevealRequest}
                viewClassName={SPAN_VIEW_CLASS}
                value={span.output}
              />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
