import type {
  TemporalActivityPolicy,
  TemporalExecutionDetail,
  TemporalExecutionTimeouts,
  TemporalFailureInfo,
  TemporalGroupedSpan,
  TemporalHistoryEvent,
  TemporalPendingActivity,
  TemporalRunChain,
  TemporalWorkflowExecution,
  TemporalWorkflowStatus,
  TemporalWorkflowTaskFailure,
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
  encodedAttributes?: RawPayload | null;
  timeoutFailureInfo?: { timeoutType?: unknown } | null;
  message?: string | null;
  source?: string | null;
  stackTrace?: string | null;
}

const UTF8_DECODER = new TextDecoder();
const UTF8_ENCODER = new TextEncoder();

export function decodeTimestampIso(value: unknown): string | undefined {
  if (value == null) {
    return undefined;
  }

  if (typeof value === "string") {
    return value.length > 0 ? value : undefined;
  }

  if (typeof value === "object") {
    const ts = value as RawTimestamp;
    if (ts.seconds == null && ts.nanos == null) {
      return undefined;
    }

    let seconds = 0;

    if (typeof ts.seconds === "number") {
      seconds = ts.seconds;
    } else if (typeof ts.seconds === "string") {
      const parsed = Number.parseInt(ts.seconds, 10);
      if (!Number.isFinite(parsed)) {
        return undefined;
      }
      seconds = parsed;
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
    } else if (ts.seconds != null) {
      return undefined;
    }

    let nanos = 0;

    if (typeof ts.nanos === "number") {
      nanos = ts.nanos;
    } else if (typeof ts.nanos === "string") {
      const parsed = Number.parseInt(ts.nanos, 10);
      if (!Number.isFinite(parsed)) {
        return undefined;
      }
      nanos = parsed;
    } else if (ts.nanos != null) {
      return undefined;
    }

    const ms = seconds * 1000 + Math.floor(nanos / 1_000_000);
    if (!Number.isFinite(ms)) {
      return undefined;
    }

    return new Date(ms).toISOString();
  }

  return undefined;
}

function normalizeBase64(value: string): string | undefined {
  const compact = value
    .replace(/\s+/g, "")
    .replaceAll("-", "+")
    .replaceAll("_", "/");

  if (compact.length === 0) {
    return "";
  }

  if (compact.length % 4 === 1) {
    return undefined;
  }

  const padded = compact.padEnd(
    compact.length + ((4 - (compact.length % 4)) % 4),
    "=",
  );

  return /^[A-Za-z0-9+/]*={0,2}$/.test(padded) ? padded : undefined;
}

function decodeBase64Bytes(value: string): Uint8Array | undefined {
  const normalized = normalizeBase64(value);

  if (normalized === undefined) {
    return undefined;
  }

  if (normalized === "") {
    return new Uint8Array(0);
  }

  try {
    if (typeof Buffer !== "undefined") {
      const buf = Buffer.from(normalized, "base64");
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }

    const binary = atob(normalized);
    return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function payloadDataToBytes(value: Uint8Array | Buffer | string): Uint8Array {
  if (typeof value === "string") {
    return decodeBase64Bytes(value) ?? UTF8_ENCODER.encode(value);
  }

  return value;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    ).toString("base64");
  }

  let binary = "";
  const chunkSize = 0x8000;

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return btoa(binary);
}

function toUtf8String(
  value: Uint8Array | Buffer | string | null | undefined,
): string {
  if (value == null) {
    return "";
  }

  if (typeof value === "string") {
    // Protobuf JSON encodes `bytes` as base64 (standard or URL-safe).
    const bytes = decodeBase64Bytes(value);
    return bytes ? UTF8_DECODER.decode(bytes) : value;
  }

  if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) {
    return value.toString("utf8");
  }

  return UTF8_DECODER.decode(value);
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function isEncodedPayloadMarker(value: unknown): boolean {
  if (!isPlainRecord(value)) {
    return false;
  }

  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "$encodedPayload") {
    return false;
  }

  const inner = value.$encodedPayload;
  if (!isPlainRecord(inner)) {
    return false;
  }

  const innerKeys = Object.keys(inner);
  if (
    innerKeys.length !== 2 ||
    !Object.hasOwn(inner, "encoding") ||
    !Object.hasOwn(inner, "sizeBytes")
  ) {
    return false;
  }

  return (
    typeof inner.encoding === "string" &&
    inner.encoding.length > 0 &&
    isNonNegativeInteger(inner.sizeBytes)
  );
}

export function isBinaryPayloadMarker(value: unknown): boolean {
  if (!isPlainRecord(value)) {
    return false;
  }

  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "$binaryPayload") {
    return false;
  }

  const inner = value.$binaryPayload;
  if (!isPlainRecord(inner)) {
    return false;
  }

  for (const key of Object.keys(inner)) {
    if (
      key !== "base64" &&
      key !== "encoding" &&
      key !== "messageType" &&
      key !== "sizeBytes"
    ) {
      return false;
    }
  }

  return (
    typeof inner.encoding === "string" &&
    inner.encoding.length > 0 &&
    isNonNegativeInteger(inner.sizeBytes) &&
    (!Object.hasOwn(inner, "base64") || typeof inner.base64 === "string") &&
    (!Object.hasOwn(inner, "messageType") ||
      typeof inner.messageType === "string")
  );
}

/**
 * True when a decoded value contains an undecoded `$encodedPayload` or raw
 * `$binaryPayload` marker that cannot be round-tripped as plain JSON.
 */
export function containsPayloadMarker(value: unknown): boolean {
  if (value === null || typeof value !== "object") {
    return false;
  }

  if (Array.isArray(value)) {
    return value.some((item) => containsPayloadMarker(item));
  }

  if (isEncodedPayloadMarker(value) || isBinaryPayloadMarker(value)) {
    return true;
  }

  return Object.values(value).some((entry) => containsPayloadMarker(entry));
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

  if (encoding === "binary/plain" || encoding === "binary/protobuf") {
    const bytes =
      payload.data == null
        ? new Uint8Array(0)
        : payloadDataToBytes(payload.data);
    const messageTypeRaw = payload.metadata?.messageType;
    const messageType = messageTypeRaw ? toUtf8String(messageTypeRaw) : "";

    return {
      $binaryPayload: {
        base64: bytesToBase64(bytes),
        encoding,
        ...(messageType ? { messageType } : {}),
        sizeBytes: bytes.byteLength,
      },
    };
  }

  if (payload.data == null) {
    return undefined;
  }

  if (isCodecEncoding(encoding)) {
    // A codec compressed or encrypted this payload, and nothing decoded it.
    const bytes = payloadDataToBytes(payload.data);
    return {
      $encodedPayload: {
        encoding,
        sizeBytes: bytes.byteLength,
      },
    };
  }

  const text = toUtf8String(payload.data);

  if (
    encoding === "json/plain" ||
    encoding === "json/protobuf" ||
    encoding === ""
  ) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }

  return text;
}

export function decodePayloadList(
  container: RawPayloads | null | undefined,
): unknown[] | undefined {
  const list = container?.payloads;

  if (!list || list.length === 0) {
    return undefined;
  }

  return list.map((item) => decodeSinglePayload(item));
}

export function decodePayloads(
  container: RawPayloads | null | undefined,
): unknown {
  const decoded = decodePayloadList(container);

  if (!decoded) {
    return undefined;
  }

  return decoded.length === 1 ? decoded[0] : decoded;
}

function isPayloadMetadataObject(
  value: unknown,
  allowBase64String: boolean,
): boolean {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const entries = Object.entries(value as Record<string, unknown>);

  return (
    entries.length > 0 &&
    entries.every(
      ([, entry]) =>
        entry instanceof Uint8Array ||
        (allowBase64String && typeof entry === "string"),
    )
  );
}

function isRawPayloadObject(
  record: Record<string, unknown>,
  allowBase64String: boolean,
): boolean {
  const keys = Object.keys(record);

  if (
    keys.length === 0 ||
    !keys.every((key) => key === "data" || key === "metadata")
  ) {
    return false;
  }

  if (record.data instanceof Uint8Array) {
    return (
      record.metadata == null || isPayloadMetadataObject(record.metadata, true)
    );
  }

  if (allowBase64String && typeof record.data === "string") {
    return (
      record.metadata == null || isPayloadMetadataObject(record.metadata, true)
    );
  }

  if (record.data == null && record.metadata != null) {
    return isPayloadMetadataObject(record.metadata, allowBase64String);
  }

  return false;
}

type AttributeDecodeMode =
  | "normal"
  | "payload"
  | "payload-map"
  | "user-metadata";

function decodeAttributePayloadsInternal(
  value: unknown,
  mode: AttributeDecodeMode,
): unknown {
  if (value == null || typeof value !== "object") {
    return value;
  }

  if (value instanceof Uint8Array) {
    return toUtf8String(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => decodeAttributePayloadsInternal(item, "normal"));
  }

  const record = value as Record<string, unknown>;

  if (Array.isArray(record.payloads)) {
    return decodePayloads(record as RawPayloads);
  }

  if (mode === "payload-map") {
    return Object.fromEntries(
      Object.entries(record).map(([key, entry]) => [
        key,
        decodeAttributePayloadsInternal(entry, "payload"),
      ]),
    );
  }

  if (isRawPayloadObject(record, mode === "payload")) {
    return decodeSinglePayload(record as RawPayload);
  }

  if (mode === "user-metadata") {
    return Object.fromEntries(
      Object.entries(record).map(([key, entry]) => [
        key,
        decodeAttributePayloadsInternal(
          entry,
          key === "summary" || key === "details" ? "payload" : "normal",
        ),
      ]),
    );
  }

  return Object.fromEntries(
    Object.entries(record).map(([key, entry]) => {
      const nextMode: AttributeDecodeMode =
        key === "encodedAttributes"
          ? "payload"
          : key === "userMetadata"
            ? "user-metadata"
            : key === "fields" || key === "indexedFields" || key === "details"
              ? "payload-map"
              : "normal";

      return [key, decodeAttributePayloadsInternal(entry, nextMode)];
    }),
  );
}

/**
 * Replaces Temporal payloads nested in raw event attributes with their decoded
 * values. Without this, the JSON sent to the browser holds one entry per byte.
 */
export function decodeAttributePayloads(value: unknown): unknown {
  return decodeAttributePayloadsInternal(value, "normal");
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

function decodeFailureInternal(
  failure: RawFailure | null | undefined,
  seen: Set<RawFailure>,
): TemporalFailureInfo | undefined {
  if (!failure || typeof failure !== "object" || seen.has(failure)) {
    return undefined;
  }

  seen.add(failure);

  const encodedCommon = decodeSinglePayload(failure.encodedAttributes);
  const commonRecord =
    isPlainRecord(encodedCommon) &&
    !isEncodedPayloadMarker(encodedCommon) &&
    !isBinaryPayloadMarker(encodedCommon)
      ? encodedCommon
      : undefined;

  const message =
    nonEmptyString(commonRecord?.message) ??
    nonEmptyString(failure.message) ??
    "Unknown failure";
  const stackTrace =
    nonEmptyString(commonRecord?.stack_trace) ??
    nonEmptyString(commonRecord?.stackTrace) ??
    nonEmptyString(failure.stackTrace);
  const source = nonEmptyString(failure.source);
  const type = nonEmptyString(failure.applicationFailureInfo?.type);
  const details = decodePayloads(failure.applicationFailureInfo?.details);
  const retryState = decodeRetryStateEnum(
    failure.activityFailureInfo?.retryState ??
      failure.childWorkflowExecutionFailureInfo?.retryState,
  );
  const timeoutType = decodeTimeoutTypeEnum(
    failure.timeoutFailureInfo?.timeoutType,
  );
  const cause = failure.cause
    ? decodeFailureInternal(failure.cause, seen)
    : undefined;

  return {
    message,
    ...(source ? { source } : {}),
    ...(stackTrace ? { stackTrace } : {}),
    ...(type ? { type } : {}),
    ...(failure.applicationFailureInfo?.nonRetryable === true
      ? { isNonRetryable: true }
      : {}),
    ...(details === undefined ? {} : { details }),
    ...(retryState ? { retryState } : {}),
    ...(timeoutType ? { timeoutType } : {}),
    ...(cause ? { cause } : {}),
  };
}

export function decodeFailure(
  failure: RawFailure | null | undefined,
): TemporalFailureInfo | undefined {
  return decodeFailureInternal(failure, new Set());
}

const NUMERIC_RETRY_STATES: Readonly<Record<number, string>> = {
  1: "IN_PROGRESS",
  2: "NON_RETRYABLE_FAILURE",
  3: "TIMEOUT",
  4: "MAXIMUM_ATTEMPTS_REACHED",
  5: "RETRY_POLICY_NOT_SET",
  6: "INTERNAL_SERVER_ERROR",
  7: "CANCEL_REQUESTED",
};

const NUMERIC_TIMEOUT_TYPES: Readonly<Record<number, string>> = {
  1: "START_TO_CLOSE",
  2: "SCHEDULE_TO_START",
  3: "SCHEDULE_TO_CLOSE",
  4: "HEARTBEAT",
};

const NUMERIC_START_CHILD_FAILED_CAUSES: Readonly<Record<number, string>> = {
  1: "WORKFLOW_ALREADY_EXISTS",
  2: "NAMESPACE_NOT_FOUND",
};

const NUMERIC_WORKFLOW_TASK_FAILED_CAUSES: Readonly<Record<number, string>> = {
  1: "UNHANDLED_COMMAND",
  2: "BAD_SCHEDULE_ACTIVITY_ATTRIBUTES",
  3: "BAD_REQUEST_CANCEL_ACTIVITY_ATTRIBUTES",
  4: "BAD_START_TIMER_ATTRIBUTES",
  5: "BAD_CANCEL_TIMER_ATTRIBUTES",
  6: "BAD_RECORD_MARKER_ATTRIBUTES",
  7: "BAD_COMPLETE_WORKFLOW_EXECUTION_ATTRIBUTES",
  8: "BAD_FAIL_WORKFLOW_EXECUTION_ATTRIBUTES",
  9: "BAD_CANCEL_WORKFLOW_EXECUTION_ATTRIBUTES",
  10: "BAD_REQUEST_CANCEL_EXTERNAL_WORKFLOW_EXECUTION_ATTRIBUTES",
  11: "BAD_CONTINUE_AS_NEW_ATTRIBUTES",
  12: "START_TIMER_DUPLICATE_ID",
  13: "RESET_STICKY_TASK_QUEUE",
  14: "WORKFLOW_WORKER_UNHANDLED_FAILURE",
  15: "BAD_SIGNAL_WORKFLOW_EXECUTION_ATTRIBUTES",
  16: "BAD_START_CHILD_EXECUTION_ATTRIBUTES",
  17: "FORCE_CLOSE_COMMAND",
  18: "FAILOVER_CLOSE_COMMAND",
  19: "BAD_SIGNAL_INPUT_SIZE",
  20: "RESET_WORKFLOW",
  21: "BAD_BINARY",
  22: "SCHEDULE_ACTIVITY_DUPLICATE_ID",
  23: "BAD_SEARCH_ATTRIBUTES",
  24: "NON_DETERMINISTIC_ERROR",
  25: "BAD_MODIFY_WORKFLOW_PROPERTIES_ATTRIBUTES",
  26: "PENDING_CHILD_WORKFLOWS_LIMIT_EXCEEDED",
  27: "PENDING_ACTIVITIES_LIMIT_EXCEEDED",
  28: "PENDING_SIGNALS_LIMIT_EXCEEDED",
  29: "PENDING_REQUEST_CANCEL_LIMIT_EXCEEDED",
  30: "BAD_UPDATE_WORKFLOW_EXECUTION_MESSAGE",
  31: "UNHANDLED_UPDATE",
  32: "BAD_SCHEDULE_NEXUS_OPERATION_ATTRIBUTES",
  33: "PENDING_NEXUS_OPERATIONS_LIMIT_EXCEEDED",
  34: "BAD_REQUEST_CANCEL_NEXUS_OPERATION_ATTRIBUTES",
  35: "FEATURE_DISABLED",
  36: "GRPC_MESSAGE_TOO_LARGE",
  37: "PAYLOADS_TOO_LARGE",
  38: "EXTERNAL_STORAGE_FAILURE",
  39: "WORKFLOW_PAUSE_REQUESTED_BEFORE_TASK_STARTED",
  40: "REQUEST_TOO_LARGE",
};

const NUMERIC_ENUM_MAPS: Readonly<
  Record<string, Readonly<Record<number, string>>>
> = {
  RETRY_STATE_: NUMERIC_RETRY_STATES,
  START_CHILD_WORKFLOW_EXECUTION_FAILED_CAUSE_:
    NUMERIC_START_CHILD_FAILED_CAUSES,
  TIMEOUT_TYPE_: NUMERIC_TIMEOUT_TYPES,
  WORKFLOW_TASK_FAILED_CAUSE_: NUMERIC_WORKFLOW_TASK_FAILED_CAUSES,
};

function decodeRetryStateEnum(value: unknown): string | undefined {
  return enumName(value, "RETRY_STATE_", NUMERIC_RETRY_STATES);
}

function decodeTimeoutTypeEnum(value: unknown): string | undefined {
  return enumName(value, "TIMEOUT_TYPE_", NUMERIC_TIMEOUT_TYPES);
}

/**
 * An enum value of the API without its prefix, or undefined when it is not
 * set: `NON_RETRYABLE_FAILURE` for `RETRY_STATE_NON_RETRYABLE_FAILURE` or `2`.
 */
export function enumName(
  value: unknown,
  prefix: string,
  numericMap?: Readonly<Record<number, string>>,
): string | undefined {
  if (typeof value === "number") {
    if (value === 0 || !Number.isInteger(value)) {
      return undefined;
    }
    const table =
      numericMap ??
      (Object.hasOwn(NUMERIC_ENUM_MAPS, prefix)
        ? NUMERIC_ENUM_MAPS[prefix]
        : undefined);
    return table && Object.hasOwn(table, value) ? table[value] : undefined;
  }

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
 * `workflowExecutionExpirationTime` and the run's deadline distinguish them
 * when possible; when the evidence is ambiguous, a generic timeout is reported.
 */
function workflowTimeoutFailure(args: {
  closeMs: number;
  elapsedMs: number;
  executionExpirationMs?: number;
  executionTimeoutMs: number;
  runTimeoutMs: number;
  startMs: number;
}): TemporalFailureInfo {
  const {
    closeMs,
    elapsedMs,
    executionExpirationMs,
    executionTimeoutMs,
    runTimeoutMs,
    startMs,
  } = args;
  const runTimeoutFailure = (): TemporalFailureInfo => ({
    message: `The run did not close within ${formatTimerLength(runTimeoutMs)}.`,
    type: "Workflow Run Timeout",
  });
  const executionTimeoutFailure = (): TemporalFailureInfo => ({
    message: `The Workflow did not close within ${formatTimerLength(executionTimeoutMs)}, counted from its first run.`,
    type: "Workflow Execution Timeout",
  });
  const genericTimeoutFailure = (): TemporalFailureInfo => ({
    message: "The run did not close in time.",
    type: "Workflow Timeout",
  });

  const toleranceMs = 1_000;

  if (
    runTimeoutMs > 0 &&
    executionTimeoutMs === 0 &&
    executionExpirationMs === undefined
  ) {
    return runTimeoutFailure();
  }

  if (runTimeoutMs === 0 && executionTimeoutMs > 0) {
    return executionTimeoutFailure();
  }

  if (runTimeoutMs === 0 && executionTimeoutMs === 0) {
    return genericTimeoutFailure();
  }

  const runDeadlineMs = startMs + runTimeoutMs;

  if (executionExpirationMs !== undefined) {
    // Execution chain deadline came before this run's deadline and the run closed before its own deadline.
    if (executionExpirationMs < runDeadlineMs && closeMs < runDeadlineMs) {
      return executionTimeoutMs > 0
        ? executionTimeoutFailure()
        : genericTimeoutFailure();
    }

    // Run deadline came clearly before the execution expiration and fired before it.
    if (
      runDeadlineMs < executionExpirationMs - toleranceMs &&
      closeMs >= runDeadlineMs - toleranceMs &&
      closeMs < executionExpirationMs - toleranceMs
    ) {
      return runTimeoutFailure();
    }

    return genericTimeoutFailure();
  }

  // Both runTimeoutMs and executionTimeoutMs are positive without an explicit expiration timestamp.
  if (elapsedMs < runTimeoutMs - toleranceMs) {
    return executionTimeoutFailure();
  }

  return genericTimeoutFailure();
}

const TERMINAL_WORKFLOW_STATUSES = new Set<TemporalWorkflowStatus>([
  "Canceled",
  "Completed",
  "ContinuedAsNew",
  "Failed",
  "Terminated",
  "TimedOut",
]);

function pendingMatchesActivitySpan(
  pending: TemporalPendingActivity,
  span: TemporalGroupedSpan,
  hasEarlierClosed: boolean,
): boolean {
  if (
    pending.scheduledEventId !== undefined &&
    pending.scheduledEventId !== span.startedEventId
  ) {
    return false;
  }

  if (pending.activityType && pending.activityType !== span.label) {
    return false;
  }

  if (
    pending.taskQueue &&
    span.taskQueue &&
    pending.taskQueue !== span.taskQueue
  ) {
    return false;
  }

  const spanScheduledMs = Date.parse(span.timestamp);
  const pendingScheduledMs = pending.scheduledTime
    ? Date.parse(pending.scheduledTime)
    : Number.NaN;

  if (Number.isFinite(spanScheduledMs)) {
    const pendingTimes = [
      pendingScheduledMs,
      pending.lastStartedTime
        ? Date.parse(pending.lastStartedTime)
        : Number.NaN,
      pending.lastAttemptCompleteTime
        ? Date.parse(pending.lastAttemptCompleteTime)
        : Number.NaN,
    ];

    for (const ts of pendingTimes) {
      if (Number.isFinite(ts) && ts < spanScheduledMs) {
        return false;
      }
    }
  }

  if (hasEarlierClosed) {
    if (pending.scheduledEventId === span.startedEventId) {
      return true;
    }

    return (
      Number.isFinite(spanScheduledMs) &&
      Number.isFinite(pendingScheduledMs) &&
      pendingScheduledMs >= spanScheduledMs
    );
  }

  return true;
}

/**
 * Converts a workflow execution + raw Temporal history events into structured
 * grouped spans, normalized raw events, decoded input/result/failure, and
 * timeline bounds suitable for Prisma Studio's Execution Debugger.
 */
export function buildExecutionDetail(args: {
  execution: TemporalWorkflowExecution;
  historyTailIncluded?: boolean;
  historyTruncated?: boolean;
  nowMs?: number;
  rawEvents: Record<string, unknown>[];
}): TemporalExecutionDetail {
  const {
    execution,
    historyTailIncluded = false,
    historyTruncated = false,
    rawEvents,
    nowMs = Date.now(),
  } = args;
  let historyCloseStatus: TemporalWorkflowStatus | undefined;
  let historyCloseTime: string | undefined;

  for (let i = rawEvents.length - 1; i >= 0; i -= 1) {
    const raw = rawEvents[i]!;
    const { attrKey } = extractEventAttributes(raw);
    const eventType = normalizeEventTypeName(
      eventTypeFromAttrKey(attrKey, raw.eventType),
    );

    if (Object.hasOwn(CLOSE_EVENT_STATUS, eventType)) {
      historyCloseStatus = CLOSE_EVENT_STATUS[eventType];
      historyCloseTime = decodeTimestampIso(raw.eventTime);
      break;
    }
  }

  const parsedStartMs = Date.parse(execution.startTime);
  const startMs = Number.isFinite(parsedStartMs) ? parsedStartMs : nowMs;
  const reconciledStatus =
    !TERMINAL_WORKFLOW_STATUSES.has(execution.status) && historyCloseStatus
      ? historyCloseStatus
      : execution.status;
  const reconciledCloseTime =
    execution.closeTime ??
    (TERMINAL_WORKFLOW_STATUSES.has(reconciledStatus)
      ? historyCloseTime
      : undefined);
  const parsedCloseMs = reconciledCloseTime
    ? Date.parse(reconciledCloseTime)
    : Number.NaN;
  const closeMs = Number.isFinite(parsedCloseMs) ? parsedCloseMs : nowMs;
  const totalDurationMs = Math.max(1, closeMs - startMs);
  const reconciledDurationMs =
    reconciledCloseTime !== execution.closeTime &&
    Number.isFinite(parsedStartMs) &&
    Number.isFinite(parsedCloseMs)
      ? Math.max(0, parsedCloseMs - parsedStartMs)
      : execution.durationMs;
  const reconciledFromOpen =
    !TERMINAL_WORKFLOW_STATUSES.has(execution.status) &&
    TERMINAL_WORKFLOW_STATUSES.has(reconciledStatus);
  const resolvedExecution: TemporalWorkflowExecution =
    reconciledStatus !== execution.status ||
    reconciledCloseTime !== execution.closeTime ||
    reconciledDurationMs !== execution.durationMs
      ? {
          ...execution,
          ...(reconciledCloseTime ? { closeTime: reconciledCloseTime } : {}),
          durationMs: reconciledDurationMs,
          ...(reconciledFromOpen ? { pendingActivities: undefined } : {}),
          status: reconciledStatus,
        }
      : execution;

  const isClosed =
    TERMINAL_WORKFLOW_STATUSES.has(resolvedExecution.status) ||
    historyCloseStatus !== undefined;

  // Pre-scan Workflow Task lifecycle and event-ID contiguity so historical WFT
  // failures do not inherit a later pending task's attempt and truncated
  // histories only surface a failure proven to remain active at the tip.
  let lastWftCompletedEventId = 0;
  let lastWftFailedEventId = 0;
  let tailStartEventId = 0;
  let prevLoadedEventId = 0;
  const wftScheduledByEventId = new Map<
    number,
    { attempt?: number; eventTime?: string }
  >();

  for (const raw of rawEvents) {
    const id = toNumericId(raw.eventId);
    if (id > 0) {
      if (prevLoadedEventId === 0 || id > prevLoadedEventId + 1) {
        tailStartEventId = id;
      }
      prevLoadedEventId = id;
    }
    const { attributes: preAttrs, attrKey: preAttrKey } =
      extractEventAttributes(raw);
    const preType = normalizeEventTypeName(
      eventTypeFromAttrKey(preAttrKey, raw.eventType),
    );
    if (preType === "WorkflowTaskScheduled" && id > 0) {
      const attempt = toNumericId(preAttrs.attempt);
      wftScheduledByEventId.set(id, {
        ...(attempt > 0 ? { attempt } : {}),
        eventTime: decodeTimestampIso(raw.eventTime),
      });
    } else if (
      preType === "WorkflowTaskCompleted" &&
      id > lastWftCompletedEventId
    ) {
      lastWftCompletedEventId = id;
    } else if (
      (preType === "WorkflowTaskFailed" ||
        preType === "WorkflowTaskTimedOut") &&
      id > lastWftFailedEventId
    ) {
      lastWftFailedEventId = id;
    }
  }

  const hasUnloadedEventsAfter = (evtId: number): boolean => {
    if (!historyTruncated) {
      return false;
    }
    if (!historyTailIncluded) {
      return true;
    }
    if (tailStartEventId > 0 && evtId < tailStartEventId) {
      return true;
    }
    return false;
  };

  let workflowInput: unknown;
  let workflowInputArgs: unknown[] | undefined;
  let workflowResult: unknown;
  let workflowFailure: TemporalFailureInfo | undefined;
  let workflowSummary: string | undefined;
  let workflowDetails: string | undefined;
  let workflowTaskFailure: TemporalWorkflowTaskFailure | undefined;
  let lastCompletedBuildId: string | undefined;
  let contiguousCompletedBuildId: string | undefined;
  let prevEventId = 0;
  let runTimeoutMs = 0;
  let executionTimeoutMs = 0;
  let executionExpirationMs: number | undefined;
  let taskTimeoutMs = 0;
  const chain: TemporalRunChain = {};

  const normalizedRawEvents: TemporalHistoryEvent[] = [];
  const spans: TemporalGroupedSpan[] = [];

  const activityByScheduledId = new Map<number, TemporalGroupedSpan>();
  const closedActivityIds = new Set<string>();
  const timerByStartedId = new Map<number, TemporalGroupedSpan>();
  const childByInitiatedId = new Map<number, TemporalGroupedSpan>();
  const updateByAcceptedId = new Map<number, TemporalGroupedSpan>();

  for (const raw of rawEvents) {
    const eventId = toNumericId(raw.eventId);
    if (eventId > 0) {
      if (historyTruncated && prevEventId > 0 && eventId > prevEventId + 1) {
        contiguousCompletedBuildId = undefined;
      }
      prevEventId = eventId;
    }
    const eventTime = decodeTimestampIso(raw.eventTime) ?? execution.startTime;
    const parsedEventMs = Date.parse(eventTime);
    const eventMs = Number.isFinite(parsedEventMs) ? parsedEventMs : startMs;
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
      const inputPayloads = attributes.input as RawPayloads | undefined;
      workflowInputArgs = decodePayloadList(inputPayloads);
      workflowInput =
        workflowInputArgs === undefined
          ? undefined
          : workflowInputArgs.length === 1
            ? workflowInputArgs[0]
            : workflowInputArgs;
      workflowSummary = readUserMetadata(raw, "summary");
      workflowDetails = readUserMetadata(raw, "details");
      chain.previousRunId = nonEmptyString(attributes.continuedExecutionRunId);
      chain.firstRunId = nonEmptyString(attributes.firstExecutionRunId);
      runTimeoutMs = durationToMs(attributes.workflowRunTimeout) ?? 0;
      executionTimeoutMs =
        durationToMs(attributes.workflowExecutionTimeout) ?? 0;
      const expirationIso = decodeTimestampIso(
        attributes.workflowExecutionExpirationTime,
      );
      const parsedExpirationMs = expirationIso
        ? Date.parse(expirationIso)
        : Number.NaN;
      executionExpirationMs = Number.isFinite(parsedExpirationMs)
        ? parsedExpirationMs
        : undefined;
      taskTimeoutMs = durationToMs(attributes.workflowTaskTimeout) ?? 0;
    } else if (eventType === "WorkflowTaskCompleted") {
      // A completed Workflow Task means any prior WFT failure/timeout was resolved.
      workflowTaskFailure = undefined;
      const workerVersion = attributes.workerVersion as
        | { buildId?: string }
        | undefined;
      const deploymentVersion = attributes.deploymentVersion as
        | { buildId?: string }
        | undefined;
      const buildId =
        nonEmptyString(workerVersion?.buildId) ??
        nonEmptyString(deploymentVersion?.buildId) ??
        nonEmptyString(attributes.binaryChecksum);
      if (buildId) {
        lastCompletedBuildId = buildId;
        contiguousCompletedBuildId = buildId;
      }
    } else if (
      eventType === "WorkflowTaskFailed" ||
      eventType === "WorkflowTaskTimedOut"
    ) {
      const isTimeout = eventType === "WorkflowTaskTimedOut";
      const cause = isTimeout
        ? `TIMEOUT_${decodeTimeoutTypeEnum(attributes.timeoutType) ?? "START_TO_CLOSE"}`
        : (enumName(attributes.cause, "WORKFLOW_TASK_FAILED_CAUSE_") ??
          "WORKFLOW_WORKER_UNHANDLED_FAILURE");
      const decoded = isTimeout
        ? {
            message: `Workflow Task timed out (${cause.replace(/^TIMEOUT_/, "")})`,
            timeoutType: cause.replace(/^TIMEOUT_/, ""),
            type: "WorkflowTaskTimedOut",
          }
        : decodeFailure(attributes.failure as RawFailure | undefined);
      const workerVersion = attributes.workerVersion as
        | { buildId?: string }
        | undefined;
      const deploymentVersion = attributes.deploymentVersion as
        | { buildId?: string }
        | undefined;
      const workerBuildId =
        nonEmptyString(workerVersion?.buildId) ??
        nonEmptyString(deploymentVersion?.buildId) ??
        nonEmptyString(attributes.binaryChecksum);
      const identity = nonEmptyString(attributes.identity);
      const scheduledEventId = toNumericId(attributes.scheduledEventId);
      const failureText = [decoded?.message, decoded?.stackTrace]
        .filter(Boolean)
        .join("\n");
      const eventRefMatch =
        /(?:HistoryEvent\(id=|event[ _]id[=:# ]+|EventId[=:# ]+)(\d+)/i.exec(
          failureText,
        );
      const referencedEventId = eventRefMatch
        ? Number(eventRefMatch[1])
        : scheduledEventId > 0
          ? scheduledEventId
          : undefined;
      // Skip internal ForceCloseCommand/UnhandledCommand/ResetWorkflow noise unless
      // this specific Workflow Task is retrying (attempt >= 2). Only correlate the
      // current `pendingWorkflowTask` when this event is the active unresolved
      // failure at the tip of an open run, never for recovered historical tasks.
      const isTransientControl =
        cause === "UNHANDLED_COMMAND" ||
        cause === "FORCE_CLOSE_COMMAND" ||
        cause === "RESET_WORKFLOW";
      const scheduledInfo =
        scheduledEventId > 0
          ? wftScheduledByEventId.get(scheduledEventId)
          : undefined;
      const scheduledAttempt =
        scheduledInfo?.attempt && scheduledInfo.attempt > 0
          ? scheduledInfo.attempt
          : undefined;
      const pendingWft = execution.pendingWorkflowTask;
      const pendingOriginalMs = pendingWft?.originalScheduledTime
        ? Date.parse(pendingWft.originalScheduledTime)
        : Number.NaN;
      const scheduledEventMs = scheduledInfo?.eventTime
        ? Date.parse(scheduledInfo.eventTime)
        : Number.NaN;
      const pendingTimeCompatible =
        !Number.isFinite(pendingOriginalMs) ||
        (Number.isFinite(scheduledEventMs)
          ? pendingOriginalMs === scheduledEventMs
          : pendingOriginalMs <= eventMs);
      const isActivePendingTask =
        !isClosed &&
        pendingWft !== undefined &&
        eventId === lastWftFailedEventId &&
        lastWftCompletedEventId < eventId &&
        !hasUnloadedEventsAfter(eventId) &&
        pendingTimeCompatible;
      const taskAttempt = isActivePendingTask
        ? Math.max(scheduledAttempt ?? 1, pendingWft.attempt)
        : scheduledAttempt;
      if (!isTransientControl || (taskAttempt ?? 1) >= 2) {
        workflowTaskFailure = {
          cause,
          eventId,
          eventTime,
          ...(decoded ? { failure: decoded } : {}),
          ...(identity ? { identity } : {}),
          ...(contiguousCompletedBuildId
            ? { previousBuildId: contiguousCompletedBuildId }
            : {}),
          ...(referencedEventId !== undefined ? { referencedEventId } : {}),
          ...(workerBuildId ? { workerBuildId } : {}),
        };
        spans.push({
          attempt:
            taskAttempt !== undefined && taskAttempt >= 2
              ? taskAttempt
              : undefined,
          closedEventId: eventId,
          durationMs: 1,
          error: decoded ?? {
            message: `Workflow Task failed (${cause})`,
            type: cause,
          },
          eventIds:
            scheduledEventId > 0 && scheduledEventId !== eventId
              ? [scheduledEventId, eventId]
              : [eventId],
          id: `wft-${eventId}`,
          kind: "workflow-task",
          label: isTimeout
            ? "Workflow Task Timed Out"
            : cause === "NON_DETERMINISTIC_ERROR"
              ? "Non-Determinism Error"
              : "Workflow Task Failed",
          startOffsetMs: offsetMs,
          startedEventId: eventId,
          status: isTimeout ? "timed-out" : "failed",
          summary: decoded?.message ?? cause,
          timestamp: eventTime,
        });
      }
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
          closeMs: eventMs,
          elapsedMs: offsetMs,
          executionExpirationMs,
          executionTimeoutMs,
          runTimeoutMs,
          startMs,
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
        const attempt = toNumericId(attributes.attempt);
        if (attempt > 0) {
          span.attempt = attempt;
        }
        const effectiveAttempt = attempt > 0 ? attempt : (span.attempt ?? 1);
        if (effectiveAttempt === 1) {
          span.queueWaitMs = Math.max(0, offsetMs - span.startOffsetMs);
        } else {
          const attemptScheduledIso = decodeTimestampIso(
            attributes.scheduledTime,
          );
          const attemptScheduledMs = attemptScheduledIso
            ? Date.parse(attemptScheduledIso)
            : Number.NaN;
          if (Number.isFinite(attemptScheduledMs)) {
            span.queueWaitMs = Math.max(0, eventMs - attemptScheduledMs);
          } else {
            delete span.queueWaitMs;
          }
        }
        const lastFailure = decodeFailure(
          attributes.lastFailure as RawFailure | undefined,
        );
        if (lastFailure) {
          span.lastFailure = lastFailure;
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
        if (span.activityId) {
          closedActivityIds.add(span.activityId);
        }
        if (eventType === "ActivityTaskCompleted") {
          span.status = "completed";
          delete span.error;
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
        span.summary = eventType === "TimerFired" ? "Fired" : "Canceled";
      }
    } else if (eventType === "StartChildWorkflowExecutionInitiated") {
      const childType =
        (attributes.workflowType as { name?: string } | undefined)?.name ??
        "ChildWorkflow";
      const childWfId =
        typeof attributes.workflowId === "string" ? attributes.workflowId : "";
      const childNamespace = nonEmptyString(attributes.namespace);
      const input = decodePayloads(attributes.input as RawPayloads | undefined);
      const span: TemporalGroupedSpan = {
        ...(childNamespace ? { childNamespace } : {}),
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
        const childNamespace = nonEmptyString(attributes.namespace);
        if (childNamespace) {
          span.childNamespace = childNamespace;
        }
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
          (typeof attributes.cause === "number" && attributes.cause > 0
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
        } else if (eventType === "ChildWorkflowExecutionTerminated") {
          span.status = "terminated";
          span.summary = "Child workflow terminated";
        } else {
          span.status = "canceled";
          span.summary = "Child workflow canceled";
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
        durationMs: Math.max(1, totalDurationMs - offsetMs),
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

  // On truncated histories, omit `workflowTaskFailure` unless the loaded events
  // prove no unloaded gap or tail exists after it that could have recovered it.
  if (
    workflowTaskFailure &&
    hasUnloadedEventsAfter(workflowTaskFailure.eventId)
  ) {
    workflowTaskFailure = undefined;
  }

  // Merge live pending activity state (retries, last failure, next attempt countdown)
  const pendingByActivityId = new Map<string, TemporalPendingActivity>();
  if (!isClosed) {
    for (const pending of execution.pendingActivities ?? []) {
      pendingByActivityId.set(pending.activityId, pending);
    }
  }

  for (const span of spans) {
    if (
      span.kind === "activity" &&
      span.status === "running" &&
      span.activityId
    ) {
      span.durationMs = Math.max(1, totalDurationMs - span.startOffsetMs);
      if (isClosed) {
        continue;
      }
      const pending = pendingByActivityId.get(span.activityId);
      if (
        pending &&
        pendingMatchesActivitySpan(
          pending,
          span,
          closedActivityIds.has(span.activityId),
        )
      ) {
        span.attempt = Math.max(span.attempt ?? 1, pending.attempt);
        span.nextAttemptScheduleTime = pending.nextAttemptScheduleTime;
        if (pending.lastFailure) {
          span.status = pending.state === "Started" ? "running" : "retrying";
          span.error = pending.lastFailure;
          span.lastFailure = pending.lastFailure;
          span.summary = `Attempt ${pending.attempt}${pending.maximumAttempts > 0 ? `/${pending.maximumAttempts}` : ""} · ${pending.lastFailure.message}`;
        }
      }
    }
  }

  // A run that closes drops its open Timers, Activities and Updates. A Child Workflow may live on.
  if (isClosed) {
    for (const span of spans) {
      if (
        (span.status === "running" || span.status === "retrying") &&
        (span.kind === "timer" ||
          span.kind === "activity" ||
          span.kind === "update")
      ) {
        delete span.nextAttemptScheduleTime;
        if (historyTruncated) {
          span.status = "unknown";
          span.summary = "Outcome unknown (history truncated)";
        } else {
          span.status = "canceled";
          span.summary = "Open when the run closed";
        }
      }
    }
  }

  const timeouts: TemporalExecutionTimeouts | undefined =
    executionTimeoutMs > 0 || runTimeoutMs > 0 || taskTimeoutMs > 0
      ? {
          ...(executionTimeoutMs > 0
            ? { executionTimeoutSeconds: Math.round(executionTimeoutMs / 1000) }
            : {}),
          ...(runTimeoutMs > 0
            ? { runTimeoutSeconds: Math.round(runTimeoutMs / 1000) }
            : {}),
          ...(taskTimeoutMs > 0
            ? { taskTimeoutSeconds: Math.round(taskTimeoutMs / 1000) }
            : {}),
        }
      : undefined;

  return {
    chain,
    ...(workflowDetails ? { details: workflowDetails } : {}),
    execution: resolvedExecution,
    ...(workflowFailure ? { failure: workflowFailure } : {}),
    ...(historyTailIncluded ? { historyTailIncluded: true } : {}),
    ...(historyTruncated ? { historyTruncated: true } : {}),
    ...(workflowInput !== undefined ? { input: workflowInput } : {}),
    ...(workflowInputArgs !== undefined
      ? { inputArgs: workflowInputArgs }
      : {}),
    rawEvents: normalizedRawEvents,
    rawHistoryJson: { events: rawEvents },
    ...(workflowResult !== undefined ? { result: workflowResult } : {}),
    spans,
    ...(workflowSummary ? { summary: workflowSummary } : {}),
    ...(timeouts ? { timeouts } : {}),
    totalDurationMs,
    ...(lastCompletedBuildId ? { workerBuildId: lastCompletedBuildId } : {}),
    ...(workflowTaskFailure ? { workflowTaskFailure } : {}),
  };
}

interface SecondsAndNanos {
  nanos?: number;
  seconds?: number | string;
}

function isProtoIntegerScalar(value: unknown): value is number | string {
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value === "string") {
    return /^-?\d+$/.test(value.trim());
  }
  return false;
}

function isSecondsAndNanos(value: unknown): value is SecondsAndNanos {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);

  if (
    keys.length === 0 ||
    !keys.every((key) => key === "seconds" || key === "nanos")
  ) {
    return false;
  }

  if (record.seconds !== undefined && !isProtoIntegerScalar(record.seconds)) {
    return false;
  }

  if (record.nanos !== undefined && !isProtoIntegerScalar(record.nanos)) {
    return false;
  }

  return true;
}

function formatProtoDuration(
  rawSeconds: number | string,
  rawNanos: number | string,
): string {
  const secs =
    typeof rawSeconds === "string"
      ? /^-?\d+$/.test(rawSeconds.trim())
        ? BigInt(rawSeconds.trim())
        : 0n
      : Number.isFinite(rawSeconds)
        ? BigInt(Math.trunc(rawSeconds))
        : 0n;
  const nanos =
    typeof rawNanos === "string"
      ? /^-?\d+$/.test(rawNanos.trim())
        ? BigInt(rawNanos.trim())
        : 0n
      : Number.isFinite(rawNanos)
        ? BigInt(Math.trunc(rawNanos))
        : 0n;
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

/** Declared protobuf `google.protobuf.Timestamp` fields in Temporal history events. */
const PROTO_TIMESTAMP_FIELDS = new Set([
  "actualTime",
  "closeTime",
  "completeTime",
  "createTime",
  "createdTime",
  "currentAttemptScheduledTime",
  "earliestTime",
  "emitTime",
  "endTime",
  "eventTime",
  "executionExpirationTime",
  "executionTime",
  "expirationTime",
  "expireTime",
  "expiredTime",
  "expiryTime",
  "fastForwardTargetTime",
  "finishedTime",
  "heartbeatTime",
  "lastAttemptCompleteTime",
  "lastHeartbeatTime",
  "lastResetTime",
  "lastStartedTime",
  "nextAttemptScheduleTime",
  "originalScheduledTime",
  "originalScheduleTime",
  "originalStartTime",
  "pauseTime",
  "pausedTime",
  "previousStartedTime",
  "requestDeadline",
  "requestedTime",
  "runExpirationTime",
  "scheduleTime",
  "scheduledTime",
  "startTime",
  "startedTime",
  "targetTime",
  "time",
  "timestamp",
  "updateTime",
  "wallClockTime",
  "workflowExecutionExpirationTime",
]);

/** Declared protobuf `google.protobuf.Duration` fields in Temporal history events. */
const PROTO_DURATION_FIELDS = new Set([
  "backoff",
  "backoffDuration",
  "backoffStartInterval",
  "catchupWindow",
  "cronScheduleToScheduleInterval",
  "currentRetryInterval",
  "defaultWorkflowTaskTimeout",
  "duration",
  "executionDuration",
  "fastForwardDuration",
  "firstWorkflowTaskBackoff",
  "heartbeatTimeout",
  "initialInterval",
  "initialSkippedDuration",
  "interval",
  "jitter",
  "localRetryThreshold",
  "maximumInterval",
  "newWorkflowExecutionTimeout",
  "newWorkflowRunTimeout",
  "newWorkflowTaskTimeout",
  "nextRetryDelay",
  "scheduleToCloseTimeout",
  "scheduleToStartTimeout",
  "startDelay",
  "startToCloseTimeout",
  "startToFireTimeout",
  "totalDuration",
  "workflowExecutionRetentionPeriod",
  "workflowExecutionRetentionTtl",
  "workflowExecutionTimeout",
  "workflowRunTimeout",
  "workflowStartDelay",
  "workflowTaskTimeout",
]);

/** Protobuf map fields whose keys are user-defined and must not be interpreted as schema fields. */
const PROTO_MAP_FIELDS = new Set([
  "callbackHeader",
  "details",
  "fields",
  "indexedFields",
  "metadata",
  "nexusHeader",
]);

/** Callback container field names whose `nexus.header` child is a `map<string, string>`. */
const NEXUS_CALLBACK_CONTAINERS = new Set([
  "attachedCompletionCallbacks",
  "callback",
  "callbacks",
  "completionCallbacks",
]);

function isProtoMapField(
  key: string,
  parentKey: string,
  grandparentKey = "",
): boolean {
  if (PROTO_MAP_FIELDS.has(key)) {
    return true;
  }

  // `Callback.Nexus.header` (`completionCallbacks[].nexus.header`,
  // `attachedCompletionCallbacks[].nexus.header`, `callbacks[].nexus.header`,
  // `callback.nexus.header`) is a `map<string, string>`, unlike Temporal's
  // separate `Header` message.
  return (
    key === "header" &&
    parentKey === "nexus" &&
    NEXUS_CALLBACK_CONTAINERS.has(grandparentKey)
  );
}

/**
 * Rewrites the timestamps and durations of protobuf.js JSON into the proto3
 * JSON form (`2026-11-23T04:05:09.123456789Z`, `12.5s`), which is what the
 * SDKs' history replayers and `temporal workflow replay` read. Only fields
 * declared as protobuf Timestamp or Duration are converted; map entries such
 * as `memo.fields` are preserved verbatim.
 */
export function toProto3Json(
  value: unknown,
  key = "",
  isMapEntry = false,
  parentKey = "",
  grandparentKey = "",
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) =>
      toProto3Json(item, key, isMapEntry, parentKey, grandparentKey),
    );
  }

  if (!isMapEntry && PROTO_DURATION_FIELDS.has(key)) {
    // protobuf.js drops the fields of a zero Duration, which leaves `{}`.
    if (
      value != null &&
      typeof value === "object" &&
      Object.keys(value).length === 0
    ) {
      return "0s";
    }

    if (isSecondsAndNanos(value)) {
      return formatProtoDuration(value.seconds ?? 0, value.nanos ?? 0);
    }
  }

  if (
    !isMapEntry &&
    PROTO_TIMESTAMP_FIELDS.has(key) &&
    isSecondsAndNanos(value)
  ) {
    const rawSeconds = value.seconds ?? 0;
    const rawNanos = Number(value.nanos ?? 0);
    const seconds = Number(rawSeconds);

    if (Number.isFinite(seconds) && Number.isFinite(rawNanos)) {
      const fraction =
        rawNanos > 0 ? `.${String(Math.trunc(rawNanos)).padStart(9, "0")}` : "";

      return `${new Date(seconds * 1000).toISOString().slice(0, 19)}${fraction}Z`;
    }
  }

  if (value != null && typeof value === "object") {
    const childIsMapEntry =
      !isMapEntry && isProtoMapField(key, parentKey, grandparentKey);
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [
        name,
        toProto3Json(entry, name, childIsMapEntry, key, parentKey),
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

function snakeToCamel(key: string): string {
  if (!/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(key)) {
    return key;
  }

  return key.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

/**
 * Normalizes snake_case protobuf schema field names in imported ProtoJSON
 * history events to lowerCamelCase while preserving user-defined keys inside
 * map fields (`fields`, `indexedFields`, `metadata`, `details`, headers).
 */
function normalizeProtoFieldNames(
  value: unknown,
  preserveMapKeys = false,
  parentKey = "",
  grandparentKey = "",
): unknown {
  if (
    value == null ||
    typeof value !== "object" ||
    value instanceof Uint8Array
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) =>
      normalizeProtoFieldNames(item, false, parentKey, grandparentKey),
    );
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([rawKey, entry]) => {
      const key = preserveMapKeys ? rawKey : snakeToCamel(rawKey);
      const nextPreserveMapKeys =
        !preserveMapKeys && isProtoMapField(key, parentKey, grandparentKey);

      return [
        key,
        normalizeProtoFieldNames(entry, nextPreserveMapKeys, key, parentKey),
      ];
    }),
  );
}

function hasEventIdGap(events: readonly Record<string, unknown>[]): boolean {
  let prevId: number | undefined;

  for (const evt of events) {
    const id = toNumericId(evt.eventId);

    if (id > 0) {
      if (prevId === undefined) {
        if (id > 1) {
          return true;
        }
      } else if (id > prevId + 1) {
        return true;
      }
      prevId = id;
    }
  }

  return false;
}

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
  const rawEventsList = (
    Array.isArray(container) ? container : (container?.events ?? [])
  ) as Record<string, unknown>[];

  if (!Array.isArray(rawEventsList) || rawEventsList.length === 0) {
    throw new Error("The file holds no history events.");
  }

  const normalizedEvents = rawEventsList.map(
    (evt) => normalizeProtoFieldNames(evt) as Record<string, unknown>,
  );

  // Order chronologically by eventId so reversed histories (e.g. --reverse) import cleanly.
  const events = [...normalizedEvents].sort(
    (a, b) => toNumericId(a.eventId) - toNumericId(b.eventId),
  );
  const historyTruncated = hasEventIdGap(events);

  const first = events[0]!;
  const last = events.at(-1)!;
  const started = (first.workflowExecutionStartedEventAttributes ?? {}) as {
    memo?: { fields?: Record<string, RawPayload> | null } | null;
    originalExecutionRunId?: string;
    searchAttributes?: {
      indexedFields?: Record<string, RawPayload> | null;
    } | null;
    taskQueue?: { name?: string };
    workflowId?: string;
    workflowType?: { name?: string };
  };

  let resetRunId: string | undefined;
  for (const evt of events) {
    const { attributes, attrKey } = extractEventAttributes(evt);
    const evtType = normalizeEventTypeName(
      eventTypeFromAttrKey(attrKey, evt.eventType),
    );
    if (evtType === "WorkflowTaskFailed") {
      const candidate = nonEmptyString(attributes.newRunId);
      if (candidate) {
        resetRunId = candidate;
      }
    }
  }

  const lastType = normalizeEventTypeName(
    eventTypeFromAttrKey(extractEventAttributes(last).attrKey, last.eventType),
  );
  const status = CLOSE_EVENT_STATUS[lastType] ?? "Running";
  const startTime =
    decodeTimestampIso(first.eventTime) ?? new Date().toISOString();
  const lastTime = decodeTimestampIso(last.eventTime) ?? startTime;
  const parsedStartMs = Date.parse(startTime);
  const parsedLastMs = Date.parse(lastTime);
  const durationMs =
    Number.isFinite(parsedStartMs) && Number.isFinite(parsedLastMs)
      ? Math.max(0, parsedLastMs - parsedStartMs)
      : 0;
  const execution: TemporalWorkflowExecution = {
    ...(status === "Running" ? {} : { closeTime: lastTime }),
    durationMs,
    historyLength: events.length,
    historySizeBytes: UTF8_ENCODER.encode(JSON.stringify(events)).byteLength,
    memo: decodePayloadMap(started.memo?.fields),
    namespace: "",
    runId: resetRunId ?? nonEmptyString(started.originalExecutionRunId) ?? "",
    searchAttributes: decodePayloadMap(started.searchAttributes?.indexedFields),
    startTime,
    status,
    taskQueue: started.taskQueue?.name ?? "",
    workflowId: started.workflowId || args.workflowId,
    workflowType: started.workflowType?.name ?? "Unknown",
  };

  // A run that is still open in the file ends where the file ends.
  return buildExecutionDetail({
    execution,
    historyTruncated,
    nowMs: Number.isFinite(parsedLastMs) ? parsedLastMs : Date.now(),
    rawEvents: events,
  });
}
