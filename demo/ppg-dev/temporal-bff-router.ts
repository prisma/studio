import { createHmac, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { type FileHandle, mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as grpc from "@grpc/grpc-js";

import type {
  TemporalActivityOperation,
  TemporalAdmissionUpdateInput,
  TemporalBulkActionKind,
  TemporalBulkActionRequest,
  TemporalBulkJobRequest,
  TemporalBulkScheduleActionKind,
  TemporalBulkScheduleRequest,
  TemporalCreateScheduleInput,
  TemporalPatchScheduleInput,
  TemporalStartWorkflowInput,
} from "../../data/temporal/types";
import {
  formatInvalidEnumMessage,
  isValidAdmissionScope,
  isWorkflowSortField,
  MAX_BULK_ITEMS,
  MAX_WORKFLOW_PAGE_SIZE,
  type TemporalGrpcBffClient,
  VALID_ACTIVITY_OPERATIONS,
  VALID_ADMISSION_CLASSES,
  VALID_ADMISSION_MODES,
  VALID_BULK_ACTIONS,
  VALID_BULK_SCHEDULE_ACTIONS,
  VALID_SCHEDULE_PATCH_ACTIONS,
  VALID_WORKFLOW_ID_REUSE_POLICIES,
  validateBulkItems,
} from "./temporal-bff";

export const TEMPORAL_BFF_SESSION_COOKIE = "studio_temporal_session";

export interface TemporalBffRouterOptions {
  /** Explicitly opt into unauthenticated remote access for protected deployments. */
  allowRemoteUnauthenticated?: boolean;
  /** Optional custom caller authorization check (returns true to allow). */
  authorize?: (request: Request) => boolean | Promise<boolean>;
  /** Shared bearer token required on `Authorization: Bearer <token>` or same-origin session cookie. */
  authToken?: string;
  /** Optional callback returning the peer socket IP address from the HTTP listener. */
  getPeerIp?: (request: Request) => string | null | undefined;
  /** Peer socket IP address from the HTTP listener (e.g. `server.requestIP(request)?.address`). */
  peerAddress?: string | null;
  /** Explicit public origin (e.g. `https://studio.example.com`) when behind a reverse proxy. */
  publicOrigin?: string;
  /** Maximum number of concurrent staged `history.json` exports (default 4). */
  maxConcurrentHistoryExports?: number;
  /** Maximum aggregate bytes staged across active `history.json` exports (default 128 MiB). */
  maxStagedHistoryExportBytes?: number;
  /** Optional per-process secret mixed into the HMAC session cookie value. */
  sessionSecret?: string;
  /** Trust `X-Forwarded-Proto`/`X-Forwarded-Host`/`Forwarded` headers from a reverse proxy. */
  trustProxy?: boolean;
}

const HISTORY_EXPORT_FLUSH_BYTES = 64 * 1024;
const HISTORY_EXPORT_MAX_CONCURRENT = 4;
const HISTORY_EXPORT_MAX_TOTAL_BYTES = 128 * 1024 * 1024;

let activeHistoryExports = 0;
let activeHistoryExportBytes = 0;

async function writeAllBytes(handle: FileHandle, buf: Buffer): Promise<void> {
  let offset = 0;
  while (offset < buf.length) {
    const { bytesWritten } = await handle.write(
      buf,
      offset,
      buf.length - offset,
    );
    if (bytesWritten <= 0) {
      throw new Error("Failed to write workflow history export chunk");
    }
    offset += bytesWritten;
  }
}

function resolvePositiveExportLimit(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isFinite(value) || value < 1) {
    throw new RangeError(`${name} must be a finite positive number`);
  }
  return Math.floor(value);
}

const HISTORY_EXPORT_CLEANUP_ATTEMPTS = 3;
const HISTORY_EXPORT_CLEANUP_RETRY_MS = 25;

async function removeStagedExportDir(
  dir: string,
  releaseBytes: () => void,
): Promise<void> {
  let lastError: unknown;
  for (
    let attempt = 1;
    attempt <= HISTORY_EXPORT_CLEANUP_ATTEMPTS;
    attempt += 1
  ) {
    try {
      await rm(dir, { force: true, recursive: true });
      releaseBytes();
      return;
    } catch (err) {
      lastError = err;
      if (attempt < HISTORY_EXPORT_CLEANUP_ATTEMPTS) {
        await new Promise((resolve) =>
          setTimeout(resolve, HISTORY_EXPORT_CLEANUP_RETRY_MS),
        );
      }
    }
  }
  console.error(
    `[temporal-bff] Failed to remove staged history export directory ${dir}:`,
    lastError,
  );
}

async function stageWorkflowHistoryExport(
  client: TemporalGrpcBffClient,
  args: {
    maxConcurrent?: number;
    maxTotalBytes?: number;
    namespace: string;
    runId: string;
    signal?: AbortSignal;
    workflowId: string;
  },
): Promise<{ size: number; stream: ReadableStream<Uint8Array> }> {
  const throwIfAborted = () => {
    if (args.signal?.aborted) {
      throw Object.assign(new Error("Workflow history export was aborted."), {
        httpStatus: 499,
      });
    }
  };

  throwIfAborted();

  const maxConcurrent = resolvePositiveExportLimit(
    args.maxConcurrent,
    HISTORY_EXPORT_MAX_CONCURRENT,
    "maxConcurrentHistoryExports",
  );
  const maxTotalBytes = resolvePositiveExportLimit(
    args.maxTotalBytes,
    HISTORY_EXPORT_MAX_TOTAL_BYTES,
    "maxStagedHistoryExportBytes",
  );

  if (activeHistoryExports >= maxConcurrent) {
    throw Object.assign(
      new Error("Too many concurrent workflow history exports in progress"),
      { httpStatus: 429 },
    );
  }

  activeHistoryExports += 1;
  let stagedBytes = 0;
  let slotReleased = false;
  let bytesReleased = false;
  const releaseSlot = () => {
    if (slotReleased) {
      return;
    }
    slotReleased = true;
    activeHistoryExports = Math.max(0, activeHistoryExports - 1);
  };
  const releaseBytes = () => {
    if (bytesReleased) {
      return;
    }
    bytesReleased = true;
    activeHistoryExportBytes = Math.max(
      0,
      activeHistoryExportBytes - stagedBytes,
    );
  };

  let tempDir: string | undefined;
  let handle: FileHandle | undefined;
  try {
    tempDir = await mkdtemp(join(tmpdir(), "studio-temporal-history-"));
    const tempFile = join(tempDir, "history.json");
    handle = await open(tempFile, "wx", 0o600);

    const writeChunkUtf8 = async (text: string): Promise<void> => {
      const buf = Buffer.from(text, "utf8");
      if (activeHistoryExportBytes + buf.length > maxTotalBytes) {
        const singleExportOverLimit = stagedBytes + buf.length > maxTotalBytes;
        throw Object.assign(
          new Error(
            "Workflow history export exceeded the temporary staging volume limit",
          ),
          { httpStatus: singleExportOverLimit ? 413 : 503 },
        );
      }
      stagedBytes += buf.length;
      activeHistoryExportBytes += buf.length;
      await writeAllBytes(handle!, buf);
    };

    await writeChunkUtf8('{\n  "events": [');
    let eventCount = 0;
    let chunk = "";

    const flushChunk = async () => {
      if (chunk.length === 0) {
        return;
      }
      await writeChunkUtf8(chunk);
      chunk = "";
    };

    for await (const pageEvents of client.iterateFullWorkflowHistoryJsonPages(
      args,
    )) {
      throwIfAborted();
      for (const event of pageEvents) {
        chunk += `${eventCount === 0 ? "\n" : ",\n"}    ${JSON.stringify(event)}`;
        eventCount += 1;
        if (chunk.length >= HISTORY_EXPORT_FLUSH_BYTES) {
          throwIfAborted();
          await flushChunk();
        }
      }
      throwIfAborted();
      await flushChunk();
    }

    throwIfAborted();
    await writeChunkUtf8(eventCount > 0 ? "\n  ]\n}\n" : "]\n}\n");
    const { size } = await handle.stat();
    await handle.close();
    handle = undefined;

    throwIfAborted();

    const dirToClean = tempDir;
    const nodeStream = createReadStream(tempFile, {
      highWaterMark: HISTORY_EXPORT_FLUSH_BYTES,
    });
    let closed = false;
    let streamController: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    let cleanupPromise: Promise<void> | undefined;

    const onSignalAbort = () => {
      if (!closed) {
        closed = true;
        nodeStream.destroy();
        try {
          streamController?.error(
            Object.assign(new Error("Workflow history export was aborted."), {
              httpStatus: 499,
            }),
          );
        } catch {
          // Controller may already be closed or errored.
        }
      }
      void cleanup();
    };

    const cleanup = (): Promise<void> => {
      args.signal?.removeEventListener("abort", onSignalAbort);
      releaseSlot();
      cleanupPromise ??= removeStagedExportDir(dirToClean, releaseBytes);
      return cleanupPromise;
    };

    args.signal?.addEventListener("abort", onSignalAbort, { once: true });

    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        closed = true;
        nodeStream.destroy();
        return cleanup();
      },
      pull() {
        if (!closed) {
          nodeStream.resume();
        }
      },
      start(controller) {
        streamController = controller;
        if (args.signal?.aborted) {
          onSignalAbort();
          return;
        }
        nodeStream.on("data", (data: Buffer | string) => {
          if (closed) {
            return;
          }
          const bytes =
            typeof data === "string"
              ? Buffer.from(data, "utf8")
              : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          controller.enqueue(bytes);
          if (controller.desiredSize !== null && controller.desiredSize <= 0) {
            nodeStream.pause();
          }
        });
        nodeStream.on("end", () => {
          if (!closed) {
            closed = true;
            controller.close();
          }
          void cleanup();
        });
        nodeStream.on("error", (err) => {
          if (!closed) {
            closed = true;
            controller.error(err);
          }
          void cleanup();
        });
        nodeStream.on("close", () => {
          void cleanup();
        });
      },
    });

    return { size, stream };
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    releaseSlot();
    if (tempDir) {
      await removeStagedExportDir(tempDir, releaseBytes);
    } else {
      releaseBytes();
    }
    throw err;
  }
}

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { httpStatus: 400 });
}

function decodePathParam(raw: string, name: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw badRequest(`Malformed ${name} path parameter`);
  }
}

async function readJsonObject(
  request: Request,
  options: { allowEmpty?: boolean } = {},
): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    throw badRequest("Failed to read request body");
  }

  if (text.trim().length === 0) {
    if (options.allowEmpty) {
      return {};
    }
    throw badRequest("Request body must be a JSON object");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw badRequest("Malformed JSON request body");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw badRequest("Request body must be a JSON object");
  }

  return parsed as Record<string, unknown>;
}

function validateOptionalArgs(
  value: unknown,
  fieldName = "args",
): unknown[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw badRequest(`${fieldName} must be an array when provided`);
  }
  return value as unknown[];
}

function isLoopbackIp(address: string | null | undefined): boolean {
  if (!address) {
    return false;
  }
  let normalized = address.trim().toLowerCase();
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    normalized = normalized.slice(1, -1);
  }
  if (normalized.startsWith("::ffff:")) {
    const mapped = normalized.slice("::ffff:".length);
    if (mapped.includes(".")) {
      normalized = mapped;
    } else {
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
  }
  if (
    normalized === "::1" ||
    /^0{1,4}(?::0{1,4}){6}:0{0,3}1$/.test(normalized)
  ) {
    return true;
  }
  const octets = normalized.split(".");
  if (octets.length === 4) {
    const nums = octets.map((part) =>
      /^\d{1,3}$/.test(part) ? Number(part) : Number.NaN,
    );
    return (
      nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) &&
      nums[0] === 127
    );
  }
  return false;
}

function timingSafeStringEqual(actual: string, expected: string): boolean {
  const actualBuf = Buffer.from(actual, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

function extractBearerToken(authorizationHeader: string | null): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

function bearerMatches(
  authorizationHeader: string | null,
  expectedToken: string,
): boolean {
  const actual = extractBearerToken(authorizationHeader);
  if (!actual) {
    return false;
  }
  return timingSafeStringEqual(actual, expectedToken);
}

function readCookieValue(
  cookieHeader: string | null,
  cookieName: string,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) {
      continue;
    }
    const name = part.slice(0, idx).trim();
    if (name === cookieName) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

export function createTemporalSessionCookieToken(
  authToken: string,
  sessionSecret = "",
): string {
  return createHmac("sha256", authToken)
    .update(`studio-temporal-bff-session:v1:${sessionSecret}`)
    .digest("base64url");
}

export function buildTemporalSessionSetCookieHeader(
  authToken: string,
  options: { clear?: boolean; secure?: boolean; sessionSecret?: string } = {},
): string {
  const parts = [
    options.clear
      ? `${TEMPORAL_BFF_SESSION_COOKIE}=`
      : `${TEMPORAL_BFF_SESSION_COOKIE}=${createTemporalSessionCookieToken(authToken, options.sessionSecret)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
  ];
  if (options.clear) {
    parts.push("Max-Age=0");
  }
  if (options.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function hasValidTemporalSessionCookie(
  request: Request,
  expectedToken: string,
  sessionSecret?: string,
): boolean {
  const cookieValue = readCookieValue(
    request.headers.get("cookie"),
    TEMPORAL_BFF_SESSION_COOKIE,
  );
  if (!cookieValue) {
    return false;
  }
  const expectedCookie = createTemporalSessionCookieToken(
    expectedToken,
    sessionSecret,
  );
  return timingSafeStringEqual(cookieValue, expectedCookie);
}

export function isTemporalBffRequestAuthenticated(
  request: Request,
  expectedToken: string,
  sessionSecret?: string,
): boolean {
  if (bearerMatches(request.headers.get("authorization"), expectedToken)) {
    return true;
  }
  return hasValidTemporalSessionCookie(request, expectedToken, sessionSecret);
}

function parseForwardedHeader(header: string | null): {
  host?: string;
  proto?: string;
} {
  if (!header) {
    return {};
  }
  const firstEntry = header.split(",")[0];
  if (!firstEntry) {
    return {};
  }
  const result: { host?: string; proto?: string } = {};
  for (const rawParam of firstEntry.split(";")) {
    const eqIndex = rawParam.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = rawParam.slice(0, eqIndex).trim().toLowerCase();
    let value = rawParam.slice(eqIndex + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1);
    }
    if (!value) {
      continue;
    }
    if (key === "proto" && !result.proto) {
      result.proto = value.toLowerCase();
    } else if (key === "host" && !result.host) {
      result.host = value;
    }
  }
  return result;
}

function normalizeOriginCandidate(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function isValidHostHeader(host: string): boolean {
  if (!host || /[\s/@?\\#]/.test(host)) {
    return false;
  }
  try {
    const parsed = new URL(`http://${host}`);
    return (
      parsed.username === "" &&
      parsed.password === "" &&
      parsed.pathname === "/" &&
      parsed.search === "" &&
      parsed.hash === "" &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

function resolveExpectedOrigin(
  request: Request,
  url: URL,
  options: TemporalBffRouterOptions = {},
): string {
  const configuredPublicOrigin =
    options.publicOrigin?.trim() ||
    process.env.STUDIO_TEMPORAL_PUBLIC_ORIGIN?.trim() ||
    "";
  if (configuredPublicOrigin.length > 0) {
    const normalized = normalizeOriginCandidate(configuredPublicOrigin);
    if (normalized) {
      return normalized;
    }
  }

  const envTrustProxy =
    process.env.STUDIO_TEMPORAL_TRUST_PROXY === "1" ||
    process.env.STUDIO_TEMPORAL_TRUST_PROXY === "true";
  const trustProxy = options.trustProxy ?? envTrustProxy;
  if (!trustProxy) {
    return url.origin;
  }

  const forwarded = parseForwardedHeader(request.headers.get("forwarded"));
  const rawProto =
    request.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase() || forwarded.proto;
  const proto =
    rawProto === "http" || rawProto === "https" ? `${rawProto}:` : url.protocol;

  const rawHost =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    forwarded.host;
  const host = rawHost && isValidHostHeader(rawHost) ? rawHost : url.host;

  return normalizeOriginCandidate(`${proto}//${host}`) ?? url.origin;
}

export function isTemporalBffSecureRequest(
  request: Request,
  url: URL,
  options: TemporalBffRouterOptions = {},
): boolean {
  return resolveExpectedOrigin(request, url, options).startsWith("https:");
}

function checkSameOriginGuards(
  request: Request,
  url: URL,
  options: TemporalBffRouterOptions = {},
): Response | null {
  const origin = request.headers.get("origin");
  const expectedOrigin = resolveExpectedOrigin(request, url, options);
  if (origin && origin !== expectedOrigin) {
    return Response.json(
      { error: "Cross-origin Temporal BFF requests are forbidden" },
      { status: 403 },
    );
  }

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite.toLowerCase() === "cross-site") {
    return Response.json(
      { error: "Cross-site Temporal BFF requests are forbidden" },
      { status: 403 },
    );
  }

  return null;
}

function resolveConfiguredBffToken(options: TemporalBffRouterOptions): string {
  return (
    options.authToken?.trim() ||
    process.env.STUDIO_TEMPORAL_BFF_TOKEN?.trim() ||
    ""
  );
}

async function checkTemporalBffAccess(
  request: Request,
  url: URL,
  options: TemporalBffRouterOptions = {},
): Promise<Response | null> {
  const sameOriginFailure = checkSameOriginGuards(request, url, options);
  if (sameOriginFailure) {
    return sameOriginFailure;
  }

  if (options.authorize) {
    const allowed = await options.authorize(request);
    if (!allowed) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    return null;
  }

  const configuredToken = resolveConfiguredBffToken(options);
  if (configuredToken.length > 0) {
    if (
      !isTemporalBffRequestAuthenticated(
        request,
        configuredToken,
        options.sessionSecret,
      )
    ) {
      return Response.json(
        { error: "Missing or invalid Temporal BFF authorization token" },
        { status: 401 },
      );
    }
    return null;
  }

  const allowRemoteUnauth =
    options.allowRemoteUnauthenticated === true ||
    process.env.STUDIO_TEMPORAL_ALLOW_REMOTE_UNAUTH === "1";

  if (!allowRemoteUnauth) {
    const forwarded =
      request.headers.has("x-forwarded-for") ||
      request.headers.has("forwarded");
    const peerIp =
      options.getPeerIp !== undefined
        ? options.getPeerIp(request)
        : options.peerAddress;
    if (forwarded || !isLoopbackIp(peerIp)) {
      return Response.json(
        {
          error:
            "Temporal BFF access requires trusted loopback access or caller authorization (set STUDIO_TEMPORAL_BFF_TOKEN).",
        },
        { status: 401 },
      );
    }
  }

  return null;
}

export async function isTemporalBffAccessAllowed(
  request: Request,
  url: URL,
  options: TemporalBffRouterOptions = {},
): Promise<boolean> {
  return (await checkTemporalBffAccess(request, url, options)) === null;
}

async function authorizeTemporalBffRequest(
  _client: TemporalGrpcBffClient,
  request: Request,
  url: URL,
  options: TemporalBffRouterOptions = {},
): Promise<Response | null> {
  return await checkTemporalBffAccess(request, url, options);
}

async function handleSessionRoute(
  request: Request,
  url: URL,
  options: TemporalBffRouterOptions = {},
): Promise<Response> {
  const sameOriginFailure = checkSameOriginGuards(request, url, options);
  if (sameOriginFailure) {
    return sameOriginFailure;
  }

  const configuredToken = resolveConfiguredBffToken(options);
  const secure = isTemporalBffSecureRequest(request, url, options);

  if (request.method === "DELETE") {
    return Response.json(
      { ok: true },
      {
        headers: {
          "Set-Cookie": buildTemporalSessionSetCookieHeader(configuredToken, {
            clear: true,
            secure,
            sessionSecret: options.sessionSecret,
          }),
        },
      },
    );
  }

  if (request.method !== "POST") {
    return Response.json({ error: "Method Not Allowed" }, { status: 405 });
  }

  if (configuredToken.length === 0) {
    return Response.json({ authenticated: true, tokenRequired: false });
  }

  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  const isFormSubmission = contentType.includes(
    "application/x-www-form-urlencoded",
  );
  let submittedToken = extractBearerToken(request.headers.get("authorization"));

  if (!submittedToken) {
    if (isFormSubmission) {
      let rawBody: string;
      try {
        rawBody = await request.text();
      } catch {
        throw badRequest("Failed to read request body");
      }
      const params = new URLSearchParams(rawBody);
      submittedToken = params.get("token")?.trim() || null;
    } else {
      const body = await readJsonObject(request, { allowEmpty: true });
      if (body.token !== undefined && typeof body.token !== "string") {
        throw badRequest("token must be a string");
      }
      submittedToken =
        typeof body.token === "string" ? body.token.trim() || null : null;
    }
  }

  if (
    !submittedToken ||
    !timingSafeStringEqual(submittedToken, configuredToken)
  ) {
    if (isFormSubmission) {
      return new Response(null, {
        headers: { Location: "/?temporalAuthError=1" },
        status: 303,
      });
    }
    return Response.json(
      { error: "Missing or invalid Temporal BFF authorization token" },
      { status: 401 },
    );
  }

  const setCookie = buildTemporalSessionSetCookieHeader(configuredToken, {
    secure,
    sessionSecret: options.sessionSecret,
  });

  if (isFormSubmission) {
    return new Response(null, {
      headers: {
        Location: "/",
        "Set-Cookie": setCookie,
      },
      status: 303,
    });
  }

  return Response.json(
    { authenticated: true, ok: true },
    {
      headers: {
        "Set-Cookie": setCookie,
      },
    },
  );
}

export function formatGrpcError(err: unknown): string {
  if (err && typeof err === "object" && "details" in err) {
    const details = (err as { details?: unknown }).details;
    if (typeof details === "string" && details.length > 0) {
      return details;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

export function grpcStatusToHttp(err: unknown): number {
  if (err && typeof err === "object" && "httpStatus" in err) {
    const status = (err as { httpStatus?: unknown }).httpStatus;
    if (typeof status === "number" && status >= 400 && status <= 599) {
      return status;
    }
  }
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as { code?: number }).code;
    if (code === grpc.status.NOT_FOUND) return 404;
    if (code === grpc.status.INVALID_ARGUMENT) return 400;
    if (code === grpc.status.ALREADY_EXISTS) return 409;
    if (code === grpc.status.FAILED_PRECONDITION) return 412;
    if (code === grpc.status.UNIMPLEMENTED) return 501;
    if (code === grpc.status.UNAUTHENTICATED) return 401;
    if (code === grpc.status.PERMISSION_DENIED) return 403;
    if (code === grpc.status.RESOURCE_EXHAUSTED) return 429;
    if (code === grpc.status.DEADLINE_EXCEEDED) return 504;
  }
  return 500;
}

/**
 * Handles HTTP BFF requests under `/api/temporal/*` and translates them to
 * Temporal gRPC `WorkflowService` calls (working identically against both
 * `slate-temporal-next` and standard Temporal servers).
 */
export async function handleTemporalBffRequest(
  client: TemporalGrpcBffClient,
  request: Request,
  subPath: string,
  url: URL,
  options?: TemporalBffRouterOptions,
): Promise<Response> {
  try {
    if (subPath === "/v1/session") {
      return await handleSessionRoute(request, url, options);
    }

    const authFailure = await authorizeTemporalBffRequest(
      client,
      request,
      url,
      options,
    );
    if (authFailure) {
      return authFailure;
    }

    if (request.method === "GET" && subPath === "/v1/capabilities") {
      return Response.json(await client.getCapabilities());
    }

    if (request.method === "GET" && subPath === "/v1/namespaces") {
      return Response.json({ namespaces: await client.listNamespaces() });
    }

    const nsDetailMatch = subPath.match(/^\/v1\/namespaces\/([^/]+)\/detail$/);
    if (nsDetailMatch && request.method === "GET") {
      const namespace = decodePathParam(nsDetailMatch[1]!, "namespace");
      return Response.json(await client.getNamespaceDetail(namespace));
    }

    const nsWorkflowsMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/workflows$/,
    );
    if (nsWorkflowsMatch) {
      const namespace = decodePathParam(nsWorkflowsMatch[1]!, "namespace");
      if (request.method === "GET") {
        const query = url.searchParams.get("query") ?? "";
        const pageSize = Number.parseInt(
          url.searchParams.get("pageSize") ?? "50",
          10,
        );
        const nextPageToken =
          url.searchParams.get("nextPageToken") ?? undefined;
        const sortField = url.searchParams.get("sort");
        return Response.json(
          await client.listWorkflows({
            includeCounts: url.searchParams.get("counts") !== "0",
            includeList: url.searchParams.get("list") !== "0",
            namespace,
            nextPageToken,
            pageSize:
              Number.isFinite(pageSize) && pageSize > 0
                ? Math.min(pageSize, MAX_WORKFLOW_PAGE_SIZE)
                : 50,
            query,
            ...(isWorkflowSortField(sortField)
              ? {
                  sort: {
                    direction:
                      url.searchParams.get("dir") === "asc" ? "asc" : "desc",
                    field: sortField,
                  },
                }
              : {}),
          }),
        );
      }

      if (request.method === "POST") {
        const body = await readJsonObject(request);
        if (
          body.idReusePolicy !== undefined &&
          (typeof body.idReusePolicy !== "string" ||
            !VALID_WORKFLOW_ID_REUSE_POLICIES.has(body.idReusePolicy))
        ) {
          return Response.json(
            {
              error: formatInvalidEnumMessage(
                "Unsupported Workflow ID reuse policy",
                body.idReusePolicy,
              ),
            },
            { status: 400 },
          );
        }
        validateOptionalArgs(body.args, "args");
        validateOptionalArgs(body.signalArgs, "signalArgs");
        return Response.json(
          await client.startWorkflow(
            namespace,
            body as unknown as TemporalStartWorkflowInput,
          ),
          {
            status: 201,
          },
        );
      }
    }

    const bulkMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/workflows\/bulk$/,
    );
    if (bulkMatch && request.method === "POST") {
      const namespace = decodePathParam(bulkMatch[1]!, "namespace");
      const body = await readJsonObject(request);
      if (
        typeof body.action !== "string" ||
        !VALID_BULK_ACTIONS.has(body.action)
      ) {
        return Response.json(
          {
            error: formatInvalidEnumMessage(
              "Unsupported bulk action",
              body.action,
            ),
          },
          { status: 400 },
        );
      }
      const items = validateBulkItems(body.items, MAX_BULK_ITEMS);
      const signalArgs = validateOptionalArgs(body.signalArgs, "signalArgs");
      if (body.reason !== undefined && typeof body.reason !== "string") {
        return Response.json(
          { error: "reason must be a string when provided" },
          { status: 400 },
        );
      }
      if (
        body.signalName !== undefined &&
        typeof body.signalName !== "string"
      ) {
        return Response.json(
          { error: "signalName must be a string when provided" },
          { status: 400 },
        );
      }
      return Response.json(
        await client.bulkAction(namespace, {
          action: body.action as TemporalBulkActionKind,
          items,
          ...(body.reason !== undefined ? { reason: body.reason } : {}),
          ...(signalArgs !== undefined ? { signalArgs } : {}),
          ...(body.signalName !== undefined
            ? { signalName: body.signalName }
            : {}),
        } satisfies TemporalBulkActionRequest),
      );
    }

    const bulkJobsMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/bulk-jobs(?:\/([^/]+))?$/,
    );
    if (bulkJobsMatch) {
      const namespace = decodePathParam(bulkJobsMatch[1]!, "namespace");
      const jobId = bulkJobsMatch[2]
        ? decodePathParam(bulkJobsMatch[2], "jobId")
        : undefined;

      if (!jobId && request.method === "POST") {
        const body = await readJsonObject(request);
        if (
          typeof body.action !== "string" ||
          !VALID_BULK_ACTIONS.has(body.action)
        ) {
          return Response.json(
            {
              error: formatInvalidEnumMessage(
                "Unsupported bulk action",
                body.action,
              ),
            },
            { status: 400 },
          );
        }
        const hasItems =
          Object.hasOwn(body, "items") && body.items !== undefined;
        const items = hasItems ? validateBulkItems(body.items) : undefined;
        if (body.query !== undefined && typeof body.query !== "string") {
          return Response.json(
            { error: "query must be a string when provided" },
            { status: 400 },
          );
        }
        if (body.reason !== undefined && typeof body.reason !== "string") {
          return Response.json(
            { error: "reason must be a string when provided" },
            { status: 400 },
          );
        }
        if (
          body.signalName !== undefined &&
          typeof body.signalName !== "string"
        ) {
          return Response.json(
            { error: "signalName must be a string when provided" },
            { status: 400 },
          );
        }
        const signalArgs = validateOptionalArgs(body.signalArgs, "signalArgs");
        return Response.json(
          await client.startBulkJob(namespace, {
            action: body.action as TemporalBulkActionKind,
            ...(items !== undefined ? { items } : {}),
            ...(body.query !== undefined ? { query: body.query } : {}),
            ...(body.reason !== undefined ? { reason: body.reason } : {}),
            ...(signalArgs !== undefined ? { signalArgs } : {}),
            ...(body.signalName !== undefined
              ? { signalName: body.signalName }
              : {}),
          } satisfies TemporalBulkJobRequest),
          { status: 202 },
        );
      }

      if (jobId && request.method === "GET") {
        return Response.json(client.getBulkJob(jobId, namespace));
      }

      if (jobId && request.method === "DELETE") {
        return Response.json(client.abortBulkJob(jobId, namespace));
      }
    }

    const actionMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/workflows\/([^/]+)\/(query|signal|update|cancel|terminate|reset-sticky|reset|activity|pause|unpause)$/,
    );
    if (actionMatch && request.method === "POST") {
      const namespace = decodePathParam(actionMatch[1]!, "namespace");
      const workflowId = decodePathParam(actionMatch[2]!, "workflowId");
      const action = actionMatch[3]!;
      const allowEmpty =
        action === "cancel" ||
        action === "terminate" ||
        action === "pause" ||
        action === "unpause" ||
        action === "reset-sticky";
      const body = await readJsonObject(request, { allowEmpty });

      if (body.runId !== undefined && typeof body.runId !== "string") {
        return Response.json(
          { error: "runId must be a string when provided" },
          { status: 400 },
        );
      }
      if (body.reason !== undefined && typeof body.reason !== "string") {
        return Response.json(
          { error: "reason must be a string when provided" },
          { status: 400 },
        );
      }
      const runId = body.runId;
      const reason = body.reason;

      if (action === "reset") {
        if (
          typeof body.eventId !== "number" ||
          !Number.isSafeInteger(body.eventId)
        ) {
          return Response.json(
            { error: "eventId must be a safe integer" },
            { status: 400 },
          );
        }
        return Response.json(
          await client.resetWorkflow({
            eventId: body.eventId,
            namespace,
            reason,
            runId: runId ?? "",
            workflowId,
          }),
        );
      }

      if (action === "activity") {
        if (
          typeof body.operation !== "string" ||
          !VALID_ACTIVITY_OPERATIONS.has(body.operation)
        ) {
          return Response.json(
            {
              error: formatInvalidEnumMessage(
                "Unsupported activity operation",
                body.operation,
              ),
            },
            { status: 400 },
          );
        }
        if (
          typeof body.activityId !== "string" ||
          body.activityId.trim().length === 0
        ) {
          return Response.json(
            { error: "activityId must be a non-empty string" },
            { status: 400 },
          );
        }
        return Response.json(
          await client.activityOperation({
            activityId: body.activityId,
            namespace,
            operation: body.operation as TemporalActivityOperation,
            reason,
            runId,
            workflowId,
          }),
        );
      }

      if (action === "pause" || action === "unpause") {
        return Response.json(
          await client.setWorkflowPaused({
            namespace,
            paused: action === "pause",
            reason,
            runId,
            workflowId,
          }),
        );
      }

      if (action === "reset-sticky") {
        return Response.json(
          await client.resetStickyTaskQueue({ namespace, runId, workflowId }),
        );
      }

      if (action === "query") {
        const args = validateOptionalArgs(body.args, "args");
        if (
          typeof body.queryType !== "string" ||
          body.queryType.trim().length === 0
        ) {
          return Response.json(
            { error: "queryType must be a non-empty string" },
            { status: 400 },
          );
        }
        return Response.json(
          await client.queryWorkflow({
            args,
            namespace,
            queryType: body.queryType,
            runId,
            workflowId,
          }),
        );
      }
      if (action === "signal") {
        const args = validateOptionalArgs(body.args, "args");
        if (
          typeof body.signalName !== "string" ||
          body.signalName.trim().length === 0
        ) {
          return Response.json(
            { error: "signalName must be a non-empty string" },
            { status: 400 },
          );
        }
        return Response.json(
          await client.signalWorkflow({
            args,
            namespace,
            runId,
            signalName: body.signalName,
            workflowId,
          }),
        );
      }
      if (action === "update") {
        const args = validateOptionalArgs(body.args, "args");
        if (
          typeof body.updateName !== "string" ||
          body.updateName.trim().length === 0
        ) {
          return Response.json(
            { error: "updateName must be a non-empty string" },
            { status: 400 },
          );
        }
        return Response.json(
          await client.updateWorkflow({
            args,
            namespace,
            runId,
            updateName: body.updateName,
            workflowId,
          }),
        );
      }
      if (action === "cancel") {
        return Response.json(
          await client.cancelWorkflow({
            namespace,
            reason,
            runId,
            workflowId,
          }),
        );
      }
      if (action === "terminate") {
        return Response.json(
          await client.terminateWorkflow({
            namespace,
            reason,
            runId,
            workflowId,
          }),
        );
      }
    }

    const fullHistoryMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/workflows\/([^/]+)\/runs\/([^/]+)\/history\.json$/,
    );
    if (fullHistoryMatch && request.method === "GET") {
      const namespace = decodePathParam(fullHistoryMatch[1]!, "namespace");
      const workflowId = decodePathParam(fullHistoryMatch[2]!, "workflowId");
      const runId = decodePathParam(fullHistoryMatch[3]!, "runId");
      const { size, stream } = await stageWorkflowHistoryExport(client, {
        maxConcurrent: options?.maxConcurrentHistoryExports,
        maxTotalBytes: options?.maxStagedHistoryExportBytes,
        namespace,
        runId,
        signal: request.signal,
        workflowId,
      });
      const safeName =
        `${workflowId}-${runId.slice(0, 8)}.history.json`.replace(
          /[^a-zA-Z0-9._-]/g,
          "_",
        );
      return new Response(stream, {
        headers: {
          "content-disposition": `attachment; filename="${safeName}"`,
          "content-length": String(size),
          "content-type": "application/json; charset=utf-8",
        },
        status: 200,
      });
    }

    const detailMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/workflows\/([^/]+)$/,
    );
    if (detailMatch && request.method === "GET") {
      const namespace = decodePathParam(detailMatch[1]!, "namespace");
      const workflowId = decodePathParam(detailMatch[2]!, "workflowId");
      const runId = url.searchParams.get("runId") ?? undefined;
      return Response.json(
        await client.getWorkflowDetail({ namespace, runId, workflowId }),
      );
    }

    // ---------- Schedules routes ----------
    const nsSchedulesMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/schedules$/,
    );
    if (nsSchedulesMatch) {
      const namespace = decodePathParam(nsSchedulesMatch[1]!, "namespace");
      if (request.method === "GET") {
        const nextPageToken =
          url.searchParams.get("nextPageToken") ?? undefined;
        const pageSizeParam = Number.parseInt(
          url.searchParams.get("pageSize") ?? "",
          10,
        );
        const pageSize =
          Number.isFinite(pageSizeParam) && pageSizeParam > 0
            ? Math.min(pageSizeParam, 200)
            : undefined;
        const query = url.searchParams.get("query") ?? undefined;
        return Response.json(
          await client.listSchedules(namespace, {
            nextPageToken,
            pageSize,
            query,
          }),
        );
      }
      if (request.method === "POST") {
        const body = await readJsonObject(request);
        validateOptionalArgs(body.args, "args");
        return Response.json(
          await client.createSchedule(
            namespace,
            body as unknown as TemporalCreateScheduleInput,
          ),
          {
            status: 201,
          },
        );
      }
    }

    const bulkSchedulesMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/schedules\/bulk$/,
    );
    if (bulkSchedulesMatch && request.method === "POST") {
      const namespace = decodePathParam(bulkSchedulesMatch[1]!, "namespace");
      const body = await readJsonObject(request);
      if (
        typeof body.action !== "string" ||
        !VALID_BULK_SCHEDULE_ACTIONS.has(body.action)
      ) {
        return Response.json(
          {
            error: formatInvalidEnumMessage(
              "Unsupported bulk schedule action",
              body.action,
            ),
          },
          { status: 400 },
        );
      }
      if (
        !Array.isArray(body.scheduleIds) ||
        body.scheduleIds.length > MAX_BULK_ITEMS ||
        body.scheduleIds.some(
          (id) => typeof id !== "string" || id.trim().length === 0,
        )
      ) {
        return Response.json(
          {
            error: `scheduleIds must be an array of at most ${MAX_BULK_ITEMS} non-empty Schedule IDs`,
          },
          { status: 400 },
        );
      }
      if (body.note !== undefined && typeof body.note !== "string") {
        return Response.json(
          { error: "note must be a string when provided" },
          { status: 400 },
        );
      }
      return Response.json(
        await client.bulkScheduleAction(namespace, {
          action: body.action as TemporalBulkScheduleActionKind,
          ...(body.note !== undefined ? { note: body.note } : {}),
          scheduleIds: body.scheduleIds as string[],
        } satisfies TemporalBulkScheduleRequest),
      );
    }

    const schedPatchMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/schedules\/([^/]+)\/(patch|matching-times)$/,
    );
    if (schedPatchMatch && request.method === "POST") {
      const namespace = decodePathParam(schedPatchMatch[1]!, "namespace");
      const scheduleId = decodePathParam(schedPatchMatch[2]!, "scheduleId");
      const action = schedPatchMatch[3]!;
      const body = await readJsonObject(request);
      if (action === "patch") {
        if (
          typeof body.action !== "string" ||
          !VALID_SCHEDULE_PATCH_ACTIONS.has(body.action)
        ) {
          return Response.json(
            {
              error: formatInvalidEnumMessage(
                "Unsupported schedule patch action",
                body.action,
              ),
            },
            { status: 400 },
          );
        }
        return Response.json(
          await client.patchSchedule(
            namespace,
            scheduleId,
            body as unknown as TemporalPatchScheduleInput,
          ),
        );
      }
      if (
        typeof body.startTime !== "string" ||
        typeof body.endTime !== "string"
      ) {
        return Response.json(
          { error: "startTime and endTime must be ISO timestamp strings" },
          { status: 400 },
        );
      }
      const startMs = Date.parse(body.startTime);
      const endMs = Date.parse(body.endTime);
      if (
        !Number.isFinite(startMs) ||
        !Number.isFinite(endMs) ||
        endMs <= startMs
      ) {
        return Response.json(
          { error: "Invalid startTime/endTime range" },
          { status: 400 },
        );
      }
      return Response.json({
        times: await client.listScheduleMatchingTimes({
          endTime: body.endTime,
          namespace,
          scheduleId,
          startTime: body.startTime,
        }),
      });
    }

    const schedDetailMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/schedules\/([^/]+)$/,
    );
    if (schedDetailMatch) {
      const namespace = decodePathParam(schedDetailMatch[1]!, "namespace");
      const scheduleId = decodePathParam(schedDetailMatch[2]!, "scheduleId");
      if (request.method === "GET") {
        return Response.json(
          await client.getScheduleDetail(namespace, scheduleId),
        );
      }
      if (request.method === "PUT") {
        const body = await readJsonObject(request);
        validateOptionalArgs(body.args, "args");
        return Response.json(
          await client.updateSchedule(
            namespace,
            scheduleId,
            body as unknown as Partial<TemporalCreateScheduleInput> & {
              conflictToken?: string;
            },
          ),
        );
      }
      if (request.method === "DELETE") {
        return Response.json(
          await client.deleteSchedule(namespace, scheduleId),
        );
      }
    }

    const workersMatch = subPath.match(/^\/v1\/namespaces\/([^/]+)\/workers$/);
    if (workersMatch && request.method === "GET") {
      return Response.json(
        await client.getWorkers(decodePathParam(workersMatch[1]!, "namespace")),
      );
    }

    const facetsMatch = subPath.match(/^\/v1\/namespaces\/([^/]+)\/facets$/);
    if (facetsMatch && request.method === "GET") {
      return Response.json(
        await client.getFacets(decodePathParam(facetsMatch[1]!, "namespace")),
      );
    }

    const typeInputsMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/workflow-types\/([^/]+)\/inputs$/,
    );
    if (typeInputsMatch && request.method === "GET") {
      return Response.json(
        await client.getTypeInputs(
          decodePathParam(typeInputsMatch[1]!, "namespace"),
          decodePathParam(typeInputsMatch[2]!, "workflowType"),
        ),
      );
    }

    const typeMapMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/workflow-types\/([^/]+)\/map$/,
    );
    if (typeMapMatch && request.method === "GET") {
      return Response.json(
        await client.getTypeMap(
          decodePathParam(typeMapMatch[1]!, "namespace"),
          decodePathParam(typeMapMatch[2]!, "workflowType"),
          {
            fresh: url.searchParams.get("fresh") === "1",
            sampleSize: Number(url.searchParams.get("sample")) || undefined,
          },
        ),
      );
    }

    const attentionMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/attention$/,
    );
    if (attentionMatch && request.method === "GET") {
      return Response.json(
        await client.getAttention(
          decodePathParam(attentionMatch[1]!, "namespace"),
        ),
      );
    }

    // ---------- Task Queues route ----------
    const taskQueuesMatch = subPath.match(
      /^\/v1\/namespaces\/([^/]+)\/task-queues$/,
    );
    if (taskQueuesMatch && request.method === "GET") {
      const namespace = decodePathParam(taskQueuesMatch[1]!, "namespace");
      return Response.json(await client.listTaskQueues(namespace));
    }

    // ---------- Cluster & Shards (slate-temporal-next Admin) ----------
    if (request.method === "GET" && subPath === "/v1/cluster/overview") {
      const window = url.searchParams.get("window") ?? "10s";
      return Response.json(await client.getClusterOverview(window));
    }

    if (request.method === "GET" && subPath === "/v1/cluster/traces") {
      if (url.searchParams.get("drain") === "true") {
        return Response.json(
          {
            error:
              "GET /v1/cluster/traces is read-only; use POST /v1/cluster/traces/drain to drain traces",
          },
          { status: 405 },
        );
      }
      return Response.json(await client.getClusterTraces(false));
    }

    if (request.method === "POST" && subPath === "/v1/cluster/traces/drain") {
      return Response.json(await client.getClusterTraces(true));
    }

    if (request.method === "GET" && subPath === "/v1/cluster/usage") {
      const capabilities = await client.getCapabilities();
      if (!capabilities.supportsAdminApi) {
        return Response.json(
          { error: "Admin access is required to inspect cluster usage" },
          { status: 403 },
        );
      }
      return Response.json(await client.getClusterUsage());
    }

    if (subPath === "/v1/cluster/admission") {
      if (request.method === "PUT") {
        const body = await readJsonObject(request);
        if (
          typeof body.class !== "string" ||
          !VALID_ADMISSION_CLASSES.has(body.class)
        ) {
          return Response.json(
            {
              error: formatInvalidEnumMessage(
                "Unsupported admission class",
                body.class,
              ),
            },
            { status: 400 },
          );
        }
        if (
          typeof body.mode !== "string" ||
          !VALID_ADMISSION_MODES.has(body.mode)
        ) {
          return Response.json(
            {
              error: formatInvalidEnumMessage(
                "Unsupported admission mode",
                body.mode,
              ),
            },
            { status: 400 },
          );
        }
        if (body.scope !== undefined && !isValidAdmissionScope(body.scope)) {
          return Response.json(
            {
              error: formatInvalidEnumMessage(
                "Invalid admission scope",
                body.scope,
                '. Expected "server" or "shard:<n>".',
              ),
            },
            { status: 400 },
          );
        }
        if (
          typeof body.ttlS !== "number" ||
          !Number.isFinite(body.ttlS) ||
          body.ttlS <= 0
        ) {
          return Response.json(
            { error: "ttlS must be a positive number" },
            { status: 400 },
          );
        }
        if (
          body.ratePerS !== undefined &&
          (typeof body.ratePerS !== "number" ||
            !Number.isFinite(body.ratePerS) ||
            body.ratePerS <= 0)
        ) {
          return Response.json(
            { error: "ratePerS must be a positive number when provided" },
            { status: 400 },
          );
        }
        return Response.json(
          await client.setAdmission({
            class: body.class as TemporalAdmissionUpdateInput["class"],
            mode: body.mode as TemporalAdmissionUpdateInput["mode"],
            ...(body.ratePerS !== undefined ? { ratePerS: body.ratePerS } : {}),
            ...(body.scope !== undefined ? { scope: body.scope } : {}),
            ttlS: body.ttlS,
          }),
        );
      }
      if (request.method === "DELETE") {
        const body = await readJsonObject(request);
        if (
          typeof body.class !== "string" ||
          !VALID_ADMISSION_CLASSES.has(body.class)
        ) {
          return Response.json(
            {
              error: formatInvalidEnumMessage(
                "Unsupported admission class",
                body.class,
              ),
            },
            { status: 400 },
          );
        }
        if (body.scope !== undefined && !isValidAdmissionScope(body.scope)) {
          return Response.json(
            {
              error: formatInvalidEnumMessage(
                "Invalid admission scope",
                body.scope,
                '. Expected "server" or "shard:<n>".',
              ),
            },
            { status: 400 },
          );
        }
        return Response.json(
          await client.liftAdmission({
            class: body.class as "wait" | "existing" | "new" | "batch",
            ...(body.scope !== undefined ? { scope: body.scope } : {}),
          }),
        );
      }
    }

    const handoffMatch = subPath.match(
      /^\/v1\/cluster\/shards\/(\d+)\/handoff$/,
    );
    if (handoffMatch && request.method === "POST") {
      const shardId = Number.parseInt(handoffMatch[1]!, 10);
      const body = await readJsonObject(request, { allowEmpty: true });
      if (body.to !== undefined && typeof body.to !== "string") {
        return Response.json(
          { error: "to must be a string when provided" },
          { status: 400 },
        );
      }
      return Response.json(await client.handoffShard(shardId, body.to ?? ""));
    }

    if (request.method === "POST" && subPath === "/v1/cluster/tls/reload") {
      return Response.json(await client.reloadTls());
    }

    return Response.json({ error: `Not found: ${subPath}` }, { status: 404 });
  } catch (err) {
    return Response.json(
      { error: formatGrpcError(err) },
      { status: grpcStatusToHttp(err) },
    );
  }
}
