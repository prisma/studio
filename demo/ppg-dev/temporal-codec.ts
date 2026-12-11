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
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?$/;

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

export async function callCodec(
  config: TemporalCodecConfig,
  direction: "decode" | "encode",
  namespace: string,
  payloads: RawTemporalPayload[],
): Promise<RawTemporalPayload[]> {
  const requestUrl = `${config.endpoint.replace(/\/+$/, "")}/${direction}`;
  const response = await fetch(requestUrl, {
    body: JSON.stringify({ payloads: payloads.map(toWire) }),
    headers: {
      "content-type": "application/json",
      "x-namespace": namespace,
      ...(config.authorization ? { authorization: config.authorization } : {}),
    },
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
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
      ? payloads.length === 0
        ? rawPayloads.length === 0
        : rawPayloads.length >= 1 && rawPayloads.length <= payloads.length
      : rawPayloads.length === payloads.length;

  if (!countValid) {
    throw new Error(
      `the codec server returned ${rawPayloads.length} payloads for ${payloads.length}`,
    );
  }

  const validated = rawPayloads.map((entry, index) =>
    validateWirePayload(entry, index),
  );

  return validated.map(fromWire);
}

export interface CodecDecodeResult {
  decoded: number;
  /** Payloads still encoded: no codec is set, or the codec failed. */
  encoded: number;
  error?: string;
}

/**
 * Replaces every codec-written payload under `root` with its decoded form, in
 * place. A codec failure leaves the payloads as they are and reports the error.
 */
export async function decodePayloadsInPlace(
  config: TemporalCodecConfig | undefined,
  namespace: string,
  root: unknown,
): Promise<CodecDecodeResult> {
  const initialEncodedCount = collectEncodedPayloads(root).length;

  if (initialEncodedCount === 0 || !config) {
    return { decoded: 0, encoded: initialEncodedCount };
  }

  const units = collectDecodeUnits(root);
  let decodedCount = 0;

  try {
    for (const unit of units) {
      const targets = unit.kind === "list" ? unit.payloads : [unit.payload];
      const decoded = await callCodec(config, "decode", namespace, targets);

      targets.forEach((payload, index) => {
        const wasEncoded = isEncodedPayload(payload);
        payload.data = decoded[index]!.data;
        payload.metadata = decoded[index]!.metadata;
        if (wasEncoded && !isEncodedPayload(payload)) {
          decodedCount += 1;
        }
      });
    }

    return {
      decoded: decodedCount,
      encoded: collectEncodedPayloads(root).length,
    };
  } catch (error) {
    return {
      decoded: decodedCount,
      encoded: collectEncodedPayloads(root).length,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
