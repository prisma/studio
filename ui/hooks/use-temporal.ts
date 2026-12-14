import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo, useState } from "react";

import type {
  TemporalActivityOperation,
  TemporalAdmissionUpdateInput,
  TemporalAttentionResponse,
  TemporalBulkActionRequest,
  TemporalBulkActionResponse,
  TemporalBulkJob,
  TemporalBulkJobRequest,
  TemporalBulkScheduleRequest,
  TemporalBulkScheduleResponse,
  TemporalCapabilities,
  TemporalClusterOverview,
  TemporalClusterTracesResponse,
  TemporalCreateScheduleInput,
  TemporalExecutionDetail,
  TemporalFacets,
  TemporalFollowMode,
  TemporalListSchedulesResponse,
  TemporalListWorkflowsResponse,
  TemporalNamespace,
  TemporalPatchScheduleInput,
  TemporalQueryResult,
  TemporalScheduleDetail,
  TemporalStartWorkflowInput,
  TemporalStartWorkflowResult,
  TemporalTaskQueuesResponse,
  TemporalTypeInputsResponse,
  TemporalTypeMapResponse,
  TemporalUpdateResult,
  TemporalUsageSummary,
  TemporalWorkersResponse,
  TemporalWorkflowSort,
} from "@/data/temporal";

import { useStudio } from "../studio/context";

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

async function temporalFetch<T>(
  baseUrl: string,
  subPath: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(`${trimTrailingSlash(baseUrl)}${subPath}`, {
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  if (!res.ok) {
    let message = `Temporal request failed (${res.status} ${res.statusText})`;
    try {
      const payload = (await res.json()) as { error?: string };
      if (payload.error) {
        message = payload.error;
      }
    } catch {
      // ignore parse failure
    }
    throw Object.assign(new Error(message), { status: res.status });
  }

  return (await res.json()) as T;
}

function isRefusedTemporalRequest(error: unknown): boolean {
  const status = (error as { status?: unknown } | null | undefined)?.status;
  return (
    typeof status === "number" &&
    status >= 400 &&
    status < 500 &&
    status !== 429
  );
}

/**
 * A request the server refused (an invalid filter, an unknown workflow) fails
 * the same way every time, so its error is shown at once. A server failure, a
 * busy server (429) and a network failure are tried twice more.
 */
export function shouldRetryTemporalRequest(
  failureCount: number,
  error: unknown,
): boolean {
  return !isRefusedTemporalRequest(error) && failureCount < 2;
}

/**
 * True for a query that should stop automatic polling: either a failed first
 * load (no data yet) or a refused 4xx refresh (retrying on a timer would just
 * repeat the same rejected request). Transient refresh failures keep polling.
 */
function shouldStopPolling(query: {
  state: { data: unknown; error: unknown; status: string };
}): boolean {
  return (
    query.state.status === "error" &&
    (query.state.data === undefined ||
      isRefusedTemporalRequest(query.state.error))
  );
}

/**
 * How often a query polls. It stops while refresh is paused, after a failed
 * first load, or after a refused 4xx refresh.
 */
function pollEvery(followMode: TemporalFollowMode, intervalMs: number) {
  return (query: {
    state: { data: unknown; error: unknown; status: string };
  }) =>
    followMode === "paused" || shouldStopPolling(query) ? false : intervalMs;
}

/**
 * Keeps placeholder data only when the previous query belongs to the same
 * Temporal BFF URL and namespace.
 */
function sameTemporalScope(
  previousQuery: { queryKey: readonly unknown[] } | undefined,
  temporalUrl: string | undefined,
  namespace: string,
): boolean {
  return (
    previousQuery?.queryKey[2] === temporalUrl &&
    previousQuery?.queryKey[3] === namespace
  );
}

let nextTypeMapRedrawToken = 0;

export function useTemporalCapabilities() {
  const { isViewAllowed, temporalUrl } = useStudio();
  const isTemporalAllowed = isViewAllowed ? isViewAllowed("temporal") : true;
  const enabled =
    isTemporalAllowed &&
    typeof temporalUrl === "string" &&
    temporalUrl.length > 0;

  return useQuery<TemporalCapabilities>({
    enabled,
    queryFn: ({ signal }) =>
      temporalFetch<TemporalCapabilities>(temporalUrl!, "/v1/capabilities", {
        signal,
      }),
    queryKey: ["temporal", "capabilities", temporalUrl],
    staleTime: 60_000,
    retry: shouldRetryTemporalRequest,
  });
}

export function useTemporalNamespaces() {
  const { isViewAllowed, temporalUrl } = useStudio();
  const isTemporalAllowed = isViewAllowed ? isViewAllowed("temporal") : true;
  const enabled =
    isTemporalAllowed &&
    typeof temporalUrl === "string" &&
    temporalUrl.length > 0;

  return useQuery<TemporalNamespace[]>({
    enabled,
    queryFn: async ({ signal }) => {
      const data = await temporalFetch<{ namespaces: TemporalNamespace[] }>(
        temporalUrl!,
        "/v1/namespaces",
        { signal },
      );
      return data.namespaces;
    },
    queryKey: ["temporal", "namespaces", temporalUrl],
    staleTime: 30_000,
    retry: shouldRetryTemporalRequest,
  });
}

export function useTemporalNamespaceDetail(args: {
  enabled?: boolean;
  namespace: string;
}) {
  const { isViewAllowed, temporalUrl } = useStudio();
  const isTemporalAllowed = isViewAllowed ? isViewAllowed("temporal") : true;
  const enabled =
    isTemporalAllowed &&
    (args.enabled ?? true) &&
    typeof temporalUrl === "string" &&
    temporalUrl.length > 0 &&
    args.namespace.length > 0;

  return useQuery<TemporalNamespace>({
    enabled,
    queryFn: ({ signal }) =>
      temporalFetch<TemporalNamespace>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(args.namespace)}/detail`,
        { signal },
      ),
    queryKey: ["temporal", "namespace-detail", temporalUrl, args.namespace],
    retry: shouldRetryTemporalRequest,
    staleTime: 60_000,
  });
}

export function temporalFullHistoryUrl(args: {
  baseUrl: string;
  namespace: string;
  runId: string;
  workflowId: string;
}): string {
  return `${trimTrailingSlash(args.baseUrl)}/v1/namespaces/${encodeURIComponent(args.namespace)}/workflows/${encodeURIComponent(args.workflowId)}/runs/${encodeURIComponent(args.runId)}/history.json`;
}

export function useTemporalWorkflows(args: {
  /** False sends no request, for a caller that has nothing to ask yet. */
  enabled?: boolean;
  followMode: TemporalFollowMode;
  /** False skips the status counts, which cost the server a scan of the namespace. */
  includeCounts?: boolean;
  namespace: string;
  pageSize?: number;
  /** The token the previous page returned. Empty for the first page. */
  pageToken?: string;
  query: string;
  sort?: TemporalWorkflowSort;
}) {
  const { temporalUrl } = useStudio();
  const {
    namespace,
    query,
    followMode,
    includeCounts = true,
    pageSize = 50,
    pageToken = "",
    sort,
  } = args;
  const sortKey = sort ? `${sort.field}:${sort.direction}` : "";
  const enabled =
    args.enabled !== false &&
    typeof temporalUrl === "string" &&
    temporalUrl.length > 0 &&
    namespace.length > 0;
  const fetchWorkflows = (part: "counts" | "rows", signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (query.trim().length > 0) {
      params.set("query", query.trim());
    }
    params.set("pageSize", String(pageSize));
    params.set(part === "rows" ? "counts" : "list", "0");
    if (sort) {
      params.set("sort", sort.field);
      params.set("dir", sort.direction);
    }
    if (part === "rows" && pageToken.length > 0) {
      params.set("nextPageToken", pageToken);
    }
    return temporalFetch<TemporalListWorkflowsResponse>(
      temporalUrl!,
      `/v1/namespaces/${encodeURIComponent(namespace)}/workflows?${params.toString()}`,
      { signal },
    );
  };

  const rows = useQuery<TemporalListWorkflowsResponse>({
    enabled,
    placeholderData: (previous, previousQuery) =>
      sameTemporalScope(previousQuery, temporalUrl, namespace)
        ? previous
        : undefined,
    queryFn: ({ signal }) => fetchWorkflows("rows", signal),
    queryKey: [
      "temporal",
      "workflows",
      temporalUrl,
      namespace,
      query,
      pageSize,
      "rows",
      sortKey,
      pageToken,
    ],
    refetchInterval: pollEvery(followMode, 5_000),
    retry: shouldRetryTemporalRequest,
  });
  // A sorted response already includes exact counts from the BFF's sorted copy.
  const rowsHaveSortedCounts =
    rows.data?.sorted !== undefined && !rows.isPlaceholderData;
  // A count can take seconds, because some servers scan the whole namespace
  // for it. So counts load apart from the rows and refresh less often.
  // No placeholder: the counts of the previous filter would be wrong for a new one.
  const counts = useQuery<TemporalListWorkflowsResponse>({
    enabled: enabled && includeCounts && !rowsHaveSortedCounts,
    queryFn: ({ signal }) => fetchWorkflows("counts", signal),
    queryKey: [
      "temporal",
      "workflows",
      temporalUrl,
      namespace,
      query,
      0,
      "counts",
      sortKey,
    ],
    refetchInterval: pollEvery(followMode, 15_000),
    retry: shouldRetryTemporalRequest,
  });
  const data = useMemo(
    () =>
      rows.data && !rowsHaveSortedCounts && counts.data
        ? {
            ...rows.data,
            countsByStatus: counts.data.countsByStatus,
            exceededScanLimit: counts.data.exceededScanLimit,
            totalCount: counts.data.totalCount,
            totalLowerBound: counts.data.totalLowerBound,
          }
        : rows.data,
    [counts.data, rows.data, rowsHaveSortedCounts],
  );

  return {
    ...rows,
    data,
    /** False while the counts of this filter are still on their way. */
    hasCounts: rowsHaveSortedCounts || counts.data !== undefined,
    /** True while the first counts of this filter are on their way. */
    isCounting:
      !rowsHaveSortedCounts &&
      counts.isPending &&
      counts.fetchStatus === "fetching",
    refetch: () => {
      if (includeCounts && !rowsHaveSortedCounts) {
        void counts.refetch();
      }
      return rows.refetch();
    },
  };
}

/**
 * How many runs match a filter, in each status. With no filter it is the same
 * request as the counts of the unfiltered Workflows list, so they share one
 * response.
 */
export function useTemporalWorkflowCounts(args: {
  /** False sends no request, for a caller that does not need the counts yet. */
  enabled?: boolean;
  followMode: TemporalFollowMode;
  namespace: string;
  query?: string;
  /** A server that lists by Workflow Id counts a sorted filter from its copy of the matching runs. */
  sort?: TemporalWorkflowSort;
}) {
  const { isViewAllowed, temporalUrl } = useStudio();
  const isTemporalAllowed = isViewAllowed ? isViewAllowed("temporal") : true;
  const { followMode, namespace } = args;
  const query = args.query?.trim() ?? "";
  const sort = args.sort;

  return useQuery<TemporalListWorkflowsResponse>({
    enabled:
      isTemporalAllowed &&
      args.enabled !== false &&
      typeof temporalUrl === "string" &&
      temporalUrl.length > 0 &&
      namespace.length > 0,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ list: "0" });

      if (query.length > 0) {
        params.set("query", query);
      }

      if (sort) {
        params.set("sort", sort.field);
        params.set("dir", sort.direction);
      }

      return temporalFetch<TemporalListWorkflowsResponse>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflows?${params.toString()}`,
        { signal },
      );
    },
    queryKey: [
      "temporal",
      "workflows",
      temporalUrl,
      namespace,
      query,
      0,
      "counts",
      sort ? `${sort.field}:${sort.direction}` : "",
    ],
    refetchInterval: pollEvery(followMode, 15_000),
    retry: shouldRetryTemporalRequest,
  });
}

export function useTemporalWorkflowDetail(args: {
  enabled?: boolean;
  followMode?: TemporalFollowMode;
  namespace: string;
  runId?: string;
  workflowId?: string;
}) {
  const { temporalUrl } = useStudio();
  const {
    namespace,
    workflowId,
    runId,
    followMode = "paused",
    enabled = true,
  } = args;
  const isReady =
    enabled &&
    typeof temporalUrl === "string" &&
    temporalUrl.length > 0 &&
    namespace.length > 0 &&
    typeof workflowId === "string" &&
    workflowId.length > 0;

  return useQuery<TemporalExecutionDetail>({
    enabled: isReady,
    placeholderData: (previous, previousQuery) =>
      previous !== undefined &&
      sameTemporalScope(previousQuery, temporalUrl, namespace) &&
      previous.execution.workflowId === workflowId &&
      (!runId || previous.execution.runId === runId)
        ? previous
        : undefined,
    queryFn: ({ signal }) =>
      fetchWorkflowDetail(temporalUrl!, namespace, workflowId!, runId, signal),
    queryKey: [
      "temporal",
      "workflow-detail",
      temporalUrl,
      namespace,
      workflowId,
      runId,
    ],
    refetchInterval: (query) => {
      if (followMode === "paused" || shouldStopPolling(query)) return false;
      const status = query.state.data?.execution.status;
      if (runId && status && status !== "Running" && status !== "Paused") {
        return false;
      }
      return 3_000;
    },
    retry: shouldRetryTemporalRequest,
  });
}

function fetchWorkflowDetail(
  temporalUrl: string,
  namespace: string,
  workflowId: string,
  runId: string | undefined,
  signal?: AbortSignal,
) {
  const qs = runId ? `?runId=${encodeURIComponent(runId)}` : "";

  return temporalFetch<TemporalExecutionDetail>(
    temporalUrl,
    `/v1/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(workflowId)}${qs}`,
    { signal },
  );
}

/** The details of several runs at once, for the Child Workflows a timeline shows inline. */
export function useTemporalWorkflowDetails(args: {
  namespace: string;
  runs: Array<{ namespace?: string; runId?: string; workflowId: string }>;
}) {
  const { temporalUrl } = useStudio();
  const { namespace, runs } = args;

  return useQueries({
    queries: runs.map((run) => {
      const runNamespace = run.namespace || namespace;
      return {
        enabled:
          typeof temporalUrl === "string" &&
          temporalUrl.length > 0 &&
          runNamespace.length > 0,
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          fetchWorkflowDetail(
            temporalUrl!,
            runNamespace,
            run.workflowId,
            run.runId,
            signal,
          ),
        queryKey: [
          "temporal",
          "workflow-detail",
          temporalUrl,
          runNamespace,
          run.workflowId,
          run.runId,
        ] as const,
        retry: shouldRetryTemporalRequest,
        staleTime: 10_000,
      };
    }),
  });
}

export interface TemporalHandlerDefinition {
  description?: string;
  name: string;
}

export interface TemporalWorkflowMetadata {
  currentDetails?: string;
  queries: TemporalHandlerDefinition[];
  signals: TemporalHandlerDefinition[];
  updates: TemporalHandlerDefinition[];
}

function readHandlerDefinitions(value: unknown): TemporalHandlerDefinition[] {
  return Array.isArray(value)
    ? value.flatMap((item: { description?: unknown; name?: unknown }) =>
        // Names that start with two underscores are the SDK's own handlers.
        typeof item?.name === "string" && !item.name.startsWith("__")
          ? [
              {
                ...(typeof item.description === "string" && item.description
                  ? { description: item.description }
                  : {}),
                name: item.name,
              },
            ]
          : [],
      )
    : [];
}

/**
 * The Queries, Signals and Updates a Workflow handles, and its current details
 * text. The Worker answers this through the SDK's built-in
 * `__temporal_workflow_metadata` Query, so it needs a running Worker.
 */
export function useTemporalWorkflowMetadata(args: {
  enabled?: boolean;
  namespace: string;
  runId?: string;
  workflowId: string;
}) {
  const { temporalUrl } = useStudio();
  const { enabled = true, namespace, runId, workflowId } = args;

  return useQuery<TemporalWorkflowMetadata>({
    enabled:
      enabled &&
      typeof temporalUrl === "string" &&
      temporalUrl.length > 0 &&
      workflowId.length > 0,
    queryFn: async ({ signal }) => {
      const response = await temporalFetch<TemporalQueryResult>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(workflowId)}/query`,
        {
          body: JSON.stringify({
            queryType: "__temporal_workflow_metadata",
            runId,
          }),
          method: "POST",
          signal,
        },
      );
      const result = (response.result ?? {}) as {
        currentDetails?: unknown;
        definition?: Record<string, unknown>;
      };

      return {
        ...(typeof result.currentDetails === "string" && result.currentDetails
          ? { currentDetails: result.currentDetails }
          : {}),
        queries: readHandlerDefinitions(result.definition?.queryDefinitions),
        signals: readHandlerDefinitions(result.definition?.signalDefinitions),
        updates: readHandlerDefinitions(result.definition?.updateDefinitions),
      };
    },
    queryKey: [
      "temporal",
      "workflow-metadata",
      temporalUrl,
      namespace,
      workflowId,
      runId,
    ],
    retry: false,
    staleTime: 30_000,
  });
}

/** The Workflow's call stack, from the SDK's built-in `__stack_trace` Query. */
export function useTemporalWorkflowStack(args: {
  enabled?: boolean;
  namespace: string;
  runId?: string;
  workflowId: string;
}) {
  const { temporalUrl } = useStudio();
  const { enabled = true, namespace, runId, workflowId } = args;

  return useQuery<string>({
    enabled:
      enabled &&
      typeof temporalUrl === "string" &&
      temporalUrl.length > 0 &&
      workflowId.length > 0,
    queryFn: async ({ signal }) => {
      const response = await temporalFetch<TemporalQueryResult>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(workflowId)}/query`,
        {
          body: JSON.stringify({ queryType: "__stack_trace", runId }),
          method: "POST",
          signal,
        },
      );

      return typeof response.result === "string"
        ? response.result
        : JSON.stringify(response.result, null, 2);
    },
    queryKey: [
      "temporal",
      "workflow-stack",
      temporalUrl,
      namespace,
      workflowId,
      runId,
    ],
    retry: false,
  });
}

export function useTemporalActions(namespace: string) {
  const { temporalUrl } = useStudio();
  const queryClient = useQueryClient();

  const invalidate = async (workflowId?: string) => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["temporal", "workflows", temporalUrl, namespace],
      }),
      queryClient.invalidateQueries({
        queryKey: ["temporal", "attention", temporalUrl, namespace],
      }),
    ]);
    if (workflowId) {
      await queryClient.invalidateQueries({
        queryKey: [
          "temporal",
          "workflow-detail",
          temporalUrl,
          namespace,
          workflowId,
        ],
      });
    }
  };

  const startWorkflow = useMutation({
    mutationFn: (input: TemporalStartWorkflowInput) =>
      temporalFetch<TemporalStartWorkflowResult>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflows`,
        {
          body: JSON.stringify(input),
          method: "POST",
        },
      ),
    onSuccess: async () => {
      await invalidate();
    },
  });

  const queryWorkflow = useMutation({
    mutationFn: (args: {
      args?: unknown[];
      queryType: string;
      runId?: string;
      workflowId: string;
    }) =>
      temporalFetch<TemporalQueryResult>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(args.workflowId)}/query`,
        {
          body: JSON.stringify({
            args: args.args,
            queryType: args.queryType,
            runId: args.runId,
          }),
          method: "POST",
        },
      ),
  });

  const signalWorkflow = useMutation({
    mutationFn: (args: {
      args?: unknown[];
      runId?: string;
      signalName: string;
      workflowId: string;
    }) =>
      temporalFetch<{ ok: true }>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(args.workflowId)}/signal`,
        {
          body: JSON.stringify({
            args: args.args,
            runId: args.runId,
            signalName: args.signalName,
          }),
          method: "POST",
        },
      ),
    onSuccess: async (_, vars) => {
      await invalidate(vars.workflowId);
    },
  });

  const updateWorkflow = useMutation({
    mutationFn: (args: {
      args?: unknown[];
      runId?: string;
      updateName: string;
      workflowId: string;
    }) =>
      temporalFetch<TemporalUpdateResult>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(args.workflowId)}/update`,
        {
          body: JSON.stringify({
            args: args.args,
            runId: args.runId,
            updateName: args.updateName,
          }),
          method: "POST",
        },
      ),
    onSuccess: async (_, vars) => {
      await invalidate(vars.workflowId);
    },
  });

  const cancelWorkflow = useMutation({
    mutationFn: (args: {
      reason?: string;
      runId?: string;
      workflowId: string;
    }) =>
      temporalFetch<{ ok: true }>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(args.workflowId)}/cancel`,
        {
          body: JSON.stringify({ reason: args.reason, runId: args.runId }),
          method: "POST",
        },
      ),
    onSuccess: async (_, vars) => {
      await invalidate(vars.workflowId);
    },
  });

  const terminateWorkflow = useMutation({
    mutationFn: (args: {
      reason?: string;
      runId?: string;
      workflowId: string;
    }) =>
      temporalFetch<{ ok: true }>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(args.workflowId)}/terminate`,
        {
          body: JSON.stringify({ reason: args.reason, runId: args.runId }),
          method: "POST",
        },
      ),
    onSuccess: async (_, vars) => {
      await invalidate(vars.workflowId);
    },
  });

  const bulkAction = useMutation({
    mutationFn: (req: TemporalBulkActionRequest) =>
      temporalFetch<TemporalBulkActionResponse>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflows/bulk`,
        {
          body: JSON.stringify(req),
          method: "POST",
        },
      ),
    onSuccess: async () => {
      await invalidate();
    },
  });

  const resetStickyTaskQueue = useMutation({
    mutationFn: (args: { runId?: string; workflowId: string }) =>
      temporalFetch<{ ok: true }>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(args.workflowId)}/reset-sticky`,
        {
          body: JSON.stringify({ runId: args.runId }),
          method: "POST",
        },
      ),
    onSuccess: async (_, vars) => {
      await invalidate(vars.workflowId);
    },
  });

  const postWorkflowAction = <T>(
    workflowId: string,
    action: string,
    body: Record<string, unknown>,
  ) =>
    temporalFetch<T>(
      temporalUrl!,
      `/v1/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(workflowId)}/${action}`,
      { body: JSON.stringify(body), method: "POST" },
    );

  const resetWorkflow = useMutation({
    mutationFn: (args: {
      eventId: number;
      reason?: string;
      runId: string;
      workflowId: string;
    }) => postWorkflowAction<{ runId: string }>(args.workflowId, "reset", args),
    onSuccess: async (_, vars) => {
      await invalidate(vars.workflowId);
    },
  });

  const activityOperation = useMutation({
    mutationFn: (args: {
      activityId: string;
      operation: TemporalActivityOperation;
      runId?: string;
      workflowId: string;
    }) => postWorkflowAction<{ ok: true }>(args.workflowId, "activity", args),
    onSuccess: async (_, vars) => {
      await invalidate(vars.workflowId);
    },
  });

  const setWorkflowPaused = useMutation({
    mutationFn: (args: {
      paused: boolean;
      runId?: string;
      workflowId: string;
    }) =>
      postWorkflowAction<{ ok: true }>(
        args.workflowId,
        args.paused ? "pause" : "unpause",
        { runId: args.runId },
      ),
    onSuccess: async (_, vars) => {
      await invalidate(vars.workflowId);
    },
  });

  return {
    activityOperation,
    bulkAction,
    cancelWorkflow,
    queryWorkflow,
    resetWorkflow,
    resetStickyTaskQueue,
    setWorkflowPaused,
    signalWorkflow,
    startWorkflow,
    terminateWorkflow,
    updateWorkflow,
  };
}

const MAX_SCHEDULE_SEARCH_PAGES = 20;

export function useTemporalSchedules(args: {
  enabled?: boolean;
  /** Follow nextPageToken to load schedules across pages, e.g. for command search. */
  fetchAllPages?: boolean;
  followMode: TemporalFollowMode;
  namespace: string;
  pageToken?: string;
}) {
  const { temporalUrl } = useStudio();
  const { fetchAllPages = false, followMode, namespace, pageToken = "" } = args;
  const enabled =
    args.enabled !== false &&
    typeof temporalUrl === "string" &&
    temporalUrl.length > 0 &&
    namespace.length > 0;

  return useQuery<TemporalListSchedulesResponse>({
    enabled,
    placeholderData: (previous, previousQuery) =>
      sameTemporalScope(previousQuery, temporalUrl, namespace)
        ? previous
        : undefined,
    queryFn: async ({ signal }) => {
      if (!fetchAllPages) {
        const qs = pageToken
          ? `?nextPageToken=${encodeURIComponent(pageToken)}`
          : "";
        return await temporalFetch<TemporalListSchedulesResponse>(
          temporalUrl!,
          `/v1/namespaces/${encodeURIComponent(namespace)}/schedules${qs}`,
          { signal },
        );
      }

      const allSchedules: TemporalListSchedulesResponse["schedules"] = [];
      const seenTokens = new Set<string>();
      let cursor: string | undefined = pageToken || undefined;

      for (let page = 0; page < MAX_SCHEDULE_SEARCH_PAGES; page++) {
        const qs = cursor ? `?nextPageToken=${encodeURIComponent(cursor)}` : "";
        const response = await temporalFetch<TemporalListSchedulesResponse>(
          temporalUrl!,
          `/v1/namespaces/${encodeURIComponent(namespace)}/schedules${qs}`,
          { signal },
        );
        allSchedules.push(...response.schedules);

        if (!response.nextPageToken || seenTokens.has(response.nextPageToken)) {
          return { schedules: allSchedules };
        }
        seenTokens.add(response.nextPageToken);
        cursor = response.nextPageToken;
      }

      return { nextPageToken: cursor, schedules: allSchedules };
    },
    queryKey: [
      "temporal",
      "schedules",
      temporalUrl,
      namespace,
      fetchAllPages ? `all:${pageToken}` : pageToken,
    ],
    refetchInterval: pollEvery(followMode, 15_000),
    retry: shouldRetryTemporalRequest,
  });
}

export function useTemporalScheduleDetail(args: {
  namespace: string;
  scheduleId?: string;
}) {
  const { temporalUrl } = useStudio();
  const { namespace, scheduleId } = args;
  const enabled =
    typeof temporalUrl === "string" &&
    temporalUrl.length > 0 &&
    namespace.length > 0 &&
    typeof scheduleId === "string" &&
    scheduleId.length > 0;

  return useQuery<TemporalScheduleDetail>({
    enabled,
    placeholderData: (previous, previousQuery) =>
      sameTemporalScope(previousQuery, temporalUrl, namespace) &&
      previous?.scheduleId === scheduleId
        ? previous
        : undefined,
    queryFn: ({ signal }) =>
      temporalFetch<TemporalScheduleDetail>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/schedules/${encodeURIComponent(scheduleId!)}`,
        { signal },
      ),
    queryKey: [
      "temporal",
      "schedule-detail",
      temporalUrl,
      namespace,
      scheduleId,
    ],
    retry: shouldRetryTemporalRequest,
  });
}

export function useTemporalScheduleActions(namespace: string) {
  const { temporalUrl } = useStudio();
  const queryClient = useQueryClient();

  const invalidate = async (scheduleId?: string) => {
    await queryClient.invalidateQueries({
      queryKey: ["temporal", "schedules", temporalUrl, namespace],
    });
    if (scheduleId) {
      await queryClient.invalidateQueries({
        queryKey: [
          "temporal",
          "schedule-detail",
          temporalUrl,
          namespace,
          scheduleId,
        ],
      });
    }
  };

  const createSchedule = useMutation({
    mutationFn: (input: TemporalCreateScheduleInput) =>
      temporalFetch<{ ok: true; scheduleId: string }>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/schedules`,
        {
          body: JSON.stringify(input),
          method: "POST",
        },
      ),
    onSuccess: async () => {
      await invalidate();
    },
  });

  const updateSchedule = useMutation({
    mutationFn: (input: TemporalCreateScheduleInput) =>
      temporalFetch<{ ok: true; scheduleId: string }>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/schedules/${encodeURIComponent(input.scheduleId)}`,
        {
          body: JSON.stringify(input),
          method: "PUT",
        },
      ),
    onSuccess: async (_, input) => {
      await invalidate(input.scheduleId);
    },
  });

  const patchSchedule = useMutation({
    mutationFn: (args: {
      input: TemporalPatchScheduleInput;
      scheduleId: string;
    }) =>
      temporalFetch<{ ok: true }>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/schedules/${encodeURIComponent(args.scheduleId)}/patch`,
        {
          body: JSON.stringify(args.input),
          method: "POST",
        },
      ),
    onSuccess: async (_, vars) => {
      await invalidate(vars.scheduleId);
    },
  });

  const deleteSchedule = useMutation({
    mutationFn: (scheduleId: string) =>
      temporalFetch<{ ok: true }>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/schedules/${encodeURIComponent(scheduleId)}`,
        { method: "DELETE" },
      ),
    onSuccess: async () => {
      await invalidate();
    },
  });

  const previewMatchingTimes = useMutation({
    mutationFn: (args: {
      endTime: string;
      scheduleId: string;
      startTime: string;
    }) =>
      temporalFetch<{ times: string[] }>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/schedules/${encodeURIComponent(args.scheduleId)}/matching-times`,
        {
          body: JSON.stringify({
            endTime: args.endTime,
            startTime: args.startTime,
          }),
          method: "POST",
        },
      ),
  });

  const bulkScheduleAction = useMutation({
    mutationFn: (req: TemporalBulkScheduleRequest) =>
      temporalFetch<TemporalBulkScheduleResponse>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/schedules/bulk`,
        {
          body: JSON.stringify(req),
          method: "POST",
        },
      ),
    onSuccess: async () => {
      await invalidate();
    },
  });

  return {
    bulkScheduleAction,
    createSchedule,
    deleteSchedule,
    patchSchedule,
    previewMatchingTimes,
    updateSchedule,
  };
}

/**
 * A bulk action that the BFF runs in the background. `start` returns once the
 * job exists; `job` then follows its progress until it finishes.
 */
export function useTemporalBulkJob(namespace: string) {
  const { temporalUrl } = useStudio();
  const queryClient = useQueryClient();
  const basePath = `/v1/namespaces/${encodeURIComponent(namespace)}/bulk-jobs`;
  const start = useMutation({
    mutationFn: (request: TemporalBulkJobRequest) =>
      temporalFetch<TemporalBulkJob>(temporalUrl!, basePath, {
        body: JSON.stringify(request),
        method: "POST",
      }),
  });
  const jobId = start.data?.id;
  const job = useQuery<TemporalBulkJob>({
    enabled: Boolean(jobId),
    queryFn: async ({ signal }) => {
      const next = await temporalFetch<TemporalBulkJob>(
        temporalUrl!,
        `${basePath}/${jobId}`,
        { signal },
      );

      if (next.state !== "running") {
        void queryClient.invalidateQueries({
          queryKey: ["temporal", "workflows", temporalUrl, namespace],
        });
      }

      return next;
    },
    queryKey: ["temporal", "bulk-job", temporalUrl, namespace, jobId],
    refetchInterval: (query) =>
      query.state.status === "error" ||
      (query.state.data && query.state.data.state !== "running")
        ? false
        : 1_000,
    retry: shouldRetryTemporalRequest,
  });
  const abort = useMutation({
    mutationFn: () =>
      temporalFetch<TemporalBulkJob>(temporalUrl!, `${basePath}/${jobId}`, {
        method: "DELETE",
      }),
  });

  return {
    abort,
    error: job.error,
    job: start.data ? (job.data ?? start.data) : undefined,
    reset: start.reset,
    start,
  };
}

/** The Workflow Types and Task Queues in use, for suggestions in forms and filters. */
export function useTemporalFacets(namespace: string) {
  const { temporalUrl } = useStudio();

  return useQuery<TemporalFacets>({
    enabled:
      typeof temporalUrl === "string" &&
      temporalUrl.length > 0 &&
      namespace.length > 0,
    queryFn: ({ signal }) =>
      temporalFetch<TemporalFacets>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/facets`,
        { signal },
      ),
    queryKey: ["temporal", "facets", temporalUrl, namespace],
    staleTime: 30_000,
    retry: shouldRetryTemporalRequest,
  });
}

/** The inputs of the newest runs of a Workflow Type, for the form that starts a run. */
export function useTemporalTypeInputs(args: {
  /** False sends no request, as for a type that no run has used. */
  enabled: boolean;
  namespace: string;
  workflowType: string;
}) {
  const { temporalUrl } = useStudio();
  const { enabled, namespace, workflowType } = args;

  return useQuery<TemporalTypeInputsResponse>({
    enabled:
      enabled &&
      typeof temporalUrl === "string" &&
      temporalUrl.length > 0 &&
      namespace.length > 0 &&
      workflowType.length > 0,
    queryFn: ({ signal }) =>
      temporalFetch<TemporalTypeInputsResponse>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflow-types/${encodeURIComponent(workflowType)}/inputs`,
        { signal },
      ),
    queryKey: ["temporal", "type-inputs", temporalUrl, namespace, workflowType],
    staleTime: 30_000,
    retry: shouldRetryTemporalRequest,
  });
}

/** The diagram of a Workflow Type, drawn from a sample of its runs. */
export function useTemporalTypeMap(args: {
  followMode: TemporalFollowMode;
  namespace: string;
  /**
   * Counts the user's redraws. A new count asks the server to draw again now
   * instead of returning a diagram up to a minute old; later polls do not.
   */
  redraw?: number;
  /** How many runs to draw from; the server's default is 40. */
  sampleSize?: number;
  workflowType: string | null;
}) {
  const { temporalUrl } = useStudio();
  const queryClient = useQueryClient();
  const { followMode, namespace, redraw = 0, sampleSize, workflowType } = args;
  const scopeKey = `${temporalUrl ?? ""}\0${namespace}\0${workflowType ?? ""}\0${sampleSize ?? 0}`;
  const [redrawState, setRedrawState] = useState<{
    redraw: number;
    scopeKey: string;
    token: number;
  }>(() => ({
    redraw,
    scopeKey,
    token: redraw > 0 ? ++nextTypeMapRedrawToken : 0,
  }));

  if (redrawState.scopeKey !== scopeKey || redrawState.redraw !== redraw) {
    setRedrawState({
      redraw,
      scopeKey,
      token: redraw > 0 ? ++nextTypeMapRedrawToken : 0,
    });
  }

  const redrawToken =
    redrawState.scopeKey === scopeKey && redrawState.redraw === redraw
      ? redrawState.token
      : 0;
  const queryKey: [
    "temporal",
    "type-map",
    string | undefined,
    string,
    string,
    string,
    string,
  ] = [
    "temporal",
    "type-map",
    temporalUrl,
    namespace,
    workflowType ?? "",
    String(sampleSize ?? 0),
    String(redrawToken),
  ];

  return useQuery<TemporalTypeMapResponse>({
    enabled:
      typeof temporalUrl === "string" &&
      temporalUrl.length > 0 &&
      namespace.length > 0 &&
      workflowType !== null,
    // The diagram of another type or namespace is not a placeholder for this one.
    placeholderData: (previous, previousQuery) =>
      sameTemporalScope(previousQuery, temporalUrl, namespace) &&
      previous?.workflowType === workflowType
        ? previous
        : undefined,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();

      if (sampleSize) {
        params.set("sample", String(sampleSize));
      }

      if (redrawToken > 0 && queryClient.getQueryData(queryKey) === undefined) {
        params.set("fresh", "1");
      }

      return temporalFetch<TemporalTypeMapResponse>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workflow-types/${encodeURIComponent(workflowType!)}/map${params.size > 0 ? `?${params.toString()}` : ""}`,
        { signal },
      );
    },
    queryKey,
    // The BFF draws a type again at most once a minute.
    refetchInterval: pollEvery(followMode, 30_000),
    retry: shouldRetryTemporalRequest,
  });
}

/** Running Workflow Executions that need help, and recent failures. */
export function useTemporalAttention(args: {
  enabled?: boolean;
  followMode: TemporalFollowMode;
  namespace: string;
}) {
  const { temporalUrl } = useStudio();
  const { enabled = true, followMode, namespace } = args;

  return useQuery<TemporalAttentionResponse>({
    enabled:
      enabled &&
      typeof temporalUrl === "string" &&
      temporalUrl.length > 0 &&
      namespace.length > 0,
    placeholderData: (prev) => prev,
    queryFn: ({ signal }) =>
      temporalFetch<TemporalAttentionResponse>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/attention`,
        { signal },
      ),
    queryKey: ["temporal", "attention", temporalUrl, namespace],
    refetchInterval: pollEvery(followMode, 30_000),
    retry: shouldRetryTemporalRequest,
  });
}

/** Workers, Worker Deployments and Nexus Endpoints of the namespace. */
export function useTemporalWorkers(args: {
  followMode: TemporalFollowMode;
  namespace: string;
}) {
  const { temporalUrl } = useStudio();
  const { followMode, namespace } = args;

  return useQuery<TemporalWorkersResponse>({
    enabled:
      typeof temporalUrl === "string" &&
      temporalUrl.length > 0 &&
      namespace.length > 0,
    placeholderData: (prev) => prev,
    queryFn: ({ signal }) =>
      temporalFetch<TemporalWorkersResponse>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/workers`,
        { signal },
      ),
    queryKey: ["temporal", "workers", temporalUrl, namespace],
    refetchInterval: pollEvery(followMode, 15_000),
    retry: shouldRetryTemporalRequest,
  });
}

export function useTemporalTaskQueues(args: {
  followMode: TemporalFollowMode;
  namespace: string;
}) {
  const { temporalUrl } = useStudio();
  const { followMode, namespace } = args;
  const enabled =
    typeof temporalUrl === "string" &&
    temporalUrl.length > 0 &&
    namespace.length > 0;

  return useQuery<TemporalTaskQueuesResponse>({
    enabled,
    placeholderData: (prev) => prev,
    queryFn: ({ signal }) =>
      temporalFetch<TemporalTaskQueuesResponse>(
        temporalUrl!,
        `/v1/namespaces/${encodeURIComponent(namespace)}/task-queues`,
        { signal },
      ),
    queryKey: ["temporal", "task-queues", temporalUrl, namespace],
    refetchInterval: pollEvery(followMode, 10_000),
    retry: shouldRetryTemporalRequest,
  });
}

export function useTemporalClusterOverview(args: {
  enabled?: boolean;
  followMode: TemporalFollowMode;
  window: string;
}) {
  const { temporalUrl } = useStudio();
  const { enabled = true, followMode, window } = args;
  const isReady =
    enabled && typeof temporalUrl === "string" && temporalUrl.length > 0;

  return useQuery<TemporalClusterOverview>({
    enabled: isReady,
    placeholderData: (prev) => prev,
    queryFn: ({ signal }) =>
      temporalFetch<TemporalClusterOverview>(
        temporalUrl!,
        `/v1/cluster/overview?window=${encodeURIComponent(window)}`,
        { signal },
      ),
    queryKey: ["temporal", "cluster-overview", temporalUrl, window],
    refetchInterval: pollEvery(followMode, 5_000),
    retry: shouldRetryTemporalRequest,
  });
}

export function useTemporalClusterTraces(args: {
  enabled?: boolean;
  followMode: TemporalFollowMode;
}) {
  const { temporalUrl } = useStudio();
  const { enabled = true, followMode } = args;
  const isReady =
    enabled && typeof temporalUrl === "string" && temporalUrl.length > 0;

  return useQuery<TemporalClusterTracesResponse>({
    enabled: isReady,
    placeholderData: (prev) => prev,
    queryFn: ({ signal }) =>
      temporalFetch<TemporalClusterTracesResponse>(
        temporalUrl!,
        `/v1/cluster/traces?drain=false`,
        { signal },
      ),
    queryKey: ["temporal", "cluster-traces", temporalUrl],
    refetchInterval: pollEvery(followMode, 10_000),
    retry: shouldRetryTemporalRequest,
  });
}

export function useTemporalClusterUsage(args: {
  enabled?: boolean;
  followMode: TemporalFollowMode;
}) {
  const { temporalUrl } = useStudio();
  const enabled =
    (args.enabled ?? true) &&
    typeof temporalUrl === "string" &&
    temporalUrl.length > 0;

  return useQuery<TemporalUsageSummary>({
    enabled,
    queryFn: ({ signal }) =>
      temporalFetch<TemporalUsageSummary>(temporalUrl!, "/v1/cluster/usage", {
        signal,
      }),
    queryKey: ["temporal", "cluster-usage", temporalUrl],
    refetchInterval: pollEvery(args.followMode, 15_000),
    retry: shouldRetryTemporalRequest,
    staleTime: 10_000,
  });
}

export function useTemporalClusterActions() {
  const { temporalUrl } = useStudio();
  const queryClient = useQueryClient();

  const invalidateCluster = async () => {
    await queryClient.invalidateQueries({
      queryKey: ["temporal", "cluster-overview", temporalUrl],
    });
  };

  const setAdmission = useMutation({
    mutationFn: (input: TemporalAdmissionUpdateInput) =>
      temporalFetch<Record<string, unknown>>(
        temporalUrl!,
        "/v1/cluster/admission",
        {
          body: JSON.stringify(input),
          method: "PUT",
        },
      ),
    onSuccess: async () => {
      await invalidateCluster();
    },
  });

  const liftAdmission = useMutation({
    mutationFn: (input: {
      class: "wait" | "existing" | "new" | "batch";
      scope?: string;
    }) =>
      temporalFetch<Record<string, unknown>>(
        temporalUrl!,
        "/v1/cluster/admission",
        {
          body: JSON.stringify(input),
          method: "DELETE",
        },
      ),
    onSuccess: async () => {
      await invalidateCluster();
    },
  });

  const handoffShard = useMutation({
    mutationFn: (input: { shardId: number; targetServerId: string }) =>
      temporalFetch<Record<string, unknown>>(
        temporalUrl!,
        `/v1/cluster/shards/${input.shardId}/handoff`,
        {
          body: JSON.stringify({ to: input.targetServerId }),
          method: "POST",
        },
      ),
    onSuccess: async () => {
      await invalidateCluster();
    },
  });

  const drainTraces = useMutation({
    mutationFn: () =>
      temporalFetch<TemporalClusterTracesResponse>(
        temporalUrl!,
        "/v1/cluster/traces/drain",
        { method: "POST" },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["temporal", "cluster-traces", temporalUrl],
      });
    },
  });

  const reloadTls = useMutation({
    mutationFn: () =>
      temporalFetch<Record<string, unknown>>(
        temporalUrl!,
        "/v1/cluster/tls/reload",
        { method: "POST" },
      ),
    onSuccess: async () => {
      await invalidateCluster();
    },
  });

  return {
    drainTraces,
    handoffShard,
    liftAdmission,
    reloadTls,
    setAdmission,
  };
}
