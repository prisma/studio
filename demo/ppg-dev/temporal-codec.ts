/**
 * Client for a Temporal Codec Server: the HTTP service an application runs so
 * that tools can read payloads its Workers compress or encrypt. The protocol is
 * `POST <endpoint>/decode` and `POST <endpoint>/encode` with
 * `{ payloads: [{ metadata: { key: base64 }, data: base64 }] }`.
 * https://docs.temporal.io/production-deployment/data-encryption
 */
export interface TemporalCodecConfig {
  /** Sent as the `Authorization` header of every codec request. */
  authorization?: string;
  /** False sends arguments typed in Studio to the server as plain JSON. */
  encodeOutgoing?: boolean;
  endpoint: string;
}

export interface RawTemporalPayload {
  data?: Uint8Array | null;
  metadata?: Record<string, Uint8Array> | null;
}

interface WirePayload {
  data?: string;
  metadata?: Record<string, string>;
}

/** Encodings every SDK's default converter writes. Anything else needs the codec. */
const STANDARD_ENCODINGS = new Set([
  "binary/null",
  "binary/plain",
  "binary/protobuf",
  "json/plain",
  "json/protobuf",
]);

const BASE64_PATTERN =
  /^(?:(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?|(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2}(?:==)?|[A-Za-z0-9_-]{3}=?)?)$/;

const CODEC_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_DECODE_BUDGET_MS = 10_000;
const DEFAULT_DECODE_CONCURRENCY = 4;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function isValidBase64(value: unknown): value is string {
  return typeof value === "string" && BASE64_PATTERN.test(value);
}

function isRawPayload(value: unknown): value is RawTemporalPayload {
  if (!isPlainObject(value)) {
    return false;
  }

  const metadata = (value as RawTemporalPayload).metadata;

  return (
    metadata != null &&
    typeof metadata === "object" &&
    metadata.encoding instanceof Uint8Array
  );
}

export function payloadEncoding(payload: RawTemporalPayload): string {
  return Buffer.from(payload.metadata?.encoding ?? []).toString("utf8");
}

function isEncodedPayload(payload: RawTemporalPayload): boolean {
  return !STANDARD_ENCODINGS.has(payloadEncoding(payload));
}

function isPayloadList(value: unknown): value is RawTemporalPayload[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => isRawPayload(entry))
  );
}

/**
 * Finds every payload under `root` that a codec wrote, at any depth. History
 * events, pending Activities, Query results and Schedule actions all carry
 * payloads in different places, so the search does not depend on field names.
 */
export function collectEncodedPayloads(root: unknown): RawTemporalPayload[] {
  const found: RawTemporalPayload[] = [];
  const visited = new WeakSet<object>();
  const visit = (value: unknown) => {
    if (value == null || typeof value !== "object") {
      return;
    }

    if (value instanceof Uint8Array || visited.has(value)) {
      return;
    }

    visited.add(value);

    if (isRawPayload(value)) {
      if (isEncodedPayload(value)) {
        found.push(value);
      }

      return;
    }

    for (const entry of Array.isArray(value) ? value : Object.values(value)) {
      visit(entry);
    }
  };

  visit(root);

  return found;
}

type DecodeUnit =
  | { kind: "list"; payloads: RawTemporalPayload[] }
  | { kind: "singleton"; payload: RawTemporalPayload };

/**
 * Collects decode targets while preserving original payload-list boundaries so
 * positional codecs see each list in order (including unencoded siblings) and
 * singleton payload fields as separate 1-element units.
 */
function collectDecodeUnits(root: unknown): DecodeUnit[] {
  const units: DecodeUnit[] = [];
  const visited = new WeakSet<object>();

  const visit = (value: unknown) => {
    if (value == null || typeof value !== "object") {
      return;
    }

    if (value instanceof Uint8Array || visited.has(value)) {
      return;
    }

    visited.add(value);

    if (isPayloadList(value)) {
      if (value.some(isEncodedPayload)) {
        units.push({ kind: "list", payloads: value });
      }

      return;
    }

    if (isRawPayload(value)) {
      if (isEncodedPayload(value)) {
        units.push({ kind: "singleton", payload: value });
      }

      return;
    }

    for (const entry of Array.isArray(value) ? value : Object.values(value)) {
      visit(entry);
    }
  };

  visit(root);

  return units;
}

function toWire(payload: RawTemporalPayload): WirePayload {
  return {
    data: Buffer.from(payload.data ?? []).toString("base64"),
    metadata: Object.fromEntries(
      Object.entries(payload.metadata ?? {}).map(([key, value]) => [
        key,
        Buffer.from(value).toString("base64"),
      ]),
    ),
  };
}

function validateWirePayload(value: unknown, index: number): WirePayload {
  if (!isPlainObject(value)) {
    throw new Error(
      `the codec server returned an invalid payload at index ${index}`,
    );
  }

  const { data, metadata } = value;

  if (data !== undefined && !isValidBase64(data)) {
    throw new Error(
      `the codec server returned invalid base64 data at index ${index}`,
    );
  }

  if (!isPlainObject(metadata)) {
    throw new Error(
      `the codec server returned missing metadata at index ${index}`,
    );
  }

  const encoding = metadata.encoding;

  if (
    !isValidBase64(encoding) ||
    Buffer.from(encoding, "base64").length === 0
  ) {
    throw new Error(
      `the codec server returned missing or invalid encoding metadata at index ${index}`,
    );
  }

  for (const [key, entryValue] of Object.entries(metadata)) {
    if (!isValidBase64(entryValue)) {
      throw new Error(
        `the codec server returned invalid base64 metadata "${key}" at index ${index}`,
      );
    }
  }

  return {
    ...(data !== undefined ? { data } : {}),
    metadata: metadata as Record<string, string>,
  };
}

function fromWire(payload: WirePayload): RawTemporalPayload {
  return {
    data: Buffer.from(payload.data ?? "", "base64"),
    metadata: Object.fromEntries(
      Object.entries(payload.metadata ?? {}).map(([key, value]) => [
        key,
        Buffer.from(value, "base64"),
      ]),
    ),
  };
}

function normalizeUrl(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

export interface CallCodecOptions {
  /** Require reply payload count to match the request count (singleton fields). */
  exactCount?: boolean;
  signal?: AbortSignal;
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  if (reason !== undefined) {
    return new Error(String(reason));
  }
  return new Error("the codec request was aborted");
}

function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(abortReason(signal));
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => {});
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

const MAX_CODEC_BATCH_ITEMS = 250;
const MAX_CODEC_BATCH_BYTES = 4 * 1024 * 1024;
const CODEC_ENVELOPE_BYTES = Buffer.byteLength('{"payloads":[]}', "utf8");

async function callCodecChunk(
  config: TemporalCodecConfig,
  direction: "decode" | "encode",
  namespace: string,
  wirePayloads: WirePayload[],
  options?: CallCodecOptions,
  serializedBody?: string,
): Promise<RawTemporalPayload[]> {
  if (options?.signal?.aborted) {
    throw abortReason(options.signal);
  }

  const bodyText = serializedBody ?? JSON.stringify({ payloads: wirePayloads });
  const bodyBytes = Buffer.byteLength(bodyText, "utf8");
  if (bodyBytes > MAX_CODEC_BATCH_BYTES) {
    throw new Error(
      `The codec ${direction} request body (${bodyBytes.toLocaleString("en-US")} bytes) exceeds the ${MAX_CODEC_BATCH_BYTES.toLocaleString("en-US")}-byte Codec Server limit`,
    );
  }

  const requestUrl = `${config.endpoint.replace(/\/+$/, "")}/${direction}`;
  const timeoutSignal = AbortSignal.timeout(CODEC_REQUEST_TIMEOUT_MS);
  const requestSignal = options?.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;
  const response = await fetch(requestUrl, {
    body: bodyText,
    headers: {
      "content-type": "application/json",
      "x-namespace": namespace,
      ...(config.authorization ? { authorization: config.authorization } : {}),
    },
    method: "POST",
    redirect: "error",
    signal: requestSignal,
  });

  if (
    response.redirected ||
    (response.url && normalizeUrl(response.url) !== normalizeUrl(requestUrl))
  ) {
    throw new Error(`the codec server redirected ${direction}`);
  }

  if (!response.ok) {
    throw new Error(
      `the codec server answered ${response.status} to ${direction}`,
    );
  }

  const body: unknown = await response.json();

  if (!isPlainObject(body) || !Array.isArray(body.payloads)) {
    throw new Error(
      `the codec server returned an invalid ${direction} response`,
    );
  }

  const rawPayloads: unknown[] = body.payloads;
  const countValid =
    direction === "encode"
      ? wirePayloads.length === 0
        ? rawPayloads.length === 0
        : rawPayloads.length >= 1 && rawPayloads.length <= wirePayloads.length
      : options?.exactCount
        ? rawPayloads.length === wirePayloads.length
        : wirePayloads.length === 0
          ? rawPayloads.length === 0
          : rawPayloads.length >= wirePayloads.length;

  if (!countValid) {
    throw new Error(
      `the codec server returned ${rawPayloads.length} payloads for ${wirePayloads.length}`,
    );
  }

  const validated = rawPayloads.map((entry, index) =>
    validateWirePayload(entry, index),
  );

  return validated.map(fromWire);
}

export async function callCodec(
  config: TemporalCodecConfig,
  direction: "decode" | "encode",
  namespace: string,
  payloads: RawTemporalPayload[],
  options?: CallCodecOptions,
): Promise<RawTemporalPayload[]> {
  if (options?.signal?.aborted) {
    throw abortReason(options.signal);
  }

  if (payloads.length === 0) {
    return [];
  }

  const wireEntries = payloads.map((raw) => {
    const item = toWire(raw);
    const json = JSON.stringify(item);
    const bytes = Buffer.byteLength(json, "utf8");
    const singleRequestBytes = CODEC_ENVELOPE_BYTES + bytes;
    if (singleRequestBytes > MAX_CODEC_BATCH_BYTES) {
      throw new Error(
        `A single ${direction} payload (${singleRequestBytes.toLocaleString("en-US")} bytes serialized) exceeds the ${MAX_CODEC_BATCH_BYTES.toLocaleString("en-US")}-byte Codec Server limit`,
      );
    }
    return { bytes, item, json };
  });

  const results: RawTemporalPayload[] = [];
  let batch: WirePayload[] = [];
  let batchJson: string[] = [];
  let batchBytes = CODEC_ENVELOPE_BYTES;

  const flush = async () => {
    if (batch.length === 0) {
      return;
    }

    const chunk = await callCodecChunk(
      config,
      direction,
      namespace,
      batch,
      options,
      `{"payloads":[${batchJson.join(",")}]}`,
    );

    for (const decodedPayload of chunk) {
      results.push(decodedPayload);
    }

    batch = [];
    batchJson = [];
    batchBytes = CODEC_ENVELOPE_BYTES;
  };

  for (const entry of wireEntries) {
    const addedBytes = batch.length === 0 ? entry.bytes : entry.bytes + 1;
    if (
      batch.length > 0 &&
      (batch.length >= MAX_CODEC_BATCH_ITEMS ||
        batchBytes + addedBytes > MAX_CODEC_BATCH_BYTES)
    ) {
      await flush();
    }
    batch.push(entry.item);
    batchJson.push(entry.json);
    batchBytes += batch.length === 1 ? entry.bytes : entry.bytes + 1;
  }

  await flush();

  return results;
}

export interface CodecDecodeResult {
  decoded: number;
  /** Payloads still encoded: no codec is set, or the codec failed. */
  encoded: number;
  error?: string;
}

export interface DecodePayloadsOptions {
  /** Overall wall-clock time budget for all codec requests in this decode pass. */
  budgetMs?: number;
  /** Maximum number of concurrent codec requests in flight. */
  concurrency?: number;
}

/**
 * Replaces every codec-written payload under `root` with its decoded form, in
 * place. A codec failure leaves the payloads as they are and reports the error.
 */
export async function decodePayloadsInPlace(
  config: TemporalCodecConfig | undefined,
  namespace: string,
  root: unknown,
  options?: DecodePayloadsOptions,
): Promise<CodecDecodeResult> {
  const initialEncodedCount = collectEncodedPayloads(root).length;

  if (initialEncodedCount === 0 || !config) {
    return { decoded: 0, encoded: initialEncodedCount };
  }

  const units = collectDecodeUnits(root);
  const budgetMs = options?.budgetMs ?? DEFAULT_DECODE_BUDGET_MS;
  const concurrency = Math.max(
    1,
    Math.floor(options?.concurrency ?? DEFAULT_DECODE_CONCURRENCY),
  );
  const abortController = new AbortController();
  const budgetError = new Error(
    `the codec server timed out decoding payloads after ${budgetMs}ms`,
  );
  let budgetExceeded = false;
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;

  if (budgetMs <= 0) {
    budgetExceeded = true;
    abortController.abort(budgetError);
  } else {
    budgetTimer = setTimeout(() => {
      budgetExceeded = true;
      if (!abortController.signal.aborted) {
        abortController.abort(budgetError);
      }
    }, budgetMs);
  }

  const staged = new Array<RawTemporalPayload[] | undefined>(units.length);
  let nextUnitIndex = 0;
  let firstError: unknown;

  const runWorker = async () => {
    while (firstError === undefined && !abortController.signal.aborted) {
      const index = nextUnitIndex;
      if (index >= units.length) {
        return;
      }
      nextUnitIndex += 1;

      const unit = units[index]!;
      const targets = unit.kind === "list" ? unit.payloads : [unit.payload];

      try {
        staged[index] = await raceWithSignal(
          callCodec(config, "decode", namespace, targets, {
            exactCount: unit.kind === "singleton",
            signal: abortController.signal,
          }),
          abortController.signal,
        );
      } catch (error) {
        const effectiveError = budgetExceeded ? budgetError : error;
        firstError ??= effectiveError;
        if (!abortController.signal.aborted) {
          abortController.abort(effectiveError);
        }
        return;
      }
    }
  };

  try {
    const workerCount = Math.min(concurrency, units.length);
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  } finally {
    if (budgetTimer !== undefined) {
      clearTimeout(budgetTimer);
    }
  }

  if (firstError !== undefined || abortController.signal.aborted) {
    const finalError =
      firstError ??
      (budgetExceeded ? budgetError : abortReason(abortController.signal));
    return {
      decoded: 0,
      encoded: collectEncodedPayloads(root).length,
      error:
        finalError instanceof Error ? finalError.message : String(finalError),
    };
  }

  let decodedCount = 0;

  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]!;
    const decoded = staged[i]!;

    if (unit.kind === "singleton") {
      const replacement = decoded[0]!;
      const wasEncoded = isEncodedPayload(unit.payload);
      unit.payload.data = replacement.data;
      unit.payload.metadata = replacement.metadata;
      if (wasEncoded && !isEncodedPayload(unit.payload)) {
        decodedCount += 1;
      }
      continue;
    }

    const targets = unit.payloads;
    if (decoded.length === targets.length) {
      targets.forEach((payload, index) => {
        const wasEncoded = isEncodedPayload(payload);
        payload.data = decoded[index]!.data;
        payload.metadata = decoded[index]!.metadata;
        if (wasEncoded && !isEncodedPayload(payload)) {
          decodedCount += 1;
        }
      });
    } else {
      const encodedBefore = targets.filter(isEncodedPayload).length;
      const encodedAfter = decoded.filter(isEncodedPayload).length;
      targets.length = decoded.length;
      for (let index = 0; index < decoded.length; index += 1) {
        targets[index] = decoded[index]!;
      }
      decodedCount += Math.max(0, encodedBefore - encodedAfter);
    }
  }

  return {
    decoded: decodedCount,
    encoded: collectEncodedPayloads(root).length,
  };
}
