export type TemporalServerKind = "slate-temporal-next" | "temporal";

export interface TemporalCapabilities {
  address: string;
  clusterName: string;
  /** The Codec Server the BFF decodes payloads with, when one is set. */
  codec: { configured: boolean; endpoint?: string };
  persistenceStore: string;
  serverKind: TemporalServerKind;
  serverVersion: string;
  /**
   * The order a list without a sort comes in. `slate-temporal-next` lists by
   * Workflow Id; a standard Temporal server lists open runs first, newest first.
   */
  /**
   * The order of a list without a sort. `newest-first` is by start time.
   * `open-first` is the standard visibility order: running executions first,
   * then closed ones by close time, newest first.
   */
  nativeListOrder: "newest-first" | "open-first" | "workflow-id";
  shardCount: number;
  /** PauseActivity, UnpauseActivity and ResetActivity. */
  supportsActivityOperations: boolean;
  supportsAdminApi: boolean;
  supportsCountGroupByStatus: boolean;
  supportsDescribeTaskQueue: boolean;
  supportsNativeBatch: boolean;
  supportsReset: boolean;
  supportsSchedules: boolean;
  supportsWorkflowPause: boolean;
}

export interface TemporalNamespace {
  description?: string;
  id: string;
  maxBlobSizeBytes?: number;
  maxMemoSizeBytes?: number;
  name: string;
  retentionDays?: number;
  retentionSeconds?: number;
  state: string;
  supportsUpdate?: boolean;
}

export type TemporalWorkflowStatus =
  | "Running"
  | "Completed"
  | "Failed"
  | "Canceled"
  | "Terminated"
  | "Paused"
  | "ContinuedAsNew"
  | "TimedOut"
  | "Unspecified";

export interface TemporalFailureInfo {
  cause?: TemporalFailureInfo;
  /** What the code attached to an application failure. */
  details?: unknown;
  /** True when the code marked the failure as one that must not be retried. */
  isNonRetryable?: boolean;
  message: string;
  /**
   * Why the server retries or does not retry, without the `RETRY_STATE_`
   * prefix: `NON_RETRYABLE_FAILURE`, `MAXIMUM_ATTEMPTS_REACHED`, `TIMEOUT`.
   */
  retryState?: string;
  source?: string;
  stackTrace?: string;
  /** For a timeout: `START_TO_CLOSE`, `SCHEDULE_TO_START`, `HEARTBEAT`. */
  timeoutType?: string;
  type?: string;
}

export interface TemporalActivityPolicy {
  backoffCoefficient?: number;
  heartbeatTimeoutMs?: number;
  initialIntervalMs?: number;
  maximumAttempts?: number;
  maximumIntervalMs?: number;
  scheduleToCloseTimeoutMs?: number;
  scheduleToStartTimeoutMs?: number;
  startToCloseTimeoutMs?: number;
}

export interface TemporalPendingActivity {
  activityId: string;
  activityType: string;
  attempt: number;
  expirationTime?: string;
  heartbeatDetails?: unknown;
  lastAttemptCompleteTime?: string;
  lastFailure?: TemporalFailureInfo;
  lastHeartbeatTime?: string;
  lastStartedTime?: string;
  lastWorkerIdentity?: string;
  maximumAttempts: number;
  nextAttemptScheduleTime?: string;
  paused?: boolean;
  /** When populated by the server/BFF, identifies the scheduled Activity event. */
  scheduledEventId?: number;
  scheduledTime?: string;
  state: "Scheduled" | "Started" | "CancelRequested" | "Unspecified";
  taskQueue?: string;
}

export interface TemporalPendingChildWorkflow {
  initiatedId: string;
  parentClosePolicy?: string;
  runId: string;
  workflowId: string;
  workflowType: string;
}

export interface TemporalPendingWorkflowTask {
  attempt: number;
  originalScheduledTime?: string;
  scheduledTime?: string;
  startedTime?: string;
  state: "Scheduled" | "Started" | "Unspecified";
}

export interface TemporalWorkflowExecution {
  closeTime?: string;
  durationMs: number;
  executionTime?: string;
  firstRunId?: string;
  historyLength: number;
  historySizeBytes: number;
  memo: Record<string, unknown>;
  namespace: string;
  parentRunId?: string;
  parentWorkflowId?: string;
  pendingActivities?: TemporalPendingActivity[];
  pendingChildren?: TemporalPendingChildWorkflow[];
  pendingWorkflowTask?: TemporalPendingWorkflowTask;
  rootRunId?: string;
  rootWorkflowId?: string;
  runId: string;
  searchAttributes: Record<string, unknown>;
  startTime: string;
  status: TemporalWorkflowStatus;
  taskQueue: string;
  workflowId: string;
  workflowType: string;
}

export type TemporalWorkflowSortField =
  | "CloseTime"
  | "Duration"
  | "ExecutionStatus"
  | "HistoryLength"
  | "StartTime"
  | "TaskQueue"
  | "WorkflowId"
  | "WorkflowType";

export interface TemporalWorkflowSort {
  direction: "asc" | "desc";
  field: TemporalWorkflowSortField;
}

export interface TemporalListWorkflowsResponse {
  countsByStatus: Partial<Record<TemporalWorkflowStatus, number>>;
  /** True when CountWorkflowExecutions hit the server's filtered count scan limit. */
  exceededScanLimit?: boolean;
  executions: TemporalWorkflowExecution[];
  nextPageToken?: string;
  /** Set when a sort was asked for and the rows come in the server's order instead. */
  sortSkippedReason?: string;
  /** Set when the rows are a page of a sorted copy of every matching run. */
  sorted?: { ageMs: number; rowCount: number };
  totalCount: number;
  /** Set alongside `exceededScanLimit` to indicate a lower bound (e.g. > 100,000). */
  totalLowerBound?: number;
}

export type TemporalSpanKind =
  | "workflow"
  | "workflow-task"
  | "activity"
  | "timer"
  | "child-workflow"
  | "signal"
  | "update";

export type TemporalSpanStatus =
  | "running"
  | "completed"
  | "failed"
  | "retrying"
  | "canceled"
  | "terminated"
  | "timed-out"
  | "fired"
  | "unknown";

export interface TemporalGroupedSpan {
  activityId?: string;
  activityPolicy?: TemporalActivityPolicy;
  attempt?: number;
  /** The Namespace the Child Workflow runs in, when recorded in history. */
  childNamespace?: string;
  childRunId?: string;
  childWorkflowId?: string;
  closedEventId?: number;
  durationMs: number;
  error?: TemporalFailureInfo;
  eventIds: number[];
  id: string;
  input?: unknown;
  kind: TemporalSpanKind;
  label: string;
  /** Prior-attempt failure recorded before a retry or eventual completion. */
  lastFailure?: TemporalFailureInfo;
  nextAttemptScheduleTime?: string;
  output?: unknown;
  queueWaitMs?: number;
  startedEventId: number;
  startOffsetMs: number;
  status: TemporalSpanStatus;
  summary?: string;
  taskQueue?: string;
  /** For a Timer: how long the Workflow asked it to wait. */
  timerMs?: number;
  timestamp: string;
  /** The summary the Workflow code gave this Activity, Timer or Child Workflow. */
  userSummary?: string;
}

/** The runs before and after this one in its Workflow Execution Chain. */
export interface TemporalRunChain {
  firstRunId?: string;
  nextRunId?: string;
  previousRunId?: string;
}

export interface TemporalHistoryEvent {
  attributes: Record<string, unknown>;
  eventId: number;
  eventTime: string;
  eventType: string;
  offsetMs: number;
  taskId?: string;
}

export interface TemporalWorkflowTaskFailure {
  cause: string;
  eventId: number;
  eventTime: string;
  failure?: TemporalFailureInfo;
  identity?: string;
  previousBuildId?: string;
  referencedEventId?: number;
  workerBuildId?: string;
}

export interface TemporalExecutionTimeouts {
  executionTimeoutSeconds?: number;
  runTimeoutSeconds?: number;
  taskTimeoutSeconds?: number;
}

export interface TemporalExecutionDetail {
  chain: TemporalRunChain;
  /** What the Codec Server did to this run's payloads. */
  codec?: { decoded: number; encoded: number; error?: string };
  /** The details text the starter gave the Workflow Execution (Markdown). */
  details?: string;
  execution: TemporalWorkflowExecution;
  failure?: TemporalFailureInfo;
  /** True when the BFF also fetched the tail of a truncated history via reverse history. */
  historyTailIncluded?: boolean;
  /** True when the run has more events than the BFF reads. */
  historyTruncated?: boolean;
  input?: unknown;
  /** The decoded argument list passed to the Workflow, preserving single array-valued arguments. */
  inputArgs?: unknown[];
  rawEvents: TemporalHistoryEvent[];
  rawHistoryJson: { events: unknown[] };
  /** Set when `rawHistoryJson` omits a middle gap and cannot be used for replay. */
  replayHistoryUnavailableReason?: string;
  result?: unknown;
  spans: TemporalGroupedSpan[];
  /** The one-line summary the starter gave the Workflow Execution. */
  summary?: string;
  timeouts?: TemporalExecutionTimeouts;
  totalDurationMs: number;
  /** Most recent Worker Build ID observed on a completed Workflow Task. */
  workerBuildId?: string;
  /** Most recent WorkflowTaskFailed or WorkflowTaskTimedOut event decoded from history. */
  workflowTaskFailure?: TemporalWorkflowTaskFailure;
}

export interface TemporalStartWorkflowInput {
  args: unknown[];
  idReusePolicy?:
    | "ALLOW_DUPLICATE"
    | "ALLOW_DUPLICATE_FAILED_ONLY"
    | "REJECT_DUPLICATE"
    | "TERMINATE_IF_RUNNING";
  memo?: Record<string, unknown>;
  signalArgs?: unknown[];
  signalName?: string;
  taskQueue: string;
  workflowExecutionTimeoutSeconds?: number;
  workflowId: string;
  workflowRunTimeoutSeconds?: number;
  workflowType: string;
}

export interface TemporalStartWorkflowResult {
  runId: string;
  workflowId: string;
}

export interface TemporalQueryResult {
  codec?: { decoded: number; encoded: number; error?: string };
  codecError?: string;
  durationMs: number;
  rejected?: boolean;
  rejectedStatus?: string;
  result?: unknown;
}

export interface TemporalUpdateResult {
  codec?: { decoded: number; encoded: number; error?: string };
  codecError?: string;
  durationMs: number;
  outcome: "completed" | "rejected" | "accepted";
  result?: unknown;
  failure?: TemporalFailureInfo;
  updateId: string;
}

export type TemporalActivityOperation = "pause" | "reset" | "unpause";

export type TemporalBulkActionKind = "cancel" | "terminate" | "signal";

export interface TemporalBulkActionItem {
  runId?: string;
  workflowId: string;
}

export interface TemporalBulkActionRequest {
  action: TemporalBulkActionKind;
  items: TemporalBulkActionItem[];
  reason?: string;
  signalArgs?: unknown[];
  signalName?: string;
}

/** A bulk action the BFF runs in the background, with its progress. */
export interface TemporalBulkJob {
  action: TemporalBulkActionKind;
  done: number;
  /** The first failures, for the report. `failed` counts all of them. */
  errors: Array<{ error: string; workflowId: string }>;
  failed: number;
  finishedAt?: string;
  id: string;
  /** The List Filter the job ran on, when it ran on every match. */
  query?: string;
  startedAt: string;
  state: "aborted" | "completed" | "running";
  total: number;
}

export interface TemporalBulkJobRequest {
  action: TemporalBulkActionKind;
  /** The runs to act on. Leave out to act on every Running or Paused run that matches `query`. */
  items?: TemporalBulkActionItem[];
  query?: string;
  reason?: string;
  signalArgs?: unknown[];
  signalName?: string;
}

export interface TemporalBulkActionItemResult {
  error?: string;
  ok: boolean;
  runId?: string;
  workflowId: string;
}

export interface TemporalBulkActionResponse {
  action: TemporalBulkActionKind;
  failed: number;
  results: TemporalBulkActionItemResult[];
  succeeded: number;
}

export type TemporalFollowMode = "paused" | "live" | "tail";

/**
 * The Temporal screen a URL belongs to. A run page keeps the section it was
 * opened from, so the left menu does not move when a run opens. `recent` is a
 * run opened from the menu's Recent Runs.
 */
export type TemporalSection =
  | "attention"
  | "cluster"
  | "queues"
  | "schedules"
  | "types"
  | "workers"
  | "workflows";

/** One Worker process, as the Task Queues it polls report it. */
export interface TemporalWorker {
  buildIds?: string[];
  identity: string;
  lastAccessTime?: string;
  taskQueues: Array<{ name: string; type: "activity" | "workflow" }>;
}

export interface TemporalWorkerDeployment {
  createTime?: string;
  currentVersion?: string;
  name: string;
  rampingPercentage?: number;
  rampingVersion?: string;
}

export interface TemporalNexusEndpoint {
  createdTime?: string;
  description?: string;
  id: string;
  name: string;
  /** `namespace/task-queue` of a Worker target, or the URL of an external one. */
  target: string;
}

/**
 * Workers, Worker Deployments and Nexus Endpoints. Each list is null when the
 * server does not offer it.
 */
export interface TemporalWorkersResponse {
  deployments: TemporalWorkerDeployment[] | null;
  nexusEndpoints: TemporalNexusEndpoint[] | null;
  probedQueueCount?: number;
  totalQueueCount?: number;
  workers: TemporalWorker[] | null;
  workersComplete?: boolean;
}

/** The Workflow Types and Task Queues in use, for suggestions in forms and filters. */
export interface TemporalFacets {
  /** False when the namespace holds more runs than the BFF reads. */
  complete: boolean;
  /** The custom Search Attributes registered for the namespace. */
  searchAttributes: Array<{ name: string; type: string }>;
  taskQueues: Array<{ count: number; name: string }>;
  workflowTypes: Array<{
    count: number;
    latestRun: { runId: string; workflowId: string };
    name: string;
  }>;
}

export type TemporalAttentionKind =
  | "activity-retrying"
  | "failed"
  | "long-running"
  | "no-worker"
  | "workflow-task-failing";

export interface TemporalAttentionItem {
  activityId?: string;
  activityPaused?: boolean;
  activityType?: string;
  attempt?: number;
  /** One sentence that says what is wrong. */
  detail: string;
  failure?: TemporalFailureInfo;
  fingerprint?: string;
  fingerprintLabel?: string;
  kind: TemporalAttentionKind;
  maximumAttempts?: number;
  nextAttemptTime?: string;
  originFrame?: string;
  runId: string;
  /** When the problem began. */
  since?: string;
  startTime: string;
  status: TemporalWorkflowStatus;
  taskQueue: string;
  workflowId: string;
  workflowType: string;
}

export interface TemporalAttentionResponse {
  ageMs: number;
  /** Running Workflow Executions the BFF looked at, and how many there are. */
  checkedRunning: number;
  failedChecks?: number;
  items: TemporalAttentionItem[];
  partial?: boolean;
  recentFailuresUnavailable?: boolean;
  totalRunning: number;
  totalRunningPartial?: boolean;
}

export type TemporalScheduleOverlapPolicy =
  | "SKIP"
  | "BUFFER_ONE"
  | "BUFFER_ALL"
  | "CANCEL_OTHER"
  | "TERMINATE_OTHER"
  | "ALLOW_ALL";

export interface TemporalScheduleRecentAction {
  actualTime?: string;
  runId?: string;
  scheduleTime?: string;
  workflowId?: string;
}

export interface TemporalScheduleSummary {
  actionCount: number;
  cadenceSummary: string;
  cronExpression?: string;
  detailPartial?: boolean;
  intervalSeconds?: number;
  lastAction?: TemporalScheduleRecentAction;
  missedCatchupWindow: number;
  nextActionTimes: string[];
  notes?: string;
  overlapPolicy: TemporalScheduleOverlapPolicy;
  overlapSkipped: number;
  paused: boolean;
  recentActions: TemporalScheduleRecentAction[];
  remainingActions?: number;
  runningWorkflows: Array<{ runId: string; workflowId: string }>;
  scheduleId: string;
  taskQueue: string;
  /** The IANA time zone the cron expression is read in. Absent means UTC. */
  timezone?: string;
  workflowArgs?: unknown;
  workflowIdPrefix?: string;
  workflowType: string;
}

export interface TemporalListSchedulesResponse {
  nextPageToken?: string;
  partialDetails?: boolean;
  schedules: TemporalScheduleSummary[];
}

export interface TemporalScheduleDetail extends TemporalScheduleSummary {
  argsBinary?: boolean;
  argsEncoded?: boolean;
  catchupWindowSeconds?: number;
  codec?: { decoded: number; encoded: number; error?: string };
  codecError?: string;
  conflictToken?: string;
  jitterSeconds?: number;
  matchingTimes: string[];
  memo?: Record<string, unknown>;
}

export interface TemporalCreateScheduleInput {
  args?: unknown[];
  catchupWindowSeconds?: number;
  conflictToken?: string;
  cronExpression?: string;
  intervalSeconds?: number;
  jitterSeconds?: number;
  notes?: string;
  overlapPolicy?: TemporalScheduleOverlapPolicy;
  paused?: boolean;
  scheduleId: string;
  taskQueue: string;
  timezone?: string;
  workflowIdPrefix?: string;
  workflowType: string;
}

export interface TemporalPatchScheduleInput {
  action: "pause" | "unpause" | "trigger" | "backfill";
  backfillEndTime?: string;
  backfillStartTime?: string;
  note?: string;
  overlapPolicy?: TemporalScheduleOverlapPolicy;
}

export type TemporalBulkScheduleActionKind =
  | "pause"
  | "unpause"
  | "trigger"
  | "delete";

export interface TemporalBulkScheduleRequest {
  action: TemporalBulkScheduleActionKind;
  note?: string;
  scheduleIds: string[];
}

export interface TemporalBulkScheduleResponse {
  action: TemporalBulkScheduleActionKind;
  failed: number;
  results: Array<{ error?: string; ok: boolean; scheduleId: string }>;
  succeeded: number;
}

export interface TemporalTaskQueuePoller {
  buildId?: string;
  identity: string;
  lastAccessTime?: string;
  ratePerSecond?: number;
  taskQueueType: "activity" | "workflow";
}

export interface TemporalTaskQueueSample {
  activeWorkflowCount: number;
  at: number;
  pendingActivityCount: number;
  retryingWorkflowCount: number;
}

export interface TemporalTaskQueueSummary {
  activeWorkflowCount: number;
  /** The Activity Types that Workflows schedule on this queue. */
  activityTypes: string[];
  /** Age of the oldest waiting task reported by DescribeTaskQueue stats. */
  approximateBacklogAgeMs?: number;
  /** False when DescribeTaskQueue was skipped due to queue cap (health is unknown, never stalled). */
  described?: boolean;
  /** Null when the namespace is too large to count its closed runs. */
  failedWorkflowCount: number | null;
  health:
    | "healthy"
    | "retrying"
    | "stalled"
    | "backlogged"
    | "idle"
    | "unknown";
  /** Rolling 5-minute samples captured by the BFF. */
  history?: TemporalTaskQueueSample[];
  lastActivityTime?: string;
  name: string;
  /** Activities scheduled on this queue that have not finished. */
  pendingActivityCount: number;
  pendingBacklogCount: number;
  pollers: TemporalTaskQueuePoller[];
  retryingActivityCount: number;
  retryingWorkflowCount: number;
  scheduleCount: number;
  /** Tasks added per second over the last 30s (DescribeTaskQueue stats). */
  tasksAddRate?: number;
  /** Tasks dispatched per second over the last 30s (DescribeTaskQueue stats). */
  tasksDispatchRate?: number;
  /** Null when the namespace is too large to count its closed runs. */
  totalWorkflowCount: number | null;
  /** The types of the counted runs: all runs, or the running ones. */
  workflowTypes: Array<{ count: number; name: string }>;
  /** The newest of the counted runs. */
  workflows: Array<{
    hasRetryingActivity: boolean;
    runId: string;
    startTime: string;
    status: TemporalWorkflowStatus;
    workflowId: string;
    workflowType: string;
  }>;
}

export interface TemporalTaskQueuesResponse {
  activityObservation?: {
    checkedRunning: number;
    failedChecks: number;
    status: "complete" | "partial" | "unavailable";
    totalRunning: number;
  };
  /** How old the copy of the runs is that the counts come from. */
  ageMs: number;
  ageUnknown?: boolean;
  /**
   * False when the namespace holds more runs than the BFF counts. The queues
   * are then counted from the running runs only.
   */
  complete: boolean;
  matcherOldestReadyHistory?: Array<{ at: number; ms: number }>;
  matcherOldestReadyMs?: number;
  pollersComplete?: boolean;
  /** False on a server that does not report which Workers poll a queue. */
  pollersSupported: boolean;
  probedQueueCount?: number;
  queues: TemporalTaskQueueSummary[];
  /** False when even the running runs are more than the BFF counts. */
  runningComplete: boolean;
  schedulesComplete?: boolean;
  source: "describe-task-queue" | "synthesized";
  totalQueueCount?: number;
  unresolvedPendingActivityCount?: number;
  unresolvedRetryingActivityCount?: number;
}

export interface TemporalRunRef {
  runId: string;
  workflowId: string;
}

/**
 * One box of a Workflow Type's diagram: the start, a step that runs of the type
 * take, or a status that runs close with.
 */
export interface TemporalTypeMapNode {
  /** Sampled runs in which this step failed or timed out. */
  failedRunCount: number;
  /** A few of those runs. */
  failedRuns: TemporalRunRef[];
  id: string;
  /**
   * The Activity or Child Workflow Type behind a step that is named by its
   * summary, as one Activity can be several business steps.
   */
  implementation?: string;
  kind:
    | "start"
    | "end"
    | Exclude<
        TemporalSpanKind,
        "signal" | "update" | "workflow" | "workflow-task"
      >;
  label: string;
  /** Half of the finished executions of this step took at most this long. */
  medianDurationMs?: number;
  /** The Signals and Updates that runs received while they were at this step, the most frequent first. */
  messages?: TemporalTypeMapMessage[];
  /**
   * For an `end` node: the business outcome the runs completed with, the value
   * of the result field `TemporalTypeMap.outcomeField`, such as "resolved".
   */
  outcome?: string;
  /** Sampled runs in which this step needed more than one attempt. */
  retriedRunCount: number;
  /** Sampled runs that took this step, or closed with this status. */
  runCount: number;
  /** How often the step ran in all sampled runs together. */
  spanCount: number;
  /** The status a run closes with, for an `end` node. */
  status?: TemporalWorkflowStatus;
  /**
   * The text the Workflow code gave this Activity or Child Workflow most often
   * (the SDK's `summary` option). A Timer's summary is its `label`.
   */
  summary?: string;
  /** Sampled open runs that are at this step now. */
  waitingRunCount: number;
  /** A few of those runs. */
  waitingRuns: TemporalRunRef[];
}

/** A Signal or Update: an input that runs receive, not a step they take. */
export interface TemporalTypeMapMessage {
  kind: "signal" | "update";
  name: string;
  /** Sampled runs that received it (at this step, on a node). */
  runCount: number;
}

/** Sampled runs went from the step `from` to the step `to`. */
export interface TemporalTypeMapEdge {
  from: string;
  id: string;
  runCount: number;
  to: string;
}

export interface TemporalTypeMap {
  /**
   * Steps that sampled runs started while another step was open: `starts`
   * began during `at`, as a Signal that arrives while a Timer runs. No arrow
   * joins the two, because neither ended before the other started.
   */
  during: Array<{ at: string; runCount: number; starts: string }>;
  edges: TemporalTypeMapEdge[];
  /** Every Signal and Update the sampled runs received. */
  messages?: TemporalTypeMapMessage[];
  nodes: TemporalTypeMapNode[];
  /**
   * The result field whose value splits the Completed end, such as "status".
   * Absent when the runs' results give no such split.
   */
  outcomeField?: string;
  /** How many runs the diagram is drawn from. */
  runCount: number;
  /**
   * The steps (`kind:Type`) whose executions are one node per summary, because
   * one Activity serves several business steps. Absent means none are split.
   */
  splitSteps?: string[];
  statusCounts: Partial<Record<TemporalWorkflowStatus, number>>;
  /** True when the type has too many distinct Timers and they are one step. */
  timersMerged: boolean;
}

export interface TemporalTypeMapVersion {
  buildId: string;
  map: TemporalTypeMap;
  runCount: number;
}

export interface TemporalTypeMapResponse extends TemporalTypeMap {
  ageMs: number;
  /** How many runs of the type the BFF chose the sample from. */
  candidateCount: number;
  /** False when the namespace is too large for the BFF to know every run of the type. */
  candidatesComplete: boolean;
  /**
   * The most runs the BFF read for this diagram. A server that does not
   * report it drew from its default of 40.
   */
  sampleSize?: number;
  /** Sampled runs whose history is longer than the BFF reads. */
  truncatedRunCount: number;
  /** Per-Build-ID diagrams when the sampled runs span more than one Worker version, the version of the newest run first. */
  versions?: TemporalTypeMapVersion[];
  workflowType: string;
}

/** A recent run of a Workflow Type with the arguments it was started with. */
export interface TemporalTypeInputRun extends TemporalRunRef {
  args: unknown[];
  /** True when a codec encoded the input and nothing decoded it. */
  isEncoded: boolean;
  startTime: string;
  status: TemporalWorkflowStatus;
  taskQueue: string;
}

export interface TemporalTypeInputsResponse {
  /** The newest runs of the type first. */
  runs: TemporalTypeInputRun[];
  /** The Task Queue that most known runs of the type are on. */
  taskQueue?: string;
}

/** A measurement the server gives as a cause of a health state that is not `ok`. */
export interface TemporalClusterHealthReason {
  /** The shard the measurement is of; absent for a measurement of the server. */
  shard?: number;
  signal: string;
  unit: string;
  value: number;
}

export interface TemporalClusterHistorySample {
  at: number;
  historyEventsPerS: number;
  l0Ssts: number;
  matcherOldestReadyMs: number;
  progressDelayMs: number;
  runsClosedPerS: number;
  runsOpenedPerS: number;
  unflushedBytes: number;
}

export interface TemporalClusterShard {
  admissionMode: {
    batch: string;
    existing: string;
    new: string;
  };
  backlog: boolean;
  closedBy?: string | null;
  committerBusy: number;
  compactionState: string;
  durableSeq: number;
  effectLagMs: number;
  generation: number;
  health: string;
  healthReasons: TemporalClusterHealthReason[];
  historyEventsPerS: number;
  homeEntries: number;
  hot: boolean;
  id: number;
  l0Ssts: number;
  lifecycle: string;
  of: number;
  placementVersion: number;
  /** Rolling 5-minute progress lag samples (ms) for this shard. */
  progressDelayHistory?: number[];
  progressDelayMs: number;
  rateLimitPerS?: number | null;
  retentionLagS: number;
  runsClosedPerS: number;
  runsOpenedPerS: number;
  storageBytes: number;
  timerLagMs: number;
  unflushedBytes: number;
  walPutsPerS: number;
}

export interface TemporalClusterOverview {
  admissionAvailable: boolean;
  cell?: Record<string, unknown> | null;
  dims: Array<{
    capacity: number | null;
    headroom10s?: number;
    name: string;
    unit: string;
    usage: number;
  }>;
  headroom: {
    binding: string;
    overall10s?: number;
    overall60s?: number;
  };
  health: {
    reasons: TemporalClusterHealthReason[];
    state: string;
    /** The server's own names for the kind of trouble, such as `hot_server`. */
    tags: string[];
  };
  /** Rolling 5-minute samples captured by the BFF across polls. */
  history?: TemporalClusterHistorySample[];
  info: {
    authMode: string;
    listen: string;
    namespaces: number;
    phase: string;
    placementVersion: number;
    projects: number;
    revision: string;
    schemaVersion: number;
    serverId?: string;
    shardCount: number;
    slatedbRev: string;
    storeKind: string;
    temporalApiRelease: string;
    tlsEnabled: boolean;
    uptimeSeconds: number;
    version: string;
  };
  memory: {
    budgetBytes: number | null;
    projectedBytes: number | null;
    rssBytes: number | null;
  };
  placement?: Record<string, unknown> | null;
  readyz: {
    phase: string;
    ready: boolean;
    subsystems: Record<string, string>;
  };
  shards: TemporalClusterShard[];
  storageActiveBytes: number;
  window: string;
  workerHint: {
    matcherOldestReadyMs: number;
  };
}

export interface TemporalClusterTracesResponse {
  capacity: number;
  dropped: number;
  droppedEvents: number;
  sample: unknown;
  traces: Array<Record<string, unknown>>;
}

export interface TemporalAdmissionUpdateInput {
  class: "wait" | "existing" | "new" | "batch";
  mode: "limit" | "closed";
  ratePerS?: number;
  scope?: string;
  ttlS: number;
}

export interface TemporalNamespaceUsage {
  actions: Record<string, number>;
  activeGbHours: number;
  estimatedTemporalCloudCostUsd: number;
  namespace: string;
  projectId: string;
  retainedGbHours: number;
  totalActions: number;
}

export interface TemporalUsageSummary {
  atMs: number;
  namespaces: TemporalNamespaceUsage[];
  totalActions: number;
  totalActiveGbHours: number;
  totalEstimatedTemporalCloudCostUsd: number;
  totalRetainedGbHours: number;
}
