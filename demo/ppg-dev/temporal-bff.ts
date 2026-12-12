import * as grpc from "@grpc/grpc-js";
import * as proto from "@temporalio/proto";

import { fingerprintFailure } from "../../data/temporal/failure-fingerprint";
import {
  buildExecutionDetail,
  decodeFailure,
  decodePayloadMap,
  decodePayloads,
  decodeSinglePayload,
  decodeTimestampIso,
  normalizeWorkflowStatus,
  toProto3Json,
} from "../../data/temporal/history-grouping";
import {
  aggregateClusterUsage,
  type RawUsageRow,
} from "../../data/temporal/metering";
import {
  buildTypeMap,
  extractRunVersion,
  pickTypeMapSample,
  runVersionKey,
} from "../../data/temporal/type-map";
import type {
  TemporalActivityOperation,
  TemporalAdmissionUpdateInput,
  TemporalAttentionItem,
  TemporalAttentionResponse,
  TemporalBulkActionRequest,
  TemporalBulkActionResponse,
  TemporalBulkJob,
  TemporalBulkJobRequest,
  TemporalBulkScheduleRequest,
  TemporalBulkScheduleResponse,
  TemporalCapabilities,
  TemporalClusterHealthReason,
  TemporalClusterHistorySample,
  TemporalClusterOverview,
  TemporalClusterShard,
  TemporalClusterTracesResponse,
  TemporalCreateScheduleInput,
  TemporalExecutionDetail,
  TemporalFacets,
  TemporalFailureInfo,
  TemporalListSchedulesResponse,
  TemporalListWorkflowsResponse,
  TemporalNamespace,
  TemporalPatchScheduleInput,
  TemporalPendingActivity,
  TemporalPendingChildWorkflow,
  TemporalPendingWorkflowTask,
  TemporalQueryResult,
  TemporalScheduleDetail,
  TemporalScheduleOverlapPolicy,
  TemporalScheduleSummary,
  TemporalStartWorkflowInput,
  TemporalStartWorkflowResult,
  TemporalTaskQueuePoller,
  TemporalTaskQueueSample,
  TemporalTaskQueuesResponse,
  TemporalTaskQueueSummary,
  TemporalTypeInputsResponse,
  TemporalTypeMapResponse,
  TemporalUpdateResult,
  TemporalUsageSummary,
  TemporalWorker,
  TemporalWorkersResponse,
  TemporalWorkflowExecution,
  TemporalWorkflowSort,
  TemporalWorkflowSortField,
  TemporalWorkflowStatus,
} from "../../data/temporal/types";
import { formatGrpcError } from "./temporal-bff-router";
import {
  decodeDurationSeconds,
  formatScheduleSpecSummary,
  mapScheduleSummary,
  overlapPolicyToEnum,
} from "./temporal-bff-schedules";
import {
  callCodec,
  type CodecDecodeResult,
  collectEncodedPayloads,
  decodePayloadsInPlace,
  type RawTemporalPayload,
  type TemporalCodecConfig,
} from "./temporal-codec";

const ws = proto.temporal.api.workflowservice.v1;
const enums = proto.temporal.api.enums.v1;

const WORKFLOW_SERVICE_PREFIX =
  "/temporal.api.workflowservice.v1.WorkflowService";
const OPERATOR_SERVICE_PREFIX =
  "/temporal.api.operatorservice.v1.OperatorService";
const operator = proto.temporal.api.operatorservice.v1;

/** The names of `IndexedValueType`, as a List Filter builder needs them. */
const SEARCH_ATTRIBUTE_TYPES: Record<number, string> = {
  1: "Text",
  2: "Keyword",
  3: "Int",
  4: "Double",
  5: "Bool",
  6: "Datetime",
  7: "KeywordList",
};

export interface TemporalBffConfig {
  address: string;
  adminToken?: string;
  adminUrl?: string;
  /**
   * Explicitly allow sending `apiKey` over a plaintext gRPC channel (only for
   * local loopback testing; remote keyed connections require `tls: true`).
   */
  allowInsecureWithApiKey?: boolean;
  apiKey?: string;
  /** The Codec Server that decodes payloads the application's Workers encode. */
  codec?: TemporalCodecConfig;
  /** Explicit namespace fallback for deployments that disallow ListNamespaces. */
  defaultNamespace?: string;
  /** Explicit override when connected to a Temporal >= 1.30 server with Workflow Pause enabled. */
  supportsWorkflowPause?: boolean;
  tls?: boolean;
}

export const VALID_WORKFLOW_ID_REUSE_POLICIES = new Set([
  "ALLOW_DUPLICATE",
  "ALLOW_DUPLICATE_FAILED_ONLY",
  "REJECT_DUPLICATE",
  "TERMINATE_IF_RUNNING",
]);

export const VALID_BULK_ACTIONS = new Set(["cancel", "terminate", "signal"]);

export const VALID_ACTIVITY_OPERATIONS = new Set(["pause", "unpause", "reset"]);

export const VALID_SCHEDULE_PATCH_ACTIONS = new Set([
  "pause",
  "unpause",
  "trigger",
  "backfill",
]);

export const VALID_BULK_SCHEDULE_ACTIONS = new Set([
  "pause",
  "unpause",
  "trigger",
  "delete",
]);

export const VALID_ADMISSION_CLASSES = new Set([
  "wait",
  "existing",
  "new",
  "batch",
]);

export const VALID_ADMISSION_MODES = new Set(["limit", "closed"]);

export function isValidAdmissionScope(value: unknown): value is string {
  return (
    typeof value === "string" &&
    (value === "server" || /^shard:\d+$/.test(value))
  );
}

export function formatInvalidEnumMessage(
  label: string,
  value: unknown,
  suffix = "",
): string {
  return typeof value === "string"
    ? `${label}: ${value}${suffix}`
    : `${label} (expected a string)${suffix}`;
}

export function validateBulkItems(
  items: unknown,
  maxItems?: number,
): Array<{ runId?: string; workflowId: string }> {
  if (!Array.isArray(items)) {
    throw Object.assign(new Error("items must be an array"), {
      httpStatus: 400,
    });
  }
  if (maxItems !== undefined && items.length > maxItems) {
    throw Object.assign(
      new Error(
        `Bulk action accepts at most ${maxItems.toLocaleString("en-US")} executions per request`,
      ),
      { httpStatus: 400 },
    );
  }
  const validated: Array<{ runId?: string; workflowId: string }> = [];
  for (let i = 0; i < items.length; i++) {
    const raw = items[i] as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw Object.assign(new Error(`items[${i}] must be an object`), {
        httpStatus: 400,
      });
    }
    const record = raw as Record<string, unknown>;
    if (
      typeof record.workflowId !== "string" ||
      record.workflowId.trim().length === 0
    ) {
      throw Object.assign(
        new Error(`items[${i}].workflowId must be a non-empty string`),
        { httpStatus: 400 },
      );
    }
    if (record.runId !== undefined && typeof record.runId !== "string") {
      throw Object.assign(
        new Error(`items[${i}].runId must be a string when provided`),
        { httpStatus: 400 },
      );
    }
    validated.push({
      ...(record.runId ? { runId: record.runId } : {}),
      workflowId: record.workflowId,
    });
  }
  return validated;
}

const IPV4_LOOPBACK_REGEX = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function isLoopbackIpv4(host: string): boolean {
  return IPV4_LOOPBACK_REGEX.test(host);
}

function isLoopbackIpv6(rawHost: string): boolean {
  let normalized = rawHost.trim().toLowerCase();
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    normalized = normalized.slice(1, -1);
  }
  if (normalized.startsWith("::ffff:")) {
    const mapped = normalized.slice("::ffff:".length);
    if (mapped.includes(".")) {
      return isLoopbackIpv4(mapped);
    }
    const parts = mapped.split(":");
    if (
      parts.length === 2 &&
      /^[0-9a-f]{1,4}$/.test(parts[0]!) &&
      /^[0-9a-f]{1,4}$/.test(parts[1]!)
    ) {
      const hi = Number.parseInt(parts[0]!, 16);
      const lo = Number.parseInt(parts[1]!, 16);
      return hi >= 0x7f00 && hi <= 0x7fff && lo >= 0 && lo <= 0xffff;
    }
    return false;
  }
  return (
    normalized === "::1" || /^0{1,4}(?::0{1,4}){6}:0{0,3}1$/.test(normalized)
  );
}

function isLoopbackHostName(
  rawHost: string,
  options: { ipOnly?: boolean } = {},
): boolean {
  let host = rawHost.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  if (!options.ipOnly && (host === "localhost" || host === "localhost.")) {
    return true;
  }
  return isLoopbackIpv4(host) || isLoopbackIpv6(host);
}

function extractHostFromHostPort(endpoint: string): string | null {
  const trimmed = endpoint.trim();
  if (!trimmed || /[\s/@?\\#]/.test(trimmed)) {
    return null;
  }
  if (trimmed.startsWith("[")) {
    const hostEnd = trimmed.indexOf("]");
    if (hostEnd === -1) {
      return null;
    }
    const host = trimmed.slice(1, hostEnd);
    if (!host.includes(":")) {
      return null;
    }
    if (trimmed.length > hostEnd + 1) {
      if (trimmed[hostEnd + 1] !== ":") {
        return null;
      }
      const port = trimmed.slice(hostEnd + 2);
      if (!/^\d+$/.test(port)) {
        return null;
      }
    }
    return host;
  }

  const parts = trimmed.split(":");
  if (parts.length === 1) {
    return trimmed;
  }
  if (parts.length === 2) {
    if (!/^\d+$/.test(parts[1]!)) {
      return null;
    }
    return parts[0]!;
  }
  return trimmed;
}

function isLoopbackHost(addressOrUrl: string): boolean {
  const trimmed = addressOrUrl.trim();
  if (!trimmed) {
    return false;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return isLoopbackHostName(parsed.hostname);
    } catch {
      return false;
    }
  }

  // gRPC target URIs: `dns:///127.0.0.1:7233`, `dns://authority/127.0.0.1:7233`,
  // `dns:127.0.0.1:7233`, `ipv4:127.0.0.1:7233`, `ipv6:[::1]:7233`.
  const grpcTarget = trimmed.match(/^(dns|ipv4|ipv6):(?:\/\/([^/]*)\/)?(.+)$/i);
  if (grpcTarget) {
    const scheme = grpcTarget[1]!.toLowerCase();
    const authority = grpcTarget[2];
    const path = grpcTarget[3]!;
    if (scheme === "dns") {
      const host = extractHostFromHostPort(path);
      if (!host) {
        return false;
      }
      // With a custom DNS authority, only literal loopback IPs bypass remote lookup.
      return isLoopbackHostName(host, {
        ipOnly: Boolean(authority && authority.length > 0),
      });
    }
    if (scheme === "ipv4") {
      const endpoints = path.split(",");
      return (
        endpoints.length > 0 &&
        endpoints.every((endpoint) => {
          const host = extractHostFromHostPort(endpoint);
          return host !== null && isLoopbackIpv4(host);
        })
      );
    }
    if (scheme === "ipv6") {
      const endpoints = path.split(",");
      return (
        endpoints.length > 0 &&
        endpoints.every((endpoint) => {
          const host = extractHostFromHostPort(endpoint);
          return host !== null && isLoopbackIpv6(host);
        })
      );
    }
  }

  // Reject unsupported URI schemes (e.g. `xds:`, `ftp://`).
  if (trimmed.includes("://") || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    const host = extractHostFromHostPort(trimmed);
    return host !== null && isLoopbackHostName(host);
  }

  const host = extractHostFromHostPort(trimmed);
  return host !== null && isLoopbackHostName(host);
}

function secondsToProtoDuration(totalSeconds: number) {
  const seconds = Math.trunc(totalSeconds);
  const nanos = Math.round((totalSeconds - seconds) * 1_000_000_000);
  if (nanos >= 1_000_000_000) {
    return proto.google.protobuf.Duration.fromObject({
      nanos: nanos - 1_000_000_000,
      seconds: seconds + 1,
    });
  }
  return proto.google.protobuf.Duration.fromObject({
    ...(nanos > 0 ? { nanos } : {}),
    seconds,
  });
}

function isServerVersionAtLeast(
  version: string,
  minMajor: number,
  minMinor: number,
): boolean {
  const match = version.match(/^v?(\d+)\.(\d+)/);
  if (!match) {
    return false;
  }
  const major = Number.parseInt(match[1]!, 10);
  const minor = Number.parseInt(match[2]!, 10);
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

function msToProtoTimestamp(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const nanos = Math.round((ms - seconds * 1000) * 1_000_000);
  return proto.google.protobuf.Timestamp.fromObject({ nanos, seconds });
}

const BINARY_PAYLOAD_MARKER_KEYS = new Set([
  "base64",
  "encoding",
  "messageType",
  "sizeBytes",
]);

function isEmittedEncodedPayloadMarker(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "$encodedPayload") {
    return false;
  }
  const inner = (value as Record<string, unknown>).$encodedPayload;
  if (inner === null || typeof inner !== "object" || Array.isArray(inner)) {
    return false;
  }
  const record = inner as Record<string, unknown>;
  return (
    Object.keys(record).length === 2 &&
    typeof record.encoding === "string" &&
    record.encoding.length > 0 &&
    typeof record.sizeBytes === "number" &&
    Number.isFinite(record.sizeBytes) &&
    record.sizeBytes >= 0
  );
}

function isEmittedBinaryPayloadMarker(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "$binaryPayload") {
    return false;
  }
  const inner = (value as Record<string, unknown>).$binaryPayload;
  if (inner === null || typeof inner !== "object" || Array.isArray(inner)) {
    return false;
  }
  const record = inner as Record<string, unknown>;
  return (
    Object.keys(record).every((key) => BINARY_PAYLOAD_MARKER_KEYS.has(key)) &&
    typeof record.base64 === "string" &&
    (record.encoding === "binary/plain" ||
      record.encoding === "binary/protobuf") &&
    typeof record.sizeBytes === "number" &&
    Number.isFinite(record.sizeBytes) &&
    record.sizeBytes >= 0 &&
    (record.messageType === undefined || typeof record.messageType === "string")
  );
}

function containsEncodedPayloadMarker(value: unknown): boolean {
  if (value === null || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsEncodedPayloadMarker(item));
  }
  if (isEmittedEncodedPayloadMarker(value)) {
    return true;
  }
  return Object.values(value).some((entry) =>
    containsEncodedPayloadMarker(entry),
  );
}

function containsBinaryPayloadMarker(value: unknown): boolean {
  if (value === null || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsBinaryPayloadMarker(item));
  }
  if (isEmittedBinaryPayloadMarker(value)) {
    return true;
  }
  return Object.values(value).some((entry) =>
    containsBinaryPayloadMarker(entry),
  );
}

function containsEmittedPayloadMarker(value: unknown): boolean {
  if (value === null || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsEmittedPayloadMarker(item));
  }
  if (
    isEmittedEncodedPayloadMarker(value) ||
    isEmittedBinaryPayloadMarker(value)
  ) {
    return true;
  }
  return Object.values(value).some((entry) =>
    containsEmittedPayloadMarker(entry),
  );
}

interface ProtoCodec<Req, Res> {
  decode: (reader: Uint8Array) => Res;
  encode: (message: Req) => { finish: () => Uint8Array };
  toObject?: (
    message: Res,
    options?: Record<string, unknown>,
  ) => Record<string, unknown>;
}

export function encodeJsonPayload(
  value: unknown,
): proto.temporal.api.common.v1.IPayload {
  return {
    data: Buffer.from(JSON.stringify(value), "utf8"),
    metadata: {
      encoding: Buffer.from("json/plain", "utf8"),
    },
  };
}

export function encodeJsonPayloads(
  values: unknown[] | undefined,
): proto.temporal.api.common.v1.IPayloads | undefined {
  if (!values || values.length === 0) {
    return undefined;
  }
  return {
    payloads: values.map((v) => encodeJsonPayload(v)),
  };
}

export function encodePayloadMap(
  record: Record<string, unknown> | undefined,
): Record<string, proto.temporal.api.common.v1.IPayload> | undefined {
  if (!record || Object.keys(record).length === 0) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(record).map(([k, v]) => [k, encodeJsonPayload(v)]),
  );
}

function toNumber(val: unknown): number {
  if (typeof val === "number") return val;
  if (typeof val === "string") return Number.parseInt(val, 10) || 0;
  if (
    val &&
    typeof val === "object" &&
    "toNumber" in val &&
    typeof (val as { toNumber?: () => number }).toNumber === "function"
  ) {
    return (val as { toNumber: () => number }).toNumber();
  }
  return 0;
}

function normalizePendingActivityState(
  raw: unknown,
): TemporalPendingActivity["state"] {
  if (raw === 1 || raw === "PENDING_ACTIVITY_STATE_SCHEDULED")
    return "Scheduled";
  if (raw === 2 || raw === "PENDING_ACTIVITY_STATE_STARTED") return "Started";
  if (raw === 3 || raw === "PENDING_ACTIVITY_STATE_CANCEL_REQUESTED") {
    return "CancelRequested";
  }
  return "Unspecified";
}

function normalizePendingWorkflowTaskState(
  raw: number | string | null | undefined,
): TemporalPendingWorkflowTask["state"] {
  if (raw === 1 || raw === "PENDING_WORKFLOW_TASK_STATE_SCHEDULED") {
    return "Scheduled";
  }
  if (raw === 2 || raw === "PENDING_WORKFLOW_TASK_STATE_STARTED") {
    return "Started";
  }
  return "Unspecified";
}

function normalizeExecutionInfo(
  namespace: string,
  info:
    | proto.temporal.api.workflow.v1.IWorkflowExecutionInfo
    | null
    | undefined,
  extras?: {
    pendingActivities?:
      | proto.temporal.api.workflow.v1.IPendingActivityInfo[]
      | null;
    pendingChildren?:
      | proto.temporal.api.workflow.v1.IPendingChildExecutionInfo[]
      | null;
    pendingWorkflowTask?: proto.temporal.api.workflow.v1.IPendingWorkflowTaskInfo | null;
  },
): TemporalWorkflowExecution {
  const startTime =
    decodeTimestampIso(info?.startTime) ?? new Date().toISOString();
  const closeTime = decodeTimestampIso(info?.closeTime);
  const executionTime = decodeTimestampIso(info?.executionTime);
  const startMs = Date.parse(startTime) || Date.now();
  const endMs = closeTime ? Date.parse(closeTime) : Date.now();

  const pendingActivities: TemporalPendingActivity[] | undefined =
    extras?.pendingActivities?.map((pa) => ({
      activityId: pa.activityId ?? "",
      activityType: pa.activityType?.name ?? "Activity",
      attempt: pa.attempt ?? 1,
      ...(decodeTimestampIso(pa.expirationTime)
        ? { expirationTime: decodeTimestampIso(pa.expirationTime) }
        : {}),
      ...(pa.heartbeatDetails
        ? { heartbeatDetails: decodePayloads(pa.heartbeatDetails) }
        : {}),
      ...(decodeTimestampIso(pa.lastAttemptCompleteTime)
        ? {
            lastAttemptCompleteTime: decodeTimestampIso(
              pa.lastAttemptCompleteTime,
            ),
          }
        : {}),
      ...(pa.lastFailure
        ? { lastFailure: decodeFailure(pa.lastFailure as never) }
        : {}),
      ...(decodeTimestampIso(pa.lastHeartbeatTime)
        ? { lastHeartbeatTime: decodeTimestampIso(pa.lastHeartbeatTime) }
        : {}),
      ...(decodeTimestampIso(pa.lastStartedTime)
        ? { lastStartedTime: decodeTimestampIso(pa.lastStartedTime) }
        : {}),
      ...(pa.lastWorkerIdentity
        ? { lastWorkerIdentity: pa.lastWorkerIdentity }
        : {}),
      maximumAttempts: pa.maximumAttempts ?? 0,
      ...(pa.paused ? { paused: true } : {}),
      ...(pa.activityOptions?.taskQueue?.name
        ? { taskQueue: pa.activityOptions.taskQueue.name }
        : {}),
      ...(decodeTimestampIso(pa.nextAttemptScheduleTime)
        ? {
            nextAttemptScheduleTime: decodeTimestampIso(
              pa.nextAttemptScheduleTime,
            ),
          }
        : {}),
      ...(decodeTimestampIso(pa.scheduledTime)
        ? { scheduledTime: decodeTimestampIso(pa.scheduledTime) }
        : {}),
      state: normalizePendingActivityState(pa.state),
    }));

  const pendingChildren: TemporalPendingChildWorkflow[] | undefined =
    extras?.pendingChildren?.map((pc) => ({
      initiatedId: String(toNumber(pc.initiatedId)),
      runId: pc.runId ?? "",
      workflowId: pc.workflowId ?? "",
      workflowType: pc.workflowTypeName ?? "ChildWorkflow",
    }));

  const rawWft = extras?.pendingWorkflowTask;
  const pendingWorkflowTask: TemporalPendingWorkflowTask | undefined = rawWft
    ? {
        attempt: rawWft.attempt ?? 1,
        ...(decodeTimestampIso(rawWft.originalScheduledTime)
          ? {
              originalScheduledTime: decodeTimestampIso(
                rawWft.originalScheduledTime,
              ),
            }
          : {}),
        ...(decodeTimestampIso(rawWft.scheduledTime)
          ? { scheduledTime: decodeTimestampIso(rawWft.scheduledTime) }
          : {}),
        ...(decodeTimestampIso(rawWft.startedTime)
          ? { startedTime: decodeTimestampIso(rawWft.startedTime) }
          : {}),
        state: normalizePendingWorkflowTaskState(rawWft.state),
      }
    : undefined;

  return {
    ...(closeTime ? { closeTime } : {}),
    durationMs: Math.max(0, endMs - startMs),
    ...(executionTime ? { executionTime } : {}),
    ...(info?.firstRunId ? { firstRunId: info.firstRunId } : {}),
    historyLength: toNumber(info?.historyLength),
    historySizeBytes: toNumber(info?.historySizeBytes),
    memo: decodePayloadMap(info?.memo?.fields as never),
    namespace,
    ...(info?.parentExecution?.runId
      ? { parentRunId: info.parentExecution.runId }
      : {}),
    ...(info?.parentExecution?.workflowId
      ? { parentWorkflowId: info.parentExecution.workflowId }
      : {}),
    ...(pendingActivities && pendingActivities.length > 0
      ? { pendingActivities }
      : {}),
    ...(pendingChildren && pendingChildren.length > 0
      ? { pendingChildren }
      : {}),
    ...(pendingWorkflowTask ? { pendingWorkflowTask } : {}),
    ...(info?.rootExecution?.runId
      ? { rootRunId: info.rootExecution.runId }
      : {}),
    ...(info?.rootExecution?.workflowId
      ? { rootWorkflowId: info.rootExecution.workflowId }
      : {}),
    runId: info?.execution?.runId ?? "",
    searchAttributes: decodePayloadMap(
      info?.searchAttributes?.indexedFields as never,
    ),
    startTime,
    status: normalizeWorkflowStatus(info?.status),
    taskQueue: info?.taskQueue ?? "default",
    workflowId: info?.execution?.workflowId ?? "",
    workflowType: info?.type?.name ?? "Unknown",
  };
}

/**
 * slate-temporal-next permits 8 concurrent Visibility calls per project and 32
 * server-wide (with 8 reserved for O(1) counts and small WorkflowId lookups).
 * Keep interactive lists/counts separate from background samplers so heavy
 * facets/attention scans never head-of-line block interactive grid queries.
 */
const MAX_CONCURRENT_VISIBILITY_CALLS = {
  backgroundList: 1,
  count: 2,
  list: 4,
};
type VisibilityLaneKind = keyof typeof MAX_CONCURRENT_VISIBILITY_CALLS;

class VisibilitySlotTimeoutError extends Error {
  constructor() {
    super("Visibility slot wait exceeded deadline");
    this.name = "VisibilitySlotTimeoutError";
  }
}

interface VisibilityWaiter {
  deadlineMs?: number;
  expire: () => void;
  grant: () => void;
  settled: boolean;
}

interface VisibilityLane {
  inFlight: number;
  waiters: VisibilityWaiter[];
}

/**
 * A server may end a list page before it is full and return a token for the
 * rest: slate-temporal-next examines at most 10,000 runs per page. This is how
 * many pages one list request follows.
 */
const MAX_LIST_PAGES_PER_REQUEST = 5;

/**
 * No server sorts a list by every column, and slate-temporal-next sorts by
 * none. So the BFF sorts: it reads every run that matches the filter, up to
 * this many, and keeps the sorted copy for a few seconds.
 */
const MAX_SORTED_RUNS = 10_000;
const SORTED_RUNS_PAGE_SIZE = 1_000;
const SORTED_RUNS_MIN_AGE_MS = 10_000;
/**
 * How long the BFF takes it that a filter still matches too many runs to copy.
 * Finding that out again costs a read of `MAX_SORTED_RUNS` runs.
 */
const TOO_MANY_RUNS_RECHECK_MS = 5 * 60_000;
const RUNNING_QUERY = 'ExecutionStatus = "Running"';
const OPEN_STATUS_QUERY = 'ExecutionStatus IN ("Running", "Paused")';
const CLOSED_QUERY =
  'ExecutionStatus IN ("Completed", "Failed", "Canceled", "Terminated", "ContinuedAsNew", "TimedOut")';
const SORTED_OFFSET_TOKEN = /^offset:(\d+)$/;
const SORTED_SNAPSHOT_TOKEN = /^sorted:([^:]+):(\d+)$/;
const PROMOTED_SEARCH_TOKEN = /^promoted:([^:]+)$/;
const SORTED_SNAPSHOT_MAX_KEPT = 16;
const PROMOTED_SEARCH_MAX_KEPT = 32;
const SORTED_SNAPSHOT_TTL_MS = 5 * 60_000;
const FULL_HISTORY_MAX_PAGES = 60;
const PLAIN_SEARCH_FILTER =
  /^(?:WorkflowId\s+STARTS_WITH\s+"((?:[^"\\]|\\.)+)"\s+OR\s+WorkflowType\s+STARTS_WITH\s+"\1"\s+OR\s+RunId\s+STARTS_WITH\s+"\1"|\(\s*WorkflowId\s+STARTS_WITH\s+"((?:[^"\\]|\\.)+)"\s+OR\s+WorkflowType\s+STARTS_WITH\s+"\2"\s+OR\s+RunId\s+STARTS_WITH\s+"\2"\s*\))$/;

function stripFilterStringLiterals(query: string): string {
  let out = "";
  let i = 0;
  while (i < query.length) {
    const ch = query[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < query.length) {
        const cur = query[i]!;
        if (cur === "\\" && i + 1 < query.length) {
          i += 2;
          continue;
        }
        if (cur === quote) {
          if (query[i + 1] === quote) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      out += '""';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function hasExecutionStatusPredicate(query: string): boolean {
  const stripped = stripFilterStringLiterals(query);
  return /(?:^|[^A-Za-z0-9_`])(?:`ExecutionStatus`|ExecutionStatus)\s*(?:=|!=|<>|(?:[Nn][Oo][Tt]\s+)?[Ii][Nn]\b|[Ii][Ss]\s+(?:[Nn][Oo][Tt]\s+)?[Nn][Uu][Ll][Ll]\b)/.test(
    stripped,
  );
}
const MATCHING_RUNS_MAX_PAGES = 50;
const MATCHING_RUNS_DEADLINE_MS = 20_000;
const ATTENTION_DESCRIBE_BUDGET_MS = 20_000;
const SCHEDULE_ENRICH_DEADLINE_MS = 20_000;
const TASK_QUEUES_SCHEDULE_SCAN_DEADLINE_MS = 20_000;
const MAX_SCHEDULE_SCAN_PAGES = 20;
const DESCRIBE_TASK_QUEUE_BUDGET_MS = 15_000;
const MAX_ACTIVE_BULK_JOBS = 20;
const MAX_FINISHED_BULK_JOBS = 20;

const WORKFLOW_SORT_FIELDS: Record<
  TemporalWorkflowSortField,
  (run: TemporalWorkflowExecution) => number | string
> = {
  // An open run has no close time; it sorts as the most recently closed.
  CloseTime: (run) =>
    run.closeTime ? Date.parse(run.closeTime) : Number.MAX_SAFE_INTEGER,
  Duration: (run) => run.durationMs,
  ExecutionStatus: (run) => run.status,
  HistoryLength: (run) => run.historyLength,
  StartTime: (run) => Date.parse(run.startTime),
  TaskQueue: (run) => run.taskQueue,
  WorkflowId: (run) => run.workflowId,
  WorkflowType: (run) => run.workflowType,
};

export function isWorkflowSortField(
  value: unknown,
): value is TemporalWorkflowSortField {
  return (
    typeof value === "string" && Object.hasOwn(WORKFLOW_SORT_FIELDS, value)
  );
}

export function sortWorkflowRuns(
  runs: TemporalWorkflowExecution[],
  sort: TemporalWorkflowSort,
): TemporalWorkflowExecution[] {
  const read = WORKFLOW_SORT_FIELDS[sort.field];
  const sign = sort.direction === "asc" ? 1 : -1;

  return [...runs].sort((a, b) => {
    const left = read(a);
    const right = read(b);
    const order =
      typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left).localeCompare(String(right));

    // Equal values keep one fixed order, so a row never jumps between pages.
    return order !== 0
      ? order * sign
      : a.workflowId.localeCompare(b.workflowId) ||
          a.runId.localeCompare(b.runId);
  });
}

/** A value the BFF read from the server, and what reading it cost. */
interface Remembered<T> {
  fetchMs: number;
  incompleteReason?: "budget" | "repeated-token" | "too-many";
  snapshotId?: string;
  startedAt?: number;
  takenAt: number;
  value: T;
}

interface RememberedEntry {
  backgroundRefresh?: Promise<Remembered<unknown>>;
  lastError?: unknown;
  lastFailedAt?: number;
  latest?: Remembered<unknown>;
  refresh?: Promise<Remembered<unknown>>;
}

const REMEMBERED_MAX_KEPT = 48;
/** Cap total cached workflow execution rows across all `#remembered` entries to bound V8 heap. */
const REMEMBERED_MAX_TOTAL_RUNS = 50_000;
/** Coalesce identical first-page `listWorkflows` polls across open tabs. */
const LIST_PAGE_COALESCE_MS = 1_500;
/** TTL for cached static Schedule metadata `(taskQueue, overlapPolicy)` so list views avoid N+1 DescribeSchedule. */
const SCHEDULE_META_TTL_MS = 5 * 60_000;
const SCHEDULE_META_MAX_KEPT = 500;
const SCHEDULE_LAZY_DESCRIBE_PER_PAGE = 15;
const CLOSED_FAILURE_CACHE_MAX_KEPT = 500;
const ATTENTION_CLOSE_EVENT_MAX_FETCH = 25;
const ATTENTION_CLOSE_EVENT_CONCURRENCY = 4;
const MAX_BULK_STREAM_RUNS = 25_000;
const ADMIN_USAGE_MIN_AGE_MS = 10_000;
const NAMESPACE_DETAIL_MIN_AGE_MS = 60_000;
/** Minimum cooldown before retrying a background refresh that just failed. */
const REMEMBER_ERROR_BACKOFF_MS = 10_000;
const COUNTS_MIN_AGE_MS = 10_000;
const NAMESPACES_MIN_AGE_MS = 30_000;

/** How many running Workflow Executions one attention check describes. */
const MAX_ATTENTION_RUNS = 150;
const ATTENTION_MIN_AGE_MS = 30_000;
/** How many runs a Workflow Type's diagram is drawn from, and how much of each the BFF reads. */
const TYPE_MAP_SAMPLE_RUNS = 40;
/** The largest sample a redraw may ask for: each run costs one or two history reads. */
const TYPE_MAP_MAX_SAMPLE_RUNS = 200;
const TYPE_MAP_CANDIDATE_RUNS = 300;
const TYPE_MAP_HISTORY_PAGES = 2;
const TYPE_MAP_HISTORY_PAGE_SIZE = 500;
const TYPE_MAP_MIN_AGE_MS = 60_000;
/** Minimum cooldown even when a caller asks for `?fresh=1`, preventing redraw storms. */
const TYPE_MAP_FRESH_MIN_AGE_MS = 10_000;
const TYPE_MAP_CONCURRENCY = 4;
/** How many recent runs of a type the start form reads the input of. */
const TYPE_INPUT_RUNS = 10;
const TYPE_INPUTS_MIN_AGE_MS = 30_000;
const FACETS_SAMPLE_MIN_AGE_MS = 30_000;
/** Schedule lists fan out DescribeSchedule; coalesce polls across tabs and views. */
const SCHEDULES_MIN_AGE_MS = 10_000;
const SCHEDULES_CONCURRENCY = 4;
const TASK_QUEUES_MIN_AGE_MS = 10_000;
const MAX_DESCRIBE_TASK_QUEUES = 25;
const DESCRIBE_TASK_QUEUE_CONCURRENCY = 4;
const WORKERS_MIN_AGE_MS = 15_000;
const CLUSTER_OVERVIEW_MIN_AGE_MS = 3_000;
const ADMIN_INFO_MIN_AGE_MS = 60_000;
const ADMIN_STATIC_MIN_AGE_MS = 10_000;
const ADMIN_LOAD_MIN_AGE_MS = 3_000;
const DESCRIBE_CONCURRENCY = 6;
const MEMO_CODEC_CONCURRENCY = 4;
const MEMO_CODEC_BUDGET_MS = 20_000;
export const MAX_BULK_ITEMS = 200;
export const MAX_WORKFLOW_PAGE_SIZE = 250;
const MAX_ACTIVITY_ROUTING_TYPES = 50;
const ADMIN_TRACES_MIN_AGE_MS = 5_000;
const ADMIN_FETCH_TIMEOUT_MS = 5_000;
/** A task nobody picked up for this long has no Worker polling its queue. */
const NO_WORKER_AFTER_MS = 30_000;
/** A run is slow when it runs this many times longer than 95% of closed runs of its type. */
const LONG_RUNNING_FACTOR = 3;
const LONG_RUNNING_MIN_SAMPLES = 20;
const RECENT_FAILURE_WINDOW_MS = 60 * 60_000;
const MAX_RECENT_FAILURES = 100;

function percentile(sortedValues: number[], share: number): number {
  return sortedValues[
    Math.min(sortedValues.length - 1, Math.floor(sortedValues.length * share))
  ]!;
}

function formatSpan(ms: number): string {
  const seconds = Math.round(ms / 1000);

  if (seconds < 90) return `${seconds}s`;
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)}m`;
  return `${(seconds / 3600).toFixed(1)}h`;
}

async function forEachConcurrently<T>(
  items: T[],
  concurrency: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (index < items.length) {
        await work(items[index++]!);
      }
    }),
  );
}

interface CachedRunHistory {
  codec: CodecDecodeResult;
  headNextPageToken?: Uint8Array;
  historyLength: number;
  historyTailFailed: boolean;
  historyTailIncluded: boolean;
  historyTruncated: boolean;
  rawEvents: Record<string, unknown>[];
  /** Populated only for non-truncated runs; truncated runs stream full JSON via /history.json. */
  rawHistoryJson: { events: unknown[] };
  replayHistoryUnavailableReason?: string;
}

interface CachedScheduleMeta {
  overlapPolicy: TemporalScheduleOverlapPolicy;
  takenAt: number;
  taskQueue: string;
  workflowArgs?: unknown;
  workflowIdPrefix?: string;
}

const HISTORY_CACHE_MAX_KEPT = 24;
const SPARKLINE_WINDOW_MS = 5 * 60_000;
const SPARKLINE_MAX_POINTS = 120;
const SPARKLINE_MIN_STEP_MS = 1_500;
const SPARKLINE_MAX_KEYS = 64;

function appendRingSample<T extends { at: number }>(
  series: T[],
  sample: T,
  minStepMs = SPARKLINE_MIN_STEP_MS,
): T[] {
  const cutoff = sample.at - SPARKLINE_WINDOW_MS;
  const pruned = series.filter((point) => point.at >= cutoff);

  if (
    pruned.length > 0 &&
    sample.at - pruned[pruned.length - 1]!.at < minStepMs
  ) {
    // Keep the bucket's first-observation timestamp so rapid polls do not slide the window forward.
    pruned[pruned.length - 1] = {
      ...sample,
      at: pruned[pruned.length - 1]!.at,
    };
  } else {
    pruned.push(sample);
  }

  return pruned.length > SPARKLINE_MAX_POINTS
    ? pruned.slice(pruned.length - SPARKLINE_MAX_POINTS)
    : pruned;
}

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, max: number) {
  map.delete(key);
  map.set(key, value);
  for (const oldKey of map.keys()) {
    if (map.size <= max) {
      break;
    }
    map.delete(oldKey);
  }
}

export class TemporalGrpcBffClient {
  #client: grpc.Client;
  #config: TemporalBffConfig;
  #adminAuthDenied = false;
  #capabilitiesCache: TemporalCapabilities | null = null;
  #capabilitiesInFlight: Promise<TemporalCapabilities> | null = null;
  #capabilitiesLastFailedAt: number | null = null;
  #capabilitiesLastFallback: TemporalCapabilities | null = null;
  #describeTaskQueueSupported: boolean | null = null;
  #describeTaskQueueUseReportStats = false;
  #visibilityLanes: Record<VisibilityLaneKind, VisibilityLane> = {
    backgroundList: { inFlight: 0, waiters: [] },
    count: { inFlight: 0, waiters: [] },
    list: { inFlight: 0, waiters: [] },
  };
  #remembered = new Map<string, RememberedEntry>();
  /** The filters that matched too many runs to copy, and when the BFF found that. */
  #tooManyRuns = new Map<string, Remembered<null>>();
  #sortedSnapshots = new Map<
    string,
    {
      runs: TemporalWorkflowExecution[];
      sort: TemporalWorkflowSort;
      takenAt: number;
    }
  >();
  #promotedSearchCursors = new Map<
    string,
    {
      nativePageToken?: Uint8Array;
      overflow: TemporalWorkflowExecution[];
      promotedKeys: Set<string>;
      takenAt: number;
    }
  >();
  #historyCache = new Map<string, CachedRunHistory>();
  /** Permanent cache of immutable close-event failure info by `${namespace}\n${runId}`. */
  #closedFailureCache = new Map<string, TemporalFailureInfo | null>();
  /** Static Schedule metadata `(taskQueue, overlapPolicy)` lazily filled and invalidated on write. */
  #scheduleMetaCache = new Map<string, CachedScheduleMeta>();
  /** Monotonic counter bumped on schedule mutations so pre-edit DescribeSchedule results are never cached. */
  #scheduleMetaGeneration = 0;
  /** Cluster sparkline history keyed by server_id so multi-server load-balanced polls never mix counters. */
  #clusterHistoryByServer = new Map<string, TemporalClusterHistorySample[]>();
  #shardProgressHistory = new Map<string, Array<{ at: number; ms: number }>>();
  #taskQueueHistory = new Map<string, TemporalTaskQueueSample[]>();
  #matcherReadyHistory: Array<{ at: number; ms: number }> = [];
  #bulkJobs = new Map<
    string,
    TemporalBulkJob & { abort: boolean; namespace: string }
  >();

  constructor(config: TemporalBffConfig) {
    if (config.apiKey && config.apiKey.trim().length > 0 && !config.tls) {
      if (!config.allowInsecureWithApiKey) {
        throw new Error(
          "Temporal API key authentication requires TLS (set tls: true / STUDIO_TEMPORAL_TLS=1)",
        );
      }
      if (!isLoopbackHost(config.address)) {
        throw new Error(
          "allowInsecureWithApiKey is only permitted for loopback Temporal addresses (use tls: true for remote endpoints)",
        );
      }
    }
    this.#config = config;
    const isPlaintextKeyed = Boolean(
      config.apiKey && config.apiKey.trim().length > 0 && !config.tls,
    );
    const creds = config.tls
      ? grpc.credentials.createSsl()
      : grpc.credentials.createInsecure();
    this.#client = new grpc.Client(config.address, creds, {
      ...(isPlaintextKeyed ? { "grpc.enable_http_proxy": 0 } : {}),
      "grpc.max_receive_message_length": 64 * 1024 * 1024,
      "grpc.max_send_message_length": 16 * 1024 * 1024,
    });
  }

  /**
   * True when the BFF holds credentials for an external Temporal cluster
   * (either an API key or a non-loopback Admin token).
   */
  hasExternalCredentials(): boolean {
    if (this.#config.apiKey?.trim()) {
      return true;
    }
    if (
      this.#config.adminToken?.trim() &&
      this.#config.adminUrl &&
      !isLoopbackHost(this.#config.adminUrl)
    ) {
      return true;
    }
    return false;
  }

  close(): void {
    this.#client.close();
  }

  unary<Req, Res>(
    method: string,
    reqCodec: { encode: (msg: Req) => { finish: () => Uint8Array } },
    resCodec: Pick<ProtoCodec<Req, Res>, "decode">,
    request: Req,
    timeoutMs = 15_000,
    signal?: AbortSignal,
  ): Promise<Res> {
    return this.#call(
      WORKFLOW_SERVICE_PREFIX,
      method,
      reqCodec,
      resCodec,
      request,
      timeoutMs,
      signal,
    );
  }

  /** A call to the OperatorService: Search Attributes and Nexus Endpoints. */
  operatorUnary<Req, Res>(
    method: string,
    reqCodec: { encode: (msg: Req) => { finish: () => Uint8Array } },
    resCodec: Pick<ProtoCodec<Req, Res>, "decode">,
    request: Req,
  ): Promise<Res> {
    return this.#call(
      OPERATOR_SERVICE_PREFIX,
      method,
      reqCodec,
      resCodec,
      request,
      10_000,
    );
  }

  #call<Req, Res>(
    servicePrefix: string,
    method: string,
    reqCodec: { encode: (msg: Req) => { finish: () => Uint8Array } },
    resCodec: Pick<ProtoCodec<Req, Res>, "decode">,
    request: Req,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Res> {
    if (signal?.aborted) {
      return Promise.reject(
        Object.assign(new Error("Workflow history export was aborted."), {
          httpStatus: 499,
        }),
      );
    }
    const metadata = new grpc.Metadata();
    if (this.#config.apiKey) {
      metadata.set("authorization", `Bearer ${this.#config.apiKey}`);
    }
    const deadline = new Date(Date.now() + timeoutMs);

    return new Promise<Res>((resolve, reject) => {
      let settled = false;
      const call = this.#client.makeUnaryRequest(
        `${servicePrefix}/${method}`,
        (arg: Req) => Buffer.from(reqCodec.encode(arg).finish()),
        (buf: Buffer) => resCodec.decode(new Uint8Array(buf)),
        request,
        metadata,
        { deadline },
        (err, response) => {
          if (settled) {
            return;
          }
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          if (err) {
            reject(err);
            return;
          }
          resolve(response as Res);
        },
      );
      function onAbort() {
        if (settled) {
          return;
        }
        settled = true;
        call.cancel();
        reject(
          Object.assign(new Error("Workflow history export was aborted."), {
            httpStatus: 499,
          }),
        );
      }
      if (signal && !settled) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  async #withVisibilitySlot<T>(
    kind: VisibilityLaneKind,
    call: () => Promise<T>,
    options: { deadlineMs?: number } = {},
  ): Promise<T> {
    const lane = this.#visibilityLanes[kind];
    const deadlineMs = options.deadlineMs;

    if (deadlineMs !== undefined && deadlineMs - Date.now() <= 0) {
      throw new VisibilitySlotTimeoutError();
    }

    if (lane.inFlight >= MAX_CONCURRENT_VISIBILITY_CALLS[kind]) {
      // The call that finishes hands its slot to the first non-expired waiter.
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const cleanupTimer = () => {
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
        };
        const waiter: VisibilityWaiter = {
          deadlineMs,
          expire: () => {
            if (waiter.settled) {
              return;
            }
            waiter.settled = true;
            cleanupTimer();
            const idx = lane.waiters.indexOf(waiter);
            if (idx !== -1) {
              lane.waiters.splice(idx, 1);
            }
            reject(new VisibilitySlotTimeoutError());
          },
          grant: () => {
            if (waiter.settled) {
              return;
            }
            waiter.settled = true;
            cleanupTimer();
            resolve();
          },
          settled: false,
        };
        lane.waiters.push(waiter);

        if (deadlineMs !== undefined) {
          const waitMs = Math.max(0, deadlineMs - Date.now());
          timer = setTimeout(() => {
            timer = undefined;
            waiter.expire();
          }, waitMs);
          timer.unref?.();
        }
      });
    } else {
      lane.inFlight++;
    }

    try {
      return await call();
    } finally {
      const now = Date.now();
      let handedOff = false;
      while (lane.waiters.length > 0) {
        const next = lane.waiters.shift()!;
        if (next.settled) {
          continue;
        }
        if (next.deadlineMs !== undefined && next.deadlineMs <= now) {
          next.expire();
          continue;
        }
        next.grant();
        handedOff = true;
        break;
      }

      if (!handedOff) {
        lane.inFlight--;
      }
    }
  }

  /**
   * The payloads for arguments typed in Studio. With a Codec Server set they
   * go through it first, so a Worker whose codec refuses plain payloads can read them.
   */
  async #encodeArgs(
    namespace: string,
    values: unknown[] | undefined,
  ): Promise<proto.temporal.api.common.v1.IPayloads | undefined> {
    if (values !== undefined && containsEmittedPayloadMarker(values)) {
      throw Object.assign(
        new Error(
          "Arguments contain binary or encoded payload display markers that cannot be submitted as JSON; replace them with plain JSON arguments.",
        ),
        { httpStatus: 400 },
      );
    }
    const plain = encodeJsonPayloads(values);
    const codec = this.#config.codec;

    if (!plain?.payloads || !codec || codec.encodeOutgoing === false) {
      return plain;
    }

    return {
      payloads: await callCodec(
        codec,
        "encode",
        namespace,
        plain.payloads as RawTemporalPayload[],
      ),
    };
  }

  async #encodePayloadMap(
    namespace: string,
    record: Record<string, unknown> | undefined,
  ): Promise<
    Record<string, proto.temporal.api.common.v1.IPayload> | undefined
  > {
    if (
      record !== undefined &&
      Object.values(record).some((value) => containsEmittedPayloadMarker(value))
    ) {
      throw Object.assign(
        new Error(
          "Memo contains binary or encoded payload display markers that cannot be submitted as JSON.",
        ),
        { httpStatus: 400 },
      );
    }
    const plain = encodePayloadMap(record);
    const codec = this.#config.codec;

    if (!plain || !codec || codec.encodeOutgoing === false) {
      return plain;
    }

    const entries = Object.entries(plain);
    const encodedEntries: Array<
      readonly [string, proto.temporal.api.common.v1.IPayload]
    > = Array.from({ length: entries.length });
    const budgetController = new AbortController();
    const budgetTimer = setTimeout(() => {
      budgetController.abort(
        Object.assign(
          new Error(
            `Memo codec encoding exceeded the ${Math.round(MEMO_CODEC_BUDGET_MS / 1000)}s aggregate deadline`,
          ),
          { httpStatus: 504 },
        ),
      );
    }, MEMO_CODEC_BUDGET_MS);
    let failed = false;

    try {
      await forEachConcurrently(
        entries.map((entry, index) => ({ entry, index })),
        MEMO_CODEC_CONCURRENCY,
        async ({ entry: [key, payload], index }) => {
          if (failed || budgetController.signal.aborted) {
            if (budgetController.signal.aborted) {
              throw budgetController.signal.reason instanceof Error
                ? budgetController.signal.reason
                : Object.assign(new Error("Memo codec encoding timed out"), {
                    httpStatus: 504,
                  });
            }
            return;
          }
          try {
            const encoded = await callCodec(
              codec,
              "encode",
              namespace,
              [payload as RawTemporalPayload],
              { exactCount: true, signal: budgetController.signal },
            );
            if (encoded.length !== 1 || !encoded[0]) {
              throw Object.assign(
                new Error(
                  `Codec server returned ${encoded.length} payloads while encoding memo key "${key}" (expected 1)`,
                ),
                { httpStatus: 502 },
              );
            }
            encodedEntries[index] = [key, encoded[0]] as const;
          } catch (err) {
            failed = true;
            if (!budgetController.signal.aborted) {
              budgetController.abort(err);
            }
            throw err;
          }
        },
      );
    } finally {
      clearTimeout(budgetTimer);
    }
    return Object.fromEntries(encodedEntries);
  }

  async getCapabilities(): Promise<TemporalCapabilities> {
    if (this.#capabilitiesCache) {
      return this.#capabilitiesCache;
    }

    if (
      this.#capabilitiesLastFailedAt !== null &&
      this.#capabilitiesLastFallback &&
      Date.now() - this.#capabilitiesLastFailedAt < REMEMBER_ERROR_BACKOFF_MS
    ) {
      return this.#capabilitiesLastFallback;
    }

    if (this.#capabilitiesInFlight) {
      return await this.#capabilitiesInFlight;
    }

    const probe = this.#probeCapabilities().finally(() => {
      this.#capabilitiesInFlight = null;
    });
    this.#capabilitiesInFlight = probe;
    return await probe;
  }

  async #probeCapabilities(): Promise<TemporalCapabilities> {
    const [sysInfo, clusterInfo] = await Promise.all([
      this.unary(
        "GetSystemInfo",
        ws.GetSystemInfoRequest,
        ws.GetSystemInfoResponse,
        {},
      ).catch(() => null),
      this.unary(
        "GetClusterInfo",
        ws.GetClusterInfoRequest,
        ws.GetClusterInfoResponse,
        {},
      ).catch(() => null),
    ]);

    const persistenceStore = clusterInfo?.persistenceStore || "unknown";
    const isStn = persistenceStore.toLowerCase().includes("slatedb");

    let supportsAdminApi = false;
    // Live slate-temporal-next servers require schema >= 7 (with visibility
    // records and DescribeTaskQueue); default to true so tenant sessions
    // (without adminUrl or without admin credentials) never fall back to
    // 10k-run client-side scans or hide Workers.
    let stnHasVisibilityRecords = isStn;
    let visibilityProbeSucceeded = !isStn || !this.#config.adminUrl;
    if (this.#config.adminUrl) {
      const base = this.#config.adminUrl.replace(/\/+$/, "");
      const headers: Record<string, string> = this.#config.adminToken
        ? { authorization: `Bearer ${this.#config.adminToken}` }
        : {};
      // Probe `/v1/info` directly so an incident where `/readyz` returns HTTP 503
      // (shard warming/draining) never hides the Cluster & Shards UI or degrades
      // visibility detection. Fall back to `/readyz` (200 or 503) and `/metrics`
      // only when `/v1/info` did not explicitly reject admin auth (401/403).
      let checkedViaInfo = false;
      try {
        const infoRes = await fetch(`${base}/v1/info`, {
          headers,
          signal: AbortSignal.timeout(1500),
        });
        if (infoRes.status === 401 || infoRes.status === 403) {
          this.#adminAuthDenied = true;
          supportsAdminApi = false;
        } else if (infoRes.ok) {
          this.#adminAuthDenied = false;
          supportsAdminApi = true;
          const infoJson = (await infoRes.json()) as {
            retention?: { visibility_window_seconds?: unknown };
            schema_version?: unknown;
          };
          if (typeof infoJson.schema_version === "number") {
            checkedViaInfo = true;
            visibilityProbeSucceeded = true;
            stnHasVisibilityRecords =
              infoJson.schema_version >= 7 ||
              typeof infoJson.retention?.visibility_window_seconds === "number";
          }
        }
      } catch {
        checkedViaInfo = false;
      }

      if (!supportsAdminApi && !this.#adminAuthDenied) {
        try {
          const res = await fetch(`${base}/readyz`, {
            headers,
            signal: AbortSignal.timeout(1500),
          });
          if (res.status === 401 || res.status === 403) {
            this.#adminAuthDenied = true;
            supportsAdminApi = false;
          } else if (res.ok || res.status === 503) {
            // Unauthenticated `/admin/readyz` on slate-temporal-next returns a
            // redacted `{"ready": bool}` body without `phase`/`subsystems`.
            // Never treat a redacted probe as valid admin access.
            const text = await res.text().catch(() => "");
            let redactedUnauth = false;
            if (text.trimStart().startsWith("{")) {
              try {
                const parsed = JSON.parse(text) as Record<string, unknown>;
                if (
                  parsed &&
                  typeof parsed === "object" &&
                  "ready" in parsed &&
                  !("phase" in parsed) &&
                  !("subsystems" in parsed)
                ) {
                  redactedUnauth = true;
                }
              } catch {
                // Non-JSON body (e.g. legacy plain-text "ok").
              }
            }
            if (redactedUnauth) {
              this.#adminAuthDenied = true;
              supportsAdminApi = false;
            } else {
              this.#adminAuthDenied = false;
              supportsAdminApi = true;
            }
          }
        } catch {
          supportsAdminApi = false;
        }
      }

      if (isStn && supportsAdminApi && !checkedViaInfo) {
        try {
          const metricsRes = await fetch(`${base}/metrics`, {
            headers,
            signal: AbortSignal.timeout(1500),
          });
          if (metricsRes.status === 401 || metricsRes.status === 403) {
            this.#adminAuthDenied = true;
            supportsAdminApi = false;
          } else if (metricsRes.ok) {
            const metricsText = await metricsRes.text();
            visibilityProbeSucceeded = true;
            stnHasVisibilityRecords = metricsText.includes(
              "stn_visibility_feed_",
            );
          }
        } catch {
          // Keep default true on transient metrics fetch error, but leave
          // visibilityProbeSucceeded = false so the fallback isn't cached permanently.
        }
      }
    }

    const serverVersion =
      sysInfo?.serverVersion || clusterInfo?.serverVersion || "unknown";
    const sysCaps = sysInfo?.capabilities as
      | Record<string, unknown>
      | null
      | undefined;
    const serverAdvertisesWorkflowPause = sysCaps?.workflowPause === true;
    const supportsWorkflowPause =
      !isStn &&
      (serverAdvertisesWorkflowPause ||
        (this.#config.supportsWorkflowPause === true &&
          (serverVersion === "unknown" ||
            isServerVersionAtLeast(serverVersion, 1, 30))));

    const caps: TemporalCapabilities = {
      address: this.#config.address,
      clusterName: clusterInfo?.clusterName || "active",
      codec: this.#config.codec
        ? { configured: true, endpoint: this.#config.codec.endpoint }
        : { configured: false },
      persistenceStore,
      nativeListOrder: !isStn
        ? "open-first"
        : stnHasVisibilityRecords
          ? "open-first"
          : "workflow-id",
      serverKind: isStn ? "slate-temporal-next" : "temporal",
      serverVersion,
      shardCount: clusterInfo?.historyShardCount ?? 1,
      supportsActivityOperations: !isStn,
      supportsAdminApi,
      supportsCountGroupByStatus: Boolean(
        sysInfo?.capabilities?.countGroupByExecutionStatus ?? true,
      ),
      supportsDescribeTaskQueue: !isStn || stnHasVisibilityRecords,
      supportsNativeBatch: !isStn,
      supportsReset: !isStn,
      supportsSchedules: true,
      supportsWorkflowPause,
    };
    const probeComplete =
      Boolean(clusterInfo) &&
      (!this.#config.adminUrl ||
        this.#adminAuthDenied ||
        (supportsAdminApi && visibilityProbeSucceeded));
    if (probeComplete) {
      this.#capabilitiesCache = caps;
      this.#capabilitiesLastFailedAt = null;
      this.#capabilitiesLastFallback = null;
    } else {
      this.#capabilitiesLastFailedAt = Date.now();
      this.#capabilitiesLastFallback = caps;
    }
    return caps;
  }

  async listNamespaces(): Promise<TemporalNamespace[]> {
    const remembered = await this.#remember(
      "namespaces",
      NAMESPACES_MIN_AGE_MS,
      async () => {
        try {
          const list: TemporalNamespace[] = [];
          const seenTokens = new Set<string>();
          let nextPageToken: Uint8Array | undefined;
          let completed = false;

          for (let page = 0; page < 50; page++) {
            const res = await this.unary(
              "ListNamespaces",
              ws.ListNamespacesRequest,
              ws.ListNamespacesResponse,
              {
                ...(nextPageToken ? { nextPageToken } : {}),
                pageSize: 100,
              },
            );
            for (const entry of res.namespaces ?? []) {
              const name = entry.namespaceInfo?.name;
              if (!name) continue;
              const retentionSec = toNumber(
                entry.config?.workflowExecutionRetentionTtl?.seconds,
              );
              list.push({
                ...(entry.namespaceInfo?.description
                  ? { description: entry.namespaceInfo.description }
                  : {}),
                id: entry.namespaceInfo?.id ?? name,
                name,
                ...(retentionSec > 0
                  ? {
                      retentionDays: Math.round(retentionSec / 86_400),
                      retentionSeconds: retentionSec,
                    }
                  : {}),
                state: String(entry.namespaceInfo?.state ?? "Registered"),
              });
            }

            if (!res.nextPageToken || res.nextPageToken.length === 0) {
              completed = true;
              break;
            }
            const tokenKey = Buffer.from(res.nextPageToken).toString("base64");
            if (seenTokens.has(tokenKey)) {
              throw Object.assign(
                new Error(
                  "Namespace discovery did not complete: server repeated a pagination token.",
                ),
                { httpStatus: 503 },
              );
            }
            seenTokens.add(tokenKey);
            nextPageToken = res.nextPageToken;
          }

          if (!completed) {
            throw Object.assign(
              new Error(
                "Namespace discovery did not complete within the 50-page limit.",
              ),
              { httpStatus: 503 },
            );
          }

          if (list.length > 0) {
            return list;
          }
          const fallbackNs = this.#config.defaultNamespace?.trim() || "default";
          return [{ id: fallbackNs, name: fallbackNs, state: "Registered" }];
        } catch (err) {
          const code = (err as { code?: number } | null)?.code;
          const configuredDefault = this.#config.defaultNamespace?.trim();
          if (
            configuredDefault &&
            (code === grpc.status.UNIMPLEMENTED ||
              code === grpc.status.PERMISSION_DENIED)
          ) {
            return [
              {
                id: configuredDefault,
                name: configuredDefault,
                state: "Registered",
              },
            ];
          }
          throw err;
        }
      },
      { backgroundRefresh: false },
    );

    return remembered.value;
  }

  async getNamespaceDetail(namespace: string): Promise<TemporalNamespace> {
    const remembered = await this.#remember(
      `namespace-detail\n${namespace}`,
      NAMESPACE_DETAIL_MIN_AGE_MS,
      async () => {
        const res = await this.unary(
          "DescribeNamespace",
          ws.DescribeNamespaceRequest,
          ws.DescribeNamespaceResponse,
          { namespace },
        );
        const retentionSec = toNumber(
          res.config?.workflowExecutionRetentionTtl?.seconds,
        );
        const caps = res.namespaceInfo?.capabilities;
        const limits = res.namespaceInfo?.limits;
        return {
          ...(res.namespaceInfo?.description
            ? { description: res.namespaceInfo.description }
            : {}),
          id: res.namespaceInfo?.id ?? namespace,
          ...(limits?.blobSizeLimitError
            ? { maxBlobSizeBytes: toNumber(limits.blobSizeLimitError) }
            : {}),
          ...(limits?.memoSizeLimitError
            ? { maxMemoSizeBytes: toNumber(limits.memoSizeLimitError) }
            : {}),
          name: res.namespaceInfo?.name ?? namespace,
          ...(retentionSec > 0
            ? {
                retentionDays: Math.round(retentionSec / 86_400),
                retentionSeconds: retentionSec,
              }
            : {}),
          state: String(res.namespaceInfo?.state ?? "Registered"),
          ...(typeof caps?.syncUpdate === "boolean"
            ? { supportsUpdate: caps.syncUpdate }
            : {}),
        };
      },
      { backgroundRefresh: false },
    );

    return remembered.value;
  }

  #invalidateRemembered(...prefixes: string[]): void {
    for (const key of this.#remembered.keys()) {
      if (prefixes.some((prefix) => key.startsWith(prefix))) {
        this.#remembered.delete(key);
      }
    }
  }

  #invalidateNamespaceWorkflows(namespace: string): void {
    this.#invalidateRemembered(
      `runs\n${namespace}\n`,
      `list-page\n${namespace}\n`,
      `counts\n${namespace}\n`,
      `attention\n${namespace}`,
      `attention-snapshot\n${namespace}`,
      `task-queues\n${namespace}`,
      `workers\n${namespace}`,
      `facets\n${namespace}`,
    );
  }

  #invalidateNamespaceSchedules(namespace: string): void {
    this.#scheduleMetaGeneration += 1;
    for (const key of this.#scheduleMetaCache.keys()) {
      if (key.startsWith(`${namespace}\n`)) {
        this.#scheduleMetaCache.delete(key);
      }
    }
    this.#invalidateRemembered(
      `schedules\n${namespace}`,
      `task-queues\n${namespace}`,
      `workers\n${namespace}`,
    );
  }

  #evictRemembered(): void {
    for (const [oldKey, oldEntry] of this.#remembered) {
      if (this.#remembered.size <= REMEMBERED_MAX_KEPT) {
        break;
      }

      if (
        oldEntry.refresh !== undefined ||
        oldEntry.backgroundRefresh !== undefined
      ) {
        // Keep an entry whose read is in flight, so a repeat request joins it.
        continue;
      }

      this.#remembered.delete(oldKey);
    }
  }

  /**
   * Reads a value at most once per `minAgeMs`. By default (`backgroundRefresh: true`),
   * a caller gets the copy the BFF holds at once and a copy that is too old is
   * read again in the background, so only the first caller waits for the server.
   * Failed refreshes back off for at least `REMEMBER_ERROR_BACKOFF_MS` so a
   * degraded server is never stormed on every poll.
   */
  async #remember<T>(
    key: string,
    minAgeMs: number,
    read: () => Promise<T>,
    options: {
      adaptiveFloor?: boolean;
      backgroundRefresh?: boolean;
      errorBackoff?: boolean;
      lane?: "background" | "interactive";
    } = {},
  ): Promise<Remembered<T>> {
    const backgroundRefresh = options.backgroundRefresh ?? true;
    const adaptiveFloor = options.adaptiveFloor ?? true;
    const errorBackoff = options.errorBackoff ?? true;
    const lane = options.lane ?? "interactive";
    let entry = this.#remembered.get(key);

    // Re-insert, so the map keeps the keys used most recently.
    this.#remembered.delete(key);
    entry ??= {};
    this.#remembered.set(key, entry);
    this.#evictRemembered();

    const now = Date.now();
    const latest = entry.latest as Remembered<T> | undefined;
    const maxAgeMs = adaptiveFloor
      ? Math.max(minAgeMs, (latest?.fetchMs ?? 0) * 3)
      : minAgeMs;

    if (latest && now - latest.takenAt < maxAgeMs) {
      return latest;
    }

    const existingInFlight = (
      lane === "background"
        ? (entry.refresh ?? entry.backgroundRefresh)
        : entry.refresh
    ) as Promise<Remembered<T>> | undefined;

    if (
      errorBackoff &&
      existingInFlight === undefined &&
      entry.lastFailedAt !== undefined &&
      now - entry.lastFailedAt < Math.max(minAgeMs, REMEMBER_ERROR_BACKOFF_MS)
    ) {
      if (backgroundRefresh && latest) {
        return latest;
      }
      throw entry.lastError instanceof Error
        ? entry.lastError
        : new Error(
            String(entry.lastError ?? "Upstream request failed recently"),
          );
    }

    const target = entry;
    const startedAt = now;
    const startedNewRefresh = existingInFlight === undefined;
    const refresh =
      existingInFlight ??
      read()
        .then((value) => {
          const finishedAt = Date.now();
          const result: Remembered<T> = {
            fetchMs: finishedAt - startedAt,
            snapshotId: crypto.randomUUID().slice(0, 8),
            startedAt,
            takenAt: finishedAt,
            value,
          };

          target.lastError = undefined;
          target.lastFailedAt = undefined;
          if (
            lane === "interactive" ||
            !target.latest ||
            (target.latest.startedAt ?? 0) <= startedAt
          ) {
            target.latest = result;
          }
          this.#evictRememberedRunsIfNeeded(key);
          return result;
        })
        .catch((err) => {
          if (errorBackoff) {
            target.lastError = err;
            target.lastFailedAt = Date.now();
          }
          throw err;
        })
        .finally(() => {
          if (lane === "background") {
            if (target.backgroundRefresh === refresh) {
              target.backgroundRefresh = undefined;
            }
          } else if (target.refresh === refresh) {
            target.refresh = undefined;
          }
          this.#evictRemembered();
        });

    if (startedNewRefresh) {
      if (lane === "background") {
        target.backgroundRefresh = refresh;
      } else {
        target.refresh = refresh;
      }
    }
    if (backgroundRefresh && latest) {
      // A background refresh that fails keeps the copy the BFF holds.
      refresh.catch(() => undefined);
      return latest;
    }

    return await refresh;
  }

  async #scanMatchingRuns(
    namespace: string,
    query: string,
    options: {
      filter?: (run: TemporalWorkflowExecution) => boolean;
      lane?: VisibilityLaneKind;
      maxRuns?: number;
    } = {},
  ): Promise<{
    incompleteReason?: "budget" | "repeated-token" | "too-many";
    runs: TemporalWorkflowExecution[] | null;
  }> {
    const lane: VisibilityLaneKind = options.lane ?? "list";
    const maxRuns = options.maxRuns ?? MAX_SORTED_RUNS;
    const maxPages = Math.max(
      MATCHING_RUNS_MAX_PAGES,
      Math.ceil(maxRuns / SORTED_RUNS_PAGE_SIZE) + 1,
    );
    const runs: TemporalWorkflowExecution[] = [];
    const seenTokens = new Set<string>();
    const deadline = Date.now() + MATCHING_RUNS_DEADLINE_MS;
    let pageToken: Uint8Array | undefined;
    let pages = 0;

    do {
      if (pages >= maxPages || deadline - Date.now() <= 0) {
        return { incompleteReason: "budget", runs: null };
      }

      let page: proto.temporal.api.workflowservice.v1.ListWorkflowExecutionsResponse;
      try {
        page = await this.#withVisibilitySlot(
          lane,
          async () => {
            const remainingMs = deadline - Date.now();
            if (remainingMs <= 0) {
              throw new VisibilitySlotTimeoutError();
            }
            return await this.unary(
              "ListWorkflowExecutions",
              ws.ListWorkflowExecutionsRequest,
              ws.ListWorkflowExecutionsResponse,
              {
                namespace,
                nextPageToken: pageToken,
                pageSize: SORTED_RUNS_PAGE_SIZE,
                query,
              },
              Math.min(15_000, remainingMs),
            );
          },
          { deadlineMs: deadline },
        );
      } catch (err) {
        if (err instanceof VisibilitySlotTimeoutError) {
          return { incompleteReason: "budget", runs: null };
        }
        const code = (err as { code?: number } | null)?.code;
        if (code === grpc.status.DEADLINE_EXCEEDED && Date.now() >= deadline) {
          return { incompleteReason: "budget", runs: null };
        }
        throw err;
      }
      pages++;

      for (const info of page.executions ?? []) {
        const normalized = normalizeExecutionInfo(namespace, info);
        if (!options.filter || options.filter(normalized)) {
          runs.push(normalized);
        }
      }

      if (runs.length > maxRuns) {
        return { incompleteReason: "too-many", runs: null };
      }

      if (page.nextPageToken && page.nextPageToken.length > 0) {
        const tokenKey = Buffer.from(page.nextPageToken).toString("base64");
        if (seenTokens.has(tokenKey)) {
          return { incompleteReason: "repeated-token", runs: null };
        }
        seenTokens.add(tokenKey);
        pageToken = page.nextPageToken;
      } else {
        pageToken = undefined;
      }
    } while (pageToken);

    return { runs };
  }

  /** Evicts oldest `runs\n...` cached lists when total cached run objects exceed `REMEMBERED_MAX_TOTAL_RUNS`. */
  #evictRememberedRunsIfNeeded(keepKey: string): void {
    let totalRuns = 0;
    const runKeys: Array<{ count: number; key: string }> = [];
    for (const [k, entry] of this.#remembered.entries()) {
      const val = entry.latest?.value;
      if (!k.startsWith("runs\n") || val == null) {
        continue;
      }
      const list = Array.isArray(val)
        ? val
        : typeof val === "object" &&
            "runs" in val &&
            Array.isArray((val as { runs?: unknown }).runs)
          ? (val as { runs: unknown[] }).runs
          : null;
      if (list) {
        totalRuns += list.length;
        runKeys.push({ count: list.length, key: k });
      }
    }
    for (const item of runKeys) {
      if (totalRuns <= REMEMBERED_MAX_TOTAL_RUNS) {
        break;
      }
      if (item.key === keepKey) {
        continue;
      }
      this.#remembered.delete(item.key);
      totalRuns -= item.count;
    }
  }

  /** Every run that matches a filter, or null when more match than the BFF reads. */
  async matchingRuns(
    namespace: string,
    query: string,
    options: { background?: boolean } = {},
  ): Promise<Remembered<TemporalWorkflowExecution[] | null>> {
    const key = `runs\n${namespace}\n${query}`;
    const tooMany = this.#tooManyRuns.get(key);
    const published = this.#remembered.get(key)?.latest;

    if (
      tooMany &&
      published?.snapshotId === tooMany.snapshotId &&
      Date.now() - tooMany.takenAt < TOO_MANY_RUNS_RECHECK_MS
    ) {
      return tooMany;
    }

    if (tooMany && published?.snapshotId !== tooMany.snapshotId) {
      this.#tooManyRuns.delete(key);
    }

    const remembered = await this.#readMatchingRuns(
      key,
      namespace,
      query,
      options.background ?? false,
    );

    const publishedAfter = this.#remembered.get(key)?.latest;
    if (publishedAfter?.snapshotId === remembered.snapshotId) {
      this.#tooManyRuns.delete(key);

      if (
        remembered.value === null &&
        remembered.incompleteReason === "too-many"
      ) {
        this.#tooManyRuns.set(key, {
          ...remembered,
          incompleteReason: "too-many",
          value: null,
        });

        for (const oldKey of this.#tooManyRuns.keys()) {
          if (this.#tooManyRuns.size <= REMEMBERED_MAX_KEPT) {
            break;
          }

          this.#tooManyRuns.delete(oldKey);
        }
      }
    }

    return remembered;
  }

  async #readMatchingRuns(
    key: string,
    namespace: string,
    query: string,
    background: boolean,
  ): Promise<Remembered<TemporalWorkflowExecution[] | null>> {
    const remembered = await this.#remember(
      key,
      SORTED_RUNS_MIN_AGE_MS,
      async () => {
        // For O(1) counter-backed queries (empty, Running, Closed), check CountWorkflowExecutions
        // first so namespaces > 10k runs fail fast in ~5ms instead of pulling 11,000 rows.
        const trimmed = query.trim();
        const isCounterQuery =
          trimmed === "" ||
          trimmed === RUNNING_QUERY ||
          trimmed === CLOSED_QUERY;
        if (isCounterQuery) {
          const fastCount = await this.#withVisibilitySlot("count", () =>
            this.unary(
              "CountWorkflowExecutions",
              ws.CountWorkflowExecutionsRequest,
              ws.CountWorkflowExecutionsResponse,
              { namespace, query: trimmed },
              10_000,
            ),
          ).catch(() => null);
          if (fastCount && toNumber(fastCount.count) > MAX_SORTED_RUNS) {
            return { incompleteReason: "too-many" as const, runs: null };
          }
        }
        return await this.#scanMatchingRuns(namespace, query, {
          lane: background ? "backgroundList" : "list",
        });
      },
      { lane: background ? "background" : "interactive" },
    );
    return {
      fetchMs: remembered.fetchMs,
      ...(remembered.value.incompleteReason
        ? { incompleteReason: remembered.value.incompleteReason }
        : {}),
      snapshotId: remembered.snapshotId,
      startedAt: remembered.startedAt,
      takenAt: remembered.takenAt,
      value: remembered.value.runs,
    };
  }

  /** The Workflow Types and Task Queues in use, from every run of the namespace. */
  async getFacets(namespace: string): Promise<TemporalFacets> {
    const all = await this.matchingRuns(namespace, "", { background: true });
    const firstPage = (query?: string) =>
      this.listWorkflows({
        background: true,
        includeCounts: false,
        namespace,
        pageSize: SORTED_RUNS_PAGE_SIZE,
        query,
      }).then((list) => list.executions);
    // When >10k runs exist, sample BOTH Running AND Closed runs (plus Schedules) so
    // >=1,000 open runs never hide closed/cron Workflow Types or Task Queues.
    const fallbackSample = all.value
      ? null
      : (
          await this.#remember(
            `facets-sample\n${namespace}`,
            FACETS_SAMPLE_MIN_AGE_MS,
            async () => {
              const [runningRuns, closedRuns, schedulePage] = await Promise.all(
                [
                  firstPage(RUNNING_QUERY).catch(() => []),
                  firstPage(CLOSED_QUERY).catch(() => []),
                  this.listSchedules(namespace, { pageSize: 100 }).catch(
                    () => ({
                      schedules: [],
                    }),
                  ),
                ],
              );
              return {
                runs: [...runningRuns, ...closedRuns],
                schedules: schedulePage.schedules,
              };
            },
          )
        ).value;
    const sample: TemporalWorkflowExecution[] =
      all.value ?? fallbackSample?.runs ?? [];
    const runs = [...new Map(sample.map((run) => [run.runId, run])).values()];
    const taskQueues = new Map<string, number>();
    const workflowTypes = new Map<
      string,
      { count: number; latest: TemporalWorkflowExecution }
    >();

    for (const run of runs) {
      taskQueues.set(run.taskQueue, (taskQueues.get(run.taskQueue) ?? 0) + 1);

      const type = workflowTypes.get(run.workflowType);

      if (!type) {
        workflowTypes.set(run.workflowType, { count: 1, latest: run });
      } else {
        type.count++;

        if (run.startTime > type.latest.startTime) {
          type.latest = run;
        }
      }
    }

    for (const sched of fallbackSample?.schedules ?? []) {
      if (sched.taskQueue && !taskQueues.has(sched.taskQueue)) {
        taskQueues.set(sched.taskQueue, 0);
      }
      if (sched.workflowType && !workflowTypes.has(sched.workflowType)) {
        const last = sched.lastAction;
        workflowTypes.set(sched.workflowType, {
          count: 0,
          latest: {
            durationMs: 0,
            historyLength: 0,
            historySizeBytes: 0,
            memo: {},
            namespace,
            runId: last?.runId ?? "",
            searchAttributes: {},
            startTime: last?.actualTime ?? "",
            status: "Completed",
            taskQueue: sched.taskQueue || "default",
            workflowId: last?.workflowId ?? sched.scheduleId,
            workflowType: sched.workflowType,
          },
        });
      }
    }

    // A server without custom Search Attributes, or without this call, has none to offer.
    const registered = await this.operatorUnary(
      "ListSearchAttributes",
      operator.ListSearchAttributesRequest,
      operator.ListSearchAttributesResponse,
      { namespace },
    ).catch(() => null);

    return {
      complete: all.value !== null,
      searchAttributes: Object.entries(registered?.customAttributes ?? {})
        .map(([name, type]) => ({
          name,
          type: SEARCH_ATTRIBUTE_TYPES[Number(type)] ?? "Keyword",
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      taskQueues: [...taskQueues]
        .map(([name, count]) => ({ count, name }))
        .sort((a, b) => b.count - a.count),
      workflowTypes: [...workflowTypes]
        .map(([name, { count, latest }]) => ({
          count,
          latestRun: { runId: latest.runId, workflowId: latest.workflowId },
          name,
        }))
        .sort((a, b) => b.count - a.count),
    };
  }

  /**
   * Which Task Queue each Activity Type runs on, per Workflow Type. No list
   * call reports the queues that only run Activities, so this reads the history
   * of the newest closed run of every Workflow Type.
   */
  async #activityRouting(
    namespace: string,
  ): Promise<Map<string, Map<string, string>>> {
    const remembered = await this.#remember(
      `routing\n${namespace}`,
      5 * 60_000,
      async () => {
        // In a namespace too large to copy, the running runs name the types.
        const all =
          (await this.matchingRuns(namespace, "")).value ??
          (await this.matchingRuns(namespace, RUNNING_QUERY)).value ??
          [];
        // Two runs per type: the one with the longest history, and the newest
        // completed one. Together they name most Activities the type schedules.
        const samples = new Map<
          string,
          {
            completed?: TemporalWorkflowExecution;
            count: number;
            longest: TemporalWorkflowExecution;
          }
        >();

        for (const run of all) {
          const sample = samples.get(run.workflowType) ?? {
            count: 0,
            longest: run,
          };
          sample.count += 1;

          if (run.historyLength > sample.longest.historyLength) {
            sample.longest = run;
          }

          if (
            run.status === "Completed" &&
            (!sample.completed || run.startTime > sample.completed.startTime)
          ) {
            sample.completed = run;
          }

          samples.set(run.workflowType, sample);
        }

        const sampleRuns = [...samples.values()]
          .sort((a, b) => b.count - a.count)
          .slice(0, MAX_ACTIVITY_ROUTING_TYPES)
          .flatMap((sample) =>
            sample.completed && sample.completed !== sample.longest
              ? [sample.longest, sample.completed]
              : [sample.longest],
          );
        const routing = new Map<string, Map<string, string>>();

        await forEachConcurrently(sampleRuns, 4, async (run) => {
          const history = await this.unary(
            "GetWorkflowExecutionHistory",
            ws.GetWorkflowExecutionHistoryRequest,
            ws.GetWorkflowExecutionHistoryResponse,
            {
              execution: { runId: run.runId, workflowId: run.workflowId },
              maximumPageSize: 500,
              namespace,
            },
          ).catch(() => null);
          const queues =
            routing.get(run.workflowType) ?? new Map<string, string>();

          for (const event of history?.history?.events ?? []) {
            const scheduled = event.activityTaskScheduledEventAttributes;

            if (scheduled?.activityType?.name && scheduled.taskQueue?.name) {
              queues.set(scheduled.activityType.name, scheduled.taskQueue.name);
            }
          }

          routing.set(run.workflowType, queues);
        });

        return routing;
      },
    );

    return remembered.value;
  }

  /**
   * The runs of a Workflow Type that the BFF knows. In a namespace too large
   * to copy that is one page of the type's runs, one page of its closed runs
   * (since newest-first servers list open runs before closed ones), and the
   * running ones; `complete` is then false.
   */
  async #runsOfType(
    namespace: string,
    workflowType: string,
  ): Promise<{ complete: boolean; runs: TemporalWorkflowExecution[] }> {
    const all = (await this.matchingRuns(namespace, "", { background: true }))
      .value;
    const ofType = (runs: TemporalWorkflowExecution[]) =>
      runs.filter((run) => run.workflowType === workflowType);

    if (all) {
      return { complete: true, runs: ofType(all) };
    }

    const escapedType = workflowType.replaceAll('"', '\\"');
    const [page, closedPage, running] = await Promise.all([
      this.listWorkflows({
        includeCounts: false,
        namespace,
        pageSize: TYPE_MAP_CANDIDATE_RUNS,
        query: `WorkflowType = "${escapedType}"`,
      }),
      this.listWorkflows({
        includeCounts: false,
        namespace,
        pageSize: TYPE_MAP_CANDIDATE_RUNS,
        query: `WorkflowType = "${escapedType}" AND ${CLOSED_QUERY}`,
      }).catch(() => null),
      this.matchingRuns(namespace, RUNNING_QUERY),
    ]);

    return {
      complete: false,
      runs: [
        ...new Map(
          [
            ...page.executions,
            ...(closedPage?.executions ?? []),
            ...ofType(running.value ?? []),
          ].map((run) => [run.runId, run]),
        ).values(),
      ],
    };
  }

  /**
   * The inputs of the newest runs of a Workflow Type, for the form that starts
   * a run of it. Reads the first history event of each run, which holds the
   * input, and decodes them all with one codec request.
   */
  async getTypeInputs(
    namespace: string,
    workflowType: string,
  ): Promise<TemporalTypeInputsResponse> {
    const remembered = await this.#remember(
      `type-inputs\n${namespace}\n${workflowType}`,
      TYPE_INPUTS_MIN_AGE_MS,
      async () => {
        const { runs } = await this.#runsOfType(namespace, workflowType);
        const newest = [...runs]
          .sort((a, b) => b.startTime.localeCompare(a.startTime))
          .slice(0, TYPE_INPUT_RUNS);
        const started = new Array<Record<string, unknown> | null>(
          newest.length,
        ).fill(null);

        await forEachConcurrently(
          newest.map((run, index) => ({ index, run })),
          6,
          async ({ index, run }) => {
            const history = await this.unary(
              "GetWorkflowExecutionHistory",
              ws.GetWorkflowExecutionHistoryRequest,
              ws.GetWorkflowExecutionHistoryResponse,
              {
                execution: { runId: run.runId, workflowId: run.workflowId },
                maximumPageSize: 1,
                namespace,
              },
            ).catch(() => null);
            const first = history?.history?.events?.[0];

            if (first) {
              started[index] =
                proto.temporal.api.history.v1.HistoryEvent.toObject(
                  proto.temporal.api.history.v1.HistoryEvent.create(first),
                  {
                    bytes: Buffer,
                    defaults: false,
                    enums: String,
                    longs: Number,
                  },
                ) as Record<string, unknown>;
            }
          },
        );

        await decodePayloadsInPlace(
          this.#config.codec,
          namespace,
          started.filter((event) => event !== null),
        );

        const queueCounts = new Map<string, number>();

        for (const run of runs) {
          queueCounts.set(
            run.taskQueue,
            (queueCounts.get(run.taskQueue) ?? 0) + 1,
          );
        }

        return {
          runs: newest.flatMap((run, index) => {
            const event = started[index];

            if (!event) {
              return [];
            }

            const attributes = event.workflowExecutionStartedEventAttributes as
              | {
                  input?: {
                    payloads?: Parameters<typeof decodeSinglePayload>[0][];
                  };
                }
              | undefined;
            const args = (attributes?.input?.payloads ?? []).map((payload) =>
              decodeSinglePayload(payload),
            );

            return [
              {
                args,
                // A binary or undecoded codec payload is a display marker, not editable JSON.
                isEncoded: containsEmittedPayloadMarker(args),
                runId: run.runId,
                startTime: run.startTime,
                status: run.status,
                taskQueue: run.taskQueue,
                workflowId: run.workflowId,
              },
            ];
          }),
          taskQueue: [...queueCounts].sort((a, b) => b[1] - a[1])[0]?.[0],
        };
      },
    );

    return remembered.value;
  }

  /**
   * The diagram of a Workflow Type, drawn from the histories of a sample of its
   * runs. Reads one or two history pages per sampled run and no payloads.
   */
  async getTypeMap(
    namespace: string,
    workflowType: string,
    options: {
      /** Draw again now instead of returning a diagram up to a minute old. */
      fresh?: boolean;
      sampleSize?: number;
    } = {},
  ): Promise<TemporalTypeMapResponse> {
    const sampleSize = Math.min(
      TYPE_MAP_MAX_SAMPLE_RUNS,
      Math.max(1, Math.round(options.sampleSize ?? TYPE_MAP_SAMPLE_RUNS)),
    );
    const remembered = await this.#remember(
      `type-map\n${namespace}\n${workflowType}\n${sampleSize}`,
      options.fresh ? TYPE_MAP_FRESH_MIN_AGE_MS : TYPE_MAP_MIN_AGE_MS,
      async () => {
        const { complete, runs: candidates } = await this.#runsOfType(
          namespace,
          workflowType,
        );
        const sample = pickTypeMapSample(candidates, sampleSize);
        const details = new Array<TemporalExecutionDetail | null>(
          sample.length,
        ).fill(null);
        const truncatedFlags = new Array<boolean>(sample.length).fill(false);
        const verifiedVersions = new Array<
          ReturnType<typeof extractRunVersion> | undefined
        >(sample.length).fill(undefined);
        let truncatedRunCount = 0;
        let failedRunCount = 0;
        let lastReadError: unknown;

        await forEachConcurrently(
          sample.map((run, index) => ({ index, run })),
          TYPE_MAP_CONCURRENCY,
          async ({ index, run }) => {
            const rawEvents: Record<string, unknown>[] = [];
            let nextPageToken: Uint8Array | undefined;
            let pageFailed = false;

            for (let page = 0; page < TYPE_MAP_HISTORY_PAGES; page++) {
              let history: proto.temporal.api.workflowservice.v1.GetWorkflowExecutionHistoryResponse | null;
              try {
                history = await this.unary(
                  "GetWorkflowExecutionHistory",
                  ws.GetWorkflowExecutionHistoryRequest,
                  ws.GetWorkflowExecutionHistoryResponse,
                  {
                    execution: { runId: run.runId, workflowId: run.workflowId },
                    maximumPageSize: TYPE_MAP_HISTORY_PAGE_SIZE,
                    namespace,
                    nextPageToken,
                  },
                );
              } catch (err) {
                lastReadError = err;
                pageFailed = true;
                history = null;
              }

              if (!history) {
                if (page === 0) {
                  failedRunCount++;
                }
                break;
              }

              for (const event of history.history?.events ?? []) {
                rawEvents.push(
                  proto.temporal.api.history.v1.HistoryEvent.toObject(
                    proto.temporal.api.history.v1.HistoryEvent.create(event),
                    {
                      bytes: Buffer,
                      defaults: false,
                      enums: String,
                      longs: Number,
                    },
                  ) as Record<string, unknown>,
                );
              }

              nextPageToken =
                history.nextPageToken && history.nextPageToken.length > 0
                  ? history.nextPageToken
                  : undefined;

              if (!nextPageToken) {
                break;
              }
            }

            const isTruncated =
              Boolean(nextPageToken) || (pageFailed && rawEvents.length > 0);
            if (isTruncated) {
              truncatedFlags[index] = true;
              truncatedRunCount++;

              // Read a small tail page to determine the verified final Build ID
              // instead of misattributing a truncated run to its prefix Build ID.
              const reverseRes = await this.unary(
                "GetWorkflowExecutionHistoryReverse",
                ws.GetWorkflowExecutionHistoryReverseRequest,
                ws.GetWorkflowExecutionHistoryReverseResponse,
                {
                  execution: { runId: run.runId, workflowId: run.workflowId },
                  maximumPageSize: 50,
                  namespace,
                },
              ).catch(() => null);
              if (reverseRes?.history?.events?.length) {
                const tailEvents = [...reverseRes.history.events].reverse().map(
                  (event) =>
                    proto.temporal.api.history.v1.HistoryEvent.toObject(
                      proto.temporal.api.history.v1.HistoryEvent.create(event),
                      {
                        bytes: Buffer,
                        defaults: false,
                        enums: String,
                        longs: Number,
                      },
                    ) as Record<string, unknown>,
                );
                const tailDetail = buildExecutionDetail({
                  execution: run,
                  rawEvents: tailEvents,
                });
                const tailVersion = extractRunVersion(tailDetail.rawEvents);
                if (tailVersion) {
                  verifiedVersions[index] = tailVersion;
                }
              }
            }

            // A run whose history is gone or unreadable is left out.
            if (rawEvents.length > 0) {
              details[index] = buildExecutionDetail({
                execution: run,
                historyTruncated: truncatedFlags[index],
                rawEvents,
              });
            }
          },
        );

        const validEntries = details
          .map((detail, index) => ({
            detail,
            isTruncated: truncatedFlags[index]!,
            verifiedVersion: verifiedVersions[index],
          }))
          .filter(
            (
              entry,
            ): entry is {
              detail: TemporalExecutionDetail;
              isTruncated: boolean;
              verifiedVersion: ReturnType<typeof extractRunVersion> | undefined;
            } => entry.detail !== null,
          );

        if (
          sample.length > 0 &&
          validEntries.length === 0 &&
          failedRunCount > 0
        ) {
          throw Object.assign(
            new Error(
              `Failed to read sampled workflow histories: ${formatGrpcError(lastReadError)}`,
            ),
            { httpStatus: 503 },
          );
        }

        const validDetails = validEntries.map((entry) => entry.detail);
        const byVersion = new Map<
          string,
          { displayBuildId: string; group: TemporalExecutionDetail[] }
        >();
        let hasBuildId = false;

        for (const entry of validEntries) {
          let bucketKey: string;
          let displayBuildId: string;

          if (entry.isTruncated) {
            if (entry.verifiedVersion) {
              hasBuildId = true;
              bucketKey = runVersionKey(entry.verifiedVersion);
              displayBuildId = entry.verifiedVersion.label;
            } else {
              bucketKey = "unknown-truncated";
              displayBuildId = "unknown (truncated)";
            }
          } else {
            const version = extractRunVersion(entry.detail.rawEvents);
            if (version) {
              hasBuildId = true;
              bucketKey = runVersionKey(version);
              displayBuildId = version.label;
            } else {
              // Keep absent Build IDs distinct from a literal Build ID named "unversioned".
              bucketKey = runVersionKey(undefined);
              displayBuildId = "unversioned";
            }
          }

          const bucket = byVersion.get(bucketKey) ?? {
            displayBuildId,
            group: [],
          };
          bucket.group.push(entry.detail);
          byVersion.set(bucketKey, bucket);
        }

        const versions =
          hasBuildId && byVersion.size > 1
            ? [...byVersion.values()]
                .map(({ displayBuildId, group }) => ({
                  buildId: displayBuildId,
                  map: buildTypeMap(group),
                  newestStartTime: group
                    .map((detail) => detail.execution.startTime)
                    .reduce((a, b) => (a > b ? a : b)),
                  runCount: group.length,
                }))
                .sort((a, b) =>
                  b.newestStartTime.localeCompare(a.newestStartTime),
                )
                .map(({ newestStartTime: _, ...version }) => version)
            : undefined;

        return {
          ...buildTypeMap(validDetails),
          candidateCount: candidates.length,
          candidatesComplete: complete,
          sampleSize,
          truncatedRunCount,
          ...(versions ? { versions } : {}),
          workflowType,
        };
      },
      { adaptiveFloor: !options.fresh, backgroundRefresh: !options.fresh },
    );

    return { ...remembered.value, ageMs: Date.now() - remembered.takenAt };
  }

  /** Fetches and permanently caches the immutable close-event failure for a closed run. */
  async #getClosedRunFailure(
    namespace: string,
    workflowId: string,
    runId: string,
  ): Promise<TemporalFailureInfo | null> {
    const cacheKey = `${namespace}\n${runId}`;
    if (this.#closedFailureCache.has(cacheKey)) {
      return this.#closedFailureCache.get(cacheKey) ?? null;
    }

    try {
      const histRes = await this.unary(
        "GetWorkflowExecutionHistory",
        ws.GetWorkflowExecutionHistoryRequest,
        ws.GetWorkflowExecutionHistoryResponse,
        {
          execution: { runId, workflowId },
          historyEventFilterType:
            enums.HistoryEventFilterType.HISTORY_EVENT_FILTER_TYPE_CLOSE_EVENT,
          maximumPageSize: 1,
          namespace,
        },
        10_000,
      );
      const evt = histRes.history?.events?.[0];
      if (!evt) {
        setBoundedMap(
          this.#closedFailureCache,
          cacheKey,
          null,
          CLOSED_FAILURE_CACHE_MAX_KEPT,
        );
        return null;
      }
      const message = proto.temporal.api.history.v1.HistoryEvent.create(evt);
      const obj = proto.temporal.api.history.v1.HistoryEvent.toObject(message, {
        bytes: Buffer,
        defaults: false,
        enums: String,
        longs: Number,
      }) as Record<string, unknown>;
      const codecResult = await decodePayloadsInPlace(
        this.#config.codec,
        namespace,
        obj,
      );
      const failedAttrs = obj.workflowExecutionFailedEventAttributes as
        | { failure?: unknown }
        | undefined;
      const timedOutAttrs = obj.workflowExecutionTimedOutEventAttributes as
        | { retryState?: unknown }
        | undefined;
      const decoded = failedAttrs?.failure
        ? decodeFailure(failedAttrs.failure as never)
        : timedOutAttrs
          ? { message: "Workflow execution timed out", type: "Timeout" }
          : null;
      if (!codecResult.error) {
        setBoundedMap(
          this.#closedFailureCache,
          cacheKey,
          decoded ?? null,
          CLOSED_FAILURE_CACHE_MAX_KEPT,
        );
      }
      return decoded ?? null;
    } catch {
      return null;
    }
  }

  async #resolveRunActivityQueues(
    namespace: string,
    run: Pick<TemporalWorkflowExecution, "runId" | "workflowId">,
    deadline: number,
  ): Promise<{
    byActivityId: Map<
      string,
      {
        activityType?: string;
        queueName: string;
        scheduledCount: number;
      }
    >;
  }> {
    const byActivityId = new Map<
      string,
      {
        activityType?: string;
        queueName: string;
        scheduledCount: number;
      }
    >();
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return { byActivityId };
    }
    const history = await this.unary(
      "GetWorkflowExecutionHistory",
      ws.GetWorkflowExecutionHistoryRequest,
      ws.GetWorkflowExecutionHistoryResponse,
      {
        execution: { runId: run.runId, workflowId: run.workflowId },
        maximumPageSize: 500,
        namespace,
      },
      Math.min(5_000, Math.max(500, remainingMs)),
    ).catch(() => null);

    // Do not attribute queues from a truncated history prefix: an Activity that
    // appears still open on page 1 may have completed on a later page before its
    // Activity ID was reused on another Task Queue.
    if (
      !history ||
      (history.nextPageToken && history.nextPageToken.length > 0)
    ) {
      return { byActivityId };
    }

    // Track scheduled occurrence counts per activityId and still-open scheduled
    // events by scheduledEventId so an occurrence closed between Describe and
    // History cannot be misattributed to a later reused Activity ID on another queue.
    const scheduledCountById = new Map<string, number>();
    const openByEventId = new Map<
      number,
      {
        activityId: string;
        activityType?: string;
        queueName: string;
      }
    >();
    const openWithoutEventId = new Map<
      string,
      { activityType?: string; queueName: string }
    >();

    for (const event of history.history?.events ?? []) {
      const scheduled = event.activityTaskScheduledEventAttributes;
      if (scheduled) {
        const queueName = scheduled.taskQueue?.name;
        const activityId = scheduled.activityId;
        const activityType = scheduled.activityType?.name || undefined;
        const eventId = toNumber(event.eventId);
        if (activityId) {
          scheduledCountById.set(
            activityId,
            (scheduledCountById.get(activityId) ?? 0) + 1,
          );
        }
        if (queueName && activityId) {
          if (eventId > 0) {
            openByEventId.set(eventId, {
              activityId,
              activityType,
              queueName,
            });
          } else {
            openWithoutEventId.set(activityId, {
              activityType,
              queueName,
            });
          }
        }
        continue;
      }

      const closedScheduledId =
        event.activityTaskCompletedEventAttributes?.scheduledEventId ??
        event.activityTaskFailedEventAttributes?.scheduledEventId ??
        event.activityTaskTimedOutEventAttributes?.scheduledEventId ??
        event.activityTaskCanceledEventAttributes?.scheduledEventId;
      if (closedScheduledId !== undefined && closedScheduledId !== null) {
        openByEventId.delete(toNumber(closedScheduledId));
      }
    }

    for (const [activityId, entry] of openWithoutEventId) {
      byActivityId.set(activityId, {
        ...entry,
        scheduledCount: scheduledCountById.get(activityId) ?? 1,
      });
    }
    for (const entry of openByEventId.values()) {
      byActivityId.set(entry.activityId, {
        activityType: entry.activityType,
        queueName: entry.queueName,
        scheduledCount: scheduledCountById.get(entry.activityId) ?? 1,
      });
    }

    return { byActivityId };
  }

  async #describeRunningSnapshot(namespace: string): Promise<
    Remembered<{
      checkedRunKeys: Set<string>;
      checkedRunWindows: Map<string, { finishedAt: number; startedAt: number }>;
      checkedRunning: number;
      failedChecks: number;
      items: TemporalAttentionItem[];
      partial: boolean;
      pendingActivities: Array<{
        activityId?: string;
        activityType: string;
        retrying: boolean;
        runId: string;
        scheduledWaiting: boolean;
        taskQueue?: string;
        waitingForWorker: boolean;
        workflowId: string;
        workflowType: string;
      }>;
      pendingWorkflowTasks: Array<{
        runId: string;
        scheduledWaiting: boolean;
        taskQueue: string;
        waitingForWorker: boolean;
        workflowId: string;
      }>;
      populationFinishedAt: number;
      recentFailuresUnavailable: boolean;
      totalRunning: number;
      totalRunningPartial: boolean;
    }>
  > {
    return await this.#remember(
      `attention-snapshot\n${namespace}`,
      ATTENTION_MIN_AGE_MS,
      async () => {
        const allMatch = await this.matchingRuns(namespace, "", {
          background: true,
        });
        const all = allMatch.value;
        const runningMatch = all
          ? null
          : await this.matchingRuns(namespace, RUNNING_QUERY, {
              background: true,
            });
        let running: TemporalWorkflowExecution[];
        let totalRunning: number;
        let totalRunningPartial = false;
        let populationFinishedAt: number;

        if (all) {
          running = all.filter((run) => run.status === "Running");
          totalRunning = running.length;
          populationFinishedAt = allMatch.takenAt;
        } else if (runningMatch?.value) {
          running = runningMatch.value;
          totalRunning = running.length;
          populationFinishedAt = runningMatch.takenAt;
        } else {
          const [fallbackPage, runningCount] = await Promise.all([
            this.listWorkflows({
              background: true,
              includeCounts: false,
              namespace,
              pageSize: SORTED_RUNS_PAGE_SIZE,
              query: RUNNING_QUERY,
            }),
            this.#withVisibilitySlot("count", () =>
              this.unary(
                "CountWorkflowExecutions",
                ws.CountWorkflowExecutionsRequest,
                ws.CountWorkflowExecutionsResponse,
                { namespace, query: RUNNING_QUERY },
              ),
            ).catch(() => null),
          ]);
          running = fallbackPage.executions;
          if (runningCount) {
            const reportedCount = toNumber(runningCount.count);
            totalRunning = Math.max(reportedCount, running.length);
            if (
              reportedCount < running.length ||
              (Boolean(fallbackPage.nextPageToken) &&
                reportedCount <= running.length)
            ) {
              totalRunningPartial = true;
            }
          } else {
            totalRunning = running.length;
            totalRunningPartial = true;
          }
          populationFinishedAt = Date.now();
        }

        // Sample BOTH oldest AND newest running runs so >=150 healthy long-lived
        // entity workflows never starve detection of newly failing workflows.
        const sortedOldest = [...running].sort((a, b) =>
          a.startTime.localeCompare(b.startTime),
        );
        const half = Math.floor(MAX_ATTENTION_RUNS / 2);
        const oldestSlice = sortedOldest.slice(0, half);
        const newestSlice = sortedOldest
          .slice(
            Math.max(
              half,
              sortedOldest.length - (MAX_ATTENTION_RUNS - oldestSlice.length),
            ),
          )
          .reverse();
        const checkedMap = new Map<string, TemporalWorkflowExecution>();
        for (const run of [...newestSlice, ...oldestSlice]) {
          checkedMap.set(run.runId, run);
          if (checkedMap.size >= MAX_ATTENTION_RUNS) break;
        }
        const checked = Array.from(checkedMap.values());
        const items: TemporalAttentionItem[] = [];
        const pendingActivities: Array<{
          activityId?: string;
          activityType: string;
          retrying: boolean;
          runId: string;
          scheduledWaiting: boolean;
          taskQueue?: string;
          waitingForWorker: boolean;
          workflowId: string;
          workflowType: string;
        }> = [];
        const pendingWorkflowTasks: Array<{
          runId: string;
          scheduledWaiting: boolean;
          taskQueue: string;
          waitingForWorker: boolean;
          workflowId: string;
        }> = [];
        const checkedRunKeys = new Set<string>();
        const checkedRunWindows = new Map<
          string,
          { finishedAt: number; startedAt: number }
        >();
        let succeededDescribes = 0;
        let failedDescribes = 0;
        let skippedByBudget = 0;
        let lastDescribeError: unknown;

        const base = (run: TemporalWorkflowExecution) => ({
          runId: run.runId,
          startTime: run.startTime,
          status: run.status,
          taskQueue: run.taskQueue,
          workflowId: run.workflowId,
          workflowType: run.workflowType,
        });

        // How long 95% of the closed runs of each type took.
        // Above 10k total runs (`all === null`), query the last 24h of Completed
        // runs via the CloseTime-indexed closed section instead of returning empty!
        const completedRunsForBaseline: TemporalWorkflowExecution[] = all
          ? all.filter(
              (run) =>
                run.status === "Completed" || run.status === "ContinuedAsNew",
            )
          : (
              await this.listWorkflows({
                background: true,
                includeCounts: false,
                namespace,
                pageSize: 500,
                query: `CloseTime >= "${new Date(Date.now() - 24 * 60 * 60_000).toISOString()}" AND ExecutionStatus = "Completed"`,
              }).catch(() => ({
                executions: [] as TemporalWorkflowExecution[],
              }))
            ).executions;

        // Start the Describe budget after the optional baseline read so a slow
        // baseline page never starves checking running executions.
        const now = Date.now();
        const deadline = now + ATTENTION_DESCRIBE_BUDGET_MS;

        const closedDurations = new Map<string, number[]>();

        for (const run of completedRunsForBaseline) {
          const durations = closedDurations.get(run.workflowType) ?? [];
          durations.push(run.durationMs);
          closedDurations.set(run.workflowType, durations);
        }

        const usualMs = new Map<string, number>();

        for (const [type, durations] of closedDurations) {
          if (durations.length >= LONG_RUNNING_MIN_SAMPLES) {
            usualMs.set(
              type,
              percentile(
                durations.sort((a, b) => a - b),
                0.95,
              ),
            );
          }
        }

        const pushItem = (
          item: Omit<
            TemporalAttentionItem,
            "fingerprint" | "fingerprintLabel" | "originFrame"
          >,
        ) => {
          const fp = fingerprintFailure({
            activityType: item.activityType,
            detail: item.detail,
            failure: item.failure,
            kind: item.kind,
            workflowType: item.workflowType,
          });
          items.push({
            ...item,
            fingerprint: fp.key,
            fingerprintLabel: fp.label,
            ...(fp.originFrame ? { originFrame: fp.originFrame } : {}),
          });
        };

        await forEachConcurrently(
          checked,
          DESCRIBE_CONCURRENCY,
          async (run) => {
            const remainingMs = deadline - Date.now();
            if (remainingMs <= 0) {
              skippedByBudget++;
              return;
            }

            let described: proto.temporal.api.workflowservice.v1.DescribeWorkflowExecutionResponse | null;
            const describeStartedAt = Date.now();
            try {
              described = await this.unary(
                "DescribeWorkflowExecution",
                ws.DescribeWorkflowExecutionRequest,
                ws.DescribeWorkflowExecutionResponse,
                {
                  execution: { runId: run.runId, workflowId: run.workflowId },
                  namespace,
                },
                Math.min(10_000, Math.max(500, remainingMs)),
              );
            } catch (err) {
              lastDescribeError = err;
              failedDescribes++;
              return;
            }
            const describeFinishedAt = Date.now();

            succeededDescribes++;
            const runKey = `${run.workflowId}\0${run.runId}`;
            checkedRunKeys.add(runKey);
            checkedRunWindows.set(runKey, {
              finishedAt: describeFinishedAt,
              startedAt: describeStartedAt,
            });

            const task = described.pendingWorkflowTask;
            const taskScheduledAt = decodeTimestampIso(task?.scheduledTime);
            const wfTaskScheduled = Boolean(
              task &&
              task.state ===
                enums.PendingWorkflowTaskState
                  .PENDING_WORKFLOW_TASK_STATE_SCHEDULED,
            );
            const wfTaskWaitingForWorker = Boolean(
              wfTaskScheduled &&
              taskScheduledAt &&
              now - Date.parse(taskScheduledAt) > NO_WORKER_AFTER_MS,
            );

            if (task) {
              pendingWorkflowTasks.push({
                runId: run.runId,
                scheduledWaiting: wfTaskScheduled,
                taskQueue: run.taskQueue,
                waitingForWorker: wfTaskWaitingForWorker,
                workflowId: run.workflowId,
              });
            }

            if (task && (task.attempt ?? 1) > 1) {
              pushItem({
                ...base(run),
                attempt: task.attempt ?? 1,
                detail: `The Workflow Task failed ${(task.attempt ?? 1) - 1} times. The Workflow code throws or is not deterministic.`,
                kind: "workflow-task-failing",
                since: taskScheduledAt,
              });
            } else if (wfTaskWaitingForWorker && taskScheduledAt) {
              pushItem({
                ...base(run),
                detail: `A Workflow Task has waited ${formatSpan(now - Date.parse(taskScheduledAt))} for a Worker on Task Queue ${run.taskQueue}.`,
                kind: "no-worker",
                since: taskScheduledAt,
              });
            }

            const runPendingActivities = described.pendingActivities ?? [];
            let historyQueues:
              | {
                  byActivityId: Map<
                    string,
                    {
                      activityType?: string;
                      queueName: string;
                      scheduledCount: number;
                    }
                  >;
                }
              | undefined;

            if (
              runPendingActivities.some(
                (activity) =>
                  !activity.activityOptions?.taskQueue?.name &&
                  Boolean(activity.activityId),
              )
            ) {
              historyQueues = await this.#resolveRunActivityQueues(
                namespace,
                run,
                deadline,
              );
            }

            for (const activity of runPendingActivities) {
              const activityType = activity.activityType?.name ?? "Activity";
              const attempt = activity.attempt ?? 1;
              const scheduledAt = decodeTimestampIso(activity.scheduledTime);
              const scheduledInFuture =
                scheduledAt !== undefined && Date.parse(scheduledAt) > now;
              const activityState = normalizePendingActivityState(
                activity.state,
              );
              const historyMatch = activity.activityId
                ? historyQueues?.byActivityId.get(activity.activityId)
                : undefined;
              const historyMatchesOccurrence = Boolean(
                historyMatch &&
                historyMatch.scheduledCount === 1 &&
                (!historyMatch.activityType ||
                  historyMatch.activityType === activityType),
              );
              const activityQueue =
                activity.activityOptions?.taskQueue?.name ||
                (historyMatchesOccurrence
                  ? historyMatch?.queueName
                  : undefined) ||
                undefined;
              const isRetrying = attempt > 1 || Boolean(activity.lastFailure);
              const isNoWorker =
                !isRetrying &&
                activityState === "Scheduled" &&
                scheduledAt !== undefined &&
                now - Date.parse(scheduledAt) > NO_WORKER_AFTER_MS;

              pendingActivities.push({
                ...(activity.activityId
                  ? { activityId: activity.activityId }
                  : {}),
                activityType,
                retrying: isRetrying,
                runId: run.runId,
                scheduledWaiting:
                  activityState === "Scheduled" && !scheduledInFuture,
                ...(activityQueue ? { taskQueue: activityQueue } : {}),
                waitingForWorker: isNoWorker,
                workflowId: run.workflowId,
                workflowType: run.workflowType,
              });

              if (isRetrying) {
                const failure = decodeFailure(activity.lastFailure as never);

                pushItem({
                  ...base(run),
                  ...(activity.activityId
                    ? { activityId: activity.activityId }
                    : {}),
                  ...(activity.paused ? { activityPaused: true } : {}),
                  activityType,
                  attempt,
                  detail: failure?.message ?? "The last attempt failed.",
                  ...(failure ? { failure } : {}),
                  kind: "activity-retrying",
                  maximumAttempts: activity.maximumAttempts ?? 0,
                  // While an Activity waits for its next attempt, a standard
                  // Temporal server reports that attempt as the scheduled time.
                  nextAttemptTime:
                    decodeTimestampIso(activity.nextAttemptScheduleTime) ??
                    (scheduledInFuture ? scheduledAt : undefined),
                  since:
                    decodeTimestampIso(activity.lastAttemptCompleteTime) ??
                    decodeTimestampIso(activity.lastStartedTime) ??
                    (scheduledInFuture ? undefined : scheduledAt),
                  taskQueue: activityQueue ?? "",
                });
              } else if (isNoWorker && scheduledAt) {
                pushItem({
                  ...base(run),
                  activityType,
                  detail: activityQueue
                    ? `Activity ${activityType} has waited ${formatSpan(now - Date.parse(scheduledAt))} for a Worker on Task Queue ${activityQueue}.`
                    : `Activity ${activityType} has waited ${formatSpan(now - Date.parse(scheduledAt))} for a Worker.`,
                  kind: "no-worker",
                  since: scheduledAt,
                  taskQueue: activityQueue ?? "",
                });
              }
            }

            const usual = usualMs.get(run.workflowType);
            const describedStatus = described.workflowExecutionInfo?.status
              ? normalizeWorkflowStatus(described.workflowExecutionInfo.status)
              : undefined;
            const isStillRunning =
              !described.workflowExecutionInfo?.closeTime &&
              (describedStatus === undefined ||
                describedStatus === "Running" ||
                describedStatus === "Paused");
            const startTimeMs = Date.parse(run.startTime);
            const elapsedMs =
              isStillRunning && Number.isFinite(startTimeMs)
                ? Math.max(0, now - startTimeMs)
                : run.durationMs;

            if (
              isStillRunning &&
              usual &&
              elapsedMs > Math.max(usual * LONG_RUNNING_FACTOR, usual + 60_000)
            ) {
              pushItem({
                ...base(run),
                detail: `Running for ${formatSpan(elapsedMs)}. 95% of ${run.workflowType} runs finish within ${formatSpan(usual)}.`,
                kind: "long-running",
                since: run.startTime,
              });
            }
          },
        );

        if (checked.length > 0 && succeededDescribes === 0) {
          throw Object.assign(
            new Error(
              `Attention check could not describe any running executions: ${formatGrpcError(lastDescribeError ?? "budget expired")}`,
            ),
            {
              httpStatus:
                skippedByBudget > 0 && failedDescribes === 0 ? 504 : 503,
            },
          );
        }

        // Above 10k total runs (`all === null`), query recent failures directly
        // via CloseTime range (indexed in `vis` closed section).
        let recentFailures: TemporalWorkflowExecution[] = [];
        let recentFailuresUnavailable = false;
        if (all) {
          recentFailures = all
            .filter(
              (run) =>
                (run.status === "Failed" || run.status === "TimedOut") &&
                run.closeTime &&
                now - Date.parse(run.closeTime) < RECENT_FAILURE_WINDOW_MS,
            )
            .sort((a, b) => b.closeTime!.localeCompare(a.closeTime!))
            .slice(0, MAX_RECENT_FAILURES);
        } else {
          try {
            const cutoffIso = new Date(
              now - RECENT_FAILURE_WINDOW_MS,
            ).toISOString();
            const failedPage = await this.listWorkflows({
              background: true,
              includeCounts: false,
              namespace,
              pageSize: MAX_RECENT_FAILURES,
              query: `ExecutionStatus IN ("Failed", "TimedOut") AND CloseTime >= "${cutoffIso}"`,
            });
            recentFailures = failedPage.executions
              .filter(
                (run) =>
                  (run.status === "Failed" || run.status === "TimedOut") &&
                  run.closeTime &&
                  now - Date.parse(run.closeTime) < RECENT_FAILURE_WINDOW_MS,
              )
              .sort((a, b) => b.closeTime!.localeCompare(a.closeTime!))
              .slice(0, MAX_RECENT_FAILURES);
          } catch {
            recentFailuresUnavailable = true;
          }
        }

        // Fetch close-event root-cause failures for up to 25 uncached closed runs
        // (cached permanently by immutable runId -> 0 repeat RPCs on later polls).
        const uncached = recentFailures
          .filter(
            (run) =>
              run.status === "Failed" &&
              !this.#closedFailureCache.has(`${namespace}\n${run.runId}`),
          )
          .slice(0, ATTENTION_CLOSE_EVENT_MAX_FETCH);

        const fetchedFailures = new Map<string, TemporalFailureInfo | null>();
        await forEachConcurrently(
          uncached,
          ATTENTION_CLOSE_EVENT_CONCURRENCY,
          async (run) => {
            const failure = await this.#getClosedRunFailure(
              namespace,
              run.workflowId,
              run.runId,
            );
            fetchedFailures.set(run.runId, failure);
          },
        );

        for (const run of recentFailures) {
          const cachedFailure =
            (fetchedFailures.has(run.runId)
              ? fetchedFailures.get(run.runId)
              : this.#closedFailureCache.get(`${namespace}\n${run.runId}`)) ??
            undefined;
          const fallbackDetail =
            run.status === "TimedOut"
              ? `Timed out after ${formatSpan(run.durationMs)}.`
              : `Failed after ${formatSpan(run.durationMs)}.`;
          pushItem({
            ...base(run),
            detail: cachedFailure?.message
              ? cachedFailure.type
                ? `${cachedFailure.type}: ${cachedFailure.message}`
                : cachedFailure.message
              : fallbackDetail,
            ...(cachedFailure ? { failure: cachedFailure } : {}),
            kind: "failed",
            since: run.closeTime,
          });
        }

        const failedChecks = failedDescribes + skippedByBudget;
        return {
          checkedRunKeys,
          checkedRunWindows,
          checkedRunning: succeededDescribes,
          failedChecks,
          items,
          partial:
            failedChecks > 0 ||
            recentFailuresUnavailable ||
            totalRunningPartial ||
            checked.length < totalRunning,
          pendingActivities,
          pendingWorkflowTasks,
          populationFinishedAt,
          recentFailuresUnavailable,
          totalRunning,
          totalRunningPartial,
        };
      },
    );
  }

  /**
   * Running Workflow Executions that will not finish without help, and recent
   * failures. No Visibility filter finds a retrying Activity or a task with no
   * Worker, so this describes every running run.
   */
  async getAttention(namespace: string): Promise<TemporalAttentionResponse> {
    const remembered = await this.#describeRunningSnapshot(namespace);
    const snapshot = remembered.value;

    return {
      ageMs: Date.now() - remembered.takenAt,
      checkedRunning: snapshot.checkedRunning,
      items: snapshot.items,
      totalRunning: snapshot.totalRunning,
      ...(snapshot.failedChecks > 0
        ? { failedChecks: snapshot.failedChecks }
        : {}),
      ...(snapshot.partial ? { partial: true } : {}),
      ...(snapshot.recentFailuresUnavailable
        ? { recentFailuresUnavailable: true }
        : {}),
      ...(snapshot.totalRunningPartial ? { totalRunningPartial: true } : {}),
    } as TemporalAttentionResponse;
  }

  async listWorkflows(args: {
    /** True for background samplers (facets, attention, task queues) so they use the dedicated background Visibility lane. */
    background?: boolean;
    /** False skips the status counts, which cost a scan of the whole namespace. */
    includeCounts?: boolean;
    /** False skips the rows, for a caller that only wants the counts. */
    includeList?: boolean;
    namespace: string;
    nextPageToken?: string;
    pageSize?: number;
    query?: string;
    sort?: TemporalWorkflowSort;
  }): Promise<TemporalListWorkflowsResponse> {
    const {
      background = false,
      includeCounts = true,
      includeList = true,
      namespace,
      query = "",
      pageSize = 50,
      sort,
    } = args;
    const listLane: VisibilityLaneKind = background ? "backgroundList" : "list";
    const countQuery = query.trim()
      ? `${query.trim()} GROUP BY ExecutionStatus`
      : "GROUP BY ExecutionStatus";
    const sortedSnapshotMatch = args.nextPageToken?.match(
      SORTED_SNAPSHOT_TOKEN,
    );
    const legacyOffsetMatch = args.nextPageToken?.match(SORTED_OFFSET_TOKEN);

    if (legacyOffsetMatch) {
      throw Object.assign(
        new Error("Pagination snapshot expired; restart from page 1"),
        { httpStatus: 409 },
      );
    }

    const caps =
      this.#capabilitiesCache ??
      (this.#capabilitiesInFlight
        ? await this.#capabilitiesInFlight.catch(() => null)
        : null);

    // Honor a sorted continuation token's original listing mode, sort, and
    // snapshot even if capabilities or the background cache updated since page 1.
    if (sortedSnapshotMatch) {
      const snapshotId = sortedSnapshotMatch[1]!;
      const offset = Number(sortedSnapshotMatch[2]!);
      const snapshotKey = `${namespace}\n${query}\n${snapshotId}`;
      const snapshot = this.#sortedSnapshots.get(snapshotKey);

      if (
        !snapshot ||
        Date.now() - snapshot.takenAt > SORTED_SNAPSHOT_TTL_MS ||
        !sort
      ) {
        if (
          !snapshot ||
          Date.now() - snapshot.takenAt > SORTED_SNAPSHOT_TTL_MS
        ) {
          this.#sortedSnapshots.delete(snapshotKey);
        }
        throw Object.assign(
          new Error("Pagination snapshot expired; restart from page 1"),
          { httpStatus: 409 },
        );
      }

      if (
        sort.field !== snapshot.sort.field ||
        sort.direction !== snapshot.sort.direction
      ) {
        throw Object.assign(
          new Error(
            "Pagination token does not match the requested sort; restart from page 1",
          ),
          { httpStatus: 409 },
        );
      }

      // Refresh LRU position while paging through this snapshot.
      this.#sortedSnapshots.delete(snapshotKey);
      this.#sortedSnapshots.set(snapshotKey, snapshot);

      const sortedRuns = snapshot.runs;
      const countsByStatus: Partial<Record<TemporalWorkflowStatus, number>> =
        {};

      for (const run of sortedRuns) {
        countsByStatus[run.status] = (countsByStatus[run.status] ?? 0) + 1;
      }

      return {
        countsByStatus,
        executions: includeList
          ? sortedRuns.slice(offset, offset + pageSize)
          : [],
        ...(offset + pageSize < sortedRuns.length
          ? { nextPageToken: `sorted:${snapshotId}:${offset + pageSize}` }
          : {}),
        sorted: {
          ageMs: Date.now() - snapshot.takenAt,
          rowCount: sortedRuns.length,
        },
        totalCount: sortedRuns.length,
      };
    }

    const hasNativeToken = Boolean(args.nextPageToken);
    // Servers with newest-first native visibility already answer StartTime desc without copying.
    // A caller continuing with a native server token also stays on the native path.
    const effectiveSort =
      hasNativeToken ||
      (caps?.nativeListOrder === "newest-first" &&
        sort?.field === "StartTime" &&
        sort.direction === "desc")
        ? undefined
        : sort;
    const matching = effectiveSort
      ? await this.matchingRuns(namespace, query, { background })
      : null;

    if (effectiveSort && matching?.value) {
      const sortedRuns = sortWorkflowRuns(matching.value, effectiveSort);
      const snapshotId = crypto.randomUUID().slice(0, 8);
      const snapshotKey = `${namespace}\n${query}\n${snapshotId}`;
      setBoundedMap(
        this.#sortedSnapshots,
        snapshotKey,
        {
          runs: sortedRuns,
          sort: { ...effectiveSort },
          takenAt: matching.takenAt,
        },
        SORTED_SNAPSHOT_MAX_KEPT,
      );
      const countsByStatus: Partial<Record<TemporalWorkflowStatus, number>> =
        {};

      for (const run of sortedRuns) {
        countsByStatus[run.status] = (countsByStatus[run.status] ?? 0) + 1;
      }

      return {
        countsByStatus,
        executions: includeList ? sortedRuns.slice(0, pageSize) : [],
        ...(pageSize < sortedRuns.length
          ? { nextPageToken: `sorted:${snapshotId}:${pageSize}` }
          : {}),
        sorted: {
          ageMs: Date.now() - matching.takenAt,
          rowCount: sortedRuns.length,
        },
        totalCount: sortedRuns.length,
      };
    }

    // Detect Studio's complete plain-text search OR filter so we can also run an
    // O(1) exact `WorkflowId = "<term>"` lookup via `vis_run` and merge exact hits
    // at the top even when >50k runs exist in the namespace.
    const plainSearchMatch =
      includeList && !args.nextPageToken
        ? query.trim().match(PLAIN_SEARCH_FILTER)
        : null;
    const exactTerm = plainSearchMatch?.[1] ?? plainSearchMatch?.[2];
    const promotedCursorMatch = args.nextPageToken?.match(
      PROMOTED_SEARCH_TOKEN,
    );

    const runListPages = async (): Promise<{
      executions: TemporalWorkflowExecution[];
      nextPageToken?: string;
    }> => {
      if (promotedCursorMatch) {
        const cursorId = promotedCursorMatch[1]!;
        const cursorKey = `${namespace}\n${query}\n${cursorId}`;
        const cursor = this.#promotedSearchCursors.get(cursorKey);
        if (!cursor || Date.now() - cursor.takenAt > SORTED_SNAPSHOT_TTL_MS) {
          this.#promotedSearchCursors.delete(cursorKey);
          throw Object.assign(
            new Error("Pagination snapshot expired; restart from page 1"),
            { httpStatus: 409 },
          );
        }
        // Refresh LRU position while paging through this cursor.
        this.#promotedSearchCursors.delete(cursorKey);
        this.#promotedSearchCursors.set(cursorKey, cursor);

        const executions: TemporalWorkflowExecution[] = includeList
          ? cursor.overflow.slice(0, pageSize)
          : [];
        const nextOverflow = includeList
          ? cursor.overflow.slice(pageSize)
          : [...cursor.overflow];
        const remainingPromoted = new Set(cursor.promotedKeys);
        let pageToken = cursor.nativePageToken;

        for (
          let page = 0;
          includeList &&
          pageToken &&
          executions.length < pageSize &&
          page < MAX_LIST_PAGES_PER_REQUEST;
          page++
        ) {
          const listRes = await this.#withVisibilitySlot(listLane, () =>
            this.unary(
              "ListWorkflowExecutions",
              ws.ListWorkflowExecutionsRequest,
              ws.ListWorkflowExecutionsResponse,
              {
                namespace,
                nextPageToken: pageToken,
                pageSize: pageSize - executions.length,
                query,
              },
            ),
          );

          for (const info of listRes.executions ?? []) {
            const normalized = normalizeExecutionInfo(namespace, info);
            const runIdentity = `${normalized.workflowId}\n${normalized.runId}`;
            if (remainingPromoted.has(runIdentity)) {
              remainingPromoted.delete(runIdentity);
              continue;
            }
            if (executions.length < pageSize) {
              executions.push(normalized);
            } else {
              nextOverflow.push(normalized);
            }
          }

          pageToken =
            listRes.nextPageToken && listRes.nextPageToken.length > 0
              ? listRes.nextPageToken
              : undefined;
        }

        if (
          nextOverflow.length > 0 ||
          (pageToken && remainingPromoted.size > 0)
        ) {
          const nextCursorId = crypto.randomUUID().slice(0, 8);
          setBoundedMap(
            this.#promotedSearchCursors,
            `${namespace}\n${query}\n${nextCursorId}`,
            {
              nativePageToken: pageToken,
              overflow: nextOverflow,
              promotedKeys: remainingPromoted,
              takenAt: cursor.takenAt,
            },
            PROMOTED_SEARCH_MAX_KEPT,
          );
          return {
            executions,
            nextPageToken: `promoted:${nextCursorId}`,
          };
        }

        return {
          executions,
          ...(pageToken
            ? { nextPageToken: Buffer.from(pageToken).toString("base64") }
            : {}),
        };
      }

      const executions: TemporalWorkflowExecution[] = [];
      let pageToken: Uint8Array | undefined = args.nextPageToken
        ? Buffer.from(args.nextPageToken, "base64")
        : undefined;

      const exactPromise = exactTerm
        ? this.#withVisibilitySlot(listLane, () =>
            this.unary(
              "ListWorkflowExecutions",
              ws.ListWorkflowExecutionsRequest,
              ws.ListWorkflowExecutionsResponse,
              {
                namespace,
                pageSize: Math.min(pageSize, 25),
                query: `WorkflowId = "${exactTerm}"`,
              },
            ),
          )
            .then((res) =>
              (res.executions ?? []).map((info) =>
                normalizeExecutionInfo(namespace, info),
              ),
            )
            .catch(() => [] as TemporalWorkflowExecution[])
        : Promise.resolve([] as TemporalWorkflowExecution[]);

      for (
        let page = 0;
        includeList && page < MAX_LIST_PAGES_PER_REQUEST;
        page++
      ) {
        const listRes = await this.#withVisibilitySlot(listLane, () =>
          this.unary(
            "ListWorkflowExecutions",
            ws.ListWorkflowExecutionsRequest,
            ws.ListWorkflowExecutionsResponse,
            {
              namespace,
              nextPageToken: pageToken,
              pageSize: pageSize - executions.length,
              query,
            },
          ),
        );

        for (const info of listRes.executions ?? []) {
          executions.push(normalizeExecutionInfo(namespace, info));
        }

        pageToken =
          listRes.nextPageToken && listRes.nextPageToken.length > 0
            ? listRes.nextPageToken
            : undefined;

        if (!pageToken || executions.length >= pageSize) {
          break;
        }
      }

      const exactHits = await exactPromise;
      if (exactHits.length > 0) {
        const nativeKeys = new Set(
          executions.map((r) => `${r.workflowId}\n${r.runId}`),
        );
        const promotedKeys = new Set(
          exactHits.map((r) => `${r.workflowId}\n${r.runId}`),
        );
        const combined = [
          ...exactHits,
          ...executions.filter(
            (r) => !promotedKeys.has(`${r.workflowId}\n${r.runId}`),
          ),
        ];
        const merged = combined.slice(0, pageSize);
        const overflow = combined.slice(pageSize);
        const unseenPromotedKeys = new Set(
          [...promotedKeys].filter((k) => !nativeKeys.has(k)),
        );

        if (overflow.length > 0 || (pageToken && unseenPromotedKeys.size > 0)) {
          const cursorId = crypto.randomUUID().slice(0, 8);
          setBoundedMap(
            this.#promotedSearchCursors,
            `${namespace}\n${query}\n${cursorId}`,
            {
              nativePageToken: pageToken,
              overflow,
              promotedKeys: unseenPromotedKeys,
              takenAt: Date.now(),
            },
            PROMOTED_SEARCH_MAX_KEPT,
          );
          return {
            executions: merged,
            nextPageToken: `promoted:${cursorId}`,
          };
        }

        return {
          executions: merged,
          ...(pageToken
            ? { nextPageToken: Buffer.from(pageToken).toString("base64") }
            : {}),
        };
      }

      return {
        executions,
        ...(pageToken
          ? { nextPageToken: Buffer.from(pageToken).toString("base64") }
          : {}),
      };
    };

    const listPages = async () => {
      // Coalesce identical first-page requests across browser tabs for a fixed 1.5s
      // without blocking interactive retries behind the 10s error backoff.
      if (includeList && !args.nextPageToken && !effectiveSort && !background) {
        return (
          await this.#remember(
            `list-page\n${namespace}\n${pageSize}\n${query}`,
            LIST_PAGE_COALESCE_MS,
            runListPages,
            {
              adaptiveFloor: false,
              backgroundRefresh: false,
              errorBackoff: false,
            },
          )
        ).value;
      }
      return await runListPages();
    };

    const runCountRpc = async () => {
      const ungroupedQuery = query.trim();
      const useGrouped = caps?.supportsCountGroupByStatus !== false;
      if (!useGrouped) {
        return await this.#withVisibilitySlot("count", () =>
          this.unary(
            "CountWorkflowExecutions",
            ws.CountWorkflowExecutionsRequest,
            ws.CountWorkflowExecutionsResponse,
            { namespace, query: ungroupedQuery },
          ),
        );
      }

      try {
        return await this.#withVisibilitySlot("count", () =>
          this.unary(
            "CountWorkflowExecutions",
            ws.CountWorkflowExecutionsRequest,
            ws.CountWorkflowExecutionsResponse,
            { namespace, query: countQuery },
          ),
        );
      } catch (err) {
        const code = (err as { code?: number } | null)?.code;
        if (
          code === grpc.status.INVALID_ARGUMENT ||
          code === grpc.status.UNIMPLEMENTED
        ) {
          return await this.#withVisibilitySlot("count", () =>
            this.unary(
              "CountWorkflowExecutions",
              ws.CountWorkflowExecutionsRequest,
              ws.CountWorkflowExecutionsResponse,
              { namespace, query: ungroupedQuery },
            ),
          );
        }
        throw err;
      }
    };

    const countPromise = includeCounts
      ? this.#remember(
          `counts\n${namespace}\n${countQuery}`,
          COUNTS_MIN_AGE_MS,
          runCountRpc,
          { backgroundRefresh: includeList },
        ).then((remembered) => remembered.value)
      : Promise.resolve(null);

    let exceededScanLimit = false;
    const [{ executions, nextPageToken }, countRes] = await Promise.all([
      listPages(),
      countPromise.catch((err) => {
        const code = (err as { code?: number } | null)?.code;
        if (code === grpc.status.FAILED_PRECONDITION) {
          exceededScanLimit = true;
          return null;
        }
        // Only swallow other count errors when rows are also requested; counts-only
        // requests (?list=0) propagate real server errors instead of returning 0.
        if (includeList) {
          return null;
        }
        throw err;
      }),
    ]);

    const countsByStatus: Partial<Record<TemporalWorkflowStatus, number>> = {};
    let totalCount = executions.length;

    if (countRes) {
      totalCount = toNumber(countRes.count);
      for (const group of countRes.groups ?? []) {
        const val = group.groupValues?.[0];
        const decoded = decodePayloads(
          val ? { payloads: [val as never] } : undefined,
        );
        const status = normalizeWorkflowStatus(decoded);
        countsByStatus[status] = toNumber(group.count);
      }
    } else if (exceededScanLimit) {
      totalCount = 100_000;
    } else {
      for (const exec of executions) {
        countsByStatus[exec.status] = (countsByStatus[exec.status] ?? 0) + 1;
      }
    }

    const sortSkippedReason = effectiveSort
      ? matching?.incompleteReason === "budget" ||
        matching?.incompleteReason === "repeated-token"
        ? "Visibility scan reached its request budget before reading every match, so executions are listed in the server's order."
        : caps?.nativeListOrder === "newest-first"
          ? `More than ${MAX_SORTED_RUNS.toLocaleString("en-US")} executions match, so they are listed newest first. Filter to ${MAX_SORTED_RUNS.toLocaleString("en-US")} or fewer to change the sort order.`
          : caps?.nativeListOrder === "open-first"
            ? `More than ${MAX_SORTED_RUNS.toLocaleString("en-US")} executions match, so they are listed in the server's order: running first, then the most recently closed. Filter to ${MAX_SORTED_RUNS.toLocaleString("en-US")} or fewer to sort them.`
            : `More than ${MAX_SORTED_RUNS.toLocaleString("en-US")} executions match, so they are listed in the server's order. Filter to ${MAX_SORTED_RUNS.toLocaleString("en-US")} or fewer to sort them.`
      : undefined;

    return {
      countsByStatus,
      ...(exceededScanLimit
        ? { exceededScanLimit: true, totalLowerBound: 100_000 }
        : {}),
      executions,
      ...(nextPageToken ? { nextPageToken } : {}),
      ...(sortSkippedReason ? { sortSkippedReason } : {}),
      totalCount,
    };
  }

  /**
   * Streams pages of a run's complete, contiguous history in proto3 JSON form
   * suitable for `temporal workflow replay` / `Worker.runReplayHistory`.
   * Rejects incomplete exports if the safety page ceiling is reached while
   * `nextPageToken` still remains.
   */
  async *iterateFullWorkflowHistoryJsonPages(args: {
    namespace: string;
    runId?: string;
    signal?: AbortSignal;
    workflowId: string;
  }): AsyncGenerator<unknown[]> {
    const { namespace, workflowId, runId, signal } = args;
    const seenTokens = new Set<string>();
    let nextPageToken: Uint8Array | undefined;
    let completed = false;

    for (let page = 0; page < FULL_HISTORY_MAX_PAGES; page += 1) {
      if (signal?.aborted) {
        throw Object.assign(new Error("Workflow history export was aborted."), {
          httpStatus: 499,
        });
      }
      const histRes = await this.unary(
        "GetWorkflowExecutionHistory",
        ws.GetWorkflowExecutionHistoryRequest,
        ws.GetWorkflowExecutionHistoryResponse,
        {
          execution: {
            ...(runId ? { runId } : {}),
            workflowId,
          },
          maximumPageSize: 1_000,
          namespace,
          nextPageToken,
        },
        30_000,
        signal,
      );
      if (signal?.aborted) {
        throw Object.assign(new Error("Workflow history export was aborted."), {
          httpStatus: 499,
        });
      }
      const pageEvents: unknown[] = [];
      for (const evt of histRes.history?.events ?? []) {
        const message = proto.temporal.api.history.v1.HistoryEvent.create(evt);
        pageEvents.push(
          toProto3Json(
            proto.temporal.api.history.v1.HistoryEvent.toObject(message, {
              bytes: String,
              defaults: false,
              enums: String,
              longs: String,
            }),
          ),
        );
      }
      if (pageEvents.length > 0) {
        yield pageEvents;
      }
      nextPageToken =
        histRes.nextPageToken && histRes.nextPageToken.length > 0
          ? histRes.nextPageToken
          : undefined;
      if (!nextPageToken) {
        completed = true;
        break;
      }
      const tokenKey = Buffer.from(nextPageToken).toString("base64");
      if (seenTokens.has(tokenKey)) {
        throw Object.assign(
          new Error(
            "Workflow history export did not complete: server repeated a pagination token.",
          ),
          { httpStatus: 503 },
        );
      }
      seenTokens.add(tokenKey);
    }

    if (!completed) {
      throw Object.assign(
        new Error(
          `Workflow history exceeds the ${FULL_HISTORY_MAX_PAGES}-page replay export limit and cannot be exported completely.`,
        ),
        { httpStatus: 413 },
      );
    }
  }

  /**
   * Collects the complete, contiguous history of a run in proto3 JSON form
   * suitable for `temporal workflow replay` / `Worker.runReplayHistory`, even
   * when the run exceeds the debugger's 2,000-event preview cap.
   */
  async getFullWorkflowHistoryJson(args: {
    namespace: string;
    runId?: string;
    workflowId: string;
  }): Promise<{ events: unknown[] }> {
    const events: unknown[] = [];
    for await (const pageEvents of this.iterateFullWorkflowHistoryJsonPages(
      args,
    )) {
      for (const event of pageEvents) {
        events.push(event);
      }
    }
    return { events };
  }

  async getWorkflowDetail(args: {
    namespace: string;
    runId?: string;
    workflowId: string;
  }): Promise<TemporalExecutionDetail> {
    const { namespace, workflowId, runId } = args;
    const executionRef = {
      ...(runId ? { runId } : {}),
      workflowId,
    };

    const describeRes = await this.unary(
      "DescribeWorkflowExecution",
      ws.DescribeWorkflowExecutionRequest,
      ws.DescribeWorkflowExecutionResponse,
      {
        execution: executionRef,
        namespace,
      },
    );
    const describedRunId =
      describeRes.workflowExecutionInfo?.execution?.runId || runId;
    const describedHistoryLength = toNumber(
      describeRes.workflowExecutionInfo?.historyLength,
    );
    const cacheKey = describedRunId
      ? `${namespace}\n${workflowId}\n${describedRunId}`
      : null;
    const cached = cacheKey ? this.#historyCache.get(cacheKey) : undefined;

    if (
      cacheKey &&
      cached &&
      describedHistoryLength > 0 &&
      cached.historyLength === describedHistoryLength &&
      !cached.historyTailFailed
    ) {
      this.#historyCache.delete(cacheKey);
      this.#historyCache.set(cacheKey, cached);

      const describeCodec = await decodePayloadsInPlace(
        this.#config.codec,
        namespace,
        describeRes,
      );
      const execution = normalizeExecutionInfo(
        namespace,
        describeRes.workflowExecutionInfo,
        {
          pendingActivities: describeRes.pendingActivities,
          pendingChildren: describeRes.pendingChildren,
          pendingWorkflowTask: describeRes.pendingWorkflowTask,
        },
      );
      const codec: CodecDecodeResult = {
        decoded: cached.codec.decoded + describeCodec.decoded,
        encoded: cached.codec.encoded + describeCodec.encoded,
        ...((describeCodec.error ?? cached.codec.error)
          ? { error: describeCodec.error ?? cached.codec.error }
          : {}),
      };

      return {
        ...buildExecutionDetail({
          execution,
          historyTailIncluded: cached.historyTailIncluded,
          historyTruncated: cached.historyTruncated,
          rawEvents: cached.rawEvents,
        }),
        rawHistoryJson: cached.rawHistoryJson,
        ...(codec.decoded > 0 || codec.encoded > 0 ? { codec } : {}),
        ...(cached.historyTailIncluded ? { historyTailIncluded: true } : {}),
        ...(cached.historyTruncated ? { historyTruncated: true } : {}),
        ...(cached.replayHistoryUnavailableReason
          ? {
              replayHistoryUnavailableReason:
                cached.replayHistoryUnavailableReason,
            }
          : {}),
      } as TemporalExecutionDetail;
    }

    // Delta live tailing: when an active run grows below the 2,000-event cap and
    // we cached the last page token, fetch & codec-decode ONLY the newly appended events.
    if (
      cacheKey &&
      cached &&
      !cached.historyTruncated &&
      cached.headNextPageToken &&
      describedHistoryLength > cached.historyLength &&
      describedHistoryLength <= 2_000
    ) {
      const deltaRaw: Record<string, unknown>[] = [];
      const deltaProto3: unknown[] = [];
      let lastSeenEventId = cached.rawEvents.reduce(
        (maxId, evt) => Math.max(maxId, toNumber(evt.eventId)),
        0,
      );
      let nextToken: Uint8Array | undefined = cached.headNextPageToken;
      let lastUsableToken: Uint8Array | undefined = cached.headNextPageToken;
      let deltaTruncated = false;
      let deltaFailed = false;
      try {
        for (let page = 0; page < 2 && nextToken; page += 1) {
          const histRes: proto.temporal.api.workflowservice.v1.GetWorkflowExecutionHistoryResponse =
            await this.unary(
              "GetWorkflowExecutionHistory",
              ws.GetWorkflowExecutionHistoryRequest,
              ws.GetWorkflowExecutionHistoryResponse,
              {
                execution: { runId: describedRunId, workflowId },
                maximumPageSize: 1_000,
                namespace,
                nextPageToken: nextToken,
              },
            );
          for (const evt of histRes.history?.events ?? []) {
            const eventId = toNumber(evt.eventId);
            if (eventId > 0 && eventId <= lastSeenEventId) {
              continue;
            }
            if (eventId > lastSeenEventId) {
              lastSeenEventId = eventId;
            }
            const message =
              proto.temporal.api.history.v1.HistoryEvent.create(evt);
            deltaProto3.push(
              toProto3Json(
                proto.temporal.api.history.v1.HistoryEvent.toObject(message, {
                  bytes: String,
                  defaults: false,
                  enums: String,
                  longs: String,
                }),
              ),
            );
            deltaRaw.push(
              proto.temporal.api.history.v1.HistoryEvent.toObject(message, {
                bytes: Buffer,
                defaults: false,
                enums: String,
                longs: Number,
              }) as Record<string, unknown>,
            );
          }
          nextToken =
            histRes.nextPageToken && histRes.nextPageToken.length > 0
              ? histRes.nextPageToken
              : undefined;
          if (nextToken) {
            lastUsableToken = nextToken;
          }
        }
      } catch {
        deltaFailed = true;
        this.#historyCache.delete(cacheKey);
      }

      if (
        !deltaFailed &&
        deltaRaw.length > 0 &&
        cached.rawEvents.length + deltaRaw.length <= 2_000
      ) {
        const deltaHistoryEncodedBefore =
          collectEncodedPayloads(deltaRaw).length;
        const deltaCodec = await decodePayloadsInPlace(
          this.#config.codec,
          namespace,
          [describeRes, deltaRaw],
        );
        const deltaHistoryEncodedAfter =
          collectEncodedPayloads(deltaRaw).length;
        const deltaHistoryDecoded = Math.max(
          0,
          deltaHistoryEncodedBefore - deltaHistoryEncodedAfter,
        );
        const mergedRaw = [...cached.rawEvents, ...deltaRaw];
        const mergedProto3 = {
          events: [...cached.rawHistoryJson.events, ...deltaProto3],
        };
        const mergedHistoryCodec: CodecDecodeResult = {
          decoded: cached.codec.decoded + deltaHistoryDecoded,
          encoded: cached.codec.encoded + deltaHistoryEncodedAfter,
          ...(deltaCodec.error ? { error: deltaCodec.error } : {}),
        };
        const mergedCodec: CodecDecodeResult = {
          decoded: cached.codec.decoded + deltaCodec.decoded,
          encoded: cached.codec.encoded + deltaCodec.encoded,
          ...((deltaCodec.error ?? cached.codec.error)
            ? { error: deltaCodec.error ?? cached.codec.error }
            : {}),
        };
        const execution = normalizeExecutionInfo(
          namespace,
          describeRes.workflowExecutionInfo,
          {
            pendingActivities: describeRes.pendingActivities,
            pendingChildren: describeRes.pendingChildren,
            pendingWorkflowTask: describeRes.pendingWorkflowTask,
          },
        );
        deltaTruncated = Boolean(nextToken);
        const deltaReplayUnavailableReason = deltaTruncated
          ? "History exceeds the 2,000-event inline limit and omits middle events; Replay JSON requires a complete contiguous history."
          : undefined;
        if (!deltaCodec.error) {
          this.#historyCache.delete(cacheKey);
          this.#historyCache.set(cacheKey, {
            codec: mergedHistoryCodec,
            headNextPageToken: deltaTruncated ? undefined : lastUsableToken,
            historyLength: describedHistoryLength,
            historyTailFailed: false,
            historyTailIncluded: false,
            historyTruncated: deltaTruncated,
            rawEvents: mergedRaw,
            rawHistoryJson: deltaTruncated ? { events: [] } : mergedProto3,
            replayHistoryUnavailableReason: deltaReplayUnavailableReason,
          });
        }
        return {
          ...buildExecutionDetail({
            execution,
            historyTruncated: deltaTruncated,
            rawEvents: mergedRaw,
          }),
          rawHistoryJson: deltaTruncated ? { events: [] } : mergedProto3,
          ...(mergedCodec.decoded > 0 ||
          mergedCodec.encoded > 0 ||
          mergedCodec.error
            ? { codec: mergedCodec }
            : {}),
          ...(deltaTruncated ? { historyTruncated: true } : {}),
          ...(deltaReplayUnavailableReason
            ? { replayHistoryUnavailableReason: deltaReplayUnavailableReason }
            : {}),
        } as TemporalExecutionDetail;
      }
    }

    const canReusePrefixForTailRetry = Boolean(
      cacheKey &&
      cached &&
      describedHistoryLength > 0 &&
      cached.historyLength === describedHistoryLength &&
      cached.historyTailFailed &&
      cached.historyTruncated,
    );

    // Fetch up to 2,000 history events in 2 pages of 1,000 (instead of 10 × 200).
    const rawEvents: Record<string, unknown>[] = canReusePrefixForTailRetry
      ? [...cached!.rawEvents]
      : [];
    const historyMessages: proto.temporal.api.history.v1.HistoryEvent[] = [];
    let nextPageToken: Uint8Array | undefined;
    let lastHeadToken: Uint8Array | undefined;
    let historyTruncated = canReusePrefixForTailRetry;

    if (!canReusePrefixForTailRetry) {
      for (let page = 0; page < 2; page += 1) {
        const histRes = await this.unary(
          "GetWorkflowExecutionHistory",
          ws.GetWorkflowExecutionHistoryRequest,
          ws.GetWorkflowExecutionHistoryResponse,
          {
            execution: {
              runId: describedRunId,
              workflowId,
            },
            maximumPageSize: 1_000,
            namespace,
            nextPageToken,
          },
        );
        const events = histRes.history?.events ?? [];
        for (const evt of events) {
          const message =
            proto.temporal.api.history.v1.HistoryEvent.create(evt);
          historyMessages.push(message);
          const obj = proto.temporal.api.history.v1.HistoryEvent.toObject(
            message,
            {
              bytes: Buffer,
              defaults: false,
              enums: String,
              longs: Number,
            },
          ) as Record<string, unknown>;
          rawEvents.push(obj);
        }
        nextPageToken =
          histRes.nextPageToken && histRes.nextPageToken.length > 0
            ? histRes.nextPageToken
            : undefined;
        if (nextPageToken) {
          lastHeadToken = nextPageToken;
        }

        if (!nextPageToken || rawEvents.length >= 2_000) {
          break;
        }
      }
      historyTruncated = Boolean(nextPageToken);
    }

    // When a history is truncated, read the latest events in reverse so the
    // closing outcome, failure details, and latest reset points are still shown.
    // Never concatenate gap-truncated tail events into `rawHistoryJson`, because
    // a non-contiguous event sequence fails Temporal SDK Replay!
    let historyTailIncluded = false;
    let historyTailFailed = false;
    const newTailRawEvents: Record<string, unknown>[] = [];
    if (historyTruncated) {
      let reverseRes: proto.temporal.api.workflowservice.v1.GetWorkflowExecutionHistoryReverseResponse | null;
      try {
        reverseRes = await this.unary(
          "GetWorkflowExecutionHistoryReverse",
          ws.GetWorkflowExecutionHistoryReverseRequest,
          ws.GetWorkflowExecutionHistoryReverseResponse,
          {
            execution: {
              runId: describedRunId,
              workflowId,
            },
            maximumPageSize: 100,
            namespace,
          },
        );
      } catch {
        historyTailFailed = true;
        reverseRes = null;
      }

      const tailEvents = [...(reverseRes?.history?.events ?? [])].reverse();
      if (tailEvents.length > 0) {
        const seenIds = new Set(
          rawEvents.map((event) => toNumber(event.eventId)),
        );
        for (const evt of tailEvents) {
          const message =
            proto.temporal.api.history.v1.HistoryEvent.create(evt);
          const id = toNumber(message.eventId);
          if (id > 0 && seenIds.has(id)) {
            continue;
          }
          seenIds.add(id);
          const obj = proto.temporal.api.history.v1.HistoryEvent.toObject(
            message,
            {
              bytes: Buffer,
              defaults: false,
              enums: String,
              longs: Number,
            },
          ) as Record<string, unknown>;
          rawEvents.push(obj);
          newTailRawEvents.push(obj);
          historyTailIncluded = true;
        }
      }
    }

    // Only offer Replay JSON when the history is complete and contiguous; a
    // truncated prefix + tail omits middle events and cannot be replayed.
    // Truncated runs download valid full JSON via `/runs/:runId/history.json`.
    const replayHistoryUnavailableReason = historyTruncated
      ? "History exceeds the 2,000-event inline limit and omits middle events; Replay JSON requires a complete contiguous history."
      : undefined;
    const rawHistoryJson = historyTruncated
      ? { events: [] as unknown[] }
      : {
          events: historyMessages.map((event) =>
            toProto3Json(
              proto.temporal.api.history.v1.HistoryEvent.toObject(event, {
                bytes: String,
                defaults: false,
                enums: String,
                longs: String,
              }),
            ),
          ),
        };

    // One codec request (chunked in <=250-payload batches) for the whole run:
    // its history, memo and pending Activities. Track history-only counts
    // separately so cache hits never double-count Describe payloads.
    const historyTargets = canReusePrefixForTailRetry
      ? newTailRawEvents
      : rawEvents;
    const historyEncodedBefore = collectEncodedPayloads(historyTargets).length;
    const batchCodec = await decodePayloadsInPlace(
      this.#config.codec,
      namespace,
      [describeRes, historyTargets],
    );
    const historyEncodedAfter = collectEncodedPayloads(historyTargets).length;
    const deltaHistoryDecoded = Math.max(
      0,
      historyEncodedBefore - historyEncodedAfter,
    );
    const historyCodec: CodecDecodeResult = canReusePrefixForTailRetry
      ? {
          decoded: cached!.codec.decoded + deltaHistoryDecoded,
          encoded: cached!.codec.encoded + historyEncodedAfter,
          ...(batchCodec.error ? { error: batchCodec.error } : {}),
        }
      : {
          decoded: deltaHistoryDecoded,
          encoded: historyEncodedAfter,
          ...(batchCodec.error ? { error: batchCodec.error } : {}),
        };
    const codec: CodecDecodeResult = canReusePrefixForTailRetry
      ? {
          decoded: cached!.codec.decoded + batchCodec.decoded,
          encoded: cached!.codec.encoded + batchCodec.encoded,
          ...((batchCodec.error ?? cached!.codec.error)
            ? { error: batchCodec.error ?? cached!.codec.error }
            : {}),
        }
      : batchCodec;

    const execution = normalizeExecutionInfo(
      namespace,
      describeRes.workflowExecutionInfo,
      {
        pendingActivities: describeRes.pendingActivities,
        pendingChildren: describeRes.pendingChildren,
        pendingWorkflowTask: describeRes.pendingWorkflowTask,
      },
    );

    if (cacheKey && describedHistoryLength > 0 && !batchCodec.error) {
      this.#historyCache.delete(cacheKey);
      this.#historyCache.set(cacheKey, {
        codec: historyCodec,
        headNextPageToken: historyTruncated ? undefined : lastHeadToken,
        historyLength: describedHistoryLength,
        historyTailFailed,
        historyTailIncluded,
        historyTruncated,
        rawEvents,
        rawHistoryJson,
        replayHistoryUnavailableReason,
      });

      for (const oldKey of this.#historyCache.keys()) {
        if (this.#historyCache.size <= HISTORY_CACHE_MAX_KEPT) {
          break;
        }
        this.#historyCache.delete(oldKey);
      }
    }

    return {
      ...buildExecutionDetail({
        execution,
        historyTailIncluded,
        historyTruncated,
        rawEvents,
      }),
      rawHistoryJson,
      ...(codec.decoded > 0 || codec.encoded > 0 || codec.error
        ? { codec }
        : {}),
      ...(historyTailIncluded ? { historyTailIncluded: true } : {}),
      ...(historyTruncated ? { historyTruncated: true } : {}),
      ...(replayHistoryUnavailableReason
        ? { replayHistoryUnavailableReason }
        : {}),
    } as TemporalExecutionDetail;
  }

  async startWorkflow(
    namespace: string,
    input: TemporalStartWorkflowInput,
  ): Promise<TemporalStartWorkflowResult> {
    if (
      input.idReusePolicy !== undefined &&
      !VALID_WORKFLOW_ID_REUSE_POLICIES.has(input.idReusePolicy)
    ) {
      throw Object.assign(
        new Error(
          formatInvalidEnumMessage(
            "Unsupported Workflow ID reuse policy",
            input.idReusePolicy,
          ),
        ),
        { httpStatus: 400 },
      );
    }

    const reuseMap: Record<string, number> = {
      ALLOW_DUPLICATE:
        enums.WorkflowIdReusePolicy.WORKFLOW_ID_REUSE_POLICY_ALLOW_DUPLICATE,
      ALLOW_DUPLICATE_FAILED_ONLY:
        enums.WorkflowIdReusePolicy
          .WORKFLOW_ID_REUSE_POLICY_ALLOW_DUPLICATE_FAILED_ONLY,
      REJECT_DUPLICATE:
        enums.WorkflowIdReusePolicy.WORKFLOW_ID_REUSE_POLICY_REJECT_DUPLICATE,
      TERMINATE_IF_RUNNING:
        enums.WorkflowIdReusePolicy
          .WORKFLOW_ID_REUSE_POLICY_TERMINATE_IF_RUNNING,
    };

    const requestId = crypto.randomUUID();
    const encodedMemoFields = input.memo
      ? await this.#encodePayloadMap(namespace, input.memo)
      : undefined;
    const baseReq = {
      identity: "prisma-studio",
      input: await this.#encodeArgs(namespace, input.args),
      memo: encodedMemoFields ? { fields: encodedMemoFields } : undefined,
      namespace,
      requestId,
      taskQueue: { name: input.taskQueue },
      ...(input.workflowExecutionTimeoutSeconds
        ? {
            workflowExecutionTimeout: proto.google.protobuf.Duration.fromObject(
              {
                seconds: input.workflowExecutionTimeoutSeconds,
              },
            ),
          }
        : {}),
      workflowId: input.workflowId,
      workflowIdReusePolicy:
        reuseMap[input.idReusePolicy ?? "ALLOW_DUPLICATE"]!,
      ...(input.workflowRunTimeoutSeconds
        ? {
            workflowRunTimeout: proto.google.protobuf.Duration.fromObject({
              seconds: input.workflowRunTimeoutSeconds,
            }),
          }
        : {}),
      workflowType: { name: input.workflowType },
    };

    if (input.signalName && input.signalName.trim().length > 0) {
      const res = await this.unary(
        "SignalWithStartWorkflowExecution",
        ws.SignalWithStartWorkflowExecutionRequest,
        ws.SignalWithStartWorkflowExecutionResponse,
        {
          ...baseReq,
          signalInput: await this.#encodeArgs(namespace, input.signalArgs),
          signalName: input.signalName.trim(),
        },
      );
      this.#invalidateNamespaceWorkflows(namespace);
      return { runId: res.runId, workflowId: input.workflowId };
    }

    const res = await this.unary(
      "StartWorkflowExecution",
      ws.StartWorkflowExecutionRequest,
      ws.StartWorkflowExecutionResponse,
      baseReq,
    );
    this.#invalidateNamespaceWorkflows(namespace);
    return { runId: res.runId, workflowId: input.workflowId };
  }

  async queryWorkflow(args: {
    args?: unknown[];
    namespace: string;
    queryType: string;
    runId?: string;
    workflowId: string;
  }): Promise<TemporalQueryResult> {
    const t0 = performance.now();
    const res = await this.unary(
      "QueryWorkflow",
      ws.QueryWorkflowRequest,
      ws.QueryWorkflowResponse,
      {
        execution: {
          ...(args.runId ? { runId: args.runId } : {}),
          workflowId: args.workflowId,
        },
        namespace: args.namespace,
        query: {
          queryArgs: await this.#encodeArgs(args.namespace, args.args),
          queryType: args.queryType,
        },
      },
      10_000,
    );
    const codec = await decodePayloadsInPlace(
      this.#config.codec,
      args.namespace,
      res,
    );

    const durationMs = Math.round(performance.now() - t0);
    if (res.queryRejected) {
      return {
        durationMs,
        rejected: true,
        rejectedStatus: normalizeWorkflowStatus(res.queryRejected.status),
        result: null,
      };
    }

    return {
      durationMs,
      result: decodePayloads(res.queryResult as never),
      ...(codec.decoded > 0 || codec.encoded > 0 || codec.error
        ? { codec }
        : {}),
      ...(codec.error ? { codecError: codec.error } : {}),
    } as TemporalQueryResult;
  }

  async signalWorkflow(args: {
    args?: unknown[];
    namespace: string;
    runId?: string;
    signalName: string;
    workflowId: string;
  }): Promise<{ ok: true }> {
    await this.unary(
      "SignalWorkflowExecution",
      ws.SignalWorkflowExecutionRequest,
      ws.SignalWorkflowExecutionResponse,
      {
        identity: "prisma-studio",
        input: await this.#encodeArgs(args.namespace, args.args),
        namespace: args.namespace,
        requestId: crypto.randomUUID(),
        signalName: args.signalName,
        workflowExecution: {
          ...(args.runId ? { runId: args.runId } : {}),
          workflowId: args.workflowId,
        },
      },
    );
    this.#invalidateNamespaceWorkflows(args.namespace);
    return { ok: true };
  }

  async updateWorkflow(args: {
    args?: unknown[];
    namespace: string;
    runId?: string;
    updateName: string;
    workflowId: string;
  }): Promise<TemporalUpdateResult> {
    const t0 = performance.now();
    const updateId = `studio-${crypto.randomUUID().slice(0, 8)}`;
    const res = await this.unary(
      "UpdateWorkflowExecution",
      ws.UpdateWorkflowExecutionRequest,
      ws.UpdateWorkflowExecutionResponse,
      {
        namespace: args.namespace,
        request: {
          input: {
            args: await this.#encodeArgs(args.namespace, args.args),
            name: args.updateName,
          },
          meta: {
            identity: "prisma-studio",
            updateId,
          },
        },
        waitPolicy: {
          lifecycleStage:
            enums.UpdateWorkflowExecutionLifecycleStage
              .UPDATE_WORKFLOW_EXECUTION_LIFECYCLE_STAGE_COMPLETED,
        },
        workflowExecution: {
          ...(args.runId ? { runId: args.runId } : {}),
          workflowId: args.workflowId,
        },
      },
      15_000,
    );

    const durationMs = Math.round(performance.now() - t0);
    const codec = await decodePayloadsInPlace(
      this.#config.codec,
      args.namespace,
      res,
    );
    const codecDiagnostic = {
      ...(codec.decoded > 0 || codec.encoded > 0 || codec.error
        ? { codec }
        : {}),
      ...(codec.error ? { codecError: codec.error } : {}),
    };
    this.#invalidateNamespaceWorkflows(args.namespace);
    if (res.outcome?.failure) {
      return {
        ...codecDiagnostic,
        durationMs,
        failure: decodeFailure(res.outcome.failure as never),
        outcome: "rejected",
        updateId: res.updateRef?.updateId || updateId,
      } as TemporalUpdateResult;
    }

    if (res.outcome?.success) {
      return {
        ...codecDiagnostic,
        durationMs,
        outcome: "completed",
        result: decodePayloads(res.outcome.success as never),
        updateId: res.updateRef?.updateId || updateId,
      } as TemporalUpdateResult;
    }

    return {
      ...codecDiagnostic,
      durationMs,
      outcome: "accepted",
      updateId: res.updateRef?.updateId || updateId,
    } as TemporalUpdateResult;
  }

  async cancelWorkflow(args: {
    namespace: string;
    reason?: string;
    runId?: string;
    workflowId: string;
  }): Promise<{ ok: true }> {
    await this.unary(
      "RequestCancelWorkflowExecution",
      ws.RequestCancelWorkflowExecutionRequest,
      ws.RequestCancelWorkflowExecutionResponse,
      {
        identity: "prisma-studio",
        namespace: args.namespace,
        reason: args.reason || "Canceled via Prisma Studio",
        requestId: crypto.randomUUID(),
        workflowExecution: {
          ...(args.runId ? { runId: args.runId } : {}),
          workflowId: args.workflowId,
        },
      },
    );
    this.#invalidateNamespaceWorkflows(args.namespace);
    return { ok: true };
  }

  async terminateWorkflow(args: {
    namespace: string;
    reason?: string;
    runId?: string;
    workflowId: string;
  }): Promise<{ ok: true }> {
    await this.unary(
      "TerminateWorkflowExecution",
      ws.TerminateWorkflowExecutionRequest,
      ws.TerminateWorkflowExecutionResponse,
      {
        identity: "prisma-studio",
        namespace: args.namespace,
        reason: args.reason || "Terminated via Prisma Studio",
        workflowExecution: {
          ...(args.runId ? { runId: args.runId } : {}),
          workflowId: args.workflowId,
        },
      },
    );
    this.#invalidateNamespaceWorkflows(args.namespace);
    return { ok: true };
  }

  async bulkAction(
    namespace: string,
    req: TemporalBulkActionRequest,
    options: { skipInvalidate?: boolean } = {},
  ): Promise<TemporalBulkActionResponse> {
    if (!VALID_BULK_ACTIONS.has(req.action)) {
      throw Object.assign(
        new Error(
          formatInvalidEnumMessage("Unsupported bulk action", req.action),
        ),
        { httpStatus: 400 },
      );
    }
    const items = validateBulkItems(req.items);
    if (
      req.action === "signal" &&
      (typeof req.signalName !== "string" || req.signalName.trim().length === 0)
    ) {
      throw Object.assign(new Error("signalName is required for bulk signal"), {
        httpStatus: 400,
      });
    }
    if (req.signalArgs !== undefined && !Array.isArray(req.signalArgs)) {
      throw Object.assign(
        new Error("signalArgs must be an array when provided"),
        { httpStatus: 400 },
      );
    }

    const results: TemporalBulkActionResponse["results"] = [];
    const concurrency = 6;
    let index = 0;

    const runWorker = async () => {
      while (index < items.length) {
        const item = items[index++]!;
        try {
          if (req.action === "cancel") {
            await this.unary(
              "RequestCancelWorkflowExecution",
              ws.RequestCancelWorkflowExecutionRequest,
              ws.RequestCancelWorkflowExecutionResponse,
              {
                identity: "prisma-studio",
                namespace,
                reason: req.reason || "Canceled via Prisma Studio",
                requestId: crypto.randomUUID(),
                workflowExecution: {
                  ...(item.runId ? { runId: item.runId } : {}),
                  workflowId: item.workflowId,
                },
              },
            );
          } else if (req.action === "terminate") {
            await this.unary(
              "TerminateWorkflowExecution",
              ws.TerminateWorkflowExecutionRequest,
              ws.TerminateWorkflowExecutionResponse,
              {
                identity: "prisma-studio",
                namespace,
                reason: req.reason || "Terminated via Prisma Studio",
                workflowExecution: {
                  ...(item.runId ? { runId: item.runId } : {}),
                  workflowId: item.workflowId,
                },
              },
            );
          } else if (req.action === "signal") {
            await this.unary(
              "SignalWorkflowExecution",
              ws.SignalWorkflowExecutionRequest,
              ws.SignalWorkflowExecutionResponse,
              {
                identity: "prisma-studio",
                input: await this.#encodeArgs(namespace, req.signalArgs),
                namespace,
                requestId: crypto.randomUUID(),
                signalName: req.signalName!,
                workflowExecution: {
                  ...(item.runId ? { runId: item.runId } : {}),
                  workflowId: item.workflowId,
                },
              },
            );
          } else {
            throw Object.assign(
              new Error(
                formatInvalidEnumMessage("Unsupported bulk action", req.action),
              ),
              { httpStatus: 400 },
            );
          }
          results.push({
            ok: true,
            runId: item.runId,
            workflowId: item.workflowId,
          });
        } catch (err) {
          results.push({
            error: formatGrpcError(err),
            ok: false,
            runId: item.runId,
            workflowId: item.workflowId,
          });
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, items.length) }, () =>
        runWorker(),
      ),
    );

    if (!options.skipInvalidate) {
      this.#invalidateNamespaceWorkflows(namespace);
    }

    const succeeded = results.filter((r) => r.ok).length;
    return {
      action: req.action,
      failed: results.length - succeeded,
      results,
      succeeded,
    };
  }

  /**
   * Starts a new run from the history up to one completed Workflow Task and
   * terminates the current run. Signals that arrived after that point are
   * applied to the new run again.
   */
  async resetWorkflow(args: {
    eventId: number;
    namespace: string;
    reason?: string;
    runId: string;
    workflowId: string;
  }): Promise<{ runId: string }> {
    const res = await this.unary(
      "ResetWorkflowExecution",
      ws.ResetWorkflowExecutionRequest,
      ws.ResetWorkflowExecutionResponse,
      // `fromObject` turns the event id into the 64-bit integer the field holds.
      ws.ResetWorkflowExecutionRequest.fromObject({
        identity: "prisma-studio",
        namespace: args.namespace,
        reason: args.reason || "Reset via Prisma Studio",
        requestId: crypto.randomUUID(),
        workflowExecution: { runId: args.runId, workflowId: args.workflowId },
        workflowTaskFinishEventId: args.eventId,
      }),
    );

    this.#invalidateNamespaceWorkflows(args.namespace);

    return { runId: res.runId ?? "" };
  }

  /** Pauses, unpauses or resets one pending Activity of a run. */
  async activityOperation(args: {
    activityId: string;
    namespace: string;
    operation: TemporalActivityOperation;
    reason?: string;
    runId?: string;
    workflowId: string;
  }): Promise<{ ok: true }> {
    const request = {
      execution: {
        ...(args.runId ? { runId: args.runId } : {}),
        workflowId: args.workflowId,
      },
      id: args.activityId,
      identity: "prisma-studio",
      namespace: args.namespace,
    };

    if (args.operation === "pause") {
      await this.unary(
        "PauseActivity",
        ws.PauseActivityRequest,
        ws.PauseActivityResponse,
        { ...request, reason: args.reason || "Paused via Prisma Studio" },
      );
    } else if (args.operation === "unpause") {
      await this.unary(
        "UnpauseActivity",
        ws.UnpauseActivityRequest,
        ws.UnpauseActivityResponse,
        request,
      );
    } else if (args.operation === "reset") {
      // A reset starts the attempts from one and runs the Activity at once.
      await this.unary(
        "ResetActivity",
        ws.ResetActivityRequest,
        ws.ResetActivityResponse,
        { ...request, resetHeartbeat: true },
      );
    } else {
      throw Object.assign(
        new Error(
          formatInvalidEnumMessage(
            "Unsupported activity operation",
            args.operation,
          ),
        ),
        { httpStatus: 400 },
      );
    }

    this.#invalidateNamespaceWorkflows(args.namespace);
    return { ok: true };
  }

  async setWorkflowPaused(args: {
    namespace: string;
    paused: boolean;
    reason?: string;
    runId?: string;
    workflowId: string;
  }): Promise<{ ok: true }> {
    const request = {
      identity: "prisma-studio",
      namespace: args.namespace,
      reason:
        args.reason ||
        `${args.paused ? "Paused" : "Resumed"} via Prisma Studio`,
      requestId: crypto.randomUUID(),
      runId: args.runId,
      workflowId: args.workflowId,
    };

    if (args.paused) {
      await this.unary(
        "PauseWorkflowExecution",
        ws.PauseWorkflowExecutionRequest,
        ws.PauseWorkflowExecutionResponse,
        request,
      );
    } else {
      await this.unary(
        "UnpauseWorkflowExecution",
        ws.UnpauseWorkflowExecutionRequest,
        ws.UnpauseWorkflowExecutionResponse,
        request,
      );
    }

    this.#invalidateNamespaceWorkflows(args.namespace);
    return { ok: true };
  }

  #pruneFinishedBulkJobs(): void {
    let finishedCount = 0;
    for (const job of this.#bulkJobs.values()) {
      if (job.state !== "running") {
        finishedCount++;
      }
    }
    for (const [oldId, oldJob] of this.#bulkJobs) {
      if (finishedCount <= MAX_FINISHED_BULK_JOBS) {
        break;
      }
      if (oldJob.state === "running") {
        continue;
      }
      this.#bulkJobs.delete(oldId);
      finishedCount--;
    }
  }

  /**
   * Starts a bulk action and returns at once. The job runs in this process: it
   * acts on the given runs, or on every running run that matches `query`, six
   * at a time, and `getBulkJob` reports how far it is.
   */
  async startBulkJob(
    namespace: string,
    req: TemporalBulkJobRequest,
  ): Promise<TemporalBulkJob> {
    if (!VALID_BULK_ACTIONS.has(req.action)) {
      throw Object.assign(
        new Error(
          formatInvalidEnumMessage("Unsupported bulk action", req.action),
        ),
        { httpStatus: 400 },
      );
    }
    if (
      req.action === "signal" &&
      (typeof req.signalName !== "string" || req.signalName.trim().length === 0)
    ) {
      throw Object.assign(new Error("signalName is required for bulk signal"), {
        httpStatus: 400,
      });
    }
    if (req.signalArgs !== undefined && !Array.isArray(req.signalArgs)) {
      throw Object.assign(
        new Error("signalArgs must be an array when provided"),
        { httpStatus: 400 },
      );
    }

    let items: Array<{ runId?: string; workflowId: string }>;
    const hasExplicitItems =
      Object.hasOwn(req, "items") && req.items !== undefined;

    if (hasExplicitItems) {
      items = validateBulkItems(req.items, MAX_BULK_STREAM_RUNS);
    } else {
      const trimmedQuery = (req.query ?? "").trim();
      const openFilterQuery = trimmedQuery
        ? hasExecutionStatusPredicate(trimmedQuery)
          ? trimmedQuery
          : `(${trimmedQuery}) AND ${OPEN_STATUS_QUERY}`
        : OPEN_STATUS_QUERY;
      const isOpenRun = (run: TemporalWorkflowExecution) =>
        run.status === "Running" || run.status === "Paused";

      // Resolve query-based bulk targets from a fresh bounded read of eligible
      // Running/Paused runs (up to MAX_BULK_STREAM_RUNS) so newly started runs
      // are included and closed runs never consume the bulk limit.
      let scan: {
        incompleteReason?: "budget" | "repeated-token" | "too-many";
        runs: TemporalWorkflowExecution[] | null;
      };
      try {
        scan = await this.#scanMatchingRuns(namespace, openFilterQuery, {
          filter: isOpenRun,
          maxRuns: MAX_BULK_STREAM_RUNS,
        });
      } catch (err) {
        const code = (err as { code?: number } | null)?.code;
        if (code === grpc.status.INVALID_ARGUMENT && trimmedQuery) {
          scan = await this.#scanMatchingRuns(namespace, trimmedQuery, {
            filter: isOpenRun,
            maxRuns: MAX_BULK_STREAM_RUNS,
          });
        } else {
          throw err;
        }
      }

      if (!scan.runs) {
        if (
          scan.incompleteReason === "budget" ||
          scan.incompleteReason === "repeated-token"
        ) {
          throw Object.assign(
            new Error(
              "Visibility scan did not complete within the request budget. Narrow the filter and retry.",
            ),
            { httpStatus: 504 },
          );
        }
        throw Object.assign(
          new Error(
            `More than ${MAX_BULK_STREAM_RUNS.toLocaleString("en-US")} eligible open executions match. Add a filter to act on fewer.`,
          ),
          { httpStatus: 412 },
        );
      }

      items = scan.runs.map((run) => ({
        runId: run.runId,
        workflowId: run.workflowId,
      }));
    }

    let activeCount = 0;
    for (const existing of this.#bulkJobs.values()) {
      if (existing.state === "running") {
        activeCount++;
      }
    }
    if (activeCount >= MAX_ACTIVE_BULK_JOBS) {
      throw Object.assign(
        new Error(
          `At most ${MAX_ACTIVE_BULK_JOBS} bulk jobs may run concurrently. Wait for an active job to finish or abort one.`,
        ),
        { httpStatus: 429 },
      );
    }

    const job: TemporalBulkJob & { abort: boolean; namespace: string } = {
      abort: false,
      action: req.action,
      done: 0,
      errors: [],
      failed: 0,
      id: crypto.randomUUID(),
      namespace,
      ...(hasExplicitItems ? {} : { query: req.query ?? "" }),
      startedAt: new Date().toISOString(),
      state: "running",
      total: items.length,
    };

    this.#bulkJobs.set(job.id, job);
    this.#pruneFinishedBulkJobs();

    const targets = items;
    let index = 0;

    void forEachConcurrently(
      Array.from({ length: Math.min(6, targets.length) }),
      6,
      async () => {
        while (index < targets.length && !job.abort) {
          const item = targets[index++]!;
          const result = await this.bulkAction(
            namespace,
            {
              action: req.action,
              items: [item],
              reason: req.reason,
              signalArgs: req.signalArgs,
              signalName: req.signalName,
            },
            { skipInvalidate: true },
          );

          job.done++;

          if (result.failed > 0) {
            job.failed++;

            if (job.errors.length < 20) {
              job.errors.push({
                error: result.results[0]?.error ?? "failed",
                workflowId: item.workflowId,
              });
            }
          }
        }
      },
    ).finally(() => {
      job.state = job.abort && job.done < job.total ? "aborted" : "completed";
      job.finishedAt = new Date().toISOString();
      this.#pruneFinishedBulkJobs();
      // The lists the BFF holds for this namespace are stale now.
      this.#invalidateNamespaceWorkflows(namespace);
    });

    return this.getBulkJob(job.id, namespace);
  }

  getBulkJob(id: string, namespace?: string): TemporalBulkJob {
    const job = this.#bulkJobs.get(id);

    if (!job || (namespace !== undefined && job.namespace !== namespace)) {
      throw Object.assign(new Error(`No bulk job ${id}`), { httpStatus: 404 });
    }

    const { abort: _abort, namespace: _namespace, ...publicJob } = job;

    return { ...publicJob, errors: [...job.errors] };
  }

  abortBulkJob(id: string, namespace?: string): TemporalBulkJob {
    const job = this.#bulkJobs.get(id);

    if (!job || (namespace !== undefined && job.namespace !== namespace)) {
      throw Object.assign(new Error(`No bulk job ${id}`), { httpStatus: 404 });
    }

    job.abort = true;

    return this.getBulkJob(id, namespace);
  }

  async resetStickyTaskQueue(args: {
    namespace: string;
    runId?: string;
    workflowId: string;
  }): Promise<{ ok: true }> {
    await this.unary(
      "ResetStickyTaskQueue",
      ws.ResetStickyTaskQueueRequest,
      ws.ResetStickyTaskQueueResponse,
      {
        execution: {
          ...(args.runId ? { runId: args.runId } : {}),
          workflowId: args.workflowId,
        },
        namespace: args.namespace,
      },
    );
    return { ok: true };
  }

  // ---------- Phase 2: Schedules ----------

  async listSchedules(
    namespace: string,
    options: {
      deadlineMs?: number;
      nextPageToken?: string;
      pageSize?: number;
      query?: string;
    } = {},
  ): Promise<TemporalListSchedulesResponse> {
    const pageSize = Math.min(200, Math.max(1, options.pageSize ?? 100));
    const query = options.query?.trim() ?? "";
    const readPage = async (): Promise<TemporalListSchedulesResponse> => {
      const deadline =
        options.deadlineMs ?? Date.now() + SCHEDULE_ENRICH_DEADLINE_MS;
      const listRemainingMs = deadline - Date.now();
      if (listRemainingMs <= 0) {
        return {
          ...(options.nextPageToken
            ? { nextPageToken: options.nextPageToken }
            : {}),
          partialDetails: true,
          schedules: [],
        } as TemporalListSchedulesResponse;
      }

      const res = await this.unary(
        "ListSchedules",
        ws.ListSchedulesRequest,
        ws.ListSchedulesResponse,
        {
          maximumPageSize: pageSize,
          namespace,
          ...(options.nextPageToken
            ? { nextPageToken: Buffer.from(options.nextPageToken, "base64") }
            : {}),
          ...(query ? { query } : {}),
        },
        Math.min(15_000, Math.max(1, listRemainingMs)),
      );

      const entries = (res.schedules ?? []).filter((entry) =>
        Boolean(entry.scheduleId),
      );
      const now = Date.now();
      const uncachedIds: string[] = [];
      for (const entry of entries) {
        const scheduleId = entry.scheduleId!;
        const meta = this.#scheduleMetaCache.get(`${namespace}\n${scheduleId}`);
        if (!meta || now - meta.takenAt > SCHEDULE_META_TTL_MS) {
          uncachedIds.push(scheduleId);
        }
      }

      // Lazily hydrate static `(taskQueue, overlapPolicy)` metadata for at most
      // SCHEDULE_LAZY_DESCRIBE_PER_PAGE uncached schedules per page (TTL 5 min),
      // eliminating the 100-200 DescribeSchedule N+1 storm on every 15s poll!
      let partialDetails = uncachedIds.length > SCHEDULE_LAZY_DESCRIBE_PER_PAGE;
      const toHydrate = uncachedIds.slice(0, SCHEDULE_LAZY_DESCRIBE_PER_PAGE);
      const describedById = new Map<string, TemporalScheduleSummary>();
      await forEachConcurrently(
        toHydrate,
        SCHEDULES_CONCURRENCY,
        async (scheduleId) => {
          const remainingMs = deadline - Date.now();
          if (remainingMs <= 0) {
            partialDetails = true;
            return;
          }
          const describeGen = this.#scheduleMetaGeneration;
          try {
            const desc = await this.unary(
              "DescribeSchedule",
              ws.DescribeScheduleRequest,
              ws.DescribeScheduleResponse,
              { namespace, scheduleId },
              Math.min(10_000, Math.max(1, remainingMs)),
            );
            const mapped = mapScheduleSummary(scheduleId, desc);
            if (this.#scheduleMetaGeneration === describeGen) {
              describedById.set(scheduleId, mapped);
              setBoundedMap(
                this.#scheduleMetaCache,
                `${namespace}\n${scheduleId}`,
                {
                  overlapPolicy: mapped.overlapPolicy,
                  takenAt: Date.now(),
                  taskQueue: mapped.taskQueue,
                  ...(mapped.workflowArgs !== undefined
                    ? { workflowArgs: mapped.workflowArgs }
                    : {}),
                  ...(mapped.workflowIdPrefix
                    ? { workflowIdPrefix: mapped.workflowIdPrefix }
                    : {}),
                },
                SCHEDULE_META_MAX_KEPT,
              );
            } else {
              partialDetails = true;
            }
          } catch {
            partialDetails = true;
            // Leave uncached; entry still renders cleanly from ListSchedules info.
          }
        },
      );

      const summaries: Array<
        Omit<
          TemporalScheduleSummary,
          "actionCount" | "missedCatchupWindow" | "overlapSkipped"
        > & {
          actionCount?: number;
          detailPartial?: boolean;
          missedCatchupWindow?: number;
          overlapSkipped?: number;
          recentActionCount: number;
        }
      > = entries.map((entry) => {
        const scheduleId = entry.scheduleId!;
        const info = entry.info;
        const described = describedById.get(scheduleId);
        const meta = this.#scheduleMetaCache.get(`${namespace}\n${scheduleId}`);
        const listRecentActions = (info?.recentActions ?? []).map((a) => ({
          actualTime: decodeTimestampIso(a.actualTime as never) || undefined,
          runId: a.startWorkflowResult?.runId || undefined,
          scheduleTime:
            decodeTimestampIso(a.scheduleTime as never) || undefined,
          workflowId: a.startWorkflowResult?.workflowId || undefined,
        }));
        const recentActions =
          described && described.recentActions.length > 0
            ? described.recentActions
            : listRecentActions;
        const nextActionTimes = (info?.futureActionTimes ?? [])
          .map((t) => decodeTimestampIso(t as never))
          .filter((s): s is string => typeof s === "string" && s.length > 0);
        if (!meta && !described) {
          partialDetails = true;
        }
        return {
          ...(described !== undefined
            ? {
                actionCount: described.actionCount,
                missedCatchupWindow: described.missedCatchupWindow,
                overlapSkipped: described.overlapSkipped,
              }
            : {}),
          cadenceSummary:
            described?.cadenceSummary ?? formatScheduleSpecSummary(info?.spec),
          ...(described?.cronExpression
            ? { cronExpression: described.cronExpression }
            : {}),
          ...(meta || described ? {} : { detailPartial: true }),
          ...(described?.intervalSeconds !== undefined
            ? { intervalSeconds: described.intervalSeconds }
            : {}),
          ...(recentActions.length > 0
            ? { lastAction: recentActions[recentActions.length - 1] }
            : {}),
          nextActionTimes:
            described && described.nextActionTimes.length > 0
              ? described.nextActionTimes
              : nextActionTimes,
          notes: described?.notes ?? (info?.notes || undefined),
          overlapPolicy:
            described?.overlapPolicy ?? meta?.overlapPolicy ?? "SKIP",
          paused: described?.paused ?? Boolean(info?.paused),
          recentActionCount: recentActions.length,
          recentActions,
          ...(described?.remainingActions !== undefined
            ? { remainingActions: described.remainingActions }
            : {}),
          runningWorkflows: described?.runningWorkflows ?? [],
          scheduleId,
          // Keep Task Queue unknown when uncached/failed rather than attributing to "default".
          taskQueue: described?.taskQueue ?? meta?.taskQueue ?? "",
          ...(described?.timezone ? { timezone: described.timezone } : {}),
          ...((described?.workflowArgs ?? meta?.workflowArgs) !== undefined
            ? { workflowArgs: described?.workflowArgs ?? meta?.workflowArgs }
            : {}),
          ...((described?.workflowIdPrefix ?? meta?.workflowIdPrefix)
            ? {
                workflowIdPrefix:
                  described?.workflowIdPrefix ?? meta?.workflowIdPrefix,
              }
            : {}),
          workflowType:
            described?.workflowType ?? (info?.workflowType?.name || "Unknown"),
        };
      });

      return {
        nextPageToken:
          res.nextPageToken && res.nextPageToken.length > 0
            ? Buffer.from(res.nextPageToken).toString("base64")
            : undefined,
        ...(partialDetails ? { partialDetails: true } : {}),
        schedules: summaries.sort((a, b) =>
          a.scheduleId.localeCompare(b.scheduleId),
        ) as unknown as TemporalScheduleSummary[],
      };
    };

    if (
      !options.nextPageToken &&
      pageSize === 100 &&
      !query &&
      options.deadlineMs === undefined
    ) {
      return (
        await this.#remember(
          `schedules\n${namespace}`,
          SCHEDULES_MIN_AGE_MS,
          readPage,
          { backgroundRefresh: false },
        )
      ).value;
    }

    return await readPage();
  }

  async getScheduleDetail(
    namespace: string,
    scheduleId: string,
  ): Promise<TemporalScheduleDetail> {
    const desc = await this.unary(
      "DescribeSchedule",
      ws.DescribeScheduleRequest,
      ws.DescribeScheduleResponse,
      { namespace, scheduleId },
    );
    const codec = await decodePayloadsInPlace(
      this.#config.codec,
      namespace,
      desc,
    );
    const argsStillEncoded =
      collectEncodedPayloads(desc.schedule?.action?.startWorkflow?.input)
        .length > 0;

    const summary = mapScheduleSummary(scheduleId, desc);
    const argsContainBinary = containsBinaryPayloadMarker(summary.workflowArgs);
    const argsUneditable = argsStillEncoded || argsContainBinary;
    if (argsUneditable) {
      // Do not surface $encodedPayload or $binaryPayload markers as editable arguments.
      summary.workflowArgs = undefined;
    }

    const now = new Date();
    const horizon = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    let matchingTimes = summary.nextActionTimes;
    try {
      const times = await this.listScheduleMatchingTimes({
        endTime: horizon.toISOString(),
        namespace,
        scheduleId,
        startTime: now.toISOString(),
      });
      if (times.length > 0) {
        matchingTimes = times.slice(0, 12);
      }
    } catch {
      // fall back to futureActionTimes from DescribeSchedule
    }

    const policies = desc.schedule?.policies;
    const spec = desc.schedule?.spec;
    const conflictToken =
      desc.conflictToken && desc.conflictToken.length > 0
        ? Buffer.from(desc.conflictToken).toString("base64")
        : undefined;

    return {
      ...summary,
      ...(argsContainBinary ? { argsBinary: true } : {}),
      ...(argsUneditable ? { argsEncoded: true } : {}),
      catchupWindowSeconds: decodeDurationSeconds(
        policies?.catchupWindow as never,
      ),
      ...(codec.decoded > 0 || codec.encoded > 0 || codec.error
        ? { codec }
        : {}),
      ...(codec.error ? { codecError: codec.error } : {}),
      ...(conflictToken ? { conflictToken } : {}),
      jitterSeconds: decodeDurationSeconds(spec?.jitter as never),
      matchingTimes,
      memo: decodePayloadMap(desc.memo?.fields as never),
    } as TemporalScheduleDetail;
  }

  async listScheduleMatchingTimes(args: {
    endTime: string;
    namespace: string;
    scheduleId: string;
    startTime: string;
  }): Promise<string[]> {
    const startMs = Date.parse(args.startTime);
    const endMs = Date.parse(args.endTime);
    if (
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      endMs <= startMs
    ) {
      throw Object.assign(new Error("Invalid startTime/endTime range"), {
        httpStatus: 400,
      });
    }

    const res = await this.unary(
      "ListScheduleMatchingTimes",
      ws.ListScheduleMatchingTimesRequest,
      ws.ListScheduleMatchingTimesResponse,
      {
        endTime: msToProtoTimestamp(endMs),
        namespace: args.namespace,
        scheduleId: args.scheduleId,
        startTime: msToProtoTimestamp(startMs),
      },
    );

    return (res.startTime ?? [])
      .map((t) => decodeTimestampIso(t as never))
      .filter((s): s is string => typeof s === "string" && s.length > 0);
  }

  /** The spec, policies and action a schedule form describes. */
  async #scheduleFromInput(
    namespace: string,
    input: TemporalCreateScheduleInput,
  ): Promise<proto.temporal.api.schedule.v1.ISchedule> {
    const spec: proto.temporal.api.schedule.v1.IScheduleSpec = {};
    if (input.cronExpression && input.cronExpression.trim().length > 0) {
      spec.cronString = [input.cronExpression.trim()];
    } else {
      const intervalSec = Math.max(10, input.intervalSeconds ?? 300);
      spec.interval = [
        {
          interval: secondsToProtoDuration(intervalSec),
        },
      ];
    }
    if (input.jitterSeconds && input.jitterSeconds > 0) {
      spec.jitter = secondsToProtoDuration(input.jitterSeconds);
    }
    if (input.timezone && input.timezone.trim().length > 0) {
      spec.timezoneName = input.timezone.trim();
    }

    return {
      action: {
        startWorkflow: {
          input: await this.#encodeArgs(namespace, input.args ?? []),
          taskQueue: { name: input.taskQueue },
          workflowId: input.workflowIdPrefix || input.scheduleId,
          workflowType: { name: input.workflowType },
        },
      },
      policies: {
        ...(input.catchupWindowSeconds
          ? {
              catchupWindow: secondsToProtoDuration(input.catchupWindowSeconds),
            }
          : {}),
        overlapPolicy: overlapPolicyToEnum(input.overlapPolicy ?? "SKIP"),
      },
      spec,
      state: {
        notes: input.notes || "",
        paused: Boolean(input.paused),
      },
    };
  }

  async createSchedule(
    namespace: string,
    input: TemporalCreateScheduleInput,
  ): Promise<{ ok: true; scheduleId: string }> {
    await this.unary(
      "CreateSchedule",
      ws.CreateScheduleRequest,
      ws.CreateScheduleResponse,
      {
        identity: "prisma-studio",
        namespace,
        requestId: crypto.randomUUID(),
        schedule: await this.#scheduleFromInput(namespace, input),
        scheduleId: input.scheduleId,
      },
    );

    this.#invalidateNamespaceSchedules(namespace);
    return { ok: true, scheduleId: input.scheduleId };
  }

  /**
   * Updates a schedule by merging explicitly supplied edits into the existing
   * schedule so unexposed cadence, workflow start options, policies, and
   * undecoded encrypted arguments are preserved. When `conflictToken` from the
   * opened detail view is provided, concurrent modifications are rejected.
   */
  async updateSchedule(
    namespace: string,
    scheduleId: string,
    input: Partial<TemporalCreateScheduleInput> & { conflictToken?: string },
  ): Promise<{ ok: true; scheduleId: string }> {
    if (input.args !== undefined) {
      if (!Array.isArray(input.args)) {
        throw Object.assign(new Error("args must be an array when provided"), {
          httpStatus: 400,
        });
      }
      if (containsEncodedPayloadMarker(input.args)) {
        throw Object.assign(
          new Error(
            "Cannot save undecoded $encodedPayload markers as schedule arguments; omit args to preserve existing payloads or enter replacement values.",
          ),
          { httpStatus: 400 },
        );
      }
      if (containsBinaryPayloadMarker(input.args)) {
        throw Object.assign(
          new Error(
            "Cannot save $binaryPayload display markers as schedule arguments; omit args to preserve existing binary payloads or enter replacement values.",
          ),
          { httpStatus: 400 },
        );
      }
    }

    let suppliedConflictToken: Buffer | undefined;
    if (
      Object.hasOwn(input, "conflictToken") &&
      input.conflictToken !== undefined
    ) {
      if (typeof input.conflictToken !== "string") {
        throw Object.assign(
          new Error(
            "conflictToken must be a non-empty base64 string when provided",
          ),
          { httpStatus: 400 },
        );
      }
      const trimmedToken = input.conflictToken.trim();
      const compactToken = trimmedToken.replace(/\s+/g, "");
      if (
        compactToken.length === 0 ||
        compactToken.length % 4 === 1 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(compactToken)
      ) {
        throw Object.assign(
          new Error(
            "conflictToken must be a valid non-empty base64 string when provided",
          ),
          { httpStatus: 400 },
        );
      }
      const decodedToken = Buffer.from(compactToken, "base64");
      if (decodedToken.length === 0) {
        throw Object.assign(
          new Error(
            "conflictToken must be a valid non-empty base64 string when provided",
          ),
          { httpStatus: 400 },
        );
      }
      suppliedConflictToken = decodedToken;
    }

    const current = await this.unary(
      "DescribeSchedule",
      ws.DescribeScheduleRequest,
      ws.DescribeScheduleResponse,
      { namespace, scheduleId },
    );

    let conflictToken = current.conflictToken;
    if (suppliedConflictToken) {
      if (
        current.conflictToken &&
        current.conflictToken.length > 0 &&
        !Buffer.from(current.conflictToken).equals(suppliedConflictToken)
      ) {
        throw Object.assign(
          new Error(
            "Schedule was modified by another editor. Reload the schedule before saving.",
          ),
          { httpStatus: 409 },
        );
      }
      conflictToken = suppliedConflictToken;
    }

    const existingSpec = current.schedule?.spec;
    const cadenceEdited =
      (input.cronExpression !== undefined &&
        input.cronExpression.trim().length > 0) ||
      input.intervalSeconds !== undefined;
    const nextSpec: proto.temporal.api.schedule.v1.IScheduleSpec = {
      ...existingSpec,
    };

    if (cadenceEdited) {
      delete nextSpec.calendar;
      delete nextSpec.structuredCalendar;
      delete nextSpec.cronString;
      delete nextSpec.interval;
      if (input.cronExpression && input.cronExpression.trim().length > 0) {
        nextSpec.cronString = [input.cronExpression.trim()];
      } else {
        const intervalSec = Math.max(10, input.intervalSeconds ?? 300);
        nextSpec.interval = [
          {
            interval: secondsToProtoDuration(intervalSec),
          },
        ];
      }
    }
    if (input.jitterSeconds !== undefined) {
      if (input.jitterSeconds > 0) {
        nextSpec.jitter = secondsToProtoDuration(input.jitterSeconds);
      } else {
        delete nextSpec.jitter;
      }
    }
    if (input.timezone !== undefined) {
      if (input.timezone.trim().length > 0) {
        nextSpec.timezoneName = input.timezone.trim();
      } else {
        delete nextSpec.timezoneName;
      }
    }

    const existingStartWf = current.schedule?.action?.startWorkflow;
    const nextStartWf: proto.temporal.api.workflow.v1.INewWorkflowExecutionInfo =
      {
        ...existingStartWf,
        ...(input.args !== undefined
          ? { input: await this.#encodeArgs(namespace, input.args) }
          : {}),
        ...(input.taskQueue !== undefined
          ? {
              taskQueue: {
                ...existingStartWf?.taskQueue,
                name: input.taskQueue,
              },
            }
          : {}),
        ...(input.workflowIdPrefix !== undefined
          ? { workflowId: input.workflowIdPrefix || scheduleId }
          : existingStartWf?.workflowId
            ? {}
            : { workflowId: scheduleId }),
        ...(input.workflowType !== undefined
          ? {
              workflowType: {
                ...existingStartWf?.workflowType,
                name: input.workflowType,
              },
            }
          : {}),
      };

    const existingPolicies = current.schedule?.policies;
    const nextPolicies: proto.temporal.api.schedule.v1.ISchedulePolicies = {
      ...existingPolicies,
      ...(input.overlapPolicy !== undefined
        ? { overlapPolicy: overlapPolicyToEnum(input.overlapPolicy) }
        : {}),
      ...(input.catchupWindowSeconds !== undefined
        ? input.catchupWindowSeconds > 0
          ? {
              catchupWindow: secondsToProtoDuration(input.catchupWindowSeconds),
            }
          : { catchupWindow: undefined }
        : {}),
    };

    await this.unary(
      "UpdateSchedule",
      ws.UpdateScheduleRequest,
      ws.UpdateScheduleResponse,
      {
        conflictToken,
        identity: "prisma-studio",
        namespace,
        requestId: crypto.randomUUID(),
        schedule: {
          ...current.schedule,
          action: {
            ...current.schedule?.action,
            startWorkflow: nextStartWf,
          },
          policies: nextPolicies,
          spec: nextSpec,
          state: {
            ...current.schedule?.state,
            ...(input.notes !== undefined ? { notes: input.notes } : {}),
          },
        },
        scheduleId,
      },
    );

    this.#invalidateNamespaceSchedules(namespace);
    return { ok: true, scheduleId };
  }

  async patchSchedule(
    namespace: string,
    scheduleId: string,
    input: TemporalPatchScheduleInput,
  ): Promise<{ ok: true }> {
    if (!VALID_SCHEDULE_PATCH_ACTIONS.has(input.action)) {
      throw Object.assign(
        new Error(
          formatInvalidEnumMessage(
            "Unsupported schedule patch action",
            input.action,
          ),
        ),
        { httpStatus: 400 },
      );
    }
    const patch: proto.temporal.api.schedule.v1.ISchedulePatch = {};
    if (input.action === "pause") {
      patch.pause = input.note || "Paused via Prisma Studio";
    } else if (input.action === "unpause") {
      patch.unpause = input.note || "Unpaused via Prisma Studio";
    } else if (input.action === "trigger") {
      patch.triggerImmediately = {
        overlapPolicy: overlapPolicyToEnum(input.overlapPolicy ?? "ALLOW_ALL"),
      };
    } else if (input.action === "backfill") {
      const startMs = Date.parse(input.backfillStartTime ?? "");
      const endMs = Date.parse(input.backfillEndTime ?? "");
      if (
        !Number.isFinite(startMs) ||
        !Number.isFinite(endMs) ||
        endMs <= startMs
      ) {
        throw Object.assign(
          new Error("Backfill requires valid start and end timestamps"),
          { httpStatus: 400 },
        );
      }
      patch.backfillRequest = [
        {
          endTime: msToProtoTimestamp(endMs),
          overlapPolicy: overlapPolicyToEnum(
            input.overlapPolicy ?? "ALLOW_ALL",
          ),
          startTime: msToProtoTimestamp(startMs),
        },
      ];
    }

    await this.unary(
      "PatchSchedule",
      ws.PatchScheduleRequest,
      ws.PatchScheduleResponse,
      {
        identity: "prisma-studio",
        namespace,
        patch,
        requestId: crypto.randomUUID(),
        scheduleId,
      },
    );

    this.#invalidateNamespaceSchedules(namespace);
    return { ok: true };
  }

  async deleteSchedule(
    namespace: string,
    scheduleId: string,
  ): Promise<{ ok: true }> {
    await this.unary(
      "DeleteSchedule",
      ws.DeleteScheduleRequest,
      ws.DeleteScheduleResponse,
      {
        identity: "prisma-studio",
        namespace,
        scheduleId,
      },
    );
    this.#invalidateNamespaceSchedules(namespace);
    return { ok: true };
  }

  async bulkScheduleAction(
    namespace: string,
    req: TemporalBulkScheduleRequest,
  ): Promise<TemporalBulkScheduleResponse> {
    if (!VALID_BULK_SCHEDULE_ACTIONS.has(req.action)) {
      throw Object.assign(
        new Error(
          formatInvalidEnumMessage(
            "Unsupported bulk schedule action",
            req.action,
          ),
        ),
        { httpStatus: 400 },
      );
    }
    if (
      !Array.isArray(req.scheduleIds) ||
      req.scheduleIds.length > MAX_BULK_ITEMS ||
      req.scheduleIds.some(
        (id) => typeof id !== "string" || id.trim().length === 0,
      )
    ) {
      throw Object.assign(
        new Error(
          `scheduleIds must be an array of at most ${MAX_BULK_ITEMS} non-empty Schedule IDs`,
        ),
        { httpStatus: 400 },
      );
    }

    const results: TemporalBulkScheduleResponse["results"] = [];
    await forEachConcurrently(
      req.scheduleIds,
      SCHEDULES_CONCURRENCY,
      async (scheduleId) => {
        try {
          if (req.action === "delete") {
            await this.deleteSchedule(namespace, scheduleId);
          } else {
            await this.patchSchedule(namespace, scheduleId, {
              action: req.action,
              note: req.note,
            });
          }
          results.push({ ok: true, scheduleId });
        } catch (err) {
          results.push({
            error: formatGrpcError(err),
            ok: false,
            scheduleId,
          });
        }
      },
    );

    const succeeded = results.filter((r) => r.ok).length;
    return {
      action: req.action,
      failed: results.length - succeeded,
      results,
      succeeded,
    };
  }

  // ---------- Phase 2: Task Queues (Dual-Target) ----------

  async #listAllSchedulesForQueues(namespace: string): Promise<{
    complete: boolean;
    schedules: Array<TemporalScheduleSummary & { detailPartial?: boolean }>;
  }> {
    const schedules: Array<
      TemporalScheduleSummary & { detailPartial?: boolean }
    > = [];
    const seenTokens = new Set<string>();
    const deadline = Date.now() + TASK_QUEUES_SCHEDULE_SCAN_DEADLINE_MS;
    let nextPageToken: string | undefined;
    let complete = true;

    for (let page = 0; page < MAX_SCHEDULE_SCAN_PAGES; page++) {
      if (deadline - Date.now() <= 0) {
        return { complete: false, schedules };
      }
      try {
        const res = (await this.listSchedules(namespace, {
          deadlineMs: deadline,
          ...(nextPageToken ? { nextPageToken } : {}),
          pageSize: 100,
        })) as TemporalListSchedulesResponse & { partialDetails?: boolean };
        schedules.push(
          ...(res.schedules as Array<
            TemporalScheduleSummary & { detailPartial?: boolean }
          >),
        );
        if (res.partialDetails) {
          complete = false;
        }
        if (!res.nextPageToken) {
          return { complete, schedules };
        }
        if (seenTokens.has(res.nextPageToken)) {
          return { complete: false, schedules };
        }
        seenTokens.add(res.nextPageToken);
        nextPageToken = res.nextPageToken;
      } catch {
        return { complete: false, schedules };
      }
    }

    return { complete: false, schedules };
  }

  /**
   * Every Task Queue of the namespace, counted from all its runs. Queues that
   * only run Activities come from Workflow histories (`#activityRouting`), and
   * pending/retrying Activities come from the describe snapshot.
   *
   * A namespace too large to copy is counted from its running runs: a count of
   * the first page of all runs would be a count of whichever runs the server
   * lists first. The failed and total counts are then not known.
   */
  async listTaskQueues(namespace: string): Promise<TemporalTaskQueuesResponse> {
    const remembered = await this.#remember(
      `task-queues\n${namespace}`,
      TASK_QUEUES_MIN_AGE_MS,
      async () => await this.#computeTaskQueues(namespace),
    );
    const { response, sourceTakenAt } = remembered.value;
    return {
      ...response,
      ageMs:
        sourceTakenAt !== null
          ? Math.max(0, Date.now() - sourceTakenAt)
          : Math.max(0, Date.now() - remembered.takenAt),
      ...(sourceTakenAt === null ? { ageUnknown: true } : {}),
    } as TemporalTaskQueuesResponse;
  }

  async #computeTaskQueues(namespace: string): Promise<{
    response: TemporalTaskQueuesResponse & {
      activityObservation: {
        checkedRunning: number;
        failedChecks: number;
        status: "complete" | "partial" | "unavailable";
        totalRunning: number;
      };
      pollersComplete: boolean;
      probedQueueCount: number;
      schedulesComplete: boolean;
      totalQueueCount: number;
      unresolvedPendingActivityCount: number;
      unresolvedRetryingActivityCount: number;
    };
    sourceTakenAt: number | null;
  }> {
    const [all, scheduleScan, runningSnapshot, routing] = await Promise.all([
      this.matchingRuns(namespace, "", { background: true }),
      this.#listAllSchedulesForQueues(namespace),
      this.#describeRunningSnapshot(namespace).catch(() => null),
      this.#activityRouting(namespace).catch(
        () => new Map<string, Map<string, string>>(),
      ),
    ]);
    const complete = all.value !== null;
    const running = complete
      ? null
      : await this.matchingRuns(namespace, RUNNING_QUERY, { background: true });
    const runs =
      all.value ??
      running?.value ??
      (
        await this.listWorkflows({
          background: true,
          includeCounts: false,
          namespace,
          pageSize: SORTED_RUNS_PAGE_SIZE,
          query: RUNNING_QUERY,
        })
      ).executions;
    const counted = all.value ? all : running?.value ? running : null;
    const snapshot = runningSnapshot?.value ?? null;
    const visibleRunningKeys = new Set(
      runs
        .filter((run) => run.status === "Running")
        .map((run) => `${run.workflowId}\0${run.runId}`),
    );
    const observedRunningCount = visibleRunningKeys.size;
    const visStartedAt = counted
      ? (counted.startedAt ?? counted.takenAt - counted.fetchMs)
      : 0;
    const visFinishedAt = counted ? counted.takenAt : 0;
    const snapshotFallbackWindow = runningSnapshot
      ? {
          finishedAt: runningSnapshot.takenAt,
          startedAt:
            runningSnapshot.startedAt ??
            runningSnapshot.takenAt - runningSnapshot.fetchMs,
        }
      : null;
    // Compare the complete visibility scan interval [visStartedAt, visFinishedAt]
    // against each affected run's Describe observation interval:
    // - visStartedAt > describe.finishedAt => visibility ran strictly after Describe,
    //   so omission confirms the run closed after Describe (drop stale demand).
    // - visFinishedAt < describe.startedAt => visibility predates Describe (e.g. older
    //   cached Running list), so keep the newer Describe's demand.
    // - overlapping intervals => read order cannot establish which is newer; keep
    //   demand and mark coverage partial.
    const classifyMissingSnapshotRun = (
      key: string,
    ): "ambiguous" | "closed" | "predates" | "retained-incomplete" => {
      if (counted === null) {
        return "retained-incomplete";
      }
      const win =
        snapshot?.checkedRunWindows.get(key) ?? snapshotFallbackWindow;
      if (!win) {
        return "ambiguous";
      }
      if (visStartedAt > win.finishedAt) {
        return "closed";
      }
      if (visFinishedAt < win.startedAt) {
        return "predates";
      }
      return "ambiguous";
    };
    const isRunStillRunning = (workflowId: string, runId: string) => {
      const key = `${workflowId}\0${runId}`;
      if (visibleRunningKeys.has(key)) {
        return true;
      }
      return classifyMissingSnapshotRun(key) !== "closed";
    };
    const activeSnapshotWorkflowTasks = (
      snapshot?.pendingWorkflowTasks ?? []
    ).filter((wfTask) => isRunStillRunning(wfTask.workflowId, wfTask.runId));
    const activeSnapshotActivities = (snapshot?.pendingActivities ?? []).filter(
      (activity) => isRunStillRunning(activity.workflowId, activity.runId),
    );
    const activityObservation: {
      checkedRunning: number;
      failedChecks: number;
      status: "complete" | "partial" | "unavailable";
      totalRunning: number;
    } = (() => {
      if (!snapshot) {
        return {
          checkedRunning: 0,
          failedChecks: Math.max(1, observedRunningCount),
          status: "unavailable",
          totalRunning: observedRunningCount,
        };
      }
      let checkedVisibleCount = 0;
      for (const key of visibleRunningKeys) {
        if (snapshot.checkedRunKeys.has(key)) {
          checkedVisibleCount += 1;
        }
      }
      const hasUncheckedObservedRunning =
        checkedVisibleCount < observedRunningCount;
      let retainedSnapshotOnlyCount = 0;
      let hasStaleClosedSnapshotRun = false;
      let hasAmbiguousClosureOrder = false;
      if (counted !== null) {
        for (const key of snapshot.checkedRunKeys) {
          if (visibleRunningKeys.has(key)) {
            continue;
          }
          const disposition = classifyMissingSnapshotRun(key);
          if (disposition === "closed") {
            hasStaleClosedSnapshotRun = true;
          } else {
            retainedSnapshotOnlyCount += 1;
            if (disposition === "ambiguous") {
              hasAmbiguousClosureOrder = true;
            }
          }
        }
      }
      if (
        activeSnapshotWorkflowTasks.length <
          snapshot.pendingWorkflowTasks.length ||
        activeSnapshotActivities.length < snapshot.pendingActivities.length
      ) {
        hasStaleClosedSnapshotRun = true;
      }
      const rawCheckedRunning =
        counted !== null
          ? checkedVisibleCount + retainedSnapshotOnlyCount
          : snapshot.checkedRunning;
      const visibilitySupersedesPopulation =
        counted !== null && visStartedAt > snapshot.populationFinishedAt;
      const totalRunning =
        counted === null
          ? snapshot.totalRunning
          : visibilitySupersedesPopulation
            ? observedRunningCount + retainedSnapshotOnlyCount
            : Math.max(
                observedRunningCount + retainedSnapshotOnlyCount,
                snapshot.totalRunning,
              );
      const checkedExceedsTotal = rawCheckedRunning > totalRunning;
      const checkedRunning = Math.min(rawCheckedRunning, totalRunning);
      const describeIncomplete =
        snapshot.failedChecks > 0 ||
        snapshot.totalRunningPartial ||
        checkedExceedsTotal ||
        checkedRunning < totalRunning ||
        observedRunningCount > snapshot.totalRunning ||
        hasUncheckedObservedRunning ||
        hasStaleClosedSnapshotRun ||
        hasAmbiguousClosureOrder;
      const status: "complete" | "partial" | "unavailable" =
        totalRunning > 0 && checkedRunning === 0 && snapshot.failedChecks > 0
          ? "unavailable"
          : describeIncomplete
            ? "partial"
            : "complete";
      return {
        checkedRunning,
        failedChecks: snapshot.failedChecks,
        status,
        totalRunning,
      };
    })();

    const queueMap = new Map<string, TemporalTaskQueueSummary>();
    const typeCounts = new Map<string, Map<string, number>>();
    const ensureQueue = (name: string): TemporalTaskQueueSummary => {
      let existing = queueMap.get(name);
      if (!existing) {
        existing = {
          activeWorkflowCount: 0,
          activityTypes: [],
          described: false,
          failedWorkflowCount: complete ? 0 : null,
          health: "idle",
          name,
          pendingActivityCount: 0,
          pendingBacklogCount: 0,
          pollers: [],
          retryingActivityCount: 0,
          retryingWorkflowCount: 0,
          scheduleCount: 0,
          totalWorkflowCount: complete ? 0 : null,
          workflowTypes: [],
          workflows: [],
        };
        queueMap.set(name, existing);
      }
      return existing;
    };

    let schedulesComplete = scheduleScan.complete;
    for (const sched of scheduleScan.schedules) {
      if (!sched.taskQueue || sched.detailPartial) {
        // Do not attribute schedules with unknown Task Queue to "default".
        schedulesComplete = false;
        continue;
      }
      ensureQueue(sched.taskQueue).scheduleCount += 1;
    }

    const retryingRunIds = new Set(
      activeSnapshotActivities
        .filter((activity) => activity.retrying)
        .map((activity) => activity.runId),
    );

    for (const run of runs) {
      const queue = ensureQueue(run.taskQueue || "default");
      const counts = typeCounts.get(queue.name) ?? new Map<string, number>();

      counts.set(run.workflowType, (counts.get(run.workflowType) ?? 0) + 1);
      typeCounts.set(queue.name, counts);

      if (queue.totalWorkflowCount !== null) {
        queue.totalWorkflowCount += 1;
      }

      if (run.status === "Running") {
        queue.activeWorkflowCount += 1;

        if (retryingRunIds.has(run.runId)) {
          queue.retryingWorkflowCount += 1;
        }
      } else if (
        run.status === "Failed" &&
        queue.failedWorkflowCount !== null
      ) {
        queue.failedWorkflowCount += 1;
      }

      if (!queue.lastActivityTime || run.startTime > queue.lastActivityTime) {
        queue.lastActivityTime = run.startTime;
      }

      queue.workflows.push({
        hasRetryingActivity: retryingRunIds.has(run.runId),
        runId: run.runId,
        startTime: run.startTime,
        status: run.status,
        workflowId: run.workflowId,
        workflowType: run.workflowType,
      });
    }

    // Discover activity-only queues and Activity Types from historical routing.
    for (const activityQueues of routing.values()) {
      for (const [activityType, queueName] of activityQueues) {
        const queue = ensureQueue(queueName);

        if (!queue.activityTypes.includes(activityType)) {
          queue.activityTypes.push(activityType);
        }
      }
    }

    // Count every pending Activity (including non-alerting ones) on its own
    // resolved Activity Task Queue, keeping unresolved counts separate.
    let unresolvedPendingActivityCount = 0;
    let unresolvedRetryingActivityCount = 0;
    const waitingWorkflowTasksByQueue = new Map<string, number>();
    const scheduledWorkflowTasksByQueue = new Map<string, number>();
    const waitingActivitiesByQueue = new Map<string, number>();
    const scheduledActivitiesByQueue = new Map<string, number>();

    for (const wfTask of activeSnapshotWorkflowTasks) {
      const taskQueue = wfTask.taskQueue || "default";
      if (wfTask.scheduledWaiting || wfTask.waitingForWorker) {
        // Ensure a Task Queue row exists before poller probing when retained
        // waiting Workflow Task demand names a queue absent from visibility rows.
        ensureQueue(taskQueue);
      }
      if (wfTask.scheduledWaiting) {
        scheduledWorkflowTasksByQueue.set(
          taskQueue,
          (scheduledWorkflowTasksByQueue.get(taskQueue) ?? 0) + 1,
        );
      }
      if (wfTask.waitingForWorker) {
        waitingWorkflowTasksByQueue.set(
          taskQueue,
          (waitingWorkflowTasksByQueue.get(taskQueue) ?? 0) + 1,
        );
      }
    }

    for (const activity of activeSnapshotActivities) {
      if (activity.taskQueue) {
        const queue = ensureQueue(activity.taskQueue);
        if (!queue.activityTypes.includes(activity.activityType)) {
          queue.activityTypes.push(activity.activityType);
        }
        queue.pendingActivityCount += 1;
        if (activity.retrying) {
          queue.retryingActivityCount += 1;
        }
        if (activity.scheduledWaiting) {
          scheduledActivitiesByQueue.set(
            activity.taskQueue,
            (scheduledActivitiesByQueue.get(activity.taskQueue) ?? 0) + 1,
          );
        }
        if (activity.waitingForWorker) {
          waitingActivitiesByQueue.set(
            activity.taskQueue,
            (waitingActivitiesByQueue.get(activity.taskQueue) ?? 0) + 1,
          );
        }
      } else {
        unresolvedPendingActivityCount += 1;
        if (activity.retrying) {
          unresolvedRetryingActivityCount += 1;
        }
      }
    }

    for (const queue of queueMap.values()) {
      queue.activityTypes.sort();
      queue.workflowTypes = [...(typeCounts.get(queue.name) ?? [])]
        .map(([name, count]) => ({ count, name }))
        .sort((a, b) => b.count - a.count);
      // The newest runs first; the browser shows a few of them.
      queue.workflows = queue.workflows
        .sort((a, b) => b.startTime.localeCompare(a.startTime))
        .slice(0, 25);
    }

    if (queueMap.size === 0) {
      ensureQueue("default");
    }

    const probeState = new Map<
      string,
      {
        activityBacklog: number;
        activityPollers: number;
        activityProbed: boolean;
        workflowBacklog: number;
        workflowPollers: number;
        workflowProbed: boolean;
      }
    >();
    let describedAnyQueue = false;
    const caps =
      this.#capabilitiesCache ??
      (this.#capabilitiesInFlight
        ? await this.#capabilitiesInFlight.catch(() => null)
        : null);
    let useReportStats =
      this.#describeTaskQueueUseReportStats ||
      caps?.serverKind === "slate-temporal-next";
    const probeDeadline = Date.now() + DESCRIBE_TASK_QUEUE_BUDGET_MS;

    const describeOneQueue = async (
      q: TemporalTaskQueueSummary,
      allowReportStatsFallback: boolean,
    ): Promise<void> => {
      const state = {
        activityBacklog: 0,
        activityPollers: 0,
        activityProbed: false,
        workflowBacklog: 0,
        workflowPollers: 0,
        workflowProbed: false,
      };
      probeState.set(q.name, state);

      for (const [taskQueueType, kind] of [
        [enums.TaskQueueType.TASK_QUEUE_TYPE_WORKFLOW, "workflow"],
        [enums.TaskQueueType.TASK_QUEUE_TYPE_ACTIVITY, "activity"],
      ] as const) {
        if (this.#describeTaskQueueSupported === false) {
          return;
        }
        const remainingMs = probeDeadline - Date.now();
        if (remainingMs <= 0) {
          return;
        }

        const callDescribe = (reportStats: boolean) =>
          this.unary(
            "DescribeTaskQueue",
            ws.DescribeTaskQueueRequest,
            ws.DescribeTaskQueueResponse,
            {
              ...(reportStats
                ? { reportStats: true }
                : { includeTaskQueueStatus: true }),
              namespace,
              taskQueue: {
                kind: enums.TaskQueueKind.TASK_QUEUE_KIND_NORMAL,
                name: q.name,
              },
              taskQueueType,
            },
            Math.min(5_000, Math.max(500, remainingMs)),
          );
        try {
          let desc;
          try {
            desc = await callDescribe(useReportStats);
          } catch (err) {
            const code = (err as { code?: number } | null)?.code;
            // slate-temporal-next refuses deprecated `includeTaskQueueStatus`
            // with UNIMPLEMENTED but accepts `reportStats: true`. If
            // capabilities were not cached yet, retry once with `reportStats`.
            if (
              allowReportStatsFallback &&
              !useReportStats &&
              code === grpc.status.UNIMPLEMENTED
            ) {
              desc = await callDescribe(true);
              useReportStats = true;
              this.#describeTaskQueueUseReportStats = true;
            } else {
              throw err;
            }
          }
          describedAnyQueue = true;
          this.#describeTaskQueueSupported = true;
          q.described = true;
          const mappedPollers = (
            desc.pollers ?? []
          ).map<TemporalTaskQueuePoller>((p) => {
            const buildId =
              p.workerVersionCapabilities?.buildId ||
              p.deploymentOptions?.buildId ||
              undefined;
            return {
              ...(buildId ? { buildId } : {}),
              identity: p.identity || "worker",
              lastAccessTime:
                decodeTimestampIso(p.lastAccessTime as never) || undefined,
              ratePerSecond: p.ratePerSecond || undefined,
              taskQueueType: kind,
            };
          });
          q.pollers.push(...mappedPollers);
          const backlogRaw = Number(
            desc.stats?.approximateBacklogCount ??
              desc.taskQueueStatus?.backlogCountHint ??
              0,
          );
          const backlog = Number.isFinite(backlogRaw) ? backlogRaw : 0;
          q.pendingBacklogCount += backlog;
          const ageSec = decodeDurationSeconds(
            desc.stats?.approximateBacklogAge as never,
          );
          if (ageSec !== undefined && ageSec >= 0) {
            const ageMs = Math.round(ageSec * 1000);
            q.approximateBacklogAgeMs = Math.max(
              q.approximateBacklogAgeMs ?? 0,
              ageMs,
            );
          }
          if (
            typeof desc.stats?.tasksAddRate === "number" &&
            Number.isFinite(desc.stats.tasksAddRate)
          ) {
            q.tasksAddRate = (q.tasksAddRate ?? 0) + desc.stats.tasksAddRate;
          }
          if (
            typeof desc.stats?.tasksDispatchRate === "number" &&
            Number.isFinite(desc.stats.tasksDispatchRate)
          ) {
            q.tasksDispatchRate =
              (q.tasksDispatchRate ?? 0) + desc.stats.tasksDispatchRate;
          }
          if (kind === "workflow") {
            state.workflowProbed = true;
            state.workflowPollers = mappedPollers.length;
            state.workflowBacklog = backlog;
          } else {
            state.activityProbed = true;
            state.activityPollers = mappedPollers.length;
            state.activityBacklog = backlog;
          }
        } catch (err) {
          const code = (err as { code?: number } | null)?.code;
          if (code === grpc.status.UNIMPLEMENTED) {
            this.#describeTaskQueueSupported = false;
            return;
          }
          // Transient error for this task type: leave its probe state false and
          // continue checking the other task type / remaining queues.
        }
      }
    };

    const queuesToDescribe = Array.from(queueMap.values())
      .sort(
        (a, b) =>
          b.activeWorkflowCount +
            b.pendingActivityCount +
            b.scheduleCount -
            (a.activeWorkflowCount +
              a.pendingActivityCount +
              a.scheduleCount) || a.name.localeCompare(b.name),
      )
      .slice(0, MAX_DESCRIBE_TASK_QUEUES);

    const isDescribeSupported = () =>
      this.#describeTaskQueueSupported !== false;

    if (isDescribeSupported() && queuesToDescribe.length > 0) {
      // Probe the first queue before fanning out so UNIMPLEMENTED stops in 1 RPC.
      await describeOneQueue(queuesToDescribe[0]!, true);
      if (isDescribeSupported() && queuesToDescribe.length > 1) {
        await forEachConcurrently(
          queuesToDescribe.slice(1),
          DESCRIBE_TASK_QUEUE_CONCURRENCY,
          async (q) => {
            if (!isDescribeSupported() || Date.now() >= probeDeadline) {
              return;
            }
            await describeOneQueue(q, false);
          },
        );
      }
    }

    const source: TemporalTaskQueuesResponse["source"] = describedAnyQueue
      ? "describe-task-queue"
      : "synthesized";
    let probedQueueCount = 0;
    let allQueuesFullyProbed = queueMap.size <= MAX_DESCRIBE_TASK_QUEUES;
    for (const q of queueMap.values()) {
      const state = probeState.get(q.name);
      if (state && (state.workflowProbed || state.activityProbed)) {
        probedQueueCount++;
      }
      if (!state || !state.workflowProbed || !state.activityProbed) {
        allQueuesFullyProbed = false;
      }
    }
    const pollersComplete =
      source === "describe-task-queue" && allQueuesFullyProbed;

    let matcherOldestReadyMs: number | undefined;
    const canReadAdminLoad =
      Boolean(this.#config.adminUrl) &&
      !this.#adminAuthDenied &&
      (await this.getCapabilities().catch(() => null))?.supportsAdminApi ===
        true;
    if (canReadAdminLoad) {
      try {
        const load = (
          await this.#remember(
            "admin:/v1/load?windows=10s",
            ADMIN_LOAD_MIN_AGE_MS,
            () =>
              this.adminFetch<Record<string, unknown>>("/v1/load?windows=10s"),
            { backgroundRefresh: false },
          )
        ).value;
        const hint = load.worker_hint as
          | { matcher_oldest_ready_ms?: number }
          | undefined;
        if (typeof hint?.matcher_oldest_ready_ms === "number") {
          matcherOldestReadyMs = hint.matcher_oldest_ready_ms;
        }
      } catch {
        // ignore if admin unconfigured or unauthorized
      }
    }

    for (const q of queueMap.values()) {
      const state = probeState.get(q.name);
      const hasWork = q.activeWorkflowCount > 0 || q.pendingActivityCount > 0;
      const waitingWorkflowTasks = waitingWorkflowTasksByQueue.get(q.name) ?? 0;
      const scheduledWorkflowTasks =
        scheduledWorkflowTasksByQueue.get(q.name) ?? 0;
      const waitingActivities = waitingActivitiesByQueue.get(q.name) ?? 0;
      const scheduledActivities = scheduledActivitiesByQueue.get(q.name) ?? 0;

      // Require waiting-task or backlog evidence (not activeWorkflowCount or
      // already-started Workflow Tasks) and compare Workflow vs Activity demand
      // against each task type's own pollers. Never infer zero pollers from an
      // unprobed or failed probe.
      const hasWorkflowDemand =
        (state?.workflowBacklog ?? 0) > 0 ||
        waitingWorkflowTasks > 0 ||
        scheduledWorkflowTasks > 0;
      const hasActivityDemand =
        (state?.activityBacklog ?? 0) > 0 ||
        waitingActivities > 0 ||
        scheduledActivities > 0;
      const workflowStalled = state?.workflowProbed
        ? hasWorkflowDemand && state.workflowPollers === 0
        : waitingWorkflowTasks > 0;
      const activityStalled = state?.activityProbed
        ? hasActivityDemand && state.activityPollers === 0
        : waitingActivities > 0;

      if (workflowStalled || activityStalled) {
        q.health = "stalled";
      } else if (source === "describe-task-queue" && !q.described) {
        // Queues beyond MAX_DESCRIBE_TASK_QUEUES (or whose probe failed) were
        // not described via DescribeTaskQueue; report neutral `"unknown"` health
        // when there is no positive >30s stalled evidence.
        q.health = "unknown";
      } else if (q.pendingBacklogCount > 10) {
        q.health = "backlogged";
      } else if (q.retryingWorkflowCount > 0 || q.retryingActivityCount > 0) {
        q.health = "retrying";
      } else if (
        hasWork ||
        hasWorkflowDemand ||
        hasActivityDemand ||
        q.pollers.length > 0 ||
        q.scheduleCount > 0
      ) {
        q.health = "healthy";
      } else {
        q.health = "idle";
      }
    }

    const sampledAt = Date.now();
    if (typeof matcherOldestReadyMs === "number") {
      this.#matcherReadyHistory = appendRingSample(this.#matcherReadyHistory, {
        at: sampledAt,
        ms: matcherOldestReadyMs,
      });
    }

    // Snapshot previous history and choose a stable retained set so >64 queues
    // do not evict each other within one poll.
    const prevQueueHistory = new Map(this.#taskQueueHistory);
    const orderedQueues = Array.from(queueMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const retainedQueueKeys = new Set<string>();
    for (const queue of orderedQueues) {
      const key = `${namespace}\n${queue.name}`;
      if (
        prevQueueHistory.has(key) &&
        retainedQueueKeys.size < SPARKLINE_MAX_KEYS
      ) {
        retainedQueueKeys.add(key);
      }
    }
    for (const queue of orderedQueues) {
      if (retainedQueueKeys.size >= SPARKLINE_MAX_KEYS) {
        break;
      }
      retainedQueueKeys.add(`${namespace}\n${queue.name}`);
    }

    const sortedQueues = orderedQueues.map((queue) => {
      const key = `${namespace}\n${queue.name}`;
      const nextHistory = appendRingSample(prevQueueHistory.get(key) ?? [], {
        activeWorkflowCount: queue.activeWorkflowCount,
        at: sampledAt,
        pendingActivityCount: queue.pendingActivityCount,
        retryingWorkflowCount: queue.retryingWorkflowCount,
      });
      if (retainedQueueKeys.has(key)) {
        setBoundedMap(
          this.#taskQueueHistory,
          key,
          nextHistory,
          SPARKLINE_MAX_KEYS,
        );
      }

      return { ...queue, history: nextHistory };
    });

    return {
      response: {
        activityObservation,
        ageMs: counted ? Math.max(0, Date.now() - counted.takenAt) : 0,
        complete,
        ...(this.#matcherReadyHistory.length > 0
          ? { matcherOldestReadyHistory: [...this.#matcherReadyHistory] }
          : {}),
        matcherOldestReadyMs,
        pollersComplete,
        pollersSupported: source === "describe-task-queue",
        probedQueueCount,
        queues: sortedQueues,
        runningComplete: counted !== null,
        schedulesComplete,
        source,
        totalQueueCount: queueMap.size,
        unresolvedPendingActivityCount,
        unresolvedRetryingActivityCount,
      },
      sourceTakenAt: counted ? counted.takenAt : null,
    };
  }

  /**
   * Workers, Worker Deployments and Nexus Endpoints. The Workers come from the
   * pollers of every Task Queue, grouped by identity, because that works on
   * every server that reports pollers and needs no Worker heartbeats.
   */
  async getWorkers(namespace: string): Promise<TemporalWorkersResponse> {
    const remembered = await this.#remember(
      `workers\n${namespace}`,
      WORKERS_MIN_AGE_MS,
      async () => {
        const [queues, deployments, endpoints] = await Promise.all([
          this.listTaskQueues(namespace),
          this.unary(
            "ListWorkerDeployments",
            ws.ListWorkerDeploymentsRequest,
            ws.ListWorkerDeploymentsResponse,
            { namespace, pageSize: 100 },
          ).catch(() => null),
          this.operatorUnary(
            "ListNexusEndpoints",
            operator.ListNexusEndpointsRequest,
            operator.ListNexusEndpointsResponse,
            { pageSize: 100 },
          ).catch(() => null),
        ]);
        const workers = new Map<string, TemporalWorker>();

        for (const queue of queues.queues) {
          for (const poller of queue.pollers) {
            const worker = workers.get(poller.identity) ?? {
              identity: poller.identity,
              taskQueues: [],
            };

            worker.taskQueues.push({
              name: queue.name,
              type: poller.taskQueueType,
            });

            if (poller.buildId) {
              worker.buildIds ??= [];
              if (!worker.buildIds.includes(poller.buildId)) {
                worker.buildIds.push(poller.buildId);
              }
            }

            if (
              poller.lastAccessTime &&
              (!worker.lastAccessTime ||
                poller.lastAccessTime > worker.lastAccessTime)
            ) {
              worker.lastAccessTime = poller.lastAccessTime;
            }

            workers.set(poller.identity, worker);
          }
        }

        const queuesWithCoverage = queues as TemporalTaskQueuesResponse & {
          pollersComplete?: boolean;
          probedQueueCount?: number;
          schedulesComplete?: boolean;
          totalQueueCount?: number;
        };
        const workersComplete = Boolean(
          queues.pollersSupported &&
          queuesWithCoverage.pollersComplete &&
          queues.complete &&
          queues.runningComplete &&
          queuesWithCoverage.schedulesComplete !== false,
        );

        return {
          deployments: deployments
            ? (deployments.workerDeployments ?? []).map((deployment) => ({
                createTime: decodeTimestampIso(deployment.createTime),
                currentVersion:
                  deployment.routingConfig?.currentDeploymentVersion?.buildId ||
                  deployment.routingConfig?.currentVersion ||
                  undefined,
                name: deployment.name ?? "",
                rampingPercentage:
                  deployment.routingConfig?.rampingVersionPercentage ||
                  undefined,
                rampingVersion:
                  deployment.routingConfig?.rampingDeploymentVersion?.buildId ||
                  deployment.routingConfig?.rampingVersion ||
                  undefined,
              }))
            : null,
          nexusEndpoints: endpoints
            ? (endpoints.endpoints ?? []).map((endpoint) => {
                const target = endpoint.spec?.target;
                const description = decodeSinglePayload(
                  endpoint.spec?.description as never,
                );

                return {
                  createdTime: decodeTimestampIso(endpoint.createdTime),
                  ...(typeof description === "string" && description
                    ? { description }
                    : {}),
                  id: endpoint.id ?? "",
                  name: endpoint.spec?.name ?? "",
                  target: target?.worker
                    ? `${target.worker.namespace}/${target.worker.taskQueue}`
                    : (target?.external?.url ?? ""),
                };
              })
            : null,
          probedQueueCount: queuesWithCoverage.probedQueueCount ?? 0,
          totalQueueCount:
            queuesWithCoverage.totalQueueCount ?? queues.queues.length,
          workers: queues.pollersSupported
            ? [...workers.values()].sort((a, b) =>
                a.identity.localeCompare(b.identity),
              )
            : null,
          workersComplete,
        } as TemporalWorkersResponse;
      },
    );

    return remembered.value;
  }

  // ---------- Phase 3: slate-temporal-next Admin HTTP Proxy ----------

  async adminFetch<T>(
    adminPath: string,
    init?: { allowStatuses?: number[]; body?: unknown; method?: string },
  ): Promise<T> {
    if (!this.#config.adminUrl) {
      throw Object.assign(
        new Error("slate-temporal-next Admin HTTP is not configured"),
        { httpStatus: 501 },
      );
    }
    if (this.#adminAuthDenied) {
      throw Object.assign(
        new Error("Admin access is required to inspect cell and server status"),
        { httpStatus: 403 },
      );
    }

    const base = this.#config.adminUrl.replace(/\/+$/, "");
    const headers: Record<string, string> = {};
    if (this.#config.adminToken) {
      headers.authorization = `Bearer ${this.#config.adminToken}`;
    }
    if (init?.body !== undefined) {
      headers["content-type"] = "application/json";
    }

    const controller = new AbortController();
    let timedOut = false;
    const timeoutError = () =>
      Object.assign(new Error(`Admin API request to ${adminPath} timed out`), {
        httpStatus: 504,
      });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(timeoutError());
    }, ADMIN_FETCH_TIMEOUT_MS);

    let res: Response;
    let text: string;
    try {
      res = await fetch(`${base}${adminPath}`, {
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        headers,
        method: init?.method ?? "GET",
        signal: controller.signal,
      });

      text = await Promise.race([
        res.text(),
        new Promise<never>((_resolve, reject) => {
          if (controller.signal.aborted) {
            reject(timeoutError());
            return;
          }
          controller.signal.addEventListener(
            "abort",
            () => reject(timeoutError()),
            { once: true },
          );
        }),
      ]);
    } catch (err) {
      if (timedOut) {
        throw timeoutError();
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { raw: text };
      }
    }

    if (!res.ok) {
      if (init?.allowStatuses?.includes(res.status)) {
        const obj =
          parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
        return (adminPath === "/readyz" ? { ...obj, ready: false } : obj) as T;
      }
      if (
        (res.status === 401 || res.status === 403) &&
        adminPath === "/v1/info"
      ) {
        this.#adminAuthDenied = true;
        if (this.#capabilitiesCache) {
          this.#capabilitiesCache = {
            ...this.#capabilitiesCache,
            supportsAdminApi: false,
          };
        }
      }
      const msg =
        parsed && typeof parsed === "object" && "error" in parsed
          ? String((parsed as { error?: unknown }).error)
          : `Admin API returned HTTP ${res.status}`;
      throw Object.assign(new Error(msg), { httpStatus: res.status });
    }

    return (parsed ?? {}) as T;
  }

  async getClusterOverview(window = "10s"): Promise<TemporalClusterOverview> {
    const safeWindow = ["10s", "60s", "1m", "5m", "1h"].includes(window)
      ? window
      : "10s";

    return (
      await this.#remember(
        `cluster-overview\n${safeWindow}`,
        CLUSTER_OVERVIEW_MIN_AGE_MS,
        () => this.#fetchClusterOverview(safeWindow),
        { backgroundRefresh: false },
      )
    ).value;
  }

  async #fetchClusterOverview(
    safeWindow: string,
  ): Promise<TemporalClusterOverview> {
    const loadPath = `/v1/load?windows=${encodeURIComponent(safeWindow)}`;
    const [readyz, infoRaw, storageRaw, loadRaw, cellRaw, placementRaw] =
      await Promise.all([
        this.adminFetch<{
          phase?: string;
          ready?: boolean;
          subsystems?: Record<string, string>;
        }>("/readyz", { allowStatuses: [503] }),
        this.#remember(
          "admin:/v1/info",
          ADMIN_INFO_MIN_AGE_MS,
          () => this.adminFetch<Record<string, unknown>>("/v1/info"),
          { backgroundRefresh: false },
        ).then((r) => r.value),
        this.#remember(
          "admin:/v1/storage",
          ADMIN_STATIC_MIN_AGE_MS,
          () => this.adminFetch<Record<string, unknown>>("/v1/storage"),
          { backgroundRefresh: false },
        ).then((r) => r.value),
        this.#remember(
          `admin:${loadPath}`,
          ADMIN_LOAD_MIN_AGE_MS,
          () => this.adminFetch<Record<string, unknown>>(loadPath),
          { backgroundRefresh: false },
        ).then((r) => r.value),
        this.#remember(
          "admin:/v1/cell",
          ADMIN_STATIC_MIN_AGE_MS,
          () =>
            this.adminFetch<Record<string, unknown>>("/v1/cell").catch(
              () => null,
            ),
          { backgroundRefresh: false },
        ).then((r) => r.value),
        this.#remember(
          "admin:/v1/placement",
          ADMIN_STATIC_MIN_AGE_MS,
          () =>
            this.adminFetch<Record<string, unknown>>("/v1/placement").catch(
              () => null,
            ),
          { backgroundRefresh: false },
        ).then((r) => r.value),
      ]);

    const auth = (infoRaw.auth ?? {}) as Record<string, unknown>;
    const grpcInfo = (infoRaw.grpc ?? {}) as Record<string, unknown>;
    const store = (infoRaw.store ?? {}) as Record<string, unknown>;
    const temporalApi = (infoRaw.temporal_api ?? {}) as Record<string, unknown>;

    const storageShards = Array.isArray(storageRaw.shards)
      ? (storageRaw.shards as Array<Record<string, unknown>>)
      : [];
    const storageByShard = new Map<number, Record<string, unknown>>();
    for (const s of storageShards) {
      if (typeof s.shard === "number") {
        storageByShard.set(s.shard, s);
      }
    }

    const loadShards = Array.isArray(loadRaw.shards)
      ? (loadRaw.shards as Array<Record<string, unknown>>)
      : [];
    const healthRaw = (loadRaw.health ?? {}) as Record<string, unknown>;
    const healthReasons = (
      Array.isArray(healthRaw.reasons)
        ? (healthRaw.reasons as Array<Record<string, unknown>>)
        : []
    ).map<TemporalClusterHealthReason>((reason) => ({
      ...(reason.scope === "shard" && typeof reason.shard === "number"
        ? { shard: reason.shard }
        : {}),
      signal: String(reason.signal ?? ""),
      unit: String(reason.unit ?? "count"),
      value: Number(reason.value ?? 0),
    }));

    const shards: TemporalClusterShard[] = loadShards.map((s) => {
      const id = Number(s.id ?? 0);
      const adm = (s.admission ?? {}) as Record<string, unknown>;
      const admMode = (adm.mode ?? {}) as Record<string, unknown>;
      const delay = (s.delay_ms ?? {}) as Record<string, unknown>;
      const progress = (delay.progress ?? {}) as Record<string, unknown>;
      const rates = (s.rates_per_s ?? {}) as Record<string, unknown>;
      const st = (s.storage ?? {}) as Record<string, unknown>;
      const util = (s.util ?? {}) as Record<string, unknown>;
      const committerBusy = (util.committer_busy ?? {}) as Record<
        string,
        unknown
      >;
      const extraStorage = storageByShard.get(id);
      const compactionObj = (extraStorage?.compaction ?? {}) as Record<
        string,
        unknown
      >;

      return {
        admissionMode: {
          batch: String(admMode.batch ?? "open"),
          existing: String(admMode.existing ?? "open"),
          new: String(admMode.new ?? "open"),
        },
        backlog: Boolean(adm.backlog),
        closedBy: typeof adm.closed_by === "string" ? adm.closed_by : undefined,
        committerBusy: Number(
          committerBusy["10s"] ?? committerBusy["60s"] ?? 0,
        ),
        compactionState: String(st.compaction ?? compactionObj.state ?? "idle"),
        durableSeq: Number(s.durable_seq ?? 0),
        effectLagMs: Number(delay.effect_lag ?? 0),
        generation: Number(s.generation ?? 0),
        health: String(s.health ?? "ok"),
        healthReasons: healthReasons.filter((reason) => reason.shard === id),
        historyEventsPerS: Number(rates.history_events ?? 0),
        homeEntries: Number(s.home_entries ?? 0),
        hot: Boolean(s.hot),
        id,
        l0Ssts: Number(st.l0_ssts ?? extraStorage?.l0_ssts ?? 0),
        lifecycle:
          typeof s.lifecycle === "string"
            ? s.lifecycle
            : s.lifecycle &&
                typeof s.lifecycle === "object" &&
                "failed_open" in s.lifecycle
              ? "failed_open"
              : "serving",
        of: Number(s.of ?? 1),
        placementVersion: Number(s.placement_version ?? 1),
        progressDelayMs: Number(progress.last ?? 0),
        rateLimitPerS:
          typeof adm.rate_limit_per_s === "number"
            ? adm.rate_limit_per_s
            : null,
        retentionLagS: Number(delay.retention_lag_s ?? 0),
        runsClosedPerS: Number(rates.runs_closed ?? 0),
        runsOpenedPerS: Number(rates.runs_opened ?? 0),
        storageBytes: Number(st.bytes ?? extraStorage?.active_bytes ?? 0),
        timerLagMs: Number(delay.timer_lag ?? 0),
        unflushedBytes: Number(st.unflushed_bytes ?? 0),
        walPutsPerS: Number(rates.wal_puts ?? 0),
      };
    });

    const dimsObj = (loadRaw.dims ?? {}) as Record<
      string,
      Record<string, unknown>
    >;
    const dims = Object.entries(dimsObj).map(([name, val]) => {
      const hr = (val.headroom ?? {}) as Record<string, unknown>;
      return {
        capacity: typeof val.capacity === "number" ? val.capacity : null,
        headroom10s: typeof hr["10s"] === "number" ? hr["10s"] : undefined,
        name,
        unit: String(val.unit ?? "count"),
        usage: Number(val.usage ?? 0),
      };
    });

    const headroomRaw = (loadRaw.headroom ?? {}) as Record<string, unknown>;
    const headroomOverall = (headroomRaw.overall ?? {}) as Record<
      string,
      unknown
    >;
    const memoryRaw = (loadRaw.memory ?? {}) as Record<string, unknown>;
    const workerHintRaw = (loadRaw.worker_hint ?? {}) as Record<
      string,
      unknown
    >;

    const sampledAt = Date.now();
    const loadServer = (loadRaw.server ?? {}) as Record<string, unknown>;
    const loadServerId =
      typeof loadServer.id === "string" && loadServer.id.trim().length > 0
        ? loadServer.id.trim()
        : undefined;
    const loadBootId =
      typeof loadServer.boot_id === "string" &&
      loadServer.boot_id.trim().length > 0
        ? loadServer.boot_id.trim()
        : undefined;
    const loadServerUrl =
      typeof loadRaw.url === "string" && loadRaw.url.trim().length > 0
        ? loadRaw.url.trim()
        : undefined;
    const serverKey = String(
      loadServerId ??
        loadBootId ??
        loadServerUrl ??
        infoRaw.server_id ??
        grpcInfo.listen ??
        this.#config.address ??
        "default",
    );
    const matcherOldestReadyMs = Number(
      workerHintRaw.matcher_oldest_ready_ms ?? 0,
    );
    // Snapshot prior shard series and select a stable retained set so >64
    // shards do not evict each other within a single poll.
    const prevShardHistory = new Map(this.#shardProgressHistory);
    const retainedShardKeys = new Set<string>();
    for (const shard of shards) {
      const shardKey = `${serverKey}#${shard.id}`;
      if (
        prevShardHistory.has(shardKey) &&
        retainedShardKeys.size < SPARKLINE_MAX_KEYS
      ) {
        retainedShardKeys.add(shardKey);
      }
    }
    for (const shard of shards) {
      if (retainedShardKeys.size >= SPARKLINE_MAX_KEYS) {
        break;
      }
      retainedShardKeys.add(`${serverKey}#${shard.id}`);
    }

    const shardsWithHistory = shards.map((shard) => {
      const shardKey = `${serverKey}#${shard.id}`;
      const nextSeries = appendRingSample(
        prevShardHistory.get(shardKey) ?? [],
        { at: sampledAt, ms: shard.progressDelayMs },
      );
      if (retainedShardKeys.has(shardKey)) {
        setBoundedMap(
          this.#shardProgressHistory,
          shardKey,
          nextSeries,
          SPARKLINE_MAX_KEYS,
        );
      }
      return {
        ...shard,
        progressDelayHistory: nextSeries.map((point) => point.ms),
      };
    });

    const maxProgressDelayMs = shards.reduce(
      (max, s) => Math.max(max, s.progressDelayMs),
      0,
    );
    const totalRunsOpenedPerS = shards.reduce(
      (sum, s) => sum + s.runsOpenedPerS,
      0,
    );
    const totalRunsClosedPerS = shards.reduce(
      (sum, s) => sum + s.runsClosedPerS,
      0,
    );
    const totalHistoryEventsPerS = shards.reduce(
      (sum, s) => sum + s.historyEventsPerS,
      0,
    );
    const totalL0Ssts = shards.reduce((sum, s) => sum + s.l0Ssts, 0);
    const totalUnflushedBytes = shards.reduce(
      (sum, s) => sum + s.unflushedBytes,
      0,
    );

    const nextServerHistory = appendRingSample(
      this.#clusterHistoryByServer.get(serverKey) ?? [],
      {
        at: sampledAt,
        historyEventsPerS: totalHistoryEventsPerS,
        l0Ssts: totalL0Ssts,
        matcherOldestReadyMs,
        progressDelayMs: maxProgressDelayMs,
        runsClosedPerS: totalRunsClosedPerS,
        runsOpenedPerS: totalRunsOpenedPerS,
        unflushedBytes: totalUnflushedBytes,
      },
    );
    setBoundedMap(
      this.#clusterHistoryByServer,
      serverKey,
      nextServerHistory,
      16,
    );

    return {
      admissionAvailable: true,
      cell: cellRaw,
      dims,
      headroom: {
        binding: String(headroomRaw.binding ?? "cpu"),
        overall10s:
          typeof headroomOverall["10s"] === "number"
            ? headroomOverall["10s"]
            : undefined,
        overall60s:
          typeof headroomOverall["60s"] === "number"
            ? headroomOverall["60s"]
            : undefined,
      },
      health: {
        reasons: healthReasons,
        state: String(healthRaw.state ?? "ok"),
        tags: Array.isArray(healthRaw.tags) ? healthRaw.tags.map(String) : [],
      },
      history: [...nextServerHistory],
      info: {
        authMode: String(auth.mode ?? "unknown"),
        listen: String(grpcInfo.listen ?? this.#config.address),
        namespaces: Number(auth.namespaces ?? 1),
        phase: String(infoRaw.phase ?? readyz.phase ?? "serving"),
        placementVersion: Number(infoRaw.placement_version ?? 1),
        projects: Number(auth.projects ?? 1),
        revision: String(infoRaw.revision ?? "").slice(0, 12),
        schemaVersion: Number(infoRaw.schema_version ?? 0),
        ...(loadServerId
          ? { serverId: loadServerId }
          : typeof infoRaw.server_id === "string" && infoRaw.server_id
            ? { serverId: infoRaw.server_id }
            : {}),
        shardCount: Number(infoRaw.shard_count ?? shards.length),
        slatedbRev: String(infoRaw.slatedb_rev ?? "").slice(0, 12),
        storeKind: String(store.kind ?? "memory"),
        temporalApiRelease: String(temporalApi.release ?? "unknown"),
        tlsEnabled: Boolean(grpcInfo.tls),
        uptimeSeconds: Number(infoRaw.uptime_seconds ?? 0),
        version: String(infoRaw.version ?? "0.1.0"),
      },
      memory: {
        budgetBytes:
          typeof memoryRaw.budget_bytes === "number"
            ? memoryRaw.budget_bytes
            : null,
        projectedBytes:
          typeof memoryRaw.projected_bytes === "number"
            ? memoryRaw.projected_bytes
            : null,
        rssBytes:
          typeof memoryRaw.rss_bytes === "number" ? memoryRaw.rss_bytes : null,
      },
      placement: placementRaw,
      readyz: {
        phase: String(readyz.phase ?? "serving"),
        ready: Boolean(readyz.ready),
        subsystems: readyz.subsystems ?? {},
      },
      shards: shardsWithHistory,
      storageActiveBytes: Number(storageRaw.active_bytes ?? 0),
      window: safeWindow,
      workerHint: {
        matcherOldestReadyMs,
      },
    };
  }

  async getClusterUsage(): Promise<TemporalUsageSummary> {
    const remembered = await this.#remember(
      "admin:/v1/usage",
      ADMIN_USAGE_MIN_AGE_MS,
      async () => {
        const rows: RawUsageRow[] = [];
        const seenCursors = new Set<string>();
        let cursor: string | undefined;
        let atMs = Date.now();
        let completed = false;
        for (let page = 0; page < 5; page += 1) {
          const qs = cursor
            ? `/v1/usage?limit=1000&cursor=${encodeURIComponent(cursor)}`
            : "/v1/usage?limit=1000";
          const res = await this.adminFetch<{
            at_ms?: number;
            next?: string | null;
            records?: RawUsageRow[];
          }>(qs);
          if (typeof res.at_ms === "number" && res.at_ms > 0) {
            atMs = res.at_ms;
          }
          if (Array.isArray(res.records)) {
            rows.push(...res.records);
          }
          if (!res.next) {
            completed = true;
            break;
          }
          if (seenCursors.has(res.next)) {
            throw Object.assign(
              new Error(
                "Cluster usage export did not complete: server repeated a pagination cursor.",
              ),
              { httpStatus: 503 },
            );
          }
          seenCursors.add(res.next);
          cursor = res.next;
        }
        if (!completed) {
          throw Object.assign(
            new Error(
              "Cluster usage export did not complete within the 5-page limit.",
            ),
            { httpStatus: 503 },
          );
        }
        return aggregateClusterUsage(rows, atMs);
      },
      { backgroundRefresh: false },
    );
    return remembered.value;
  }

  async getClusterTraces(
    drain = false,
  ): Promise<TemporalClusterTracesResponse> {
    const read = async (): Promise<TemporalClusterTracesResponse> => {
      const raw = await this.adminFetch<Record<string, unknown>>(
        `/v1/traces?drain=${drain ? "true" : "false"}`,
      );
      return {
        capacity: Number(raw.capacity ?? 4096),
        dropped: Number(raw.dropped ?? 0),
        droppedEvents: Number(raw.dropped_events ?? 0),
        sample: raw.sample ?? null,
        traces: Array.isArray(raw.traces)
          ? (raw.traces as Array<Record<string, unknown>>)
          : [],
      };
    };

    if (drain) {
      const result = await read();
      this.#invalidateRemembered("admin:/v1/traces");
      return result;
    }

    return (
      await this.#remember("admin:/v1/traces", ADMIN_TRACES_MIN_AGE_MS, read, {
        backgroundRefresh: false,
      })
    ).value;
  }

  async setAdmission(
    input: TemporalAdmissionUpdateInput,
  ): Promise<Record<string, unknown>> {
    if (!VALID_ADMISSION_CLASSES.has(input.class)) {
      throw Object.assign(
        new Error(
          formatInvalidEnumMessage("Unsupported admission class", input.class),
        ),
        { httpStatus: 400 },
      );
    }
    if (!VALID_ADMISSION_MODES.has(input.mode)) {
      throw Object.assign(
        new Error(
          formatInvalidEnumMessage("Unsupported admission mode", input.mode),
        ),
        { httpStatus: 400 },
      );
    }
    if (input.scope !== undefined && !isValidAdmissionScope(input.scope)) {
      throw Object.assign(
        new Error(
          formatInvalidEnumMessage(
            "Invalid admission scope",
            input.scope,
            '. Expected "server" or "shard:<n>".',
          ),
        ),
        { httpStatus: 400 },
      );
    }
    if (
      typeof input.ttlS !== "number" ||
      !Number.isFinite(input.ttlS) ||
      input.ttlS <= 0
    ) {
      throw Object.assign(new Error("ttlS must be a positive number"), {
        httpStatus: 400,
      });
    }
    if (
      input.ratePerS !== undefined &&
      (typeof input.ratePerS !== "number" ||
        !Number.isFinite(input.ratePerS) ||
        input.ratePerS <= 0)
    ) {
      throw Object.assign(
        new Error("ratePerS must be a positive number when provided"),
        { httpStatus: 400 },
      );
    }

    const res = await this.adminFetch<Record<string, unknown>>(
      "/v1/admission",
      {
        body: {
          class: input.class,
          mode: input.mode,
          ...(input.mode === "limit" && input.ratePerS !== undefined
            ? { rate_per_s: input.ratePerS }
            : {}),
          scope: input.scope ?? "server",
          ttl_s: Math.min(3600, Math.max(5, Math.round(input.ttlS))),
        },
        method: "PUT",
      },
    );
    this.#invalidateRemembered("cluster-overview\n", "admin:/v1/load");
    return res;
  }

  async liftAdmission(input: {
    class: "wait" | "existing" | "new" | "batch";
    scope?: string;
  }): Promise<Record<string, unknown>> {
    if (!VALID_ADMISSION_CLASSES.has(input.class)) {
      throw Object.assign(
        new Error(
          formatInvalidEnumMessage("Unsupported admission class", input.class),
        ),
        { httpStatus: 400 },
      );
    }
    if (input.scope !== undefined && !isValidAdmissionScope(input.scope)) {
      throw Object.assign(
        new Error(
          formatInvalidEnumMessage(
            "Invalid admission scope",
            input.scope,
            '. Expected "server" or "shard:<n>".',
          ),
        ),
        { httpStatus: 400 },
      );
    }
    const scope = input.scope ?? "server";
    const qs = new URLSearchParams({
      class: input.class,
      scope,
    }).toString();
    const res = await this.adminFetch<Record<string, unknown>>(
      `/v1/admission?${qs}`,
      {
        method: "DELETE",
      },
    );
    this.#invalidateRemembered("cluster-overview\n", "admin:/v1/load");
    return res;
  }

  async handoffShard(
    shardId: number,
    targetServerId: string,
  ): Promise<Record<string, unknown>> {
    const res = await this.adminFetch<Record<string, unknown>>(
      `/v1/shards/${shardId}/handoff`,
      {
        body: { to: targetServerId },
        method: "POST",
      },
    );
    this.#invalidateRemembered(
      "cluster-overview\n",
      "admin:/v1/load",
      "admin:/v1/cell",
      "admin:/v1/placement",
    );
    return res;
  }

  async reloadTls(): Promise<Record<string, unknown>> {
    const res = await this.adminFetch<Record<string, unknown>>(
      "/v1/tls/reload",
      {
        method: "POST",
      },
    );
    this.#invalidateRemembered("cluster-overview\n", "admin:/v1/info");
    return res;
  }
}
