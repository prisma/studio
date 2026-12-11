import { timingSafeEqual } from "node:crypto";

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

export interface TemporalBffRouterOptions {
  /** Explicitly opt into unauthenticated remote access even with external credentials. */
  allowRemoteUnauthenticated?: boolean;
  /** Optional custom caller authorization check (returns true to allow). */
  authorize?: (request: Request) => boolean | Promise<boolean>;
  /** Shared bearer token required on `Authorization: Bearer <token>`. */
  authToken?: string;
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

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "[::1]"
  );
}

function bearerMatches(
  authorizationHeader: string | null,
  expectedToken: string,
): boolean {
  if (!authorizationHeader) {
    return false;
  }
  const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
  if (!match?.[1]) {
    return false;
  }
  const actual = Buffer.from(match[1].trim(), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (actual.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(actual, expected);
}

async function authorizeTemporalBffRequest(
  client: TemporalGrpcBffClient,
  request: Request,
  url: URL,
  options: TemporalBffRouterOptions = {},
): Promise<Response | null> {
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) {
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

  if (options.authorize) {
    const allowed = await options.authorize(request);
    if (!allowed) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    return null;
  }

  const configuredToken =
    options.authToken?.trim() ||
    process.env.STUDIO_TEMPORAL_BFF_TOKEN?.trim() ||
    "";
  if (configuredToken.length > 0) {
    if (!bearerMatches(request.headers.get("authorization"), configuredToken)) {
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

  if (
    !allowRemoteUnauth &&
    typeof client.hasExternalCredentials === "function" &&
    client.hasExternalCredentials()
  ) {
    const forwarded =
      request.headers.has("x-forwarded-for") ||
      request.headers.has("forwarded");
    if (forwarded || !isLoopbackHostname(url.hostname)) {
      return Response.json(
        {
          error:
            "External Temporal credentials require caller authorization (set STUDIO_TEMPORAL_BFF_TOKEN) or local loopback access.",
        },
        { status: 401 },
      );
    }
  }

  return null;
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
              error: `Unsupported Workflow ID reuse policy: ${String(body.idReusePolicy)}`,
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
          { error: `Unsupported bulk action: ${String(body.action)}` },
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
            { error: `Unsupported bulk action: ${String(body.action)}` },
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
              error: `Unsupported activity operation: ${String(body.operation)}`,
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
        return Response.json(
          await client.listSchedules(namespace, { nextPageToken, pageSize }),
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
          { error: `Unsupported bulk schedule action: ${String(body.action)}` },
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
              error: `Unsupported schedule patch action: ${String(body.action)}`,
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

    if (subPath === "/v1/cluster/admission") {
      if (request.method === "PUT") {
        const body = await readJsonObject(request);
        if (
          typeof body.class !== "string" ||
          !VALID_ADMISSION_CLASSES.has(body.class)
        ) {
          return Response.json(
            { error: `Unsupported admission class: ${String(body.class)}` },
            { status: 400 },
          );
        }
        if (
          typeof body.mode !== "string" ||
          !VALID_ADMISSION_MODES.has(body.mode)
        ) {
          return Response.json(
            { error: `Unsupported admission mode: ${String(body.mode)}` },
            { status: 400 },
          );
        }
        if (body.scope !== undefined && !isValidAdmissionScope(body.scope)) {
          return Response.json(
            {
              error: `Invalid admission scope: ${String(body.scope)}. Expected "server" or "shard:<n>".`,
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
            { error: `Unsupported admission class: ${String(body.class)}` },
            { status: 400 },
          );
        }
        if (body.scope !== undefined && !isValidAdmissionScope(body.scope)) {
          return Response.json(
            {
              error: `Invalid admission scope: ${String(body.scope)}. Expected "server" or "shard:<n>".`,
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
