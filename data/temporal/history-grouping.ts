import type {
  TemporalActivityPolicy,
  TemporalExecutionDetail,
  TemporalFailureInfo,
  TemporalGroupedSpan,
  TemporalHistoryEvent,
  TemporalPendingActivity,
  TemporalRunChain,
  TemporalWorkflowExecution,
  TemporalWorkflowStatus,
} from "./types";

interface RawTimestamp {
  nanos?: number | string | null;
  seconds?: number | string | { low?: number; toNumber?: () => number } | null;
}

interface RawPayload {
  data?: Uint8Array | Buffer | string | null;
  metadata?: Record<string, Uint8Array | Buffer | string> | null;
}

interface RawPayloads {
  payloads?: RawPayload[] | null;
}

interface RawFailure {
  activityFailureInfo?: { retryState?: unknown } | null;
  applicationFailureInfo?: {
    details?: RawPayloads | null;
    nonRetryable?: boolean | null;
    type?: string | null;
  } | null;
  cause?: RawFailure | null;
  childWorkflowExecutionFailureInfo?: { retryState?: unknown } | null;
  timeoutFailureInfo?: { timeoutType?: unknown } | null;
  message?: string | null;
  source?: string | null;
  stackTrace?: string | null;
}

export function decodeTimestampIso(value: unknown): string | undefined {
  if (value == null) {
    return undefined;
  }

  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "object") {
    const ts = value as RawTimestamp;
    let seconds = 0;

    if (typeof ts.seconds === "number") {
      seconds = ts.seconds;
    } else if (typeof ts.seconds === "string") {
      seconds = Number.parseInt(ts.seconds, 10) || 0;
    } else if (
      ts.seconds &&
      typeof ts.seconds === "object" &&
      typeof ts.seconds.toNumber === "function"
    ) {
      seconds = ts.seconds.toNumber();
    } else if (
      ts.seconds &&
      typeof ts.seconds === "object" &&
      typeof ts.seconds.low === "number"
    ) {
      seconds = ts.seconds.low;
    }

    const nanos =
      typeof ts.nanos === "number"
        ? ts.nanos
        : typeof ts.nanos === "string"
          ? Number.parseInt(ts.nanos, 10) || 0
          : 0;

    if (seconds === 0 && nanos === 0) {
      return undefined;
    }

    const ms = seconds * 1000 + Math.floor(nanos / 1_000_000);
    return new Date(ms).toISOString();
  }

  return undefined;
}

function toUtf8String(
  value: Uint8Array | Buffer | string | null | undefined,
): string {
  if (value == null) {
    return "";
  }

  if (typeof value === "string") {
    // Protobuf JSON encodes `bytes` as base64.
    try {
      if (typeof Buffer !== "undefined") {
        return Buffer.from(value, "base64").toString("utf8");
      }
      return atob(value);
    } catch {
      return value;
    }
  }

  if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) {
    return value.toString("utf8");
  }

  return new TextDecoder().decode(value);
}

/** Encodings every SDK's default converter writes. A codec writes any other. */
const STANDARD_ENCODINGS = new Set([
  "",
  "binary/null",
  "binary/plain",
  "binary/protobuf",
  "json/plain",
  "json/protobuf",
]);

export function isCodecEncoding(encoding: string): boolean {
  return !STANDARD_ENCODINGS.has(encoding);
}

export function decodeSinglePayload(
  payload: RawPayload | null | undefined,
): unknown {
  if (!payload) {
    return undefined;
  }

  const encodingRaw = payload.metadata?.encoding;
  const encoding = encodingRaw ? toUtf8String(encodingRaw) : "";

  if (encoding === "binary/null") {
    return null;
  }

  if (payload.data == null) {
    return undefined;
  }

  if (isCodecEncoding(encoding)) {
    // A codec compressed or encrypted this payload, and nothing decoded it.
    return {
      $encodedPayload: {
        encoding,
        sizeBytes:
          typeof payload.data === "string"
            ? payload.data.length
            : payload.data.byteLength,
      },
    };
  }

  const text = toUtf8String(payload.data);

  if (
    encoding === "json/plain" ||
    encoding === "" ||
    text.startsWith("{") ||
    text.startsWith("[")
  ) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }

  return text;
}

export function decodePayloads(
  container: RawPayloads | null | undefined,
): unknown {
  const list = container?.payloads;

  if (!list || list.length === 0) {
    return undefined;
  }

  const decoded = list.map((item) => decodeSinglePayload(item));
  return decoded.length === 1 ? decoded[0] : decoded;
}

/**
 * Replaces Temporal payloads nested in raw event attributes with their decoded
 * values. Without this, the JSON sent to the browser holds one entry per byte.
 */
export function decodeAttributePayloads(value: unknown): unknown {
  if (value == null || typeof value !== "object") {
    return value;
  }

  if (value instanceof Uint8Array) {
    return toUtf8String(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => decodeAttributePayloads(item));
  }

  const record = value as Record<string, unknown>;

  if (Array.isArray(record.payloads)) {
    return decodePayloads(record as RawPayloads);
  }

  if (record.data instanceof Uint8Array) {
    return decodeSinglePayload(record as RawPayload);
  }

  return Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [
      key,
      decodeAttributePayloads(entry),
    ]),
  );
}

export function decodePayloadMap(
  fields: Record<string, RawPayload> | null | undefined,
): Record<string, unknown> {
  if (!fields) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      decodeSinglePayload(value),
    ]),
  );
}

export function decodeFailure(
  failure: RawFailure | null | undefined,
): TemporalFailureInfo | undefined {
  if (!failure) {
    return undefined;
  }

  const details = decodePayloads(failure.applicationFailureInfo?.details);
  const retryState = decodeRetryStateEnum(
    failure.activityFailureInfo?.retryState ??
      failure.childWorkflowExecutionFailureInfo?.retryState,
  );
  const timeoutType = decodeTimeoutTypeEnum(
    failure.timeoutFailureInfo?.timeoutType,
  );

  return {
    message: failure.message || "Unknown failure",
    ...(failure.source ? { source: failure.source } : {}),
    ...(failure.stackTrace ? { stackTrace: failure.stackTrace } : {}),
    ...(failure.applicationFailureInfo?.type
      ? { type: failure.applicationFailureInfo.type }
      : {}),
    ...(failure.applicationFailureInfo?.nonRetryable
      ? { isNonRetryable: true }
      : {}),
    ...(details === undefined ? {} : { details }),
    ...(retryState ? { retryState } : {}),
    ...(timeoutType ? { timeoutType } : {}),
    ...(failure.cause ? { cause: decodeFailure(failure.cause) } : {}),
  };
}

const NUMERIC_RETRY_STATES: Record<number, string> = {
  1: "IN_PROGRESS",
  2: "NON_RETRYABLE_FAILURE",
  3: "TIMEOUT",
  4: "MAXIMUM_ATTEMPTS_REACHED",
  5: "RETRY_POLICY_NOT_SET",
  6: "INTERNAL_SERVER_ERROR",
  7: "CANCEL_REQUESTED",
};

const NUMERIC_TIMEOUT_TYPES: Record<number, string> = {
  1: "START_TO_CLOSE",
  2: "SCHEDULE_TO_START",
  3: "SCHEDULE_TO_CLOSE",
  4: "HEARTBEAT",
};

function decodeRetryStateEnum(value: unknown): string | undefined {
  return (
    enumName(value, "RETRY_STATE_") ??
    (typeof value === "number" ? NUMERIC_RETRY_STATES[value] : undefined)
  );
}

function decodeTimeoutTypeEnum(value: unknown): string | undefined {
  return (
    enumName(value, "TIMEOUT_TYPE_") ??
    (typeof value === "number" ? NUMERIC_TIMEOUT_TYPES[value] : undefined)
  );
}

/**
 * An enum value of the API without its prefix, or undefined when it is not
 * set: `NON_RETRYABLE_FAILURE` for `RETRY_STATE_NON_RETRYABLE_FAILURE`.
 */
export function enumName(value: unknown, prefix: string): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const name = value.startsWith(prefix) ? value.slice(prefix.length) : value;

  return name === "" || name === "UNSPECIFIED" ? undefined : name;
}

export function normalizeWorkflowStatus(raw: unknown): TemporalWorkflowStatus {
  if (typeof raw === "number") {
    switch (raw) {
      case 1:
        return "Running";
      case 2:
        return "Completed";
      case 3:
        return "Failed";
      case 4:
        return "Canceled";
      case 5:
        return "Terminated";
      case 6:
        return "ContinuedAsNew";
      case 7:
        return "TimedOut";
      case 8:
        return "Paused";
      default:
        return "Unspecified";
    }
  }

  if (typeof raw === "string") {
    const cleaned = raw
      .replace(/^WORKFLOW_EXECUTION_STATUS_/, "")
      .toUpperCase();
    switch (cleaned) {
      case "RUNNING":
        return "Running";
      case "COMPLETED":
        return "Completed";
      case "FAILED":
        return "Failed";
      case "CANCELED":
      case "CANCELLED":
        return "Canceled";
      case "TERMINATED":
        return "Terminated";
      case "CONTINUED_AS_NEW":
      case "CONTINUEDASNEW":
        return "ContinuedAsNew";
      case "TIMED_OUT":
      case "TIMEDOUT":
        return "TimedOut";
      case "PAUSED":
        return "Paused";
      default:
        return "Unspecified";
    }
  }

  return "Unspecified";
}

function toNumericId(value: unknown): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    return Number.parseInt(value, 10) || 0;
  }
  if (
    value &&
    typeof value === "object" &&
    "toNumber" in value &&
    typeof (value as { toNumber?: () => number }).toNumber === "function"
  ) {
    return (value as { toNumber: () => number }).toNumber();
  }
  return 0;
}

function summarizePayload(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    const str = typeof value === "string" ? value : JSON.stringify(value);
    if (!str) {
      return undefined;
    }
    return str.length > 96 ? `${str.slice(0, 93)}...` : str;
  } catch {
    return String(value);
  }
}

/**
 * A protobuf Duration in milliseconds. The server sends seconds and nanos; a
 * history file in proto3 JSON has a string such as `30s` or `1.5s`.
 */
function durationToMs(value: unknown): number | undefined {
  if (typeof value === "string") {
    const seconds = Number.parseFloat(value);

    return Number.isFinite(seconds) ? seconds * 1000 : undefined;
  }

  if (value === null || typeof value !== "object") {
    return undefined;
  }

  const { nanos, seconds } = value as {
    nanos?: number;
    seconds?: number | string;
  };

  return Number(seconds ?? 0) * 1000 + (nanos ?? 0) / 1e6;
}

/** How long a Timer waits, in at most two units: `30s`, `5m 48s`, `2h`, `1d 6h`. */
export function formatTimerLength(ms: number): string {
  if (ms < 1_000) {
    return `${Math.round(ms)}ms`;
  }

  // A short Timer keeps its fraction: 4.5s is not 5s.
  if (ms < 10_000 && ms % 1_000 !== 0) {
    return `${(ms / 1_000).toFixed(1)}s`;
  }

  const units: Array<[number, string]> = [
    [86_400, "d"],
    [3_600, "h"],
    [60, "m"],
    [1, "s"],
  ];
  let seconds = Math.round(ms / 1_000);
  const parts: string[] = [];

  for (const [size, unit] of units) {
    const amount = Math.floor(seconds / size);

    if (amount > 0 && parts.length < 2) {
      parts.push(`${amount}${unit}`);
      seconds -= amount * size;
    } else if (parts.length > 0) {
      // A unit after the first that is zero ends the text: `2h`, not `2h 0m 5s`.
      break;
    }
  }

  return parts.join(" ");
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The summary or details text an SDK attached to an event as user metadata. */
function readUserMetadata(
  raw: Record<string, unknown>,
  field: "details" | "summary",
): string | undefined {
  const metadata = raw.userMetadata as
    | Partial<Record<"details" | "summary", RawPayload>>
    | undefined;
  const value = decodeSinglePayload(metadata?.[field]);

  return nonEmptyString(value);
}

function extractEventAttributes(raw: Record<string, unknown>): {
  attributes: Record<string, unknown>;
  attrKey: string;
} {
  for (const [key, value] of Object.entries(raw)) {
    if (key.endsWith("EventAttributes") && value && typeof value === "object") {
      return { attributes: value as Record<string, unknown>, attrKey: key };
    }
  }
  return { attributes: {}, attrKey: "" };
}

function eventTypeFromAttrKey(attrKey: string, rawType: unknown): string {
  if (typeof rawType === "string" && rawType.length > 0) {
    return rawType.replace(/^EVENT_TYPE_/, "");
  }
  if (attrKey.endsWith("EventAttributes")) {
    const name = attrKey.slice(0, -"EventAttributes".length);

    return name ? `${name[0]!.toUpperCase()}${name.slice(1)}` : name;
  }
  return String(rawType ?? "Unknown");
}

function normalizeEventTypeName(name: string): string {
  if (!name.includes("_")) {
    return name;
  }
  return name
    .toLowerCase()
    .split("_")
    .map((part) => (part ? `${part[0]!.toUpperCase()}${part.slice(1)}` : ""))
    .join("");
}

/**
 * Why a run timed out. The close event does not say which timeout passed, so
 * the run's own length decides: a run as long as its Run Timeout hit that one,
 * and a shorter run hit the Execution Timeout, which counts from the first run
 * of the chain.
 */
function workflowTimeoutFailure(args: {
  elapsedMs: number;
  executionTimeoutMs: number;
  runTimeoutMs: number;
}): TemporalFailureInfo {
  const { elapsedMs, executionTimeoutMs, runTimeoutMs } = args;
  // The server's timer fires a little after or before the exact length.
  const reachedRunTimeout =
    runTimeoutMs > 0 && elapsedMs >= runTimeoutMs - 1_000;

  if (reachedRunTimeout || (runTimeoutMs > 0 && executionTimeoutMs === 0)) {
    return {
      message: `The run did not close within ${formatTimerLength(runTimeoutMs)}.`,
      type: "Workflow Run Timeout",
    };
  }

  if (executionTimeoutMs > 0) {
    return {
      message: `The Workflow did not close within ${formatTimerLength(executionTimeoutMs)}, counted from its first run.`,
      type: "Workflow Execution Timeout",
    };
  }

  return {
    message: "The run did not close in time.",
    type: "Workflow Timeout",
  };
}

/**
 * Converts a workflow execution + raw Temporal history events into structured
 * grouped spans, normalized raw events, decoded input/result/failure, and
 * timeline bounds suitable for Prisma Studio's Execution Debugger.
 */
export function buildExecutionDetail(args: {
  execution: TemporalWorkflowExecution;
  nowMs?: number;
  rawEvents: Record<string, unknown>[];
}): TemporalExecutionDetail {
  const { execution, rawEvents, nowMs = Date.now() } = args;
  const startMs = Date.parse(execution.startTime) || nowMs;
  const closeMs = execution.closeTime ? Date.parse(execution.closeTime) : nowMs;
  const totalDurationMs = Math.max(1, closeMs - startMs);

  let workflowInput: unknown;
  let workflowResult: unknown;
  let workflowFailure: TemporalFailureInfo | undefined;
  let workflowSummary: string | undefined;
  let workflowDetails: string | undefined;
  let runTimeoutMs = 0;
  let executionTimeoutMs = 0;
  const chain: TemporalRunChain = {};

  const normalizedRawEvents: TemporalHistoryEvent[] = [];
  const spans: TemporalGroupedSpan[] = [];

  const activityByScheduledId = new Map<number, TemporalGroupedSpan>();
  const timerByStartedId = new Map<number, TemporalGroupedSpan>();
  const childByInitiatedId = new Map<number, TemporalGroupedSpan>();
  const updateByAcceptedId = new Map<number, TemporalGroupedSpan>();

  for (const raw of rawEvents) {
    const eventId = toNumericId(raw.eventId);
    const eventTime = decodeTimestampIso(raw.eventTime) ?? execution.startTime;
    const eventMs = Date.parse(eventTime) || startMs;
    const offsetMs = Math.max(0, eventMs - startMs);
    const { attributes, attrKey } = extractEventAttributes(raw);
    const eventType = normalizeEventTypeName(
      eventTypeFromAttrKey(attrKey, raw.eventType),
    );

    normalizedRawEvents.push({
      attributes: decodeAttributePayloads(attributes) as Record<
        string,
        unknown
      >,
      eventId,
      eventTime,
      eventType,
      offsetMs,
      ...(raw.taskId != null ? { taskId: String(raw.taskId) } : {}),
    });

    // A run that continues as new, is retried or runs on a cron names its successor.
    const nextRunId = nonEmptyString(attributes.newExecutionRunId);

    if (nextRunId && eventType.startsWith("WorkflowExecution")) {
      chain.nextRunId = nextRunId;
    }

    if (eventType === "WorkflowExecutionStarted") {
      workflowInput = decodePayloads(
        attributes.input as RawPayloads | undefined,
      );
      workflowSummary = readUserMetadata(raw, "summary");
      workflowDetails = readUserMetadata(raw, "details");
      chain.previousRunId = nonEmptyString(attributes.continuedExecutionRunId);
      chain.firstRunId = nonEmptyString(attributes.firstExecutionRunId);
      runTimeoutMs = durationToMs(attributes.workflowRunTimeout) ?? 0;
      executionTimeoutMs =
        durationToMs(attributes.workflowExecutionTimeout) ?? 0;
    } else if (eventType === "WorkflowExecutionCompleted") {
      workflowResult = decodePayloads(
        attributes.result as RawPayloads | undefined,
      );
    } else if (eventType === "WorkflowExecutionFailed") {
      const retryState = decodeRetryStateEnum(attributes.retryState);
      const decoded = decodeFailure(
        attributes.failure as RawFailure | undefined,
      );

      workflowFailure = decoded
        ? { ...decoded, ...(retryState ? { retryState } : {}) }
        : retryState
          ? { message: "Workflow failed", retryState }
          : undefined;
    } else if (eventType === "WorkflowExecutionTerminated") {
      const reason =
        typeof attributes.reason === "string" && attributes.reason.length > 0
          ? attributes.reason
          : "Workflow terminated";
      workflowFailure = { message: reason, type: "Terminated" };
    } else if (eventType === "WorkflowExecutionTimedOut") {
      const retryState = decodeRetryStateEnum(attributes.retryState);

      workflowFailure = {
        ...workflowTimeoutFailure({
          elapsedMs: offsetMs,
          executionTimeoutMs,
          runTimeoutMs,
        }),
        ...(retryState ? { retryState } : {}),
      };
    } else if (eventType === "ActivityTaskScheduled") {
      const actType =
        (attributes.activityType as { name?: string } | undefined)?.name ??
        "Activity";
      const actId =
        typeof attributes.activityId === "string"
          ? attributes.activityId
          : String(eventId);
      const input = decodePayloads(attributes.input as RawPayloads | undefined);
      const retryRaw = attributes.retryPolicy as
        | {
            backoffCoefficient?: unknown;
            initialInterval?: unknown;
            maximumAttempts?: unknown;
            maximumInterval?: unknown;
          }
        | undefined;
      const policy: TemporalActivityPolicy = {
        ...(typeof retryRaw?.backoffCoefficient === "number" &&
        retryRaw.backoffCoefficient > 0
          ? { backoffCoefficient: retryRaw.backoffCoefficient }
          : {}),
        ...(durationToMs(attributes.heartbeatTimeout)
          ? { heartbeatTimeoutMs: durationToMs(attributes.heartbeatTimeout) }
          : {}),
        ...(durationToMs(retryRaw?.initialInterval)
          ? { initialIntervalMs: durationToMs(retryRaw?.initialInterval) }
          : {}),
        ...(typeof retryRaw?.maximumAttempts === "number" &&
        retryRaw.maximumAttempts > 0
          ? { maximumAttempts: retryRaw.maximumAttempts }
          : {}),
        ...(durationToMs(retryRaw?.maximumInterval)
          ? { maximumIntervalMs: durationToMs(retryRaw?.maximumInterval) }
          : {}),
        ...(durationToMs(attributes.scheduleToCloseTimeout)
          ? {
              scheduleToCloseTimeoutMs: durationToMs(
                attributes.scheduleToCloseTimeout,
              ),
            }
          : {}),
        ...(durationToMs(attributes.scheduleToStartTimeout)
          ? {
              scheduleToStartTimeoutMs: durationToMs(
                attributes.scheduleToStartTimeout,
              ),
            }
          : {}),
        ...(durationToMs(attributes.startToCloseTimeout)
          ? {
              startToCloseTimeoutMs: durationToMs(
                attributes.startToCloseTimeout,
              ),
            }
          : {}),
      };
      const span: TemporalGroupedSpan = {
        activityId: actId,
        ...(Object.keys(policy).length > 0 ? { activityPolicy: policy } : {}),
        attempt: 1,
        durationMs: 1,
        eventIds: [eventId],
        id: `act-${eventId}`,
        input,
        kind: "activity",
        label: actType,
        startOffsetMs: offsetMs,
        startedEventId: eventId,
        status: "running",
        summary: summarizePayload(input),
        taskQueue: (attributes.taskQueue as { name?: string } | undefined)
          ?.name,
        timestamp: eventTime,
        userSummary: readUserMetadata(raw, "summary"),
      };
      activityByScheduledId.set(eventId, span);
      spans.push(span);
    } else if (eventType === "ActivityTaskStarted") {
      const scheduledId = toNumericId(attributes.scheduledEventId);
      const span = activityByScheduledId.get(scheduledId);
      if (span) {
        span.eventIds.push(eventId);
        span.queueWaitMs = Math.max(0, offsetMs - span.startOffsetMs);
        if (typeof attributes.attempt === "number" && attributes.attempt > 0) {
          span.attempt = attributes.attempt;
        }
        const lastFailure = decodeFailure(
          attributes.lastFailure as RawFailure | undefined,
        );
        if (lastFailure) {
          span.error = lastFailure;
        }
      }
    } else if (
      eventType === "ActivityTaskCompleted" ||
      eventType === "ActivityTaskFailed" ||
      eventType === "ActivityTaskTimedOut" ||
      eventType === "ActivityTaskCanceled"
    ) {
      const scheduledId = toNumericId(attributes.scheduledEventId);
      const span = activityByScheduledId.get(scheduledId);
      if (span) {
        span.eventIds.push(eventId);
        span.closedEventId = eventId;
        span.durationMs = Math.max(1, offsetMs - span.startOffsetMs);
        if (eventType === "ActivityTaskCompleted") {
          span.status = "completed";
          span.output = decodePayloads(
            attributes.result as RawPayloads | undefined,
          );
          span.summary = summarizePayload(span.output) ?? span.summary;
        } else if (eventType === "ActivityTaskFailed") {
          span.status = "failed";
          const retryState = decodeRetryStateEnum(attributes.retryState);
          const decoded = decodeFailure(
            attributes.failure as RawFailure | undefined,
          );
          span.error = decoded
            ? { ...decoded, ...(retryState ? { retryState } : {}) }
            : retryState
              ? { message: "Activity failed", retryState }
              : undefined;
          span.summary = span.error?.message ?? "Activity failed";
        } else if (eventType === "ActivityTaskTimedOut") {
          span.status = "timed-out";
          span.error = decodeFailure(
            attributes.failure as RawFailure | undefined,
          ) ?? {
            message: "Activity timed out",
            type: "Timeout",
          };
          const retryState = decodeRetryStateEnum(attributes.retryState);

          if (retryState) {
            span.error.retryState = retryState;
          }
          span.summary = span.error.message;
        } else {
          span.status = "canceled";
          span.summary = "Activity canceled";
        }
      }
    } else if (eventType === "TimerStarted") {
      const timerId =
        typeof attributes.timerId === "string"
          ? attributes.timerId
          : `#${eventId}`;
      const timerMs = durationToMs(attributes.startToFireTimeout);
      const span: TemporalGroupedSpan = {
        durationMs: Math.max(1, totalDurationMs - offsetMs),
        eventIds: [eventId],
        id: `timer-${eventId}`,
        kind: "timer",
        // A Timer's ID is a sequence number; its length says what it is for.
        label: timerMs
          ? `Timer ${formatTimerLength(timerMs)}`
          : `Timer: ${timerId}`,
        startOffsetMs: offsetMs,
        startedEventId: eventId,
        status: "running",
        summary: "Waiting for timer",
        timerMs,
        timestamp: eventTime,
        userSummary: readUserMetadata(raw, "summary"),
      };
      timerByStartedId.set(eventId, span);
      spans.push(span);
    } else if (eventType === "TimerFired" || eventType === "TimerCanceled") {
      const startedId = toNumericId(attributes.startedEventId);
      const span = timerByStartedId.get(startedId);
      if (span) {
        span.eventIds.push(eventId);
        span.closedEventId = eventId;
        span.durationMs = Math.max(1, offsetMs - span.startOffsetMs);
        span.status = eventType === "TimerFired" ? "fired" : "canceled";
        span.summary =
          eventType === "TimerFired" ? "Fired on schedule" : "Canceled";
      }
    } else if (eventType === "StartChildWorkflowExecutionInitiated") {
      const childType =
        (attributes.workflowType as { name?: string } | undefined)?.name ??
        "ChildWorkflow";
      const childWfId =
        typeof attributes.workflowId === "string" ? attributes.workflowId : "";
      const input = decodePayloads(attributes.input as RawPayloads | undefined);
      const span: TemporalGroupedSpan = {
        childWorkflowId: childWfId,
        durationMs: Math.max(1, totalDurationMs - offsetMs),
        eventIds: [eventId],
        id: `child-${eventId}`,
        input,
        kind: "child-workflow",
        label: `Child: ${childType}`,
        startOffsetMs: offsetMs,
        startedEventId: eventId,
        status: "running",
        summary: childWfId || summarizePayload(input),
        timestamp: eventTime,
        userSummary: readUserMetadata(raw, "summary"),
      };
      childByInitiatedId.set(eventId, span);
      spans.push(span);
    } else if (eventType === "ChildWorkflowExecutionStarted") {
      const initiatedId = toNumericId(attributes.initiatedEventId);
      const span = childByInitiatedId.get(initiatedId);
      if (span) {
        span.eventIds.push(eventId);
        const exec = attributes.workflowExecution as
          | { runId?: string; workflowId?: string }
          | undefined;
        if (exec?.runId) {
          span.childRunId = exec.runId;
        }
        if (exec?.workflowId) {
          span.childWorkflowId = exec.workflowId;
        }
      }
    } else if (eventType === "StartChildWorkflowExecutionFailed") {
      const initiatedId = toNumericId(attributes.initiatedEventId);
      const span = childByInitiatedId.get(initiatedId);
      if (span) {
        span.eventIds.push(eventId);
        span.closedEventId = eventId;
        span.durationMs = Math.max(1, offsetMs - span.startOffsetMs);
        span.status = "failed";
        const cause =
          enumName(
            attributes.cause,
            "START_CHILD_WORKFLOW_EXECUTION_FAILED_CAUSE_",
          ) ??
          (attributes.cause === 1
            ? "WORKFLOW_ALREADY_EXISTS"
            : attributes.cause === 2
              ? "NAMESPACE_NOT_FOUND"
              : typeof attributes.cause === "number" && attributes.cause > 0
                ? String(attributes.cause)
                : undefined);
        span.error = {
          message: cause
            ? `Failed to start child workflow (${cause})`
            : "Failed to start child workflow",
          type: cause ?? "StartChildWorkflowExecutionFailed",
        };
        span.summary = span.error.message;
      }
    } else if (
      eventType === "ChildWorkflowExecutionCompleted" ||
      eventType === "ChildWorkflowExecutionFailed" ||
      eventType === "ChildWorkflowExecutionCanceled" ||
      eventType === "ChildWorkflowExecutionTimedOut" ||
      eventType === "ChildWorkflowExecutionTerminated"
    ) {
      const initiatedId = toNumericId(attributes.initiatedEventId);
      const span = childByInitiatedId.get(initiatedId);
      if (span) {
        span.eventIds.push(eventId);
        span.closedEventId = eventId;
        span.durationMs = Math.max(1, offsetMs - span.startOffsetMs);
        if (eventType === "ChildWorkflowExecutionCompleted") {
          span.status = "completed";
          span.output = decodePayloads(
            attributes.result as RawPayloads | undefined,
          );
        } else if (eventType === "ChildWorkflowExecutionFailed") {
          span.status = "failed";
          const retryState = decodeRetryStateEnum(attributes.retryState);
          const decoded = decodeFailure(
            attributes.failure as RawFailure | undefined,
          );
          span.error = decoded
            ? { ...decoded, ...(retryState ? { retryState } : {}) }
            : retryState
              ? { message: "Child workflow failed", retryState }
              : undefined;
          if (span.error) {
            span.summary = span.error.message;
          }
        } else if (eventType === "ChildWorkflowExecutionTimedOut") {
          span.status = "timed-out";
          const retryState = decodeRetryStateEnum(attributes.retryState);
          span.error = {
            message: "Child workflow timed out",
            ...(retryState ? { retryState } : {}),
            type: "Timeout",
          };
          span.summary = span.error.message;
        } else {
          span.status = "canceled";
        }
      }
    } else if (eventType === "WorkflowExecutionSignaled") {
      const signalName =
        typeof attributes.signalName === "string"
          ? attributes.signalName
          : "signal";
      const input = decodePayloads(attributes.input as RawPayloads | undefined);
      spans.push({
        closedEventId: eventId,
        durationMs: 1,
        eventIds: [eventId],
        id: `sig-${eventId}`,
        input,
        kind: "signal",
        label: `Signal: ${signalName}`,
        startOffsetMs: offsetMs,
        startedEventId: eventId,
        status: "completed",
        summary: summarizePayload(input),
        timestamp: eventTime,
      });
    } else if (eventType === "WorkflowExecutionUpdateAccepted") {
      const req = attributes.acceptedRequest as
        | { input?: { args?: RawPayloads; name?: string } }
        | undefined;
      const updateName = req?.input?.name ?? "update";
      const input = decodePayloads(req?.input?.args);
      const span: TemporalGroupedSpan = {
        durationMs: 1,
        eventIds: [eventId],
        id: `upd-${eventId}`,
        input,
        kind: "update",
        label: `Update: ${updateName}`,
        startOffsetMs: offsetMs,
        startedEventId: eventId,
        status: "running",
        summary: summarizePayload(input),
        timestamp: eventTime,
      };
      updateByAcceptedId.set(eventId, span);
      spans.push(span);
    } else if (eventType === "WorkflowExecutionUpdateCompleted") {
      const acceptedId = toNumericId(attributes.acceptedEventId);
      const span = updateByAcceptedId.get(acceptedId);
      if (span) {
        span.eventIds.push(eventId);
        span.closedEventId = eventId;
        span.durationMs = Math.max(1, offsetMs - span.startOffsetMs);
        const outcome = attributes.outcome as
          | { failure?: RawFailure; success?: RawPayloads }
          | undefined;
        if (outcome?.failure) {
          span.status = "failed";
          span.error = decodeFailure(outcome.failure);
          span.summary = span.error?.message;
        } else {
          span.status = "completed";
          span.output = decodePayloads(outcome?.success);
          span.summary = summarizePayload(span.output) ?? span.summary;
        }
      }
    }
  }

  // Merge live pending activity state (retries, last failure, next attempt countdown)
  const pendingByActivityId = new Map<string, TemporalPendingActivity>();
  for (const pending of execution.pendingActivities ?? []) {
    pendingByActivityId.set(pending.activityId, pending);
  }

  for (const span of spans) {
    if (
      span.kind === "activity" &&
      span.status === "running" &&
      span.activityId
    ) {
      const pending = pendingByActivityId.get(span.activityId);
      span.durationMs = Math.max(1, totalDurationMs - span.startOffsetMs);
      if (pending) {
        span.attempt = Math.max(span.attempt ?? 1, pending.attempt);
        span.nextAttemptScheduleTime = pending.nextAttemptScheduleTime;
        if (pending.lastFailure) {
          span.status = "retrying";
          span.error = pending.lastFailure;
          span.summary = `Attempt ${pending.attempt}${pending.maximumAttempts > 0 ? `/${pending.maximumAttempts}` : ""} · ${pending.lastFailure.message}`;
        }
      }
    }
  }

  // A run that closes drops its open Timers and Activities. A Child Workflow may live on.
  if (execution.status !== "Running" && execution.status !== "Paused") {
    for (const span of spans) {
      if (
        span.status === "running" &&
        (span.kind === "timer" || span.kind === "activity")
      ) {
        span.status = "canceled";
        span.summary = "Open when the run closed";
      }
    }
  }

  return {
    chain,
    ...(workflowDetails ? { details: workflowDetails } : {}),
    execution,
    ...(workflowFailure ? { failure: workflowFailure } : {}),
    ...(workflowInput !== undefined ? { input: workflowInput } : {}),
    rawEvents: normalizedRawEvents,
    rawHistoryJson: { events: rawEvents },
    ...(workflowResult !== undefined ? { result: workflowResult } : {}),
    spans,
    ...(workflowSummary ? { summary: workflowSummary } : {}),
    totalDurationMs,
  };
}

interface SecondsAndNanos {
  nanos?: number;
  seconds?: number | string;
}

function isSecondsAndNanos(value: unknown): value is SecondsAndNanos {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const keys = Object.keys(value);

  return (
    keys.length > 0 && keys.every((key) => key === "seconds" || key === "nanos")
  );
}

function formatProtoDuration(
  rawSeconds: number | string,
  rawNanos: number,
): string {
  const secs =
    typeof rawSeconds === "string"
      ? /^-?\d+$/.test(rawSeconds.trim())
        ? BigInt(rawSeconds.trim())
        : 0n
      : Number.isFinite(rawSeconds)
        ? BigInt(Math.trunc(rawSeconds))
        : 0n;
  const nanos = Number.isFinite(rawNanos) ? BigInt(Math.trunc(rawNanos)) : 0n;
  const totalNanos = secs * 1_000_000_000n + nanos;
  const negative = totalNanos < 0n;
  const absNanos = negative ? -totalNanos : totalNanos;
  const wholeSeconds = absNanos / 1_000_000_000n;
  const remNanos = absNanos % 1_000_000_000n;
  const sign = negative ? "-" : "";

  if (remNanos === 0n) {
    return `${sign}${wholeSeconds}s`;
  }

  const fraction = remNanos.toString().padStart(9, "0").replace(/0+$/, "");

  return `${sign}${wholeSeconds}.${fraction}s`;
}

/** The names of the Duration fields in Temporal's history events. */
const DURATION_FIELD = /(Timeout|Backoff|Interval|Delay|Duration)$/;

/**
 * Rewrites the timestamps and durations of protobuf.js JSON into the proto3
 * JSON form (`2026-11-23T04:05:09.123456789Z`, `12.5s`), which is what the
 * SDKs' history replayers and `temporal workflow replay` read. protobuf.js
 * leaves both as `{ seconds, nanos }`; a field whose name ends in `Time` is a
 * timestamp, any other such field is a duration.
 */
export function toProto3Json(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => toProto3Json(item, key));
  }

  // protobuf.js drops the fields of a zero Duration, which leaves `{}`.
  if (
    value != null &&
    typeof value === "object" &&
    Object.keys(value).length === 0 &&
    DURATION_FIELD.test(key)
  ) {
    return "0s";
  }

  if (isSecondsAndNanos(value)) {
    const rawSeconds = value.seconds ?? 0;
    const rawNanos = value.nanos ?? 0;

    if (key.endsWith("Time") || key.endsWith("Timestamp")) {
      const seconds = Number(rawSeconds);
      const fraction =
        rawNanos > 0 ? `.${String(rawNanos).padStart(9, "0")}` : "";

      return `${new Date(seconds * 1000).toISOString().slice(0, 19)}${fraction}Z`;
    }

    return formatProtoDuration(rawSeconds, rawNanos);
  }

  if (value != null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [
        name,
        toProto3Json(entry, name),
      ]),
    );
  }

  return value;
}

const CLOSE_EVENT_STATUS: Record<string, TemporalWorkflowStatus> = {
  WorkflowExecutionCanceled: "Canceled",
  WorkflowExecutionCompleted: "Completed",
  WorkflowExecutionContinuedAsNew: "ContinuedAsNew",
  WorkflowExecutionFailed: "Failed",
  WorkflowExecutionTerminated: "Terminated",
  WorkflowExecutionTimedOut: "TimedOut",
};

/**
 * Builds the detail of a run from a history file alone: the JSON that
 * `temporal workflow show --output json`, the Temporal UI and Studio download.
 * A history does not hold the Workflow Id, so the caller passes one.
 */
export function buildExecutionDetailFromHistory(args: {
  history: unknown;
  workflowId: string;
}): TemporalExecutionDetail {
  const container = args.history as { events?: unknown } | unknown[] | null;
  const events = (
    Array.isArray(container) ? container : (container?.events ?? [])
  ) as Record<string, unknown>[];

  if (!Array.isArray(events) || events.length === 0) {
    throw new Error("The file holds no history events.");
  }

  const first = events[0]!;
  const last = events.at(-1)!;
  const started = (first.workflowExecutionStartedEventAttributes ?? {}) as {
    originalExecutionRunId?: string;
    taskQueue?: { name?: string };
    workflowId?: string;
    workflowType?: { name?: string };
  };
  const lastType = normalizeEventTypeName(
    eventTypeFromAttrKey(extractEventAttributes(last).attrKey, last.eventType),
  );
  const status = CLOSE_EVENT_STATUS[lastType] ?? "Running";
  const startTime =
    decodeTimestampIso(first.eventTime) ?? new Date().toISOString();
  const lastTime = decodeTimestampIso(last.eventTime) ?? startTime;
  const execution: TemporalWorkflowExecution = {
    ...(status === "Running" ? {} : { closeTime: lastTime }),
    durationMs: Math.max(0, Date.parse(lastTime) - Date.parse(startTime)),
    historyLength: events.length,
    historySizeBytes: JSON.stringify(events).length,
    memo: {},
    namespace: "",
    runId: started.originalExecutionRunId ?? "",
    searchAttributes: {},
    startTime,
    status,
    taskQueue: started.taskQueue?.name ?? "",
    workflowId: started.workflowId || args.workflowId,
    workflowType: started.workflowType?.name ?? "Unknown",
  };

  // A run that is still open in the file ends where the file ends.
  return buildExecutionDetail({
    execution,
    nowMs: Date.parse(lastTime),
    rawEvents: events,
  });
}
