import * as grpc from "@grpc/grpc-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  encodePayloadMap,
  isWorkflowSortField,
  TemporalGrpcBffClient,
} from "./temporal-bff";
import {
  createTemporalSessionCookieToken,
  handleTemporalBffRequest,
  hasValidTemporalSessionCookie,
  isTemporalBffAccessAllowed,
  TEMPORAL_BFF_SESSION_COOKIE,
} from "./temporal-bff-router";
import {
  decodeDurationSeconds,
  formatScheduleSpecSummary,
  mapScheduleSummary,
  structuredCalendarToCron,
} from "./temporal-bff-schedules";

function execution(workflowId: string) {
  return {
    execution: { runId: `run-${workflowId}`, workflowId },
    status: 1,
    type: { name: "orderFulfillment" },
  };
}

describe("TemporalGrpcBffClient.listWorkflows", () => {
  const clients: TemporalGrpcBffClient[] = [];

  function createClient() {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    clients.push(client);
    return client;
  }

  afterEach(() => {
    for (const client of clients.splice(0)) {
      client.close();
    }
  });

  it("asks for the next page when the server ends a page before it is full", async () => {
    const client = createClient();
    const listRequests: Array<{
      nextPageToken?: Uint8Array;
      pageSize: number;
    }> = [];
    vi.spyOn(client, "unary").mockImplementation(
      (method, _req, _res, request) => {
        if (method !== "ListWorkflowExecutions") {
          return Promise.reject(new Error("count is not needed here"));
        }

        const listRequest = request as (typeof listRequests)[number];
        listRequests.push(listRequest);

        // The first page holds one match and a token: the server stopped scanning early.
        if (listRequest.nextPageToken) {
          expect(Buffer.from(listRequest.nextPageToken).toString()).toBe("k1");
          return Promise.resolve({
            executions: [execution("order-2"), execution("order-3")],
          }) as never;
        }
        return Promise.resolve({
          executions: [execution("order-1")],
          nextPageToken: Buffer.from("k1"),
        }) as never;
      },
    );

    const result = await client.listWorkflows({
      includeCounts: false,
      namespace: "default",
      pageSize: 3,
      query: 'ExecutionStatus = "Running"',
    });

    expect(result.executions.map((item) => item.workflowId)).toEqual([
      "order-1",
      "order-2",
      "order-3",
    ]);
    expect(listRequests.map((request) => request.pageSize)).toEqual([3, 2]);
    expect(
      listRequests[1]?.nextPageToken &&
        Buffer.from(listRequests[1].nextPageToken).toString(),
    ).toBe("k1");
    expect(result.nextPageToken).toBeUndefined();
  });

  it("skips the count when the caller does not need it", async () => {
    const client = createClient();
    const unary = vi
      .spyOn(client, "unary")
      .mockResolvedValue({ executions: [execution("order-1")] } as never);

    await client.listWorkflows({ includeCounts: false, namespace: "default" });

    expect(unary.mock.calls.map(([method]) => method)).toEqual([
      "ListWorkflowExecutions",
    ]);
  });

  it("skips the rows when the caller only wants the counts", async () => {
    const client = createClient();
    const unary = vi
      .spyOn(client, "unary")
      .mockResolvedValue({ count: 7, groups: [] } as never);

    const result = await client.listWorkflows({
      includeList: false,
      namespace: "default",
    });

    expect(unary.mock.calls.map(([method]) => method)).toEqual([
      "CountWorkflowExecutions",
    ]);
    expect(result.totalCount).toBe(7);
    expect(result.executions).toEqual([]);
  });

  it("keeps at most two list calls and one count call in flight", async () => {
    const client = createClient();
    const inFlight = { CountWorkflowExecutions: 0, ListWorkflowExecutions: 0 };
    const peak = { CountWorkflowExecutions: 0, ListWorkflowExecutions: 0 };
    vi.spyOn(client, "unary").mockImplementation(async (method) => {
      const name = method as keyof typeof inFlight;
      inFlight[name]++;
      peak[name] = Math.max(peak[name], inFlight[name]);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight[name]--;

      return {
        count: 1,
        executions: [execution("order-1")],
        groups: [],
      } as never;
    });

    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        client.listWorkflows({
          namespace: "default",
          pageSize: 1,
          query: `WorkflowId = "order-${i}"`,
        }),
      ),
    );

    expect(peak).toEqual({
      CountWorkflowExecutions: 2,
      ListWorkflowExecutions: 4,
    });
  });

  it("does not make a list call wait for running counts", async () => {
    const client = createClient();
    let releaseCounts = () => {};
    const countsBlocked = new Promise<void>((resolve) => {
      releaseCounts = resolve;
    });
    vi.spyOn(client, "unary").mockImplementation(async (method) => {
      if (method === "CountWorkflowExecutions") {
        await countsBlocked;
      }

      return {
        count: 1,
        executions: [execution("order-1")],
        groups: [],
      } as never;
    });

    const counts = Array.from({ length: 3 }, () =>
      client.listWorkflows({ includeList: false, namespace: "default" }),
    );
    const rows = await client.listWorkflows({
      includeCounts: false,
      namespace: "default",
    });

    expect(rows.executions).toHaveLength(1);
    releaseCounts();
    await Promise.all(counts);
  });
  it("sorts every matching run and pages through the sorted copy", async () => {
    const client = createClient();
    const started = (workflowId: string, seconds: number) => ({
      ...execution(workflowId),
      startTime: { seconds },
    });
    const unary = vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { nextPageToken?: Uint8Array },
    ) =>
      method === "ListWorkflowExecutions"
        ? Promise.resolve(
            request.nextPageToken
              ? { executions: [started("order-c", 300)] }
              : {
                  executions: [
                    started("order-a", 100),
                    started("order-b", 200),
                  ],
                  nextPageToken: Buffer.from("k1"),
                },
          )
        : Promise.reject(new Error("count is not needed here"))) as never);

    const first = await client.listWorkflows({
      namespace: "default",
      pageSize: 2,
      sort: { direction: "desc", field: "StartTime" },
    });
    const second = await client.listWorkflows({
      namespace: "default",
      nextPageToken: first.nextPageToken,
      pageSize: 2,
      sort: { direction: "desc", field: "StartTime" },
    });

    expect(first.executions.map((item) => item.workflowId)).toEqual([
      "order-c",
      "order-b",
    ]);
    expect(first.totalCount).toBe(3);
    expect(first.countsByStatus).toEqual({ Running: 3 });
    expect(second.executions.map((item) => item.workflowId)).toEqual([
      "order-a",
    ]);
    expect(second.nextPageToken).toBeUndefined();
    // 1 fast CountWorkflowExecutions gate + 2 ListWorkflowExecutions pages; second page hits cache.
    expect(unary).toHaveBeenCalledTimes(3);
  });
});

describe("TemporalGrpcBffClient attention and task queues", () => {
  const clients: TemporalGrpcBffClient[] = [];
  const seconds = (msAgo: number) => ({
    seconds: Math.floor((Date.now() - msAgo) / 1000),
  });

  function createClient() {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    clients.push(client);
    return client;
  }

  /** Two running payouts, one of which retries an Activity on another queue. */
  function mockShop(client: TemporalGrpcBffClient) {
    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { execution?: { workflowId?: string } },
    ) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: ["payout-1", "payout-2"].map((workflowId) => ({
            execution: { runId: `run-${workflowId}`, workflowId },
            startTime: seconds(120_000),
            status: 1,
            taskQueue: "billing",
            type: { name: "merchantPayout" },
          })),
        });
      }

      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve(
          request.execution?.workflowId === "payout-1"
            ? {
                pendingActivities: [
                  {
                    activityId: "transfer-1",
                    activityType: { name: "bankTransfer" },
                    attempt: 4,
                    lastAttemptCompleteTime: seconds(20_000),
                    lastFailure: { message: "503 from the bank" },
                    maximumAttempts: 0,
                    // A standard Temporal server puts the next attempt here.
                    scheduledTime: seconds(-40_000),
                  },
                ],
              }
            : {
                pendingWorkflowTask: {
                  scheduledTime: seconds(60_000),
                  state: 1,
                },
              },
        );
      }

      if (method === "GetWorkflowExecutionHistory") {
        return Promise.resolve({
          history: {
            events: [
              {
                activityTaskScheduledEventAttributes: {
                  activityId: "transfer-1",
                  activityType: { name: "bankTransfer" },
                  taskQueue: { name: "bank" },
                },
              },
            ],
          },
        });
      }

      return Promise.reject(
        Object.assign(new Error("unimplemented"), { code: 12 }),
      );
    }) as never);
  }

  afterEach(() => {
    vi.restoreAllMocks();

    for (const client of clients.splice(0)) {
      client.close();
    }
  });

  it("reads the running runs for types and queues when the namespace is too large to copy", async () => {
    const client = createClient();
    let page = 0;

    vi.spyOn(client, "operatorUnary").mockResolvedValue({
      customAttributes: {},
    } as never);
    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { query?: string },
    ) => {
      if (method !== "ListWorkflowExecutions") {
        return Promise.reject(new Error("not needed here"));
      }
      if (request.query?.includes("Running")) {
        return Promise.resolve({
          executions: [{ ...execution("order-1"), taskQueue: "orders" }],
        });
      }
      const pageIdx = page++;
      // Return distinct runs and distinct advancing tokens so pagination exceeds the 10k row cap cleanly.
      return Promise.resolve({
        executions: Array.from({ length: 1_000 }, (_, i) => ({
          ...execution(`sub-${pageIdx}-${i}`),
          taskQueue: "billing",
          type: { name: "subscriptionBilling" },
        })),
        nextPageToken: Buffer.from(`page-${pageIdx + 1}`),
      });
    }) as never);

    const facets = await client.getFacets("default");

    expect(facets.complete).toBe(false);
    expect(facets.taskQueues.map((queue) => queue.name).sort()).toEqual([
      "billing",
      "orders",
    ]);
    expect(facets.workflowTypes.map((type) => type.name).sort()).toEqual([
      "orderFulfillment",
      "subscriptionBilling",
    ]);
  });

  /** A namespace too large to copy: distinct runs across advancing pages exceed 10,000. */
  function mockLargeNamespace(client: TemporalGrpcBffClient) {
    const unfilteredPages = { count: 0 };

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { query?: string },
    ) => {
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({});
      }

      if (method !== "ListWorkflowExecutions") {
        return Promise.reject(
          Object.assign(new Error("unimplemented"), { code: 12 }),
        );
      }

      if (request.query?.includes("Running")) {
        return Promise.resolve({
          executions: [
            { ...execution("sub-7"), taskQueue: "billing" },
            { ...execution("sub-8"), taskQueue: "billing" },
            { ...execution("order-1"), taskQueue: "orders" },
          ],
        });
      }

      if (request.query?.includes("Failed")) {
        return Promise.resolve({ executions: [] });
      }

      const pageIdx = unfilteredPages.count++;

      return Promise.resolve({
        executions: Array.from({ length: 1_000 }, (_, i) => ({
          ...execution(`sub-${pageIdx}-${i}`),
          status: 2,
          taskQueue: "billing",
        })),
        nextPageToken: Buffer.from(`page-${pageIdx + 1}`),
      });
    }) as never);

    return unfilteredPages;
  }

  it("counts the running runs of a queue from every running run when the namespace is too large to copy", async () => {
    const client = createClient();
    mockLargeNamespace(client);

    const { complete, queues, runningComplete } =
      await client.listTaskQueues("default");
    const byName = Object.fromEntries(
      queues.map((queue) => [queue.name, queue]),
    );

    expect([complete, runningComplete]).toEqual([false, true]);
    expect(byName.billing).toMatchObject({
      activeWorkflowCount: 2,
      // Not known without every run, so not a number from a sample.
      failedWorkflowCount: null,
      totalWorkflowCount: null,
    });
    expect(byName.billing!.workflows.map((run) => run.workflowId)).toEqual([
      "sub-7",
      "sub-8",
    ]);
    expect(byName.orders!.activeWorkflowCount).toBe(1);
  });

  it("does not read a namespace again that was too large to copy a moment ago", async () => {
    const client = createClient();
    const unfilteredPages = mockLargeNamespace(client);

    expect((await client.matchingRuns("default", "")).value).toBeNull();

    const pagesOfFirstCopy = unfilteredPages.count;
    const now = Date.now();

    vi.spyOn(Date, "now").mockReturnValue(now + 60_000);

    expect((await client.matchingRuns("default", "")).value).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(unfilteredPages.count).toBe(pagesOfFirstCopy);
  });

  it("reports a retrying Activity and a task that no Worker picks up", async () => {
    const client = createClient();
    mockShop(client);

    const attention = await client.getAttention("default");

    expect(attention.totalRunning).toBe(2);
    expect(
      attention.items.map((item) => [item.workflowId, item.kind, item.detail]),
    ).toEqual(
      expect.arrayContaining([
        ["payout-1", "activity-retrying", "503 from the bank"],
        [
          "payout-2",
          "no-worker",
          expect.stringMatching(
            /^A Workflow Task has waited \d+s for a Worker on Task Queue billing\.$/,
          ),
        ],
      ]),
    );
  });

  it("tells the last attempt of a retrying Activity from its next attempt", async () => {
    const client = createClient();
    mockShop(client);

    const attention = await client.getAttention("default");
    const retrying = attention.items.find(
      (item) => item.kind === "activity-retrying",
    )!;

    expect(Date.parse(retrying.since!)).toBeLessThan(Date.now());
    expect(Date.parse(retrying.nextAttemptTime!)).toBeGreaterThan(Date.now());
  });

  it("lists a queue that only runs Activities and counts its retries", async () => {
    const client = createClient();
    mockShop(client);

    const { pollersSupported, queues } = await client.listTaskQueues("default");
    const byName = Object.fromEntries(
      queues.map((queue) => [queue.name, queue]),
    );

    expect(pollersSupported).toBe(false);
    expect(byName.billing).toMatchObject({
      activeWorkflowCount: 2,
      health: "stalled",
      retryingWorkflowCount: 1,
      workflowTypes: [{ count: 2, name: "merchantPayout" }],
    });
    expect(byName.bank).toMatchObject({
      activityTypes: ["bankTransfer"],
      health: "retrying",
      pendingActivityCount: 1,
      retryingActivityCount: 1,
      totalWorkflowCount: 0,
    });
  });
});

describe("TemporalGrpcBffClient.getTypeMap", () => {
  it("draws a Workflow Type from the histories of its runs and leaves the other types out", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const historiesRead: string[] = [];
    const activity = (scheduledId: number, name: string) => [
      {
        activityTaskScheduledEventAttributes: { activityType: { name } },
        eventId: scheduledId,
        // EVENT_TYPE_ACTIVITY_TASK_SCHEDULED
        eventType: 10,
      },
      {
        activityTaskCompletedEventAttributes: {
          scheduledEventId: scheduledId,
        },
        eventId: scheduledId + 2,
        // EVENT_TYPE_ACTIVITY_TASK_COMPLETED
        eventType: 12,
      },
    ];

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { execution?: { workflowId?: string } },
    ) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [
            { ...execution("order-1"), status: 2 },
            { ...execution("order-2"), status: 2 },
            {
              ...execution("sub-1"),
              type: { name: "subscriptionBilling" },
            },
          ],
        });
      }

      if (method === "GetWorkflowExecutionHistory") {
        historiesRead.push(request.execution!.workflowId!);

        return Promise.resolve({
          history: {
            events: [
              ...activity(5, "validateOrder"),
              ...activity(11, "chargePayment"),
            ],
          },
        });
      }

      return Promise.reject(new Error("not needed here"));
    }) as never);

    const map = await client.getTypeMap("default", "orderFulfillment");

    client.close();
    expect(historiesRead.sort()).toEqual(["order-1", "order-2"]);
    expect([map.runCount, map.candidateCount, map.candidatesComplete]).toEqual([
      2,
      2,
      true,
    ]);
    expect(map.nodes.map((node) => node.id)).toEqual([
      "start",
      "activity:validateOrder",
      "activity:chargePayment",
      "end:Completed",
    ]);
    expect(
      map.edges.find((edge) => edge.to === "activity:chargePayment"),
    ).toMatchObject({ from: "activity:validateOrder", runCount: 2 });
  });

  it("fetches closed runs alongside open runs in a large namespace so newest-first servers do not starve closed paths", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const queries: string[] = [];

    vi.spyOn(client, "matchingRuns").mockImplementation((_ns, query) =>
      Promise.resolve({
        ageMs: 0,
        fetchMs: 0,
        takenAt: 0,
        value: query === "" ? null : [],
      }),
    );

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { execution?: { workflowId?: string }; query?: string },
    ) => {
      if (method === "ListWorkflowExecutions") {
        queries.push(request.query ?? "");

        if ((request.query ?? "").includes("ExecutionStatus IN")) {
          return Promise.resolve({
            executions: [
              {
                ...execution("sub-closed"),
                closeTime: { seconds: 200 },
                historyLength: 20,
                startTime: { seconds: 10 },
                status: 2,
                type: { name: "subscriptionBilling" },
              },
            ],
          });
        }

        return Promise.resolve({
          executions: [
            {
              ...execution("sub-open"),
              historyLength: 2,
              startTime: { seconds: 210 },
              status: 1,
              type: { name: "subscriptionBilling" },
            },
          ],
        });
      }

      if (method === "GetWorkflowExecutionHistory") {
        const isClosed = request.execution?.workflowId === "sub-closed";

        return Promise.resolve({
          history: {
            events: isClosed
              ? [
                  {
                    eventId: 5,
                    eventType: 17,
                    timerStartedEventAttributes: {
                      startToFireTimeout: { seconds: 60 },
                      timerId: "1",
                    },
                  },
                  {
                    eventId: 6,
                    eventType: 18,
                    timerFiredEventAttributes: { startedEventId: 5 },
                  },
                  {
                    activityTaskScheduledEventAttributes: {
                      activityType: { name: "chargeSubscription" },
                    },
                    eventId: 8,
                    eventType: 10,
                  },
                  {
                    activityTaskCompletedEventAttributes: {
                      scheduledEventId: 8,
                    },
                    eventId: 10,
                    eventType: 12,
                  },
                ]
              : [
                  {
                    eventId: 5,
                    eventType: 17,
                    timerStartedEventAttributes: {
                      startToFireTimeout: { seconds: 60 },
                      timerId: "1",
                    },
                  },
                ],
          },
        });
      }

      return Promise.reject(new Error(`unexpected ${method}`));
    }) as never);

    const map = await client.getTypeMap("default", "subscriptionBilling");

    client.close();
    expect(queries.some((q) => q.includes("ExecutionStatus IN"))).toBe(true);
    expect(map.statusCounts).toEqual({ Completed: 1, Running: 1 });
    expect(map.nodes.map((node) => node.id)).toContain(
      "activity:chargeSubscription",
    );
  });
});

describe("TemporalGrpcBffClient.getTypeInputs", () => {
  it("returns the arguments of the newest runs of a type and the queue they use", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const payload = (value: unknown) => ({
      data: Buffer.from(JSON.stringify(value)),
      metadata: { encoding: Buffer.from("json/plain") },
    });

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { execution?: { workflowId?: string } },
    ) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [
            {
              ...execution("order-1"),
              startTime: { seconds: 100 },
              taskQueue: "orders",
            },
            {
              ...execution("order-2"),
              startTime: { seconds: 200 },
              taskQueue: "orders",
            },
            { ...execution("sub-1"), type: { name: "subscriptionBilling" } },
          ],
        });
      }

      if (method === "GetWorkflowExecutionHistory") {
        return Promise.resolve({
          history: {
            events: [
              {
                eventId: 1,
                // EVENT_TYPE_WORKFLOW_EXECUTION_STARTED
                eventType: 1,
                workflowExecutionStartedEventAttributes: {
                  input: {
                    payloads:
                      request.execution!.workflowId === "order-2"
                        ? [payload({ plan: "pro" }), payload(3)]
                        : [
                            {
                              data: Buffer.from("secret"),
                              metadata: {
                                encoding: Buffer.from("binary/encrypted"),
                              },
                            },
                          ],
                  },
                },
              },
            ],
          },
        });
      }

      return Promise.reject(new Error("not needed here"));
    }) as never);

    const inputs = await client.getTypeInputs("default", "orderFulfillment");

    client.close();
    expect(inputs.taskQueue).toBe("orders");
    expect(
      inputs.runs.map((run) => [run.workflowId, run.isEncoded, run.args]),
    ).toEqual([
      ["order-2", false, [{ plan: "pro" }, 3]],
      [
        "order-1",
        true,
        [{ $encodedPayload: { encoding: "binary/encrypted", sizeBytes: 6 } }],
      ],
    ]);
  });
});

describe("TemporalGrpcBffClient.getClusterOverview", () => {
  it("gives each shard the measurements behind its health state", async () => {
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://admin.invalid",
    });

    vi.spyOn(client, "adminFetch").mockImplementation(((path: string) =>
      Promise.resolve(
        path.startsWith("/v1/load")
          ? {
              health: {
                reasons: [
                  {
                    scope: "server",
                    signal: "headroom",
                    unit: "share",
                    value: 0.12,
                  },
                  {
                    scope: "shard",
                    shard: 0,
                    signal: "progress_sojourn",
                    unit: "ms",
                    value: 7.1,
                  },
                ],
                state: "busy",
                tags: ["hot_server"],
              },
              shards: [{ health: "busy", id: 0 }],
            }
          : {},
      )) as never);

    const overview = await client.getClusterOverview();

    client.close();
    expect(overview.health).toEqual({
      reasons: [
        { signal: "headroom", unit: "share", value: 0.12 },
        { shard: 0, signal: "progress_sojourn", unit: "ms", value: 7.1 },
      ],
      state: "busy",
      tags: ["hot_server"],
    });
    expect(overview.shards[0]!.healthReasons).toEqual([
      { shard: 0, signal: "progress_sojourn", unit: "ms", value: 7.1 },
    ]);
  });
});

describe("TemporalGrpcBffClient bulk jobs", () => {
  it("acts on every running match of a filter and reports progress and failures", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const listQueries: string[] = [];
    const mutations: Array<{
      method: string;
      signalName?: string;
      workflowId: string;
    }> = [];

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: {
        query?: string;
        signalName?: string;
        workflowExecution?: { workflowId?: string };
      },
    ) => {
      if (method === "ListWorkflowExecutions") {
        listQueries.push(request.query ?? "");
        return Promise.resolve({
          executions: [
            { execution: { runId: "r1", workflowId: "sub-1" }, status: 1 },
            { execution: { runId: "r2", workflowId: "sub-2" }, status: 1 },
            { execution: { runId: "r3", workflowId: "sub-3" }, status: 2 },
          ],
        });
      }

      const workflowId = request.workflowExecution?.workflowId ?? "";

      mutations.push({
        method,
        signalName: request.signalName,
        workflowId,
      });

      return workflowId === "sub-2"
        ? Promise.reject(new Error("workflow not found"))
        : Promise.resolve({});
    }) as never);

    let job = await client.startBulkJob("default", {
      action: "signal",
      query: 'WorkflowType = "subscriptionBilling"',
      signalName: "pauseSubscription",
    });

    // The completed run is left out: it can take no Signal.
    expect(job.total).toBe(2);
    expect(listQueries).toEqual([
      '(WorkflowType = "subscriptionBilling") AND ExecutionStatus IN ("Running", "Paused")',
    ]);

    await vi.waitFor(() => {
      job = client.getBulkJob(job.id);
      expect(job.state).toBe("completed");
    });

    expect(
      mutations.sort((a, b) => a.workflowId.localeCompare(b.workflowId)),
    ).toEqual([
      {
        method: "SignalWorkflowExecution",
        signalName: "pauseSubscription",
        workflowId: "sub-1",
      },
      {
        method: "SignalWorkflowExecution",
        signalName: "pauseSubscription",
        workflowId: "sub-2",
      },
    ]);
    expect(job).toMatchObject({
      done: 2,
      errors: [{ error: "workflow not found", workflowId: "sub-2" }],
      failed: 1,
    });
    client.close();
  });
});

describe("structuredCalendarToCron", () => {
  it("writes the calendar a server made from a cron string as that cron string", () => {
    // What Temporal stores for `30 8 * * 1-5`.
    expect(
      structuredCalendarToCron({
        dayOfMonth: [{ end: 31, start: 1 }],
        dayOfWeek: [{ end: 5, start: 1 }],
        hour: [{ start: 8 }],
        minute: [{ start: 30 }],
        month: [{ end: 12, start: 1 }],
        second: [{}],
      }),
    ).toBe("30 8 * * 1-5");
    expect(
      structuredCalendarToCron({
        dayOfMonth: [{ end: 31, start: 1 }],
        dayOfWeek: [{ end: 6 }],
        hour: [{ end: 23 }],
        minute: [{ end: 59, step: 15 }],
        month: [{ end: 12, start: 1 }],
        second: [{}],
      }),
    ).toBe("*/15 * * * *");
    // Singleton range with a step emits the bare value without a step suffix.
    expect(
      structuredCalendarToCron({
        dayOfMonth: [{ end: 31, start: 1 }],
        dayOfWeek: [{ end: 6 }],
        hour: [{ end: 23 }],
        minute: [{ end: 5, start: 5, step: 15 }],
        month: [{ end: 12, start: 1 }],
        second: [{}],
      }),
    ).toBe("5 * * * *");
  });

  it("returns nothing for a calendar that five cron fields cannot express", () => {
    expect(
      structuredCalendarToCron({ second: [{ start: 30 }] }),
    ).toBeUndefined();
    // Empty non-year range lists match nothing in Temporal and must not become active crons.
    expect(
      structuredCalendarToCron({
        dayOfMonth: [{ end: 31, start: 1 }],
        dayOfWeek: [{ end: 6 }],
        hour: [{ end: 23 }],
        minute: [{ end: 59 }],
        month: [{ end: 12, start: 1 }],
      }),
    ).toBeUndefined();
    expect(
      structuredCalendarToCron({
        dayOfMonth: [{ end: 31, start: 1 }],
        dayOfWeek: [],
        hour: [{ end: 23 }],
        minute: [{ end: 59 }],
        month: [{ end: 12, start: 1 }],
        second: [{}],
      }),
    ).toBeUndefined();
    expect(structuredCalendarToCron(undefined)).toBeUndefined();
  });
});

describe("TemporalGrpcBffClient.listSchedules", () => {
  it("describes schedules concurrently and passes pagination tokens through", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let inFlight = 0;
    let peak = 0;
    let seenToken: Uint8Array | undefined;

    vi.spyOn(client, "unary").mockImplementation((async (
      method: string,
      _req: unknown,
      _res: unknown,
      request: { nextPageToken?: Uint8Array; scheduleId?: string },
    ) => {
      if (method === "ListSchedules") {
        seenToken = request.nextPageToken;
        return {
          nextPageToken: Buffer.from("page-2"),
          schedules: [
            { scheduleId: "s1" },
            { scheduleId: "s2" },
            { scheduleId: "s3" },
            { scheduleId: "s4" },
          ],
        };
      }

      if (method === "DescribeSchedule") {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight--;
        return {
          info: {},
          schedule: {
            action: {
              startWorkflow: {
                taskQueue: { name: "billing" },
                workflowType: { name: "ChargeOrder" },
              },
            },
          },
        };
      }

      return {};
    }) as never);

    const res = await client.listSchedules("default", {
      nextPageToken: Buffer.from("page-1").toString("base64"),
      pageSize: 50,
    });

    expect(seenToken?.toString()).toBe("page-1");
    expect(peak).toBeGreaterThan(1);
    expect(res.schedules.map((s) => s.scheduleId)).toEqual([
      "s1",
      "s2",
      "s3",
      "s4",
    ]);
    expect(res.nextPageToken).toBe(Buffer.from("page-2").toString("base64"));
    client.close();
  });
});

describe("TemporalGrpcBffClient.startBulkJob paused workflows", () => {
  it("includes paused workflows when acting on all matching runs", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const terminated: Array<{ runId?: string; workflowId: string }> = [];

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { workflowExecution?: { runId?: string; workflowId?: string } },
    ) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [
            {
              execution: { runId: "r1", workflowId: "wf-running" },
              status: 1,
              type: { name: "Order" },
            },
            {
              execution: { runId: "r2", workflowId: "wf-paused" },
              status: "WORKFLOW_EXECUTION_STATUS_PAUSED",
              type: { name: "Order" },
            },
            {
              execution: { runId: "r3", workflowId: "wf-completed" },
              status: 2,
              type: { name: "Order" },
            },
          ],
        });
      }

      if (method === "TerminateWorkflowExecution") {
        terminated.push({
          runId: request.workflowExecution?.runId,
          workflowId: request.workflowExecution?.workflowId ?? "",
        });
      }

      return Promise.resolve({});
    }) as never);

    let job = await client.startBulkJob("default", {
      action: "terminate",
      query: 'WorkflowType = "Order"',
    });

    expect(job.total).toBe(2);

    await vi.waitFor(() => {
      job = client.getBulkJob(job.id);
      expect(job.state).toBe("completed");
    });

    expect(
      terminated.sort((a, b) => a.workflowId.localeCompare(b.workflowId)),
    ).toEqual([
      { runId: "r2", workflowId: "wf-paused" },
      { runId: "r1", workflowId: "wf-running" },
    ]);
    client.close();
  });
});

describe("TemporalGrpcBffClient.getWorkflowDetail truncated history tail", () => {
  it("appends the tail via GetWorkflowExecutionHistoryReverse so closing failures still appear", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let page = 0;

    vi.spyOn(client, "unary").mockImplementation(((method: string) => {
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({
          workflowExecutionInfo: {
            execution: { runId: "run-long", workflowId: "wf-long" },
            historyLength: 2500,
            status: 3,
            type: { name: "LongWorkflow" },
          },
        });
      }

      if (method === "GetWorkflowExecutionHistory") {
        page++;
        return Promise.resolve({
          history: {
            events: [
              {
                eventId: page,
                eventType: page === 1 ? 1 : 7,
                ...(page === 1
                  ? {
                      workflowExecutionStartedEventAttributes: {
                        workflowType: { name: "LongWorkflow" },
                      },
                    }
                  : { workflowTaskCompletedEventAttributes: {} }),
              },
            ],
          },
          nextPageToken: Buffer.from(`p-${page}`),
        });
      }

      if (method === "GetWorkflowExecutionHistoryReverse") {
        return Promise.resolve({
          history: {
            events: [
              {
                eventId: 2500,
                eventType: 3,
                workflowExecutionFailedEventAttributes: {
                  failure: { message: "boom at event 2500" },
                },
              },
            ],
          },
        });
      }

      return Promise.resolve({});
    }) as never);

    const detail = await client.getWorkflowDetail({
      namespace: "default",
      runId: "run-long",
      workflowId: "wf-long",
    });

    expect(detail.historyTruncated).toBe(true);
    expect(detail.historyTailIncluded).toBe(true);
    expect(detail.failure?.message).toBe("boom at event 2500");
    expect(detail.rawEvents.at(-1)?.eventId).toBe(2500);
    client.close();
  });

  it("reuses cached history during live polling while historyLength is unchanged", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let historyLength = 3;
    let historyCalls = 0;

    vi.spyOn(client, "unary").mockImplementation(((method: string) => {
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({
          workflowExecutionInfo: {
            execution: { runId: "run-live", workflowId: "wf-live" },
            historyLength,
            status: 1,
            type: { name: "Order" },
          },
        });
      }

      if (method === "GetWorkflowExecutionHistory") {
        historyCalls++;
        return Promise.resolve({
          history: {
            events: [
              {
                eventId: 1,
                eventType: 1,
                workflowExecutionStartedEventAttributes: {
                  workflowType: { name: "Order" },
                },
              },
            ],
          },
        });
      }

      return Promise.resolve({});
    }) as never);

    await client.getWorkflowDetail({
      namespace: "default",
      runId: "run-live",
      workflowId: "wf-live",
    });
    await client.getWorkflowDetail({
      namespace: "default",
      runId: "run-live",
      workflowId: "wf-live",
    });
    expect(historyCalls).toBe(1);

    historyLength = 5;
    await client.getWorkflowDetail({
      namespace: "default",
      runId: "run-live",
      workflowId: "wf-live",
    });
    expect(historyCalls).toBe(2);
    client.close();
  });
});

describe("TemporalGrpcBffClient rolling sparkline history", () => {
  it("records rolling 5-minute samples across getClusterOverview polls", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-24T00:00:00.000Z"));
      const client = new TemporalGrpcBffClient({
        address: "127.0.0.1:1",
        adminUrl: "http://127.0.0.1:19999",
      });
      let lag = 2;

      vi.spyOn(client, "adminFetch").mockImplementation(((
        adminPath: string,
      ) => {
        if (adminPath === "/readyz") {
          return Promise.resolve({
            phase: "serving",
            ready: true,
            subsystems: {},
          });
        }
        if (adminPath === "/v1/info") {
          return Promise.resolve({ shard_count: 1, version: "0.1.0" });
        }
        if (adminPath === "/v1/storage") {
          return Promise.resolve({ active_bytes: 1024, shards: [] });
        }
        if (adminPath.startsWith("/v1/load")) {
          return Promise.resolve({
            health: { reasons: [], state: "ok", tags: [] },
            shards: [
              {
                delay_ms: { progress: { last: lag } },
                id: 0,
                rates_per_s: {
                  history_events: 12,
                  runs_closed: 3,
                  runs_opened: 4,
                },
                storage: { l0_ssts: 1, unflushed_bytes: 512 },
              },
            ],
            worker_hint: { matcher_oldest_ready_ms: lag * 10 },
          });
        }
        return Promise.resolve(null);
      }) as never);

      const first = await client.getClusterOverview();
      expect(first.history).toHaveLength(1);
      expect(first.shards[0]?.progressDelayHistory).toEqual([2]);

      vi.advanceTimersByTime(3_000);
      lag = 9;
      const second = await client.getClusterOverview();
      expect(second.history).toHaveLength(2);
      expect(second.shards[0]?.progressDelayHistory).toEqual([2, 9]);
      expect(second.history?.map((s) => s.matcherOldestReadyMs)).toEqual([
        20, 90,
      ]);

      client.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("TemporalGrpcBffClient.getCapabilities", () => {
  it("reports newest-first native list order for slate-temporal-next builds with the visibility feed", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = String(input);
        if (url.endsWith("/readyz")) {
          return Promise.resolve(new Response("ok", { status: 200 }));
        }
        if (url.endsWith("/metrics")) {
          return Promise.resolve(
            new Response(
              "# HELP stn_visibility_feed_entries_total\nstn_visibility_feed_entries_total 12\n",
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      });

    try {
      const client = new TemporalGrpcBffClient({
        address: "127.0.0.1:1",
        adminToken: "tok",
        adminUrl: "http://127.0.0.1:27243",
      });
      vi.spyOn(client, "unary").mockImplementation(((method: string) => {
        if (method === "GetClusterInfo") {
          return Promise.resolve({
            clusterName: "active",
            historyShardCount: 1,
            persistenceStore: "slatedb",
            serverVersion: "0.1.0",
          });
        }
        return Promise.resolve({
          capabilities: { countGroupByExecutionStatus: true },
          serverVersion: "0.1.0",
        });
      }) as never);

      const caps = await client.getCapabilities();
      expect(caps.serverKind).toBe("slate-temporal-next");
      expect(caps.supportsAdminApi).toBe(true);
      expect(caps.nativeListOrder).toBe("open-first");
      client.close();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("keeps workflow-id native list order for older slate-temporal-next builds without the visibility feed", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = String(input);
        if (url.endsWith("/readyz")) {
          return Promise.resolve(new Response("ok", { status: 200 }));
        }
        if (url.endsWith("/metrics")) {
          return Promise.resolve(
            new Response("stn_visibility_calls_total 5\n", { status: 200 }),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      });

    try {
      const client = new TemporalGrpcBffClient({
        address: "127.0.0.1:1",
        adminUrl: "http://127.0.0.1:27243",
      });
      vi.spyOn(client, "unary").mockImplementation(((method: string) => {
        if (method === "GetClusterInfo") {
          return Promise.resolve({
            clusterName: "active",
            historyShardCount: 1,
            persistenceStore: "slatedb",
            serverVersion: "0.1.0",
          });
        }
        return Promise.resolve({
          capabilities: { countGroupByExecutionStatus: true },
          serverVersion: "0.1.0",
        });
      }) as never);

      const caps = await client.getCapabilities();
      expect(caps.nativeListOrder).toBe("workflow-id");
      client.close();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("serves StartTime desc natively without copying 10k runs on newest-first servers", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = String(input);
        if (url.endsWith("/readyz")) {
          return Promise.resolve(new Response("ok", { status: 200 }));
        }
        if (url.endsWith("/metrics")) {
          return Promise.resolve(
            new Response("stn_visibility_feed_entries_total 1\n", {
              status: 200,
            }),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      });

    try {
      const client = new TemporalGrpcBffClient({
        address: "127.0.0.1:1",
        adminUrl: "http://127.0.0.1:27243",
      });
      const listCalls: number[] = [];
      vi.spyOn(client, "unary").mockImplementation(((
        method: string,
        _req: unknown,
        _res: unknown,
        request: { pageSize?: number },
      ) => {
        if (method === "GetClusterInfo") {
          return Promise.resolve({
            clusterName: "active",
            historyShardCount: 1,
            persistenceStore: "slatedb",
            serverVersion: "0.1.0",
          });
        }
        if (method === "GetSystemInfo") {
          return Promise.resolve({
            capabilities: { countGroupByExecutionStatus: true },
            serverVersion: "0.1.0",
          });
        }
        if (method === "ListWorkflowExecutions") {
          listCalls.push(request.pageSize ?? 0);
          return Promise.resolve({
            executions: [
              {
                execution: { runId: "r-new", workflowId: "wf-new" },
                status: 1,
              },
            ],
          });
        }
        if (method === "CountWorkflowExecutions") {
          return Promise.resolve({ count: 25_000, groups: [] });
        }
        return Promise.resolve({});
      }) as never);

      await client.getCapabilities();
      const res = await client.listWorkflows({
        namespace: "default",
        pageSize: 50,
        sort: { direction: "desc", field: "StartTime" },
      });

      // CountWorkflowExecutions reports 25,000 (>10k), so StartTime desc fails fast
      // without copying 10k rows and honestly reports server open-first order.
      expect(listCalls).toEqual([50]);
      expect(res.sortSkippedReason).toContain("running first");
      expect(res.totalCount).toBe(25_000);
      client.close();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("TemporalGrpcBffClient anti-storming and caching", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("coalesces concurrent getCapabilities calls and prefers /v1/info over /metrics", async () => {
    const requestedUrls: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.endsWith("/readyz")) {
          return Promise.resolve(new Response("ok", { status: 200 }));
        }
        if (url.endsWith("/v1/info")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                retention: { visibility_window_seconds: 180 },
                schema_version: 8,
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      });

    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:27243",
    });
    const unary = vi.spyOn(client, "unary").mockImplementation(((
      method: string,
    ) => {
      if (method === "GetClusterInfo") {
        return Promise.resolve({
          clusterName: "active",
          historyShardCount: 2,
          persistenceStore: "slatedb",
          serverVersion: "0.1.0",
        });
      }
      return Promise.resolve({
        capabilities: { countGroupByExecutionStatus: true },
        serverVersion: "0.1.0",
      });
    }) as never);

    const [a, b, c] = await Promise.all([
      client.getCapabilities(),
      client.getCapabilities(),
      client.getCapabilities(),
    ]);

    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect(a.nativeListOrder).toBe("open-first");
    expect(a.supportsDescribeTaskQueue).toBe(true);
    expect(unary).toHaveBeenCalledTimes(2);
    expect(requestedUrls.some((u) => u.endsWith("/metrics"))).toBe(false);
    expect(requestedUrls.filter((u) => u.endsWith("/v1/info"))).toHaveLength(1);
    client.close();
    fetchSpy.mockRestore();
  });

  it("backs off failed background refreshes instead of storming the server on every poll", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let listCalls = 0;
    let shouldFail = false;
    let currentWorkflowId = "wf-1";

    vi.spyOn(client, "unary").mockImplementation(((method: string) => {
      if (method === "ListWorkflowExecutions") {
        listCalls++;
        if (shouldFail) {
          return Promise.reject(new Error("server overloaded"));
        }
        return Promise.resolve({ executions: [execution(currentWorkflowId)] });
      }
      return Promise.resolve({});
    }) as never);

    const first = await client.matchingRuns("default", "");
    expect(first.value?.map((run) => run.workflowId)).toEqual(["wf-1"]);
    expect(listCalls).toBe(1);

    // Advance past SORTED_RUNS_MIN_AGE_MS (10s) and fail the background refresh.
    vi.advanceTimersByTime(11_000);
    shouldFail = true;
    const stale = await client.matchingRuns("default", "");
    expect(stale.value?.map((run) => run.workflowId)).toEqual(["wf-1"]);
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }
    expect(listCalls).toBe(2);

    // Subsequent polls within the error backoff window must not trigger new RPCs.
    vi.advanceTimersByTime(2_000);
    await client.matchingRuns("default", "");
    vi.advanceTimersByTime(2_000);
    await client.matchingRuns("default", "");
    expect(listCalls).toBe(2);

    // After the backoff window expires, a refresh is allowed again and replaces the stale value.
    vi.advanceTimersByTime(10_000);
    shouldFail = false;
    currentWorkflowId = "wf-2";
    await client.matchingRuns("default", "");
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }
    expect(listCalls).toBe(3);

    const recovered = await client.matchingRuns("default", "");
    expect(recovered.value?.map((run) => run.workflowId)).toEqual(["wf-2"]);

    client.close();
  });

  it("caches slow admin endpoints in getClusterOverview across 3s polls", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:19999",
    });
    const counts = new Map<string, number>();

    vi.spyOn(client, "adminFetch").mockImplementation(((path: string) => {
      counts.set(path, (counts.get(path) ?? 0) + 1);
      if (path === "/readyz") {
        return Promise.resolve({
          phase: "serving",
          ready: true,
          subsystems: {},
        });
      }
      if (path === "/v1/info") {
        return Promise.resolve({ shard_count: 1, version: "0.1.0" });
      }
      if (path === "/v1/storage") {
        return Promise.resolve({ active_bytes: 1024, shards: [] });
      }
      if (path.startsWith("/v1/load")) {
        return Promise.resolve({
          health: { reasons: [], state: "ok", tags: [] },
          shards: [],
        });
      }
      return Promise.resolve(null);
    }) as never);

    await client.getClusterOverview("10s");
    vi.advanceTimersByTime(3_000);
    await client.getClusterOverview("10s");
    vi.advanceTimersByTime(3_000);
    await client.getClusterOverview("10s");

    // Fast endpoints refresh every 3s; slow endpoints stay cached across all 3 polls.
    expect(counts.get("/readyz")).toBe(3);
    expect(counts.get("/v1/load?windows=10s")).toBe(3);
    expect(counts.get("/v1/info")).toBe(1);
    expect(counts.get("/v1/storage")).toBe(1);
    expect(counts.get("/v1/cell")).toBe(1);
    expect(counts.get("/v1/placement")).toBe(1);

    client.close();
  });

  it("defaults hosted slate-temporal-next without adminUrl to newest-first and DescribeTaskQueue support", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    vi.spyOn(client, "unary").mockImplementation(((method: string) => {
      if (method === "GetClusterInfo") {
        return Promise.resolve({
          clusterName: "hosted",
          historyShardCount: 4,
          persistenceStore: "slatedb",
          serverVersion: "0.1.0",
        });
      }
      return Promise.resolve({
        capabilities: { countGroupByExecutionStatus: true },
        serverVersion: "0.1.0",
      });
    }) as never);

    const caps = await client.getCapabilities();
    expect(caps.nativeListOrder).toBe("open-first");
    expect(caps.supportsDescribeTaskQueue).toBe(true);
    expect(caps.supportsAdminApi).toBe(false);
    client.close();
  });

  it("keeps supportsAdminApi true via /v1/info and returns overview load data when /readyz returns 503 during an incident", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = String(input);
        if (url.endsWith("/readyz")) {
          return Promise.resolve(new Response("not ready", { status: 503 }));
        }
        if (url.endsWith("/v1/info")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                phase: "draining",
                schema_version: 8,
                shard_count: 1,
                version: "0.1.0",
              }),
              {
                status: 200,
              },
            ),
          );
        }
        if (url.endsWith("/v1/storage")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ active_bytes: 4096, shards: [{ shard: 0 }] }),
              { status: 200 },
            ),
          );
        }
        if (url.includes("/v1/load")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                health: { reasons: [], state: "busy", tags: ["overload"] },
                shards: [{ health: "busy", id: 0 }],
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      });
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:27243",
    });
    vi.spyOn(client, "unary").mockImplementation(((method: string) =>
      method === "GetClusterInfo"
        ? Promise.resolve({
            persistenceStore: "slatedb",
            serverVersion: "0.1.0",
          })
        : Promise.resolve({ serverVersion: "0.1.0" })) as never);

    try {
      const caps = await client.getCapabilities();
      expect(caps.supportsAdminApi).toBe(true);
      expect(caps.nativeListOrder).toBe("open-first");

      const overview = await client.getClusterOverview("10s");
      expect(overview.readyz.ready).toBe(false);
      expect(overview.health.state).toBe("busy");
      expect(overview.shards).toHaveLength(1);
      expect(overview.storageActiveBytes).toBe(4096);
    } finally {
      client.close();
      fetchSpy.mockRestore();
    }
  });

  it("denies supportsAdminApi, caches refusal, and blocks /v1/load & adminFetch when /v1/info returns 401 despite public /readyz 200", async () => {
    const requestedUrls: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.endsWith("/v1/info")) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: "unauthenticated" }), {
              status: 401,
            }),
          );
        }
        if (url.endsWith("/readyz")) {
          return Promise.resolve(
            new Response(JSON.stringify({ ready: true }), { status: 200 }),
          );
        }
        return Promise.resolve(new Response("unauthorized", { status: 401 }));
      });
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:27243",
    });
    vi.spyOn(client, "unary").mockImplementation(((method: string) =>
      method === "GetClusterInfo"
        ? Promise.resolve({
            persistenceStore: "slatedb",
            serverVersion: "0.1.0",
          })
        : Promise.resolve({ serverVersion: "0.1.0" })) as never);

    try {
      const caps1 = await client.getCapabilities();
      expect(caps1.supportsAdminApi).toBe(false);
      // Must NOT fall back to /readyz or /metrics, and must keep schema >= 7 capabilities.
      expect(requestedUrls).toEqual(["http://127.0.0.1:27243/v1/info"]);
      expect(caps1.nativeListOrder).toBe("open-first");
      expect(caps1.supportsDescribeTaskQueue).toBe(true);

      // Second call must hit cache (zero additional AuthFail requests).
      const caps2 = await client.getCapabilities();
      expect(caps2.supportsAdminApi).toBe(false);
      expect(requestedUrls).toHaveLength(1);

      // Direct adminFetch / cluster calls fail closed locally with 403 and zero upstream calls.
      await expect(client.adminFetch("/v1/info")).rejects.toMatchObject({
        httpStatus: 403,
      });
      expect(requestedUrls).toHaveLength(1);
    } finally {
      client.close();
      fetchSpy.mockRestore();
    }
  });

  it("treats redacted unauthenticated /readyz JSON as non-admin when /v1/info is 404", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = String(input);
        if (url.endsWith("/readyz")) {
          return Promise.resolve(
            new Response(JSON.stringify({ ready: true }), { status: 200 }),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      });
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:27243",
    });
    vi.spyOn(client, "unary").mockImplementation(((method: string) =>
      method === "GetClusterInfo"
        ? Promise.resolve({
            persistenceStore: "slatedb",
            serverVersion: "0.1.0",
          })
        : Promise.resolve({ serverVersion: "0.1.0" })) as never);

    try {
      const caps = await client.getCapabilities();
      expect(caps.supportsAdminApi).toBe(false);
    } finally {
      client.close();
      fetchSpy.mockRestore();
    }
  });

  it("returns exceededScanLimit on ?list=0 FAILED_PRECONDITION and merges exact WorkflowId matches on plain search", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { query?: string },
    ) => {
      if (method === "CountWorkflowExecutions") {
        return Promise.reject(
          Object.assign(new Error("scan cap"), { code: 9 }),
        );
      }
      if (method === "ListWorkflowExecutions") {
        if (request.query === 'WorkflowId = "order-old-99"') {
          return Promise.resolve({ executions: [execution("order-old-99")] });
        }
        return Promise.resolve({
          executions: [],
          nextPageToken: Buffer.from("more"),
        });
      }
      return Promise.resolve({});
    }) as never);

    const countOnly = await client.listWorkflows({
      includeCounts: true,
      includeList: false,
      namespace: "default",
      query: 'WorkflowType = "Order"',
    });
    expect(countOnly.exceededScanLimit).toBe(true);
    expect(countOnly.totalLowerBound).toBe(100_000);

    const searched = await client.listWorkflows({
      includeCounts: false,
      namespace: "default",
      query:
        'WorkflowId STARTS_WITH "order-old-99" OR WorkflowType STARTS_WITH "order-old-99" OR RunId STARTS_WITH "order-old-99"',
    });
    expect(searched.executions.map((e) => e.workflowId)).toEqual([
      "order-old-99",
    ]);
    client.close();
  });

  it("maps DescribeTaskQueue stats/buildId, marks undescribed queues unknown, and caches CLOSE_EVENT failures", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let closeHistoryCalls = 0;
    const nowSec = Math.floor(Date.now() / 1000);
    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: {
        historyEventFilterType?: number;
        taskQueue?: { name?: string };
      },
    ) => {
      if (method === "CountWorkflowExecutions") {
        return Promise.resolve({ count: 27, groups: [] });
      }
      if (method === "ListWorkflowExecutions") {
        const execs = Array.from({ length: 26 }, (_, i) => ({
          ...execution(`wf-q-${i}`),
          status: 1,
          taskQueue: `queue-${String(i).padStart(2, "0")}`,
        }));
        execs.push({
          ...execution("wf-failed-1"),
          closeTime: { seconds: nowSec - 60 },
          status: 3,
          taskQueue: "queue-00",
        } as never);
        return Promise.resolve({ executions: execs });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({
          pendingWorkflowTask: { attempt: 3, state: 1 },
          workflowExecutionInfo: execution("wf-q-0"),
        });
      }
      if (method === "GetWorkflowExecutionHistory") {
        if (request.historyEventFilterType === 2) {
          closeHistoryCalls += 1;
        }
        return Promise.resolve({
          history: {
            events: [
              {
                eventId: 5,
                eventTime: { seconds: nowSec - 60 },
                eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_FAILED",
                workflowExecutionFailedEventAttributes: {
                  failure: {
                    applicationFailureInfo: { type: "PaymentDeclined" },
                    message: "Card 4242 declined",
                  },
                },
              },
            ],
          },
        });
      }
      if (method === "DescribeTaskQueue") {
        return Promise.resolve({
          pollers: [
            {
              identity: "worker-1",
              workerVersionCapabilities: { buildId: "v2.4.1" },
            },
          ],
          stats: {
            approximateBacklogAge: { seconds: 4 },
            approximateBacklogCount: 2,
            tasksAddRate: 12.5,
            tasksDispatchRate: 12.0,
          },
        });
      }
      return Promise.resolve({});
    }) as never);

    const tq = await client.listTaskQueues("default");
    const q00 = tq.queues.find((q) => q.name === "queue-00")!;
    const q25 = tq.queues.find((q) => q.name === "queue-25")!;
    expect(q00.described).toBe(true);
    expect(q00.pollers[0]?.buildId).toBe("v2.4.1");
    expect(q00.approximateBacklogAgeMs).toBe(4000);
    expect(q00.tasksAddRate).toBe(25);
    expect(q25.described).toBe(false);
    expect(q25.health).toBe("unknown");

    const att = await client.getAttention("default");
    const failed = att.items.find((i) => i.workflowId === "wf-failed-1");
    expect(failed?.detail).toContain("Card 4242 declined");
    expect(failed?.fingerprint).toBeTruthy();
    expect(closeHistoryCalls).toBe(1);

    const detail = await client.getWorkflowDetail({
      namespace: "default",
      workflowId: "wf-q-0",
    });
    expect(detail.execution.pendingWorkflowTask?.attempt).toBe(3);

    client.close();
  });

  it("aggregates multi-shard /v1/usage rows in getClusterUsage", async () => {
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:27243",
    });
    vi.spyOn(client, "adminFetch").mockResolvedValueOnce({
      at_ms: 1_700_000_000_000,
      next: null,
      records: [
        {
          actions: { activity: 200, workflow_start: 50 },
          closed_byte_seconds: 3.6e12,
          namespace: "default",
          open_byte_seconds: 7.2e12,
          project_id: "p1",
        },
        {
          actions: { activity: 100 },
          closed_byte_seconds: 0,
          namespace: "default",
          open_byte_seconds: 0,
          project_id: "p1",
        },
      ],
    } as never);

    const usage = await client.getClusterUsage();
    expect(usage.totalActions).toBe(350);
    expect(usage.totalActiveGbHours).toBe(2);
    expect(usage.totalRetainedGbHours).toBe(1);
    client.close();
  });

  it("retries DescribeTaskQueue with reportStats when includeTaskQueueStatus is UNIMPLEMENTED", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const seenRequests: Array<{
      includeTaskQueueStatus?: boolean;
      reportStats?: boolean;
    }> = [];

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { includeTaskQueueStatus?: boolean; reportStats?: boolean },
    ) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({ executions: [execution("wf-1")] });
      }
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({});
      }
      if (method === "GetWorkflowExecutionHistory") {
        return Promise.resolve({ history: { events: [] } });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        seenRequests.push(request);
        if (request.includeTaskQueueStatus) {
          return Promise.reject(
            Object.assign(new Error("unimplemented"), { code: 12 }),
          );
        }
        return Promise.resolve({
          pollers: [{ identity: "worker-1" }],
          stats: { approximateBacklogCount: 3 },
        });
      }
      return Promise.resolve({});
    }) as never);

    const res = await client.listTaskQueues("default");
    expect(res.pollersSupported).toBe(true);
    expect(res.source).toBe("describe-task-queue");
    expect(res.queues[0]?.pollers.length).toBeGreaterThan(0);
    expect(res.queues[0]?.pendingBacklogCount).toBe(6);
    expect(seenRequests[0]?.includeTaskQueueStatus).toBe(true);
    expect(seenRequests[1]?.reportStats).toBe(true);
    client.close();
  });

  it("propagates CountWorkflowExecutions failures on counts-only (?list=0) requests", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    vi.spyOn(client, "unary").mockRejectedValue(
      Object.assign(new Error("resource exhausted"), { code: 8 }),
    );

    await expect(
      client.listWorkflows({ includeList: false, namespace: "default" }),
    ).rejects.toThrow("resource exhausted");

    client.close();
  });
});

describe("temporal-bff-schedules projection fixes", () => {
  it("includes nanoseconds in decoded schedule durations while preserving whole seconds", () => {
    expect(decodeDurationSeconds({ nanos: 500_000_000, seconds: 0 })).toBe(0.5);
    expect(decodeDurationSeconds({ nanos: 500_000_000, seconds: 1 })).toBe(1.5);
    expect(decodeDurationSeconds({ nanos: 0, seconds: 60 })).toBe(60);
    expect(decodeDurationSeconds({ nanos: 0, seconds: 0 })).toBeUndefined();
  });

  it("summarizes multi-interval schedules with a count and keeps single-interval formatting", () => {
    expect(
      formatScheduleSpecSummary({
        interval: [{ interval: { seconds: 60 } }],
      } as never),
    ).toBe("Every 1m");
    expect(
      formatScheduleSpecSummary({
        interval: [
          { interval: { seconds: 60 } },
          { interval: { seconds: 90 } },
        ],
      } as never),
    ).toBe("2 intervals");
  });

  it("preserves single array arguments separately from multiple scalar arguments", () => {
    const jsonPayload = (value: unknown) => ({
      data: Buffer.from(JSON.stringify(value)),
      metadata: { encoding: Buffer.from("json/plain") },
    });

    const singleArray = mapScheduleSummary("s-arr", {
      info: {},
      schedule: {
        action: {
          startWorkflow: {
            input: { payloads: [jsonPayload([1, 2])] },
            taskQueue: { name: "billing" },
            workflowType: { name: "Order" },
          },
        },
      },
    } as never);
    expect(singleArray.workflowArgs).toEqual([[1, 2]]);

    const twoScalars = mapScheduleSummary("s-two", {
      info: {},
      schedule: {
        action: {
          startWorkflow: {
            input: { payloads: [jsonPayload(1), jsonPayload(2)] },
            taskQueue: { name: "billing" },
            workflowType: { name: "Order" },
          },
        },
      },
    } as never);
    expect(twoScalars.workflowArgs).toEqual([1, 2]);
  });

  it("does not project a lossy single cron for multi-calendar schedules", () => {
    const summary = mapScheduleSummary("s-multi", {
      info: {},
      schedule: {
        action: {
          startWorkflow: {
            taskQueue: { name: "billing" },
            workflowType: { name: "Order" },
          },
        },
        spec: {
          structuredCalendar: [
            {
              dayOfMonth: [{ end: 31, start: 1 }],
              dayOfWeek: [{ end: 6 }],
              hour: [{ start: 8 }],
              minute: [{ start: 0 }],
              month: [{ end: 12, start: 1 }],
              second: [{}],
            },
            {
              dayOfMonth: [{ end: 31, start: 1 }],
              dayOfWeek: [{ end: 6 }],
              hour: [{ start: 18 }],
              minute: [{ start: 0 }],
              month: [{ end: 12, start: 1 }],
              second: [{}],
            },
          ],
        },
      },
    } as never);

    expect(summary.cronExpression).toBeUndefined();
    expect(summary.cadenceSummary).toBe("2 calendars");
  });

  it("labels mixed Schedule specs as Custom schedule while keeping interval-only formatting", () => {
    expect(
      formatScheduleSpecSummary({
        interval: [{ interval: { seconds: 60 } }],
      } as never),
    ).toBe("Every 1m");

    expect(
      formatScheduleSpecSummary({
        interval: [{ interval: { seconds: 60 } }],
        structuredCalendar: [
          {
            dayOfMonth: [{ end: 31, start: 1 }],
            dayOfWeek: [{ end: 6 }],
            hour: [{ end: 12, start: 12 }],
            minute: [{ end: 0, start: 0 }],
            month: [{ end: 12, start: 1 }],
            second: [{ end: 0, start: 0 }],
          },
        ],
      } as never),
    ).toBe("Custom schedule");

    expect(
      formatScheduleSpecSummary({
        excludeCalendar: [{ hour: "0" }],
        interval: [{ interval: { seconds: 60 } }],
      } as never),
    ).toBe("Custom schedule");

    // Mixed structured + legacy calendar representations combine schedules and must be Custom schedule.
    expect(
      formatScheduleSpecSummary({
        calendar: [{ hour: "0" }],
        structuredCalendar: [
          {
            dayOfMonth: [{ end: 31, start: 1 }],
            dayOfWeek: [{ end: 6 }],
            hour: [{ end: 12, start: 12 }],
            minute: [{ end: 0, start: 0 }],
            month: [{ end: 12, start: 1 }],
            second: [{ end: 0, start: 0 }],
          },
        ],
      } as never),
    ).toBe("Custom schedule");

    // Multiple calendars of one representation still preserve the count label.
    expect(
      formatScheduleSpecSummary({
        calendar: [{ hour: "0" }, { hour: "12" }],
      } as never),
    ).toBe("2 calendars");
  });
});

describe("handleTemporalBffRequest validation and security", () => {
  const clients: TemporalGrpcBffClient[] = [];
  const LOOPBACK_OPT = { peerAddress: "127.0.0.1" } as const;
  let savedBffToken: string | undefined;
  let savedAllowRemote: string | undefined;
  let savedPublicOrigin: string | undefined;
  let savedTrustProxy: string | undefined;

  function createClient(
    config: Partial<
      ConstructorParameters<typeof TemporalGrpcBffClient>[0]
    > = {},
  ) {
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      ...config,
    });
    clients.push(client);
    return client;
  }

  beforeEach(() => {
    savedBffToken = process.env.STUDIO_TEMPORAL_BFF_TOKEN;
    savedAllowRemote = process.env.STUDIO_TEMPORAL_ALLOW_REMOTE_UNAUTH;
    savedPublicOrigin = process.env.STUDIO_TEMPORAL_PUBLIC_ORIGIN;
    savedTrustProxy = process.env.STUDIO_TEMPORAL_TRUST_PROXY;
    delete process.env.STUDIO_TEMPORAL_BFF_TOKEN;
    delete process.env.STUDIO_TEMPORAL_ALLOW_REMOTE_UNAUTH;
    delete process.env.STUDIO_TEMPORAL_PUBLIC_ORIGIN;
    delete process.env.STUDIO_TEMPORAL_TRUST_PROXY;
  });

  afterEach(() => {
    if (savedBffToken === undefined) {
      delete process.env.STUDIO_TEMPORAL_BFF_TOKEN;
    } else {
      process.env.STUDIO_TEMPORAL_BFF_TOKEN = savedBffToken;
    }
    if (savedAllowRemote === undefined) {
      delete process.env.STUDIO_TEMPORAL_ALLOW_REMOTE_UNAUTH;
    } else {
      process.env.STUDIO_TEMPORAL_ALLOW_REMOTE_UNAUTH = savedAllowRemote;
    }
    if (savedPublicOrigin === undefined) {
      delete process.env.STUDIO_TEMPORAL_PUBLIC_ORIGIN;
    } else {
      process.env.STUDIO_TEMPORAL_PUBLIC_ORIGIN = savedPublicOrigin;
    }
    if (savedTrustProxy === undefined) {
      delete process.env.STUDIO_TEMPORAL_TRUST_PROXY;
    } else {
      process.env.STUDIO_TEMPORAL_TRUST_PROXY = savedTrustProxy;
    }
    vi.restoreAllMocks();
    for (const client of clients.splice(0)) {
      client.close();
    }
  });

  it("enforces socket-based loopback authorization, local-mode isolation, session cookies, and CSRF rejection", async () => {
    const client = createClient({
      address: "temporal.example.com:7233",
      apiKey: "secret-key",
      tls: true,
    });
    vi.spyOn(client, "getCapabilities").mockResolvedValue({
      address: "temporal.example.com:7233",
    } as never);

    // Non-loopback peer with a spoofed localhost Host header is rejected with 401.
    const localUrl = new URL(
      "http://localhost:4310/api/temporal/v1/capabilities",
    );
    const spoofedHostRes = await handleTemporalBffRequest(
      client,
      new Request(localUrl, { headers: { host: "localhost:4310" } }),
      "/v1/capabilities",
      localUrl,
      { peerAddress: "203.0.113.10" },
    );
    expect(spoofedHostRes.status).toBe(401);

    // Null/missing socket peer address is treated as non-loopback and rejected.
    const nullPeerRes = await handleTemporalBffRequest(
      client,
      new Request(localUrl),
      "/v1/capabilities",
      localUrl,
      { peerAddress: null },
    );
    expect(nullPeerRes.status).toBe(401);

    // Forwarded headers on a loopback peer are still rejected.
    const forwardedRes = await handleTemporalBffRequest(
      client,
      new Request(localUrl, { headers: { "x-forwarded-for": "198.51.100.5" } }),
      "/v1/capabilities",
      localUrl,
      LOOPBACK_OPT,
    );
    expect(forwardedRes.status).toBe(401);

    // Non-loopback remote request without bearer token is rejected.
    const remoteUrl = new URL(
      "http://192.168.1.50:4310/api/temporal/v1/capabilities",
    );
    const remoteRes = await handleTemporalBffRequest(
      client,
      new Request(remoteUrl),
      "/v1/capabilities",
      remoteUrl,
      { peerAddress: "192.168.1.10" },
    );
    expect(remoteRes.status).toBe(401);

    // Same-origin loopback peer succeeds.
    const localRes = await handleTemporalBffRequest(
      client,
      new Request(localUrl),
      "/v1/capabilities",
      localUrl,
      LOOPBACK_OPT,
    );
    expect(localRes.status).toBe(200);

    // Local Temporal mode (no external credentials) also rejects non-loopback peers by default.
    const localClient = createClient();
    vi.spyOn(localClient, "getCapabilities").mockResolvedValue({
      address: "127.0.0.1:1",
    } as never);
    const localModeRemoteRes = await handleTemporalBffRequest(
      localClient,
      new Request(localUrl),
      "/v1/capabilities",
      localUrl,
      { peerAddress: "192.168.1.10" },
    );
    expect(localModeRemoteRes.status).toBe(401);

    const localModeAllowedRemoteRes = await handleTemporalBffRequest(
      localClient,
      new Request(localUrl),
      "/v1/capabilities",
      localUrl,
      { allowRemoteUnauthenticated: true, peerAddress: "192.168.1.10" },
    );
    expect(localModeAllowedRemoteRes.status).toBe(200);

    // Cross-origin request is rejected with 403.
    const csrfRes = await handleTemporalBffRequest(
      client,
      new Request(localUrl, { headers: { origin: "https://evil.example" } }),
      "/v1/capabilities",
      localUrl,
      LOOPBACK_OPT,
    );
    expect(csrfRes.status).toBe(403);

    // Configured authToken accepts matching Bearer token even on remote host.
    const authedRes = await handleTemporalBffRequest(
      client,
      new Request(remoteUrl, {
        headers: { authorization: "Bearer bff-secret" },
      }),
      "/v1/capabilities",
      remoteUrl,
      { authToken: "bff-secret", peerAddress: "192.168.1.10" },
    );
    expect(authedRes.status).toBe(200);

    // Same-origin session cookie flow keeps browser requests usable when authToken is enabled.
    const sessionUrl = new URL(
      "http://192.168.1.50:4310/api/temporal/v1/session",
    );
    const badLoginRes = await handleTemporalBffRequest(
      client,
      new Request(sessionUrl, {
        body: JSON.stringify({ token: "wrong" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
      "/v1/session",
      sessionUrl,
      {
        authToken: "bff-secret",
        peerAddress: "192.168.1.10",
        sessionSecret: "test-secret",
      },
    );
    expect(badLoginRes.status).toBe(401);

    const loginRes = await handleTemporalBffRequest(
      client,
      new Request(sessionUrl, {
        body: JSON.stringify({ token: "bff-secret" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
      "/v1/session",
      sessionUrl,
      {
        authToken: "bff-secret",
        peerAddress: "192.168.1.10",
        sessionSecret: "test-secret",
      },
    );
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("set-cookie");
    expect(setCookie).toContain("studio_temporal_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).not.toContain("bff-secret");

    const cookiePair = setCookie!.split(";")[0]!;
    const cookieAuthedRes = await handleTemporalBffRequest(
      client,
      new Request(remoteUrl, { headers: { cookie: cookiePair } }),
      "/v1/capabilities",
      remoteUrl,
      {
        authToken: "bff-secret",
        peerAddress: "192.168.1.10",
        sessionSecret: "test-secret",
      },
    );
    expect(cookieAuthedRes.status).toBe(200);

    // Session cookie with cross-origin header is still blocked with 403.
    const cookieCsrfRes = await handleTemporalBffRequest(
      client,
      new Request(remoteUrl, {
        headers: { cookie: cookiePair, origin: "https://evil.example" },
      }),
      "/v1/capabilities",
      remoteUrl,
      {
        authToken: "bff-secret",
        peerAddress: "192.168.1.10",
        sessionSecret: "test-secret",
      },
    );
    expect(cookieCsrfRes.status).toBe(403);
  });

  it("validates session cookies against current secret, enforces discovery access policy, and supports sign-in behind a TLS proxy", async () => {
    const client = createClient();
    vi.spyOn(client, "getCapabilities").mockResolvedValue({
      address: "127.0.0.1:1",
    } as never);

    // Stale cookie from an earlier process secret fails validation even with matching cookie name.
    const staleCookie = `${TEMPORAL_BFF_SESSION_COOKIE}=${createTemporalSessionCookieToken("bff-secret", "old-secret")}`;
    const freshCookie = `${TEMPORAL_BFF_SESSION_COOKIE}=${createTemporalSessionCookieToken("bff-secret", "new-secret")}`;
    const staleBearerReq = new Request("http://localhost:4310/", {
      headers: {
        authorization: "Bearer bff-secret",
        cookie: staleCookie,
      },
    });
    expect(
      hasValidTemporalSessionCookie(staleBearerReq, "bff-secret", "new-secret"),
    ).toBe(false);
    expect(
      hasValidTemporalSessionCookie(
        new Request("http://localhost:4310/", {
          headers: { cookie: freshCookie },
        }),
        "bff-secret",
        "new-secret",
      ),
    ).toBe(true);
    expect(
      hasValidTemporalSessionCookie(
        new Request("http://localhost:4310/"),
        "bff-secret",
        "new-secret",
      ),
    ).toBe(false);

    // /api/config discovery policy matches router access decisions.
    const configUrl = new URL("http://192.168.1.50:4310/api/config");
    expect(
      await isTemporalBffAccessAllowed(new Request(configUrl), configUrl, {
        peerAddress: "192.168.1.10",
      }),
    ).toBe(false);
    expect(
      await isTemporalBffAccessAllowed(new Request(configUrl), configUrl, {
        peerAddress: "127.0.0.1",
      }),
    ).toBe(true);
    expect(
      await isTemporalBffAccessAllowed(
        new Request(configUrl, {
          headers: { authorization: "Bearer bff-secret" },
        }),
        configUrl,
        { authToken: "bff-secret", peerAddress: "192.168.1.10" },
      ),
    ).toBe(true);

    // Browser form sign-in behind a TLS-terminating reverse proxy (internal http URL, public https Origin).
    const internalSessionUrl = new URL(
      "http://127.0.0.1:4310/api/temporal/v1/session",
    );
    // Without trustProxy or publicOrigin, client-supplied forwarding headers are ignored (403).
    const untrustedForwardedRes = await handleTemporalBffRequest(
      client,
      new Request(internalSessionUrl, {
        body: "token=bff-secret",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://studio.example.com",
          "x-forwarded-host": "studio.example.com",
          "x-forwarded-proto": "https",
        },
        method: "POST",
      }),
      "/v1/session",
      internalSessionUrl,
      {
        authToken: "bff-secret",
        peerAddress: "127.0.0.1",
        sessionSecret: "proxy-secret",
      },
    );
    expect(untrustedForwardedRes.status).toBe(403);

    // Explicit trustProxy: false overrides STUDIO_TEMPORAL_TRUST_PROXY=1.
    process.env.STUDIO_TEMPORAL_TRUST_PROXY = "1";
    const explicitDisableProxyRes = await handleTemporalBffRequest(
      client,
      new Request(internalSessionUrl, {
        body: "token=bff-secret",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://studio.example.com",
          "x-forwarded-host": "studio.example.com",
          "x-forwarded-proto": "https",
        },
        method: "POST",
      }),
      "/v1/session",
      internalSessionUrl,
      {
        authToken: "bff-secret",
        peerAddress: "127.0.0.1",
        sessionSecret: "proxy-secret",
        trustProxy: false,
      },
    );
    delete process.env.STUDIO_TEMPORAL_TRUST_PROXY;
    expect(explicitDisableProxyRes.status).toBe(403);

    // Browser form sign-in behind a trusted TLS-terminating reverse proxy succeeds.
    const proxiedLoginRes = await handleTemporalBffRequest(
      client,
      new Request(internalSessionUrl, {
        body: "token=bff-secret",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://studio.example.com",
          "x-forwarded-host": "studio.example.com",
          "x-forwarded-proto": "https",
        },
        method: "POST",
      }),
      "/v1/session",
      internalSessionUrl,
      {
        authToken: "bff-secret",
        peerAddress: "127.0.0.1",
        sessionSecret: "proxy-secret",
        trustProxy: true,
      },
    );
    expect(proxiedLoginRes.status).toBe(303);
    expect(proxiedLoginRes.headers.get("location")).toBe("/");
    expect(proxiedLoginRes.headers.get("set-cookie")).toContain("Secure");

    // Forwarded RFC 7239 header also works for same-origin sign-in when trustProxy is set.
    const rfcForwardedLoginRes = await handleTemporalBffRequest(
      client,
      new Request(internalSessionUrl, {
        body: JSON.stringify({ token: "bff-secret" }),
        headers: {
          "content-type": "application/json",
          forwarded: 'for=203.0.113.5;proto=https;host="studio.example.com"',
          origin: "https://studio.example.com",
        },
        method: "POST",
      }),
      "/v1/session",
      internalSessionUrl,
      {
        authToken: "bff-secret",
        peerAddress: "127.0.0.1",
        sessionSecret: "proxy-secret",
        trustProxy: true,
      },
    );
    expect(rfcForwardedLoginRes.status).toBe(200);

    // Explicit publicOrigin allows sign-in even without forwarded headers, and blocks mismatched origins.
    const publicOriginLoginRes = await handleTemporalBffRequest(
      client,
      new Request(internalSessionUrl, {
        body: JSON.stringify({ token: "bff-secret" }),
        headers: {
          "content-type": "application/json",
          origin: "https://public.example.com",
        },
        method: "POST",
      }),
      "/v1/session",
      internalSessionUrl,
      {
        authToken: "bff-secret",
        peerAddress: "127.0.0.1",
        publicOrigin: "https://public.example.com",
        sessionSecret: "proxy-secret",
      },
    );
    expect(publicOriginLoginRes.status).toBe(200);

    // Cross-origin and scheme-downgraded requests behind the proxy are still rejected with 403.
    const evilProxiedRes = await handleTemporalBffRequest(
      client,
      new Request(internalSessionUrl, {
        body: "token=bff-secret",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://evil.example",
          "x-forwarded-host": "studio.example.com",
          "x-forwarded-proto": "https",
        },
        method: "POST",
      }),
      "/v1/session",
      internalSessionUrl,
      {
        authToken: "bff-secret",
        peerAddress: "127.0.0.1",
      },
    );
    expect(evilProxiedRes.status).toBe(403);

    const downgradeProxiedRes = await handleTemporalBffRequest(
      client,
      new Request(internalSessionUrl, {
        body: "token=bff-secret",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "http://studio.example.com",
          "x-forwarded-host": "studio.example.com",
          "x-forwarded-proto": "https",
        },
        method: "POST",
      }),
      "/v1/session",
      internalSessionUrl,
      {
        authToken: "bff-secret",
        peerAddress: "127.0.0.1",
      },
    );
    expect(downgradeProxiedRes.status).toBe(403);
  });

  it("returns 400 for malformed path params, malformed JSON, and invalid workflow mutations", async () => {
    const client = createClient();
    const unarySpy = vi.spyOn(client, "unary").mockResolvedValue({} as never);

    const badNsUrl = new URL(
      "http://localhost/api/temporal/v1/namespaces/%E0%A4%A/workflows",
    );
    const badNsRes = await handleTemporalBffRequest(
      client,
      new Request(badNsUrl),
      "/v1/namespaces/%E0%A4%A/workflows",
      badNsUrl,
      LOOPBACK_OPT,
    );
    expect(badNsRes.status).toBe(400);

    const startUrl = new URL(
      "http://localhost/api/temporal/v1/namespaces/default/workflows",
    );
    const badJsonRes = await handleTemporalBffRequest(
      client,
      new Request(startUrl, { body: "{not-json", method: "POST" }),
      "/v1/namespaces/default/workflows",
      startUrl,
      LOOPBACK_OPT,
    );
    expect(badJsonRes.status).toBe(400);

    const badPolicyRes = await handleTemporalBffRequest(
      client,
      new Request(startUrl, {
        body: JSON.stringify({
          args: [],
          idReusePolicy: "REJECT_DUPLICATES",
          taskQueue: "default",
          workflowId: "wf-1",
          workflowType: "Order",
        }),
        method: "POST",
      }),
      "/v1/namespaces/default/workflows",
      startUrl,
      LOOPBACK_OPT,
    );
    expect(badPolicyRes.status).toBe(400);

    // Invalid JSON or non-string runId on terminate must not drop runId.
    const termUrl = new URL(
      "http://localhost/api/temporal/v1/namespaces/default/workflows/wf-1/terminate",
    );
    const badTermJson = await handleTemporalBffRequest(
      client,
      new Request(termUrl, { body: "{bad", method: "POST" }),
      "/v1/namespaces/default/workflows/wf-1/terminate",
      termUrl,
      LOOPBACK_OPT,
    );
    expect(badTermJson.status).toBe(400);

    const badRunId = await handleTemporalBffRequest(
      client,
      new Request(termUrl, {
        body: JSON.stringify({ runId: 123 }),
        method: "POST",
      }),
      "/v1/namespaces/default/workflows/wf-1/terminate",
      termUrl,
      LOOPBACK_OPT,
    );
    expect(badRunId.status).toBe(400);

    // Non-numeric eventId on reset is rejected.
    const resetUrl = new URL(
      "http://localhost/api/temporal/v1/namespaces/default/workflows/wf-1/reset",
    );
    const badReset = await handleTemporalBffRequest(
      client,
      new Request(resetUrl, {
        body: JSON.stringify({ eventId: "7" }),
        method: "POST",
      }),
      "/v1/namespaces/default/workflows/wf-1/reset",
      resetUrl,
      LOOPBACK_OPT,
    );
    expect(badReset.status).toBe(400);

    // Unknown activity operation must not invoke ResetActivity.
    const actUrl = new URL(
      "http://localhost/api/temporal/v1/namespaces/default/workflows/wf-1/activity",
    );
    const badAct = await handleTemporalBffRequest(
      client,
      new Request(actUrl, {
        body: JSON.stringify({ activityId: "a1", operation: "cancel" }),
        method: "POST",
      }),
      "/v1/namespaces/default/workflows/wf-1/activity",
      actUrl,
      LOOPBACK_OPT,
    );
    expect(badAct.status).toBe(400);

    // Non-array args on query/signal/update are rejected with 400.
    for (const [action, key] of [
      ["query", "queryType"],
      ["signal", "signalName"],
      ["update", "updateName"],
    ] as const) {
      const url = new URL(
        `http://localhost/api/temporal/v1/namespaces/default/workflows/wf-1/${action}`,
      );
      const res = await handleTemporalBffRequest(
        client,
        new Request(url, {
          body: JSON.stringify({ args: { not: "an-array" }, [key]: "test" }),
          method: "POST",
        }),
        `/v1/namespaces/default/workflows/wf-1/${action}`,
        url,
        LOOPBACK_OPT,
      );
      expect(res.status).toBe(400);
    }

    expect(unarySpy).not.toHaveBeenCalled();
  });

  it("validates bulk actions, bulk job items, namespace scoping, schedule actions, traces, and admission", async () => {
    const client = createClient();
    const unarySpy = vi.spyOn(client, "unary").mockResolvedValue({} as never);
    const adminSpy = vi
      .spyOn(client, "adminFetch")
      .mockResolvedValue({} as never);

    // Unsupported bulk action is rejected, including non-string objects like { toString: null }.
    const bulkUrl = new URL(
      "http://localhost/api/temporal/v1/namespaces/default/workflows/bulk",
    );
    const badBulk = await handleTemporalBffRequest(
      client,
      new Request(bulkUrl, {
        body: JSON.stringify({
          action: "delete",
          items: [{ workflowId: "wf-1" }],
        }),
        method: "POST",
      }),
      "/v1/namespaces/default/workflows/bulk",
      bulkUrl,
      LOOPBACK_OPT,
    );
    expect(badBulk.status).toBe(400);

    const objectActionBulk = await handleTemporalBffRequest(
      client,
      new Request(bulkUrl, {
        body: JSON.stringify({
          action: { toString: null },
          items: [{ workflowId: "wf-1" }],
        }),
        method: "POST",
      }),
      "/v1/namespaces/default/workflows/bulk",
      bulkUrl,
      LOOPBACK_OPT,
    );
    expect(objectActionBulk.status).toBe(400);

    // items: null and object action on bulk-jobs must return 400 (never 500).
    const jobUrl = new URL(
      "http://localhost/api/temporal/v1/namespaces/default/bulk-jobs",
    );
    const objectActionJob = await handleTemporalBffRequest(
      client,
      new Request(jobUrl, {
        body: JSON.stringify({ action: { toString: null }, items: [] }),
        method: "POST",
      }),
      "/v1/namespaces/default/bulk-jobs",
      jobUrl,
      LOOPBACK_OPT,
    );
    expect(objectActionJob.status).toBe(400);

    const nullItemsRes = await handleTemporalBffRequest(
      client,
      new Request(jobUrl, {
        body: JSON.stringify({ action: "terminate", items: null }),
        method: "POST",
      }),
      "/v1/namespaces/default/bulk-jobs",
      jobUrl,
      LOOPBACK_OPT,
    );
    expect(nullItemsRes.status).toBe(400);

    // Array containing null item is rejected before any RPC.
    const nullEntryRes = await handleTemporalBffRequest(
      client,
      new Request(jobUrl, {
        body: JSON.stringify({
          action: "terminate",
          items: [{ workflowId: "wf-1" }, null],
        }),
        method: "POST",
      }),
      "/v1/namespaces/default/bulk-jobs",
      jobUrl,
      LOOPBACK_OPT,
    );
    expect(nullEntryRes.status).toBe(400);
    expect(unarySpy).not.toHaveBeenCalled();

    // Explicit items: [] creates an empty job (no list scan) and scopes lookup to its namespace.
    const emptyJobRes = await handleTemporalBffRequest(
      client,
      new Request(jobUrl, {
        body: JSON.stringify({ action: "terminate", items: [] }),
        method: "POST",
      }),
      "/v1/namespaces/default/bulk-jobs",
      jobUrl,
      LOOPBACK_OPT,
    );
    expect(emptyJobRes.status).toBe(202);
    const createdJob = (await emptyJobRes.json()) as {
      id: string;
      total: number;
    };
    expect(createdJob.total).toBe(0);

    const otherNsUrl = new URL(
      `http://localhost/api/temporal/v1/namespaces/staging/bulk-jobs/${createdJob.id}`,
    );
    const otherNsGet = await handleTemporalBffRequest(
      client,
      new Request(otherNsUrl),
      `/v1/namespaces/staging/bulk-jobs/${createdJob.id}`,
      otherNsUrl,
      LOOPBACK_OPT,
    );
    expect(otherNsGet.status).toBe(404);
    const otherNsDelete = await handleTemporalBffRequest(
      client,
      new Request(otherNsUrl, { method: "DELETE" }),
      `/v1/namespaces/staging/bulk-jobs/${createdJob.id}`,
      otherNsUrl,
      LOOPBACK_OPT,
    );
    expect(otherNsDelete.status).toBe(404);

    // String scheduleIds and unsupported schedule patch action are rejected.
    const bulkSchedUrl = new URL(
      "http://localhost/api/temporal/v1/namespaces/default/schedules/bulk",
    );
    const stringIdsRes = await handleTemporalBffRequest(
      client,
      new Request(bulkSchedUrl, {
        body: JSON.stringify({ action: "pause", scheduleIds: "abc" }),
        method: "POST",
      }),
      "/v1/namespaces/default/schedules/bulk",
      bulkSchedUrl,
      LOOPBACK_OPT,
    );
    expect(stringIdsRes.status).toBe(400);

    const patchUrl = new URL(
      "http://localhost/api/temporal/v1/namespaces/default/schedules/s1/patch",
    );
    const badPatchRes = await handleTemporalBffRequest(
      client,
      new Request(patchUrl, {
        body: JSON.stringify({ action: "resume" }),
        method: "POST",
      }),
      "/v1/namespaces/default/schedules/s1/patch",
      patchUrl,
      LOOPBACK_OPT,
    );
    expect(badPatchRes.status).toBe(400);

    const objectPatchRes = await handleTemporalBffRequest(
      client,
      new Request(patchUrl, {
        body: JSON.stringify({ action: { toString: null } }),
        method: "POST",
      }),
      "/v1/namespaces/default/schedules/s1/patch",
      patchUrl,
      LOOPBACK_OPT,
    );
    expect(objectPatchRes.status).toBe(400);

    // Invalid matching-times range returns 400.
    const mtUrl = new URL(
      "http://localhost/api/temporal/v1/namespaces/default/schedules/s1/matching-times",
    );
    const badRangeRes = await handleTemporalBffRequest(
      client,
      new Request(mtUrl, {
        body: JSON.stringify({
          endTime: "2026-01-01T00:00:00.000Z",
          startTime: "2026-01-02T00:00:00.000Z",
        }),
        method: "POST",
      }),
      "/v1/namespaces/default/schedules/s1/matching-times",
      mtUrl,
      LOOPBACK_OPT,
    );
    expect(badRangeRes.status).toBe(400);

    // GET /v1/cluster/traces?drain=true is refused (405); POST /v1/cluster/traces/drain drains.
    const drainGetUrl = new URL(
      "http://localhost/api/temporal/v1/cluster/traces?drain=true",
    );
    const drainGetRes = await handleTemporalBffRequest(
      client,
      new Request(drainGetUrl),
      "/v1/cluster/traces",
      drainGetUrl,
      LOOPBACK_OPT,
    );
    expect(drainGetRes.status).toBe(405);

    const drainPostUrl = new URL(
      "http://localhost/api/temporal/v1/cluster/traces/drain",
    );
    const drainPostRes = await handleTemporalBffRequest(
      client,
      new Request(drainPostUrl, { method: "POST" }),
      "/v1/cluster/traces/drain",
      drainPostUrl,
      LOOPBACK_OPT,
    );
    expect(drainPostRes.status).toBe(200);
    expect(adminSpy).toHaveBeenCalledWith("/v1/traces?drain=true");

    // Admission DELETE requires valid JSON and class; PUT rejects invalid scope like false or object.
    const admUrl = new URL(
      "http://localhost/api/temporal/v1/cluster/admission",
    );
    const badDeleteRes = await handleTemporalBffRequest(
      client,
      new Request(admUrl, { body: "{bad", method: "DELETE" }),
      "/v1/cluster/admission",
      admUrl,
      LOOPBACK_OPT,
    );
    expect(badDeleteRes.status).toBe(400);

    const badScopePut = await handleTemporalBffRequest(
      client,
      new Request(admUrl, {
        body: JSON.stringify({
          class: "new",
          mode: "closed",
          scope: false,
          ttlS: 60,
        }),
        method: "PUT",
      }),
      "/v1/cluster/admission",
      admUrl,
      LOOPBACK_OPT,
    );
    expect(badScopePut.status).toBe(400);

    const objectAdmissionPut = await handleTemporalBffRequest(
      client,
      new Request(admUrl, {
        body: JSON.stringify({
          class: { toString: null },
          mode: "closed",
          ttlS: 60,
        }),
        method: "PUT",
      }),
      "/v1/cluster/admission",
      admUrl,
      LOOPBACK_OPT,
    );
    expect(objectAdmissionPut.status).toBe(400);
  });
});

describe("TemporalGrpcBffClient security, correctness, and stability fixes", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("preserves __proto__ memo keys and rejects inherited sort fields", () => {
    const memo = JSON.parse('{"__proto__":"kept","owner":"ops"}') as Record<
      string,
      unknown
    >;
    const encoded = encodePayloadMap(memo)!;
    expect(Object.hasOwn(encoded, "__proto__")).toBe(true);
    expect(Object.hasOwn(encoded, "owner")).toBe(true);

    expect(isWorkflowSortField("StartTime")).toBe(true);
    expect(isWorkflowSortField("toString")).toBe(false);
    expect(isWorkflowSortField("constructor")).toBe(false);
  });

  it("requires TLS when an API key is configured and limits allowInsecureWithApiKey to loopback", () => {
    expect(
      () =>
        new TemporalGrpcBffClient({
          address: "temporal.example.com:7233",
          apiKey: "secret-key",
          tls: false,
        }),
    ).toThrow(/TLS/i);

    expect(
      () =>
        new TemporalGrpcBffClient({
          address: "temporal.example.com:7233",
          allowInsecureWithApiKey: true,
          apiKey: "secret-key",
          tls: false,
        }),
    ).toThrow(/loopback/i);

    const loopbackKeyedClient = new TemporalGrpcBffClient({
      address: "127.0.0.1:7233",
      allowInsecureWithApiKey: true,
      apiKey: "secret-key",
      tls: false,
    });
    loopbackKeyedClient.close();

    const tlsClient = new TemporalGrpcBffClient({
      address: "temporal.example.com:7233",
      apiKey: "secret-key",
      tls: true,
    });
    tlsClient.close();
  });

  it("does not cache a failed visibility probe as legacy workflow-id and gates supportsWorkflowPause", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));
    let metricsOk = false;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = String(input);
        if (url.endsWith("/readyz")) {
          return Promise.resolve(new Response("ok", { status: 200 }));
        }
        if (url.endsWith("/metrics")) {
          if (!metricsOk) {
            return Promise.reject(new Error("metrics timeout"));
          }
          return Promise.resolve(
            new Response("stn_visibility_feed_entries_total 1\n", {
              status: 200,
            }),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      });

    const stnClient = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:27243",
    });
    vi.spyOn(stnClient, "unary").mockImplementation(((method: string) =>
      method === "GetClusterInfo"
        ? Promise.resolve({
            persistenceStore: "slatedb",
            serverVersion: "0.1.0",
          })
        : Promise.resolve({ serverVersion: "0.1.0" })) as never);

    const first = await stnClient.getCapabilities();
    // Transient /metrics failure keeps the safe open-first default without caching permanently.
    expect(first.nativeListOrder).toBe("open-first");
    const callsAfterFirst = fetchSpy.mock.calls.length;

    // After backoff expires and /metrics recovers, probe retries and caches open-first.
    vi.advanceTimersByTime(11_000);
    metricsOk = true;
    const recovered = await stnClient.getCapabilities();
    expect(recovered.nativeListOrder).toBe("open-first");
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(callsAfterFirst);
    const callsAfterRecovered = fetchSpy.mock.calls.length;
    await stnClient.getCapabilities();
    expect(fetchSpy.mock.calls.length).toBe(callsAfterRecovered);
    stnClient.close();
    fetchSpy.mockRestore();

    // Standard Temporal 1.29 does not advertise supportsWorkflowPause.
    const temporal129 = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    vi.spyOn(temporal129, "unary").mockImplementation(((method: string) =>
      method === "GetClusterInfo"
        ? Promise.resolve({
            persistenceStore: "postgres",
            serverVersion: "1.29.0",
          })
        : Promise.resolve({ serverVersion: "1.29.0" })) as never);
    expect((await temporal129.getCapabilities()).supportsWorkflowPause).toBe(
      false,
    );
    temporal129.close();
  });

  it("paginates ListNamespaces and propagates discovery failures", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    vi.spyOn(client, "unary").mockImplementation(((
      _method: string,
      _req: unknown,
      _res: unknown,
      request: { nextPageToken?: Uint8Array },
    ) =>
      Promise.resolve(
        request.nextPageToken
          ? { namespaces: [{ namespaceInfo: { id: "2", name: "prod" } }] }
          : {
              namespaces: [{ namespaceInfo: { id: "1", name: "staging" } }],
              nextPageToken: Buffer.from("ns-p2"),
            },
      )) as never);

    const list = await client.listNamespaces();
    expect(list.map((ns) => ns.name)).toEqual(["staging", "prod"]);
    client.close();

    const failing = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    vi.spyOn(failing, "unary").mockRejectedValue(
      new Error("connection refused"),
    );
    await expect(failing.listNamespaces()).rejects.toThrow(
      "connection refused",
    );
    failing.close();

    // Repeated continuation token must not silently return a partial namespace inventory.
    const repeating = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    vi.spyOn(repeating, "unary").mockResolvedValue({
      namespaces: [{ namespaceInfo: { id: "1", name: "default" } }],
      nextPageToken: Buffer.from("stuck-token"),
    } as never);
    await expect(repeating.listNamespaces()).rejects.toMatchObject({
      httpStatus: 503,
    });
    repeating.close();

    // Exceeding the 50-page cap while a continuation token remains must return a retryable error.
    const capped = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let pageCounter = 0;
    vi.spyOn(capped, "unary").mockImplementation((() => {
      pageCounter++;
      return Promise.resolve({
        namespaces: [
          {
            namespaceInfo: { id: `${pageCounter}`, name: `ns-${pageCounter}` },
          },
        ],
        nextPageToken: Buffer.from(`tok-${pageCounter}`),
      });
    }) as never);
    await expect(capped.listNamespaces()).rejects.toMatchObject({
      httpStatus: 503,
    });
    expect(pageCounter).toBe(50);
    capped.close();
  });

  it("binds sorted pagination tokens to their snapshot and falls back to ungrouped count", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { query?: string },
    ) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [
            { ...execution("wf-1"), startTime: { seconds: 100 } },
            { ...execution("wf-2"), startTime: { seconds: 200 } },
            { ...execution("wf-3"), startTime: { seconds: 300 } },
          ],
        });
      }
      if (method === "CountWorkflowExecutions") {
        if (request.query?.includes("GROUP BY")) {
          return Promise.reject(
            Object.assign(new Error("GROUP BY unsupported"), { code: 3 }),
          );
        }
        return Promise.resolve({ count: 42, groups: [] });
      }
      return Promise.resolve({});
    }) as never);

    const page1 = await client.listWorkflows({
      namespace: "default",
      pageSize: 2,
      sort: { direction: "desc", field: "StartTime" },
    });
    expect(page1.nextPageToken).toMatch(/^sorted:[^:]+:2$/);
    expect(page1.executions.map((e) => e.workflowId)).toEqual(["wf-3", "wf-2"]);

    // Reusing a descending token with ascending sort must be rejected with 409.
    await expect(
      client.listWorkflows({
        namespace: "default",
        nextPageToken: page1.nextPageToken,
        pageSize: 2,
        sort: { direction: "asc", field: "StartTime" },
      }),
    ).rejects.toMatchObject({ httpStatus: 409 });

    // Reusing the token with the original sort still returns page 2 from the snapshot.
    const page2 = await client.listWorkflows({
      namespace: "default",
      nextPageToken: page1.nextPageToken,
      pageSize: 2,
      sort: { direction: "desc", field: "StartTime" },
    });
    expect(page2.executions.map((e) => e.workflowId)).toEqual(["wf-1"]);
    expect(page2.nextPageToken).toBeUndefined();

    // Passing a stale/unknown snapshot token returns explicit 409 restart error.
    await expect(
      client.listWorkflows({
        namespace: "default",
        nextPageToken: "sorted:expired99:2",
        pageSize: 2,
        sort: { direction: "desc", field: "StartTime" },
      }),
    ).rejects.toMatchObject({ httpStatus: 409 });

    // Counts-only request falls back to ungrouped CountWorkflowExecutions.
    const countsOnly = await client.listWorkflows({
      includeList: false,
      namespace: "default",
    });
    expect(countsOnly.totalCount).toBe(42);
    client.close();
  });

  it("retries failed history tail, avoids double-counting Describe codec payloads, and disables Replay JSON on truncated histories", async () => {
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      codec: { endpoint: "http://codec.invalid" },
    });
    let reverseAttempts = 0;
    let forwardCalls = 0;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            payloads: [
              {
                data: Buffer.from(JSON.stringify("plain-memo")).toString(
                  "base64",
                ),
                metadata: {
                  encoding: Buffer.from("json/plain").toString("base64"),
                },
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );

    vi.spyOn(client, "unary").mockImplementation(((method: string) => {
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({
          workflowExecutionInfo: {
            execution: { runId: "run-1", workflowId: "wf-1" },
            historyLength: 2500,
            memo: {
              fields: {
                secret: {
                  data: Buffer.from("cipher"),
                  metadata: { encoding: Buffer.from("binary/encrypted") },
                },
              },
            },
            status: 3,
            type: { name: "Order" },
          },
        });
      }
      if (method === "GetWorkflowExecutionHistory") {
        forwardCalls++;
        return Promise.resolve({
          history: {
            events: [
              {
                eventId: forwardCalls,
                eventType: forwardCalls === 1 ? 1 : 7,
                ...(forwardCalls === 1
                  ? {
                      workflowExecutionStartedEventAttributes: {
                        workflowType: { name: "Order" },
                      },
                    }
                  : { workflowTaskCompletedEventAttributes: {} }),
              },
            ],
          },
          nextPageToken: Buffer.from(`p-${forwardCalls}`),
        });
      }
      if (method === "GetWorkflowExecutionHistoryReverse") {
        reverseAttempts++;
        if (reverseAttempts === 1) {
          return Promise.reject(new Error("transient tail error"));
        }
        return Promise.resolve({
          history: {
            events: [
              {
                eventId: 2500,
                eventType: 3,
                workflowExecutionFailedEventAttributes: {
                  failure: { message: "recovered tail failure" },
                },
              },
            ],
          },
        });
      }
      return Promise.resolve({});
    }) as never);

    const first = (await client.getWorkflowDetail({
      namespace: "default",
      runId: "run-1",
      workflowId: "wf-1",
    })) as Awaited<ReturnType<TemporalGrpcBffClient["getWorkflowDetail"]>> & {
      replayHistoryUnavailableReason?: string;
    };
    expect(first.historyTruncated).toBe(true);
    expect(first.historyTailIncluded).toBeUndefined();
    expect(first.rawHistoryJson.events).toEqual([]);
    expect(first.replayHistoryUnavailableReason).toBeTruthy();
    expect(first.codec?.decoded).toBe(1);

    // Second poll reuses cached prefix (2 × 1,000 pages, no new forward calls), retries reverse tail, and keeps codec decoded count = 1.
    const second = await client.getWorkflowDetail({
      namespace: "default",
      runId: "run-1",
      workflowId: "wf-1",
    });
    expect(forwardCalls).toBe(2);
    expect(reverseAttempts).toBe(2);
    expect(second.historyTailIncluded).toBe(true);
    expect(second.failure?.message).toBe("recovered tail failure");
    expect(second.codec?.decoded).toBe(1);

    // Third poll hits full cache and still does not double-count Describe memo payloads.
    const third = await client.getWorkflowDetail({
      namespace: "default",
      runId: "run-1",
      workflowId: "wf-1",
    });
    expect(reverseAttempts).toBe(2);
    expect(third.codec?.decoded).toBe(1);

    client.close();
    fetchSpy.mockRestore();
  });

  it("encodes workflow memo via outgoing codec and reports codec errors on Query and Update", async () => {
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      codec: { endpoint: "http://codec.invalid" },
    });
    let sentMemoEncoding = "";
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = String(input);
        if (url.endsWith("/encode")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                payloads: [
                  {
                    data: Buffer.from("enc").toString("base64"),
                    metadata: {
                      encoding:
                        Buffer.from("binary/encrypted").toString("base64"),
                    },
                  },
                ],
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response("unauthorized", { status: 401 }));
      });

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: {
        memo?: {
          fields?: Record<string, { metadata?: { encoding?: Buffer } }>;
        };
      },
    ) => {
      if (method === "StartWorkflowExecution") {
        sentMemoEncoding =
          request.memo?.fields?.secret?.metadata?.encoding?.toString("utf8") ??
          "";
        return Promise.resolve({ runId: "r-new" });
      }
      if (method === "QueryWorkflow") {
        return Promise.resolve({
          queryResult: {
            payloads: [
              {
                data: Buffer.from("cipher"),
                metadata: { encoding: Buffer.from("binary/encrypted") },
              },
            ],
          },
        });
      }
      if (method === "UpdateWorkflowExecution") {
        return Promise.resolve({
          outcome: {
            success: {
              payloads: [
                {
                  data: Buffer.from("cipher"),
                  metadata: { encoding: Buffer.from("binary/encrypted") },
                },
              ],
            },
          },
          updateRef: { updateId: "upd-1" },
        });
      }
      return Promise.resolve({});
    }) as never);

    await client.startWorkflow("default", {
      args: [],
      memo: { secret: "top-secret" },
      taskQueue: "default",
      workflowId: "wf-memo",
      workflowType: "Order",
    });
    expect(sentMemoEncoding).toBe("binary/encrypted");

    const queryRes = (await client.queryWorkflow({
      namespace: "default",
      queryType: "status",
      workflowId: "wf-memo",
    })) as Awaited<ReturnType<TemporalGrpcBffClient["queryWorkflow"]>> & {
      codecError?: string;
    };
    expect(queryRes.codecError).toContain("401");

    const updateRes = (await client.updateWorkflow({
      namespace: "default",
      updateName: "approve",
      workflowId: "wf-memo",
    })) as Awaited<ReturnType<TemporalGrpcBffClient["updateWorkflow"]>> & {
      codecError?: string;
    };
    expect(updateRes.outcome).toBe("completed");
    expect(updateRes.codecError).toContain("401");

    client.close();
    fetchSpy.mockRestore();
  });

  it("preserves schedule conflict token, unexposed spec/action/policies, and rejects $encodedPayload markers", async () => {
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      codec: { endpoint: "http://codec.invalid" },
    });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("unauthorized", { status: 401 }));

    let currentToken = Buffer.from("tok-v1");
    let capturedUpdate: Record<string, unknown> | null = null;
    const encryptedInput = {
      payloads: [
        {
          data: Buffer.from("ciphertext"),
          metadata: { encoding: Buffer.from("binary/encrypted") },
        },
      ],
    };

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: Record<string, unknown>,
    ) => {
      if (method === "DescribeSchedule") {
        return Promise.resolve({
          conflictToken: currentToken,
          info: {},
          schedule: {
            action: {
              startWorkflow: {
                input: encryptedInput,
                taskQueue: { name: "billing" },
                workflowId: "sched-wf",
                workflowRunTimeout: { seconds: 60 },
                workflowType: { name: "Order" },
              },
            },
            policies: { overlapPolicy: 1, pauseOnFailure: true },
            spec: {
              structuredCalendar: [
                {
                  dayOfMonth: [{ end: 31, start: 1 }],
                  dayOfWeek: [{ end: 6 }],
                  hour: [{ end: 23 }],
                  minute: [{ end: 59 }],
                  month: [{ end: 12, start: 1 }],
                  second: [{ end: 30, start: 30 }],
                },
              ],
            },
            state: { notes: "old", paused: false },
          },
        });
      }
      if (method === "UpdateSchedule") {
        capturedUpdate = request;
        return Promise.resolve({});
      }
      if (method === "ListScheduleMatchingTimes") {
        return Promise.resolve({ startTime: [] });
      }
      return Promise.resolve({});
    }) as never);

    const detail = (await client.getScheduleDetail("default", "s1")) as Awaited<
      ReturnType<TemporalGrpcBffClient["getScheduleDetail"]>
    > & {
      argsEncoded?: boolean;
      codecError?: string;
      conflictToken?: string;
    };
    expect(detail.workflowArgs).toBeUndefined();
    expect(detail.argsEncoded).toBe(true);
    expect(detail.codecError).toContain("401");
    expect(detail.conflictToken).toBe(Buffer.from("tok-v1").toString("base64"));

    // Saving a $encodedPayload marker is refused with 400.
    await expect(
      client.updateSchedule("default", "s1", {
        args: [
          { $encodedPayload: { encoding: "binary/encrypted", sizeBytes: 10 } },
        ],
        notes: "edited",
      }),
    ).rejects.toMatchObject({ httpStatus: 400 });

    // Notes-only update preserves spec (second=30), workflowRunTimeout, pauseOnFailure, encrypted input, and passes original conflictToken.
    await client.updateSchedule("default", "s1", {
      conflictToken: detail.conflictToken,
      notes: "updated notes",
    });
    expect(capturedUpdate).toMatchObject({
      conflictToken: Buffer.from("tok-v1"),
      schedule: {
        action: {
          startWorkflow: {
            input: encryptedInput,
            workflowRunTimeout: { seconds: 60 },
          },
        },
        policies: { pauseOnFailure: true },
        spec: {
          structuredCalendar: [
            expect.objectContaining({ second: [{ end: 30, start: 30 }] }),
          ],
        },
        state: { notes: "updated notes" },
      },
    });

    // If another editor modified the schedule (conflictToken changed), update fails with 409.
    currentToken = Buffer.from("tok-v2");
    await expect(
      client.updateSchedule("default", "s1", {
        conflictToken: detail.conflictToken,
        notes: "stale save",
      }),
    ).rejects.toMatchObject({ httpStatus: 409 });

    client.close();
    fetchSpy.mockRestore();
  });

  it("encodes nonnegative nanoseconds for pre-1970 timestamps in matching-times and backfill", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const captured: Array<{
      endTime?: { nanos?: number; seconds?: number };
      method: "ListScheduleMatchingTimes" | "PatchSchedule";
      startTime?: { nanos?: number; seconds?: number };
    }> = [];

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: {
        endTime?: { nanos?: number; seconds?: number };
        patch?: {
          backfillRequest?: Array<{
            endTime?: { nanos?: number; seconds?: number };
            startTime?: { nanos?: number; seconds?: number };
          }>;
        };
        startTime?: { nanos?: number; seconds?: number };
      },
    ) => {
      if (method === "ListScheduleMatchingTimes") {
        captured.push({
          endTime: request.endTime,
          method: "ListScheduleMatchingTimes",
          startTime: request.startTime,
        });
        return Promise.resolve({ startTime: [] });
      }
      if (method === "PatchSchedule") {
        const bf = request.patch?.backfillRequest?.[0];
        captured.push({
          endTime: bf?.endTime,
          method: "PatchSchedule",
          startTime: bf?.startTime,
        });
        return Promise.resolve({});
      }
      return Promise.resolve({});
    }) as never);

    await client.listScheduleMatchingTimes({
      endTime: "1970-01-01T00:00:00.250Z",
      namespace: "default",
      scheduleId: "s1",
      startTime: "1969-12-31T23:59:59.500Z",
    });
    await client.patchSchedule("default", "s1", {
      action: "backfill",
      backfillEndTime: "1970-01-01T00:00:00.250Z",
      backfillStartTime: "1969-12-31T23:59:59.500Z",
    });

    const matchingCaptures = captured.filter(
      (entry) => entry.method === "ListScheduleMatchingTimes",
    );
    const patchCaptures = captured.filter(
      (entry) => entry.method === "PatchSchedule",
    );
    expect(matchingCaptures).toHaveLength(1);
    expect(patchCaptures).toHaveLength(1);

    for (const entry of [matchingCaptures[0]!, patchCaptures[0]!]) {
      expect(Number(entry.startTime?.seconds)).toBe(-1);
      expect(entry.startTime?.nanos).toBe(500_000_000);
      expect(Number(entry.endTime?.seconds)).toBe(0);
      expect(entry.endTime?.nanos).toBe(250_000_000);
    }
    client.close();
  });

  it("attributes Activity no-worker alerts to Activity queue, counts pending Activities without alerts, and evaluates stalled per task type", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const secsAgo = (ms: number) => ({
      seconds: Math.floor((Date.now() - ms) / 1000),
    });

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: {
        execution?: { workflowId?: string };
        taskQueue?: { name?: string };
        taskQueueType?: number;
      },
    ) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [
            {
              ...execution("wf-timer"),
              startTime: secsAgo(60_000),
              taskQueue: "timers-only",
            },
            {
              ...execution("wf-act"),
              startTime: secsAgo(60_000),
              taskQueue: "billing",
            },
          ],
        });
      }
      if (method === "DescribeWorkflowExecution") {
        if (request.execution?.workflowId === "wf-timer") {
          // Waiting on timer: no pending workflow task, no pending activities.
          return Promise.resolve({});
        }
        return Promise.resolve({
          pendingActivities: [
            {
              activityId: "a-waiting",
              activityOptions: { taskQueue: { name: "bank" } },
              activityType: { name: "wireTransfer" },
              attempt: 1,
              scheduledTime: secsAgo(60_000),
              state: 1,
            },
            {
              activityId: "a-fresh",
              activityOptions: { taskQueue: { name: "bank" } },
              activityType: { name: "checkBalance" },
              attempt: 1,
              scheduledTime: secsAgo(5_000),
              state: 1,
            },
          ],
        });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "GetWorkflowExecutionHistory") {
        return Promise.resolve({ history: { events: [] } });
      }
      if (method === "DescribeTaskQueue") {
        // timers-only has 0 pollers (workflow waiting on timer must NOT be stalled).
        // billing has 1 workflow poller, 0 activity pollers (must be healthy).
        // bank has 1 workflow poller, 0 activity pollers (must be stalled because Activity is waiting!).
        if (request.taskQueue?.name === "timers-only") {
          return Promise.resolve({ pollers: [] });
        }
        return Promise.resolve({
          pollers:
            request.taskQueueType === 1 ? [{ identity: "wf-worker" }] : [],
        });
      }
      return Promise.resolve({});
    }) as never);

    const attention = await client.getAttention("default");
    const noWorker = attention.items.find((i) => i.kind === "no-worker");
    expect(noWorker?.taskQueue).toBe("bank");

    const tq = await client.listTaskQueues("default");
    const byName = Object.fromEntries(tq.queues.map((q) => [q.name, q]));
    expect(byName["timers-only"]?.health).toBe("healthy");
    expect(byName.billing?.health).toBe("healthy");
    expect(byName.bank?.pendingActivityCount).toBe(2);
    expect(byName.bank?.health).toBe("stalled");
    client.close();
  });

  it("keeps retained shard sparklines growing with >64 shards and enforces adminFetch body timeout", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:19999",
    });
    let lag = 1;
    vi.spyOn(client, "adminFetch").mockImplementation(((path: string) => {
      if (path.startsWith("/v1/load")) {
        return Promise.resolve({
          health: { reasons: [], state: "ok", tags: [] },
          shards: Array.from({ length: 65 }, (_, i) => ({
            delay_ms: { progress: { last: lag + i } },
            id: i + 1,
          })),
        });
      }
      return Promise.resolve({});
    }) as never);

    await client.getClusterOverview();
    vi.advanceTimersByTime(3_000);
    lag = 10;
    const second = await client.getClusterOverview();
    // Retained shards grow across polls instead of evicting each other within one poll.
    expect(second.shards[0]?.progressDelayHistory).toHaveLength(2);
    expect(second.shards[63]?.progressDelayHistory).toHaveLength(2);
    client.close();

    // adminFetch times out if res.text() hangs past the deadline.
    const timeoutClient = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:19999",
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      text: () => new Promise<string>(() => {}),
    } as unknown as Response);

    const pending = timeoutClient.adminFetch("/v1/load");
    const caught = pending.catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(5_500);
    await expect(caught).resolves.toMatchObject({ httpStatus: 504 });
    timeoutClient.close();
    fetchSpy.mockRestore();
  });

  it("keeps active bulk jobs from being evicted and separates absent Build IDs from literal unversioned", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    vi.spyOn(client, "unary").mockImplementation((async (method: string) => {
      if (method === "TerminateWorkflowExecution") {
        await gate;
        return {};
      }
      if (method === "ListWorkflowExecutions") {
        return {
          executions: [
            { ...execution("wf-lit"), startTime: { seconds: 100 }, status: 2 },
            { ...execution("wf-none"), startTime: { seconds: 200 }, status: 2 },
          ],
        };
      }
      if (method === "GetWorkflowExecutionHistory") {
        return { history: { events: [] } };
      }
      return {};
    }) as never);

    const firstJob = await client.startBulkJob("default", {
      action: "terminate",
      items: [{ workflowId: "wf-keep" }],
    });
    // Start 25 finished jobs (empty items finish immediately).
    for (let i = 0; i < 25; i++) {
      await client.startBulkJob("default", { action: "terminate", items: [] });
    }
    await new Promise((r) => setTimeout(r, 10));

    // Active job is still reachable for status and abort.
    expect(client.getBulkJob(firstJob.id, "default").state).toBe("running");
    expect(client.abortBulkJob(firstJob.id, "default").id).toBe(firstJob.id);
    release();
    await new Promise((r) => setTimeout(r, 10));
    client.close();

    // Literal Build ID "unversioned" stays separate from absent Build ID in getTypeMap.
    const mapClient = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    vi.spyOn(mapClient, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { execution?: { workflowId?: string } },
    ) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [
            { ...execution("wf-lit"), startTime: { seconds: 100 }, status: 2 },
            { ...execution("wf-none"), startTime: { seconds: 200 }, status: 2 },
          ],
        });
      }
      if (method === "GetWorkflowExecutionHistory") {
        const isLit = request.execution?.workflowId === "wf-lit";
        return Promise.resolve({
          history: {
            events: [
              {
                eventId: 1,
                eventType: 1,
                workflowExecutionStartedEventAttributes: {
                  workflowType: { name: "orderFulfillment" },
                },
              },
              {
                eventId: 2,
                eventType: 7,
                workflowTaskCompletedEventAttributes: isLit
                  ? { workerVersion: { buildId: "unversioned" } }
                  : {},
              },
            ],
          },
        });
      }
      return Promise.resolve({});
    }) as never);

    const map = await mapClient.getTypeMap("default", "orderFulfillment");
    expect(map.versions).toHaveLength(2);
    mapClient.close();
  });

  it("handles getTypeMap fresh cooldown, page-2 truncation, and all-failed sample errors", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let failAll = true;
    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { nextPageToken?: Uint8Array },
    ) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [{ ...execution("wf-1"), status: 2 }],
        });
      }
      if (method === "GetWorkflowExecutionHistory") {
        if (failAll) {
          return Promise.reject(new Error("history unavailable"));
        }
        if (request.nextPageToken) {
          return Promise.reject(new Error("page 2 failed"));
        }
        return Promise.resolve({
          history: {
            events: [
              {
                eventId: 1,
                eventType: 1,
                workflowExecutionStartedEventAttributes: {
                  workflowType: { name: "orderFulfillment" },
                },
              },
            ],
          },
          nextPageToken: Buffer.from("p2"),
        });
      }
      if (method === "GetWorkflowExecutionHistoryReverse") {
        return Promise.reject(new Error("reverse unavailable"));
      }
      return Promise.resolve({});
    }) as never);

    // Nonempty sample with all history reads failing must throw retryable 503.
    await expect(
      client.getTypeMap("default", "orderFulfillment"),
    ).rejects.toMatchObject({ httpStatus: 503 });

    // After backoff expires, page 2 failure counts the run as truncated.
    vi.advanceTimersByTime(61_000);
    failAll = false;
    const partialMap = await client.getTypeMap("default", "orderFulfillment");
    expect(partialMap.truncatedRunCount).toBe(1);
    client.close();
  });

  it("throws when all Attention describes fail, queries recent failures in large namespaces, and tracks Task Queue cache ageMs and Workers coverage", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const failingClient = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    vi.spyOn(failingClient, "unary").mockImplementation(((method: string) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({ executions: [execution("wf-1")] });
      }
      if (method === "DescribeWorkflowExecution") {
        return Promise.reject(new Error("describe timeout"));
      }
      return Promise.resolve({});
    }) as never);

    await expect(failingClient.getAttention("default")).rejects.toMatchObject({
      httpStatus: 503,
    });
    failingClient.close();

    // Task Queue cache ageMs includes time spent in the queue response cache,
    // and Workers reports workersComplete=false when >25 queues exceed the probe cap.
    const tqClient = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    vi.spyOn(tqClient, "unary").mockImplementation(((method: string) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: Array.from({ length: 26 }, (_, i) => ({
            ...execution(`wf-${i}`),
            taskQueue: `queue-${String(i).padStart(2, "0")}`,
          })),
        });
      }
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({});
      }
      if (method === "GetWorkflowExecutionHistory") {
        return Promise.resolve({ history: { events: [] } });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        return Promise.resolve({ pollers: [{ identity: "w-1" }] });
      }
      return Promise.resolve({});
    }) as never);
    vi.spyOn(tqClient, "operatorUnary").mockResolvedValue({
      endpoints: [],
    } as never);

    await tqClient.matchingRuns("default", "");
    vi.advanceTimersByTime(5_000);
    const tq1 = await tqClient.listTaskQueues("default");
    expect(tq1.ageMs).toBeGreaterThanOrEqual(5_000);

    vi.advanceTimersByTime(3_000);
    const tq2 = await tqClient.listTaskQueues("default");
    expect(tq2.ageMs).toBeGreaterThanOrEqual(8_000);

    const workers = (await tqClient.getWorkers("default")) as Awaited<
      ReturnType<TemporalGrpcBffClient["getWorkers"]>
    > & {
      probedQueueCount?: number;
      totalQueueCount?: number;
      workersComplete?: boolean;
    };
    expect(workers.workersComplete).toBe(false);
    expect(workers.probedQueueCount).toBe(25);
    expect(workers.totalQueueCount).toBe(26);
    tqClient.close();
  });

  it("encodes each memo field as a singleton via codec and rejects non-singleton responses", async () => {
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      codec: { endpoint: "http://codec.invalid" },
    });

    const encodeBatches: number[] = [];
    let returnCount = 1;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          payloads?: unknown[];
        };
        encodeBatches.push(body.payloads?.length ?? 0);
        const payloads = Array.from({ length: returnCount }, (_, idx) => ({
          data: Buffer.from(`enc-${idx}`).toString("base64"),
          metadata: {
            encoding: Buffer.from("binary/encrypted").toString("base64"),
          },
        }));
        return Promise.resolve(
          new Response(JSON.stringify({ payloads }), {
            headers: { "content-type": "application/json" },
            status: 200,
          }),
        );
      });

    let sentMemoKeys: string[] = [];
    const unarySpy = vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { memo?: { fields?: Record<string, unknown> } },
    ) => {
      if (method === "StartWorkflowExecution") {
        sentMemoKeys = Object.keys(request.memo?.fields ?? {});
        return Promise.resolve({ runId: "r-1" });
      }
      return Promise.resolve({});
    }) as never);

    await client.startWorkflow("default", {
      args: [],
      memo: { first: "a", second: "b" },
      taskQueue: "default",
      workflowId: "wf-memo-keys",
      workflowType: "Order",
    });
    expect(encodeBatches).toEqual([1, 1]);
    expect(sentMemoKeys.sort()).toEqual(["first", "second"]);

    // If codec returns != 1 payload for a memo field (e.g. 2 or 0), reject before sending StartWorkflowExecution.
    for (const badCount of [2, 0]) {
      unarySpy.mockClear();
      returnCount = badCount;
      await expect(
        client.startWorkflow("default", {
          args: [],
          memo: { first: "a" },
          taskQueue: "default",
          workflowId: `wf-memo-bad-${badCount}`,
          workflowType: "Order",
        }),
      ).rejects.toThrow(/payload/i);
      expect(unarySpy).not.toHaveBeenCalled();
    }

    client.close();
    fetchSpy.mockRestore();
  });

  it("leaves Activity queue unresolved without an exact activityId match", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const secsAgo = (ms: number) => ({
      seconds: Math.floor((Date.now() - ms) / 1000),
    });

    vi.spyOn(client, "unary").mockImplementation(((method: string) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [
            {
              ...execution("wf-act-miss"),
              startTime: secsAgo(60_000),
              taskQueue: "wf-queue",
            },
          ],
        });
      }
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({
          pendingActivities: [
            {
              // No activityOptions.taskQueue and activityId is beyond history page 1.
              activityId: "act-page-2",
              activityType: { name: "chargeCard" },
              attempt: 1,
              scheduledTime: secsAgo(60_000),
              state: 1,
            },
          ],
        });
      }
      if (method === "GetWorkflowExecutionHistory") {
        return Promise.resolve({
          history: {
            events: [
              {
                activityTaskScheduledEventAttributes: {
                  activityId: "act-page-1",
                  activityType: { name: "chargeCard" },
                  taskQueue: { name: "earlier-queue" },
                },
                eventId: 5,
              },
            ],
          },
        });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        return Promise.resolve({ pollers: [{ identity: "w-1" }] });
      }
      return Promise.resolve({});
    }) as never);

    const attention = await client.getAttention("default");
    const noWorker = attention.items.find((i) => i.kind === "no-worker");
    expect(noWorker?.taskQueue).toBe("");

    const tq = (await client.listTaskQueues("default")) as Awaited<
      ReturnType<TemporalGrpcBffClient["listTaskQueues"]>
    > & { unresolvedPendingActivityCount?: number };
    const earlierQueue = tq.queues.find((q) => q.name === "earlier-queue");
    expect(earlierQueue?.pendingActivityCount ?? 0).toBe(0);
    expect(tq.unresolvedPendingActivityCount).toBe(1);
    client.close();
  });

  it("rejects invalid supplied conflictToken, preserves binary schedule args, and encodes fractional durations", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const binaryInput = {
      payloads: [
        {
          data: Buffer.from([1, 2, 3, 4]),
          metadata: {
            encoding: Buffer.from("binary/protobuf"),
            messageType: Buffer.from("orders.v1.CreateOrder"),
          },
        },
      ],
    };
    let capturedUpdate: Record<string, unknown> | null = null;

    const unarySpy = vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: Record<string, unknown>,
    ) => {
      if (method === "DescribeSchedule") {
        return Promise.resolve({
          conflictToken: Buffer.from("tok-bin-1"),
          info: {},
          schedule: {
            action: {
              startWorkflow: {
                input: binaryInput,
                taskQueue: { name: "billing" },
                workflowId: "sched-bin",
                workflowType: { name: "Order" },
              },
            },
            policies: {
              catchupWindow: { nanos: 500_000_000, seconds: 60 },
              overlapPolicy: 1,
            },
            spec: { interval: [{ interval: { seconds: 60 } }] },
            state: { notes: "orig", paused: false },
          },
        });
      }
      if (method === "UpdateSchedule") {
        capturedUpdate = request;
        return Promise.resolve({});
      }
      if (method === "ListScheduleMatchingTimes") {
        return Promise.resolve({ startTime: [] });
      }
      return Promise.resolve({});
    }) as never);

    // Invalid supplied conflictToken (empty or non-string) is rejected before Describe/Update.
    await expect(
      client.updateSchedule("default", "s-bin", {
        conflictToken: "",
        notes: "bad",
      }),
    ).rejects.toMatchObject({ httpStatus: 400 });
    await expect(
      client.updateSchedule("default", "s-bin", {
        conflictToken: 123 as unknown as string,
        notes: "bad",
      }),
    ).rejects.toMatchObject({ httpStatus: 400 });
    expect(unarySpy).not.toHaveBeenCalled();

    // Detail marks binary/protobuf arguments as uneditable/preserved.
    const detail = (await client.getScheduleDetail(
      "default",
      "s-bin",
    )) as Awaited<ReturnType<TemporalGrpcBffClient["getScheduleDetail"]>> & {
      argsBinary?: boolean;
      argsEncoded?: boolean;
    };
    expect(detail.argsEncoded).toBe(true);
    expect(detail.argsBinary).toBe(true);
    expect(detail.workflowArgs).toBeUndefined();
    expect(detail.catchupWindowSeconds).toBe(60.5);

    // Resubmitting $binaryPayload display markers is rejected with 400.
    await expect(
      client.updateSchedule("default", "s-bin", {
        args: [
          {
            $binaryPayload: {
              base64: "AQIDBA==",
              encoding: "binary/protobuf",
              sizeBytes: 4,
            },
          },
        ],
        notes: "edited",
      }),
    ).rejects.toMatchObject({ httpStatus: 400 });

    // Notes-only update (omitting args and catchupWindowSeconds) preserves binary input and fractional catchupWindow.
    await client.updateSchedule("default", "s-bin", {
      notes: "notes-only",
    });
    expect(capturedUpdate).toMatchObject({
      schedule: {
        action: { startWorkflow: { input: binaryInput } },
        policies: { catchupWindow: { nanos: 500_000_000, seconds: 60 } },
        state: { notes: "notes-only" },
      },
    });

    // Explicit replacement args: [] clears input, and fractional catchupWindowSeconds encodes nanos cleanly.
    await client.updateSchedule("default", "s-bin", {
      args: [],
      catchupWindowSeconds: 60.5,
      notes: "cleared",
    });
    const clearedUpdate = capturedUpdate as unknown as {
      schedule?: {
        action?: { startWorkflow?: { input?: unknown } };
        policies?: {
          catchupWindow?: { nanos?: number; seconds?: unknown };
        };
      };
    } | null;
    expect(
      clearedUpdate?.schedule?.action?.startWorkflow?.input,
    ).toBeUndefined();
    expect(clearedUpdate?.schedule?.policies?.catchupWindow).toMatchObject({
      nanos: 500_000_000,
    });

    client.close();
  });

  it("enforces one aggregate deadline across Task Queues Schedule scan and reports unavailable Activity counts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let listScheduleCalls = 0;
    const listTimeouts: number[] = [];

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { nextPageToken?: Uint8Array },
      timeoutMs?: number,
    ) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [{ ...execution("wf-running"), taskQueue: "billing" }],
        });
      }
      if (method === "DescribeWorkflowExecution") {
        // All workflow describes fail -> pending-Activity counts must be reported as unavailable.
        return Promise.reject(new Error("describe unavailable"));
      }
      if (method === "GetWorkflowExecutionHistory") {
        return Promise.resolve({ history: { events: [] } });
      }
      if (method === "ListSchedules") {
        listScheduleCalls++;
        listTimeouts.push(timeoutMs ?? 0);
        // Simulate page 1 taking 12s (within 15s per-RPC and 20s aggregate budget);
        // page 2 receives the remaining 8s budget and rejects at that deadline.
        if (listScheduleCalls === 1) {
          vi.advanceTimersByTime(12_000);
          return Promise.resolve({
            nextPageToken: Buffer.from(`sched-page-${listScheduleCalls + 1}`),
            schedules: [{ scheduleId: `s-${listScheduleCalls}` }],
          });
        }
        vi.advanceTimersByTime(timeoutMs ?? 0);
        return Promise.reject(
          Object.assign(new Error("DEADLINE_EXCEEDED"), {
            code: grpc.status.DEADLINE_EXCEEDED,
          }),
        );
      }
      if (method === "DescribeSchedule") {
        return Promise.resolve({
          info: {},
          schedule: {
            action: {
              startWorkflow: {
                taskQueue: { name: "billing" },
                workflowType: { name: "Order" },
              },
            },
            policies: { overlapPolicy: 1 },
            spec: { interval: [{ interval: { seconds: 60 } }] },
          },
        });
      }
      if (method === "DescribeTaskQueue") {
        return Promise.resolve({ pollers: [{ identity: "w-1" }] });
      }
      void request;
      return Promise.resolve({});
    }) as never);

    const tq = (await client.listTaskQueues("default")) as Awaited<
      ReturnType<TemporalGrpcBffClient["listTaskQueues"]>
    > & {
      activityObservation?: {
        checkedRunning: number;
        failedChecks: number;
        status: string;
        totalRunning: number;
      };
    };

    expect(listScheduleCalls).toBe(2);
    expect(listTimeouts).toEqual([15_000, 8_000]);
    expect(tq.schedulesComplete).toBe(false);
    expect(tq.queues.find((q) => q.name === "billing")?.scheduleCount).toBe(1);
    expect(tq.activityObservation).toMatchObject({
      checkedRunning: 0,
      status: "unavailable",
      totalRunning: 1,
    });
    client.close();
  });

  it("excludes started Workflow Tasks from waiting demand while flagging scheduled Workflow Tasks as stalled", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const secsAgo = (ms: number) => ({
      seconds: Math.floor((Date.now() - ms) / 1000),
    });

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { execution?: { workflowId?: string } },
    ) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [
            {
              ...execution("wf-started"),
              startTime: secsAgo(10_000),
              taskQueue: "executing-queue",
            },
            {
              ...execution("wf-scheduled"),
              startTime: secsAgo(10_000),
              taskQueue: "waiting-queue",
            },
          ],
        });
      }
      if (method === "DescribeWorkflowExecution") {
        if (request.execution?.workflowId === "wf-started") {
          // state: 2 === PENDING_WORKFLOW_TASK_STATE_STARTED (already picked up by a Worker)
          return Promise.resolve({
            pendingWorkflowTask: {
              attempt: 1,
              scheduledTime: secsAgo(5_000),
              state: 2,
            },
          });
        }
        // state: 1 === PENDING_WORKFLOW_TASK_STATE_SCHEDULED (waiting for a Worker)
        return Promise.resolve({
          pendingWorkflowTask: {
            attempt: 1,
            scheduledTime: secsAgo(5_000),
            state: 1,
          },
        });
      }
      if (method === "GetWorkflowExecutionHistory") {
        return Promise.resolve({ history: { events: [] } });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        return Promise.resolve({ pollers: [] });
      }
      return Promise.resolve({});
    }) as never);

    const tq = (await client.listTaskQueues("default")) as Awaited<
      ReturnType<TemporalGrpcBffClient["listTaskQueues"]>
    > & {
      activityObservation?: { status: string };
    };
    const byName = Object.fromEntries(tq.queues.map((q) => [q.name, q]));
    expect(byName["executing-queue"]?.health).toBe("healthy");
    expect(byName["waiting-queue"]?.health).toBe("stalled");
    expect(tq.activityObservation?.status).toBe("complete");
    client.close();
  });

  it("recomputes scan timeout inside #withVisibilitySlot and skips pages when budget expires while queued", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const releases: Array<() => void> = [];
    const queriesSeen: Array<{ query: string; timeoutMs?: number }> = [];

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { query?: string },
      timeoutMs?: number,
    ) => {
      if (method === "ListWorkflowExecutions") {
        queriesSeen.push({ query: request.query ?? "", timeoutMs });
        if (
          request.query === "hold-1" ||
          request.query === "hold-2" ||
          request.query === "hold-3" ||
          request.query === "hold-4"
        ) {
          return new Promise((resolve) => {
            releases.push(() => resolve({ executions: [] }));
          });
        }
        return Promise.resolve({ executions: [] });
      }
      return Promise.resolve({});
    }) as never);

    // Fill all 4 interactive list visibility slots.
    const hold1 = client.matchingRuns("default", "hold-1");
    const hold2 = client.matchingRuns("default", "hold-2");
    const hold3 = client.matchingRuns("default", "hold-3");
    const hold4 = client.matchingRuns("default", "hold-4");
    // Queue a fifth scan (with 20s budget) and a sixth normal list behind it.
    const queued = client.matchingRuns("default", "queued-scan");
    const behind = client.listWorkflows({
      includeCounts: false,
      namespace: "default",
      query: "after-expired",
    });

    // Advance exactly past MATCHING_RUNS_DEADLINE_MS (20s) while hold-1..4 are STILL busy.
    // The queued scan must expire and resolve immediately without waiting for the slots to free.
    vi.advanceTimersByTime(20_000);
    const queuedResult = await queued;
    expect(queuedResult.value).toBeNull();
    expect(queuedResult.incompleteReason).toBe("budget");
    // The queued scan must never have issued ListWorkflowExecutions after its deadline expired.
    expect(queriesSeen.some((entry) => entry.query === "queued-scan")).toBe(
      false,
    );

    // Releasing the held slots still hands off cleanly to the non-expired waiter behind it.
    for (const release of releases) {
      release();
    }

    await Promise.all([hold1, hold2, hold3, hold4]);
    await behind;
    expect(queriesSeen.some((entry) => entry.query === "after-expired")).toBe(
      true,
    );
    client.close();
  });

  it("accepts loopback gRPC target forms for allowInsecureWithApiKey and rejects non-loopback targets", () => {
    for (const address of [
      "dns:///127.0.0.1:7233",
      "dns:///localhost:7233",
      "dns:///[::1]:7233",
      "dns://8.8.8.8/127.0.0.1:7233",
      "ipv4:127.0.0.1:7233",
      "ipv4:127.0.0.1:7233,127.0.0.2:7233",
      "ipv6:[::1]:7233",
    ]) {
      const client = new TemporalGrpcBffClient({
        address,
        allowInsecureWithApiKey: true,
        apiKey: "secret",
        tls: false,
      });
      client.close();
    }

    for (const address of [
      "dns:///temporal.example.com:7233",
      "dns://8.8.8.8/localhost:7233",
      "ipv4:127.0.0.1:7233,10.0.0.1:7233",
      "ipv6:[2001:db8::1]:7233",
    ]) {
      expect(
        () =>
          new TemporalGrpcBffClient({
            address,
            allowInsecureWithApiKey: true,
            apiKey: "secret",
            tls: false,
          }),
      ).toThrow(/loopback/i);
    }
  });

  it("distinguishes emitted payload markers from ordinary JSON keys and memo key names", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const startSpy = vi
      .spyOn(client, "unary")
      .mockResolvedValue({ runId: "run-1" } as never);

    // Ordinary JSON objects using $encodedPayload/$binaryPayload keys with non-marker shapes are accepted.
    await client.startWorkflow("default", {
      args: [{ $encodedPayload: false }, { $binaryPayload: "plain-text" }],
      memo: {
        $binaryPayload: "memo-value",
        ordinary: { $encodedPayload: { extra: true } },
      },
      taskQueue: "default",
      workflowId: "wf-ordinary",
      workflowType: "Order",
    });
    expect(startSpy).toHaveBeenCalledTimes(1);

    // Emitted marker shapes in args are rejected with 400.
    await expect(
      client.startWorkflow("default", {
        args: [
          { $encodedPayload: { encoding: "binary/encrypted", sizeBytes: 8 } },
        ],
        taskQueue: "default",
        workflowId: "wf-bad-arg",
        workflowType: "Order",
      }),
    ).rejects.toMatchObject({ httpStatus: 400 });

    // Emitted marker shapes in memo values are rejected with 400.
    await expect(
      client.startWorkflow("default", {
        args: [],
        memo: {
          payload: {
            $binaryPayload: {
              base64: "AQID",
              encoding: "binary/protobuf",
              sizeBytes: 3,
            },
          },
        },
        taskQueue: "default",
        workflowId: "wf-bad-memo",
        workflowType: "Order",
      }),
    ).rejects.toMatchObject({ httpStatus: 400 });

    client.close();
  });

  it("bounds concurrent memo codec encode requests to 4 while preserving keys", async () => {
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      codec: { endpoint: "http://127.0.0.1:9999" },
    });
    let capturedMemoFields: Record<string, unknown> | undefined;
    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { memo?: { fields?: Record<string, unknown> } },
    ) => {
      if (method === "StartWorkflowExecution") {
        capturedMemoFields = request.memo?.fields;
        return Promise.resolve({ runId: "run-memo" });
      }
      return Promise.resolve({});
    }) as never);

    let inFlight = 0;
    let maxInFlight = 0;
    const deferreds: Array<{
      body: {
        payloads: Array<{ data: string; metadata: Record<string, string> }>;
      };
      resolve: (res: Response) => void;
    }> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          payloads: Array<{ data: string; metadata: Record<string, string> }>;
        };
        expect(body.payloads).toHaveLength(1);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return await new Promise<Response>((resolve) => {
          deferreds.push({
            body,
            resolve: (res) => {
              inFlight -= 1;
              resolve(res);
            },
          });
        });
      }),
    );

    const memo = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`k${i}`, `val-${i}`]),
    );
    const startPromise = client.startWorkflow("default", {
      args: [],
      memo,
      taskQueue: "default",
      workflowId: "wf-memo-bound",
      workflowType: "Order",
    });

    await vi.waitFor(() => {
      expect(deferreds).toHaveLength(4);
    });
    expect(maxInFlight).toBe(4);

    // Drain all 10 requests as they arrive.
    let resolvedCount = 0;
    while (resolvedCount < 10) {
      await vi.waitFor(() => {
        expect(deferreds.length).toBeGreaterThan(resolvedCount);
      });
      const current = deferreds[resolvedCount]!;
      resolvedCount += 1;
      current.resolve(
        Response.json({
          payloads: [
            {
              data: current.body.payloads[0]!.data,
              metadata: {
                encoding: Buffer.from("binary/encrypted").toString("base64"),
              },
            },
          ],
        }),
      );
    }

    await startPromise;
    expect(maxInFlight).toBe(4);
    expect(Object.keys(capturedMemoFields ?? {})).toEqual(Object.keys(memo));
    client.close();
  });

  it("converts aggregate-budget DEADLINE_EXCEEDED in #scanMatchingRuns to budget fallback while preserving early RPC errors", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let scanCalls = 0;
    const timeouts: number[] = [];

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { nextPageToken?: Uint8Array; query?: string },
      timeoutMs?: number,
    ) => {
      if (method === "GetSystemInfo" || method === "GetClusterInfo") {
        return Promise.resolve({});
      }
      if (method === "ListWorkflowExecutions") {
        if (request.query === 'WorkflowType = "BudgetCase"') {
          scanCalls += 1;
          timeouts.push(timeoutMs ?? 0);
          if (scanCalls === 1) {
            vi.advanceTimersByTime(19_800);
            return Promise.resolve({
              executions: [execution("wf-1")],
              nextPageToken: Buffer.from("p2"),
            });
          }
          if (scanCalls === 2) {
            vi.advanceTimersByTime(timeoutMs ?? 0);
            return Promise.reject(
              Object.assign(new Error("DEADLINE_EXCEEDED"), {
                code: grpc.status.DEADLINE_EXCEEDED,
              }),
            );
          }
          // Native fallback page after budget fallback.
          return Promise.resolve({ executions: [execution("wf-fallback")] });
        }
        if (request.query === 'WorkflowType = "EarlyErrorCase"') {
          // Fails after only 1s (well before the 20s aggregate budget).
          vi.advanceTimersByTime(1_000);
          return Promise.reject(
            Object.assign(new Error("DEADLINE_EXCEEDED"), {
              code: grpc.status.DEADLINE_EXCEEDED,
            }),
          );
        }
      }
      return Promise.resolve({ executions: [] });
    }) as never);

    const res = await client.listWorkflows({
      includeCounts: false,
      namespace: "default",
      query: 'WorkflowType = "BudgetCase"',
      sort: { direction: "asc", field: "WorkflowId" },
    });
    expect(timeouts.slice(0, 2)).toEqual([15_000, 200]);
    expect(res.executions).toHaveLength(1);
    expect(res.sortSkippedReason).toMatch(/budget/i);

    await expect(
      client.listWorkflows({
        includeCounts: false,
        namespace: "default",
        query: 'WorkflowType = "EarlyErrorCase"',
        sort: { direction: "asc", field: "WorkflowId" },
      }),
    ).rejects.toMatchObject({ code: grpc.status.DEADLINE_EXCEEDED });

    client.close();
  });

  it("does not attribute a reused Activity ID from a truncated history prefix", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const secsAgo = (ms: number) => ({
      seconds: Math.floor((Date.now() - ms) / 1000),
    });

    vi.spyOn(client, "unary").mockImplementation(((method: string) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [
            {
              ...execution("wf-reused"),
              startTime: secsAgo(60_000),
              taskQueue: "wf-queue",
            },
          ],
        });
      }
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({
          pendingActivities: [
            {
              // Reused activityId without activityOptions.taskQueue: page 1 has an old open event on billing,
              // but page 2 (not fetched) closed it and rescheduled on bank.
              activityId: "charge",
              activityType: { name: "chargeCard" },
              attempt: 1,
              scheduledTime: secsAgo(60_000),
              state: 1,
            },
            {
              // Describe-provided queue is still preferred even when history is truncated.
              activityId: "notify",
              activityOptions: { taskQueue: { name: "notifications" } },
              activityType: { name: "sendEmail" },
              attempt: 1,
              scheduledTime: secsAgo(60_000),
              state: 1,
            },
          ],
        });
      }
      if (method === "GetWorkflowExecutionHistory") {
        return Promise.resolve({
          history: {
            events: [
              {
                activityTaskScheduledEventAttributes: {
                  activityId: "charge",
                  activityType: { name: "chargeCard" },
                  taskQueue: { name: "billing" },
                },
                eventId: 5,
              },
            ],
          },
          nextPageToken: Buffer.from("page-2"),
        });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        return Promise.resolve({ pollers: [{ identity: "w-1" }] });
      }
      return Promise.resolve({});
    }) as never);

    const tq = (await client.listTaskQueues("default")) as Awaited<
      ReturnType<TemporalGrpcBffClient["listTaskQueues"]>
    > & { unresolvedPendingActivityCount?: number };
    expect(
      tq.queues.find((q) => q.name === "billing")?.pendingActivityCount ?? 0,
    ).toBe(0);
    expect(
      tq.queues.find((q) => q.name === "notifications")?.pendingActivityCount,
    ).toBe(1);
    expect(tq.unresolvedPendingActivityCount).toBe(1);
    client.close();
  });

  it("marks Task Queues activityObservation as partial when a visible Running workflow was not checked by the snapshot", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let listAllCalls = 0;

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { query?: string },
    ) => {
      if (method === "ListWorkflowExecutions") {
        if ((request.query ?? "") === "") {
          listAllCalls += 1;
          // First read (during attention snapshot) sees 0 running workflows;
          // second read (after matchingRuns cache expires) sees 1 running workflow.
          return Promise.resolve({
            executions:
              listAllCalls === 1
                ? []
                : [{ ...execution("wf-new-running"), taskQueue: "orders" }],
          });
        }
        return Promise.resolve({ executions: [] });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        return Promise.resolve({ pollers: [{ identity: "w-1" }] });
      }
      return Promise.resolve({});
    }) as never);

    // Prime the attention snapshot with 0 running workflows (30s TTL).
    await client.getAttention("default");
    // Advance past matchingRuns TTL (10s) and let its background refresh load the newly started workflow,
    // while the attention snapshot (30s TTL) still holds 0 checked running workflows.
    vi.advanceTimersByTime(11_000);
    await client.matchingRuns("default", "");
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }

    const tq = (await client.listTaskQueues("default")) as Awaited<
      ReturnType<TemporalGrpcBffClient["listTaskQueues"]>
    > & {
      activityObservation?: {
        checkedRunning: number;
        status: string;
        totalRunning: number;
      };
    };
    expect(
      tq.queues.find((q) => q.name === "orders")?.activeWorkflowCount,
    ).toBe(1);
    expect(tq.activityObservation?.status).toBe("partial");
    expect(tq.activityObservation?.checkedRunning).toBe(0);
    expect(tq.activityObservation?.totalRunning).toBe(1);
    client.close();
  });

  it("drops stale closed-run demand from an older snapshot and reports partial coverage", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let listAllCalls = 0;

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { query?: string },
    ) => {
      if (method === "ListWorkflowExecutions") {
        if ((request.query ?? "") === "") {
          listAllCalls += 1;
          return Promise.resolve({
            executions:
              listAllCalls === 1
                ? [{ ...execution("wf-closing"), taskQueue: "orders" }]
                : [
                    {
                      ...execution("wf-closing"),
                      status: "WORKFLOW_EXECUTION_STATUS_COMPLETED",
                      taskQueue: "orders",
                    },
                  ],
          });
        }
        return Promise.resolve({ executions: [] });
      }
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({
          pendingActivities: [
            {
              activityId: "act-1",
              activityOptions: { taskQueue: { name: "payments" } },
              activityType: { name: "Charge" },
              attempt: 1,
              scheduledTime: {
                nanos: 0,
                seconds: Math.floor(
                  Date.parse("2026-11-30T23:58:00.000Z") / 1000,
                ),
              },
              state: 1,
            },
          ],
          pendingWorkflowTask: {
            attempt: 1,
            scheduledTime: {
              nanos: 0,
              seconds: Math.floor(
                Date.parse("2026-11-30T23:58:00.000Z") / 1000,
              ),
            },
            state: 1,
          },
        });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        return Promise.resolve({ pollers: [] });
      }
      return Promise.resolve({});
    }) as never);

    // Prime snapshot while wf-closing is Running with waiting Workflow Task + Activity demand.
    const primedAttention = await client.getAttention("default");
    expect(
      primedAttention.items.some(
        (item) => item.kind === "no-worker" && item.taskQueue === "orders",
      ),
    ).toBe(true);
    // Advance past matchingRuns TTL (10s) so the run list sees wf-closing as Completed
    // while the 30s attention snapshot still holds wf-closing's stale pending tasks.
    vi.advanceTimersByTime(11_000);
    await client.matchingRuns("default", "");
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }

    const tq = await client.listTaskQueues("default");
    const ordersQueue = tq.queues.find((q) => q.name === "orders");
    const paymentsQueue = tq.queues.find((q) => q.name === "payments");
    expect(ordersQueue?.health).toBe("idle");
    expect(paymentsQueue?.pendingActivityCount ?? 0).toBe(0);
    expect(tq.activityObservation?.status).toBe("partial");
    expect(tq.activityObservation?.checkedRunning).toBe(0);
    expect(tq.activityObservation?.totalRunning).toBe(0);
    client.close();
  });

  it("retains pending Activities and Workflow Task rows from a newer snapshot when the cached Running list is older", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let allCalls = 0;
    let runningCalls = 0;
    let resolveRunningRefresh: (() => void) | undefined;
    const probedQueues: string[] = [];

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: {
        nextPageToken?: Uint8Array;
        query?: string;
        taskQueue?: { name?: string };
      },
    ) => {
      if (method === "ListWorkflowExecutions") {
        if ((request.query ?? "") === "") {
          allCalls += 1;
          if (allCalls === 1) {
            return Promise.resolve({
              executions: [{ ...execution("wf-new"), taskQueue: "orders" }],
            });
          }
          // Later unfiltered scan advances distinct continuation tokens past 10k rows.
          const pageNum = allCalls - 1;
          return Promise.resolve({
            executions: Array.from({ length: 1_000 }, (_, i) =>
              execution(`wf-old-${pageNum}-${i}`),
            ),
            nextPageToken: Buffer.from(`page-${pageNum + 1}`),
          });
        }
        runningCalls += 1;
        if (runningCalls === 1) {
          // Running-only list cached at t=0 is empty (taken before wf-new started).
          return Promise.resolve({ executions: [] });
        }
        // Hold the stale-while-revalidate Running refresh open until listTaskQueues finishes.
        return new Promise((resolve) => {
          resolveRunningRefresh = () => resolve({ executions: [] });
        });
      }
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({
          pendingActivities: [
            {
              activityId: "act-new",
              activityOptions: { taskQueue: { name: "payments" } },
              activityType: { name: "Charge" },
              attempt: 1,
              scheduledTime: {
                nanos: 0,
                seconds: Math.floor(
                  Date.parse("2026-11-30T23:59:00.000Z") / 1000,
                ),
              },
              state: 1,
            },
          ],
          pendingWorkflowTask: {
            attempt: 1,
            scheduledTime: {
              nanos: 0,
              seconds: Math.floor(
                Date.parse("2026-11-30T23:59:00.000Z") / 1000,
              ),
            },
            state: 1,
          },
        });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        if (request.taskQueue?.name) {
          probedQueues.push(request.taskQueue.name);
        }
        return Promise.resolve({ pollers: [] });
      }
      return Promise.resolve({});
    }) as never);

    try {
      // t=0: prime an empty cached Running-only list (visFinishedAt = t0).
      await client.matchingRuns("default", 'ExecutionStatus = "Running"');
      // t=5s: wf-new is visible in the unfiltered list and recorded in attention-snapshot (describeStartedAt = t0+5s).
      vi.advanceTimersByTime(5_000);
      await client.getAttention("default");
      // t=16s: trigger unfiltered background refresh and wait until it publishes value: null (>10k rows).
      vi.advanceTimersByTime(11_000);
      await client.matchingRuns("default", "");
      for (let i = 0; i < 40; i++) {
        await Promise.resolve();
        const latestAll = await client.matchingRuns("default", "");
        if (latestAll.value === null) {
          break;
        }
      }
      expect((await client.matchingRuns("default", "")).value).toBeNull();

      const tq = await client.listTaskQueues("default");
      expect(tq.complete).toBe(false);
      const paymentsQueue = tq.queues.find((q) => q.name === "payments");
      const ordersQueue = tq.queues.find((q) => q.name === "orders");
      expect(paymentsQueue?.pendingActivityCount).toBe(1);
      // Retained waiting Workflow Task creates its Task Queue row before probing without inventing workflow counts.
      expect(ordersQueue).toBeDefined();
      expect(ordersQueue?.health).toBe("stalled");
      expect(ordersQueue?.activeWorkflowCount).toBe(0);
      expect(probedQueues).toContain("orders");
      expect(tq.activityObservation?.checkedRunning).toBe(1);
      expect(tq.activityObservation?.totalRunning).toBe(1);
    } finally {
      resolveRunningRefresh?.();
      client.close();
    }
  });

  it("drops closed-run demand when visibility supersedes the run's Describe before the full snapshot finishes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let allCalls = 0;
    let resolveSlowDescribe: (() => void) | undefined;

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: {
        execution?: { workflowId?: string };
        query?: string;
      },
    ) => {
      if (method === "ListWorkflowExecutions") {
        if ((request.query ?? "") === "") {
          allCalls += 1;
          if (allCalls === 1) {
            return Promise.resolve({
              executions: [
                { ...execution("wf-closing"), taskQueue: "orders" },
                { ...execution("wf-slow"), taskQueue: "orders" },
              ],
            });
          }
          // At t=12s visibility confirms wf-closing is Completed while wf-slow is still Running.
          return Promise.resolve({
            executions: [
              {
                ...execution("wf-closing"),
                status: "WORKFLOW_EXECUTION_STATUS_COMPLETED",
                taskQueue: "orders",
              },
              { ...execution("wf-slow"), taskQueue: "orders" },
            ],
          });
        }
        return Promise.resolve({ executions: [] });
      }
      if (method === "DescribeWorkflowExecution") {
        if (request.execution?.workflowId === "wf-closing") {
          // Finishes at t=1s while wf-closing still had a pending Activity on payments.
          return new Promise((resolve) => {
            setTimeout(() => {
              resolve({
                pendingActivities: [
                  {
                    activityId: "act-stale",
                    activityOptions: { taskQueue: { name: "payments" } },
                    activityType: { name: "Charge" },
                    attempt: 1,
                    scheduledTime: {
                      nanos: 0,
                      seconds: Math.floor(
                        Date.parse("2026-11-30T23:58:00.000Z") / 1000,
                      ),
                    },
                    state: 1,
                  },
                ],
              });
            }, 1_000);
          });
        }
        // Slow second Describe delays the overall attention snapshot takenAt until t=18s.
        return new Promise((resolve) => {
          resolveSlowDescribe = () => resolve({ pendingActivities: [] });
        });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        return Promise.resolve({ pollers: [] });
      }
      return Promise.resolve({});
    }) as never);

    try {
      // t=0: prime visibility with both wf-closing and wf-slow Running.
      await client.matchingRuns("default", "");
      // t=5s: start Attention (reuses cached visibility; both Describes start at t=5s).
      await vi.advanceTimersByTimeAsync(5_000);
      const attentionPromise = client.getAttention("default");
      // t=6s: wf-closing Describe finishes (1s elapsed); wf-slow Describe stays pending.
      await vi.advanceTimersByTimeAsync(1_000);
      // t=12s: visibility refresh (past t=0 TTL) confirms wf-closing closed
      // (visStartedAt=12s > wf-closing describeFinishedAt=6s).
      await vi.advanceTimersByTimeAsync(6_000);
      await client.matchingRuns("default", "");
      let visibilityConfirmedClosed = false;
      for (let i = 0; i < 10; i++) {
        await Promise.resolve();
        const latest = await client.matchingRuns("default", "");
        if (latest.value?.some((run) => run.status === "Completed")) {
          visibilityConfirmedClosed = true;
          break;
        }
      }
      expect(visibilityConfirmedClosed).toBe(true);
      // t=14s (9s after t=5s, inside the 10s Describe RPC deadline): wf-slow Describe finishes
      // so runningSnapshot.takenAt=14s > visibility takenAt=12s.
      await vi.advanceTimersByTimeAsync(2_000);
      resolveSlowDescribe?.();
      await attentionPromise;

      const tq = await client.listTaskQueues("default");
      const paymentsQueue = tq.queues.find((q) => q.name === "payments");
      expect(paymentsQueue?.pendingActivityCount ?? 0).toBe(0);
      expect(tq.activityObservation?.status).toBe("partial");
      expect(tq.activityObservation?.checkedRunning).toBe(1);
      expect(tq.activityObservation?.totalRunning).toBe(1);
    } finally {
      resolveSlowDescribe?.();
      client.close();
    }
  });

  it("preserves snapshot totalRunning denominator and avoids idle health on retained Workflow Task demand when Running list is older", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let allCalls = 0;
    let runningCalls = 0;
    let resolveRunningRefresh: (() => void) | undefined;

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: {
        execution?: { workflowId?: string };
        query?: string;
      },
    ) => {
      if (method === "ListWorkflowExecutions") {
        if ((request.query ?? "") === "") {
          allCalls += 1;
          if (allCalls === 1) {
            // 151 running workflows: Attention checks at most 150 (1 unchecked).
            return Promise.resolve({
              executions: Array.from({ length: 151 }, (_, i) => ({
                ...execution(`wf-cap-${i}`),
                taskQueue: i === 0 ? "fresh-queue" : "orders",
              })),
            });
          }
          const pageNum = allCalls - 1;
          return Promise.resolve({
            executions: Array.from({ length: 1_000 }, (_, i) =>
              execution(`wf-many-${pageNum}-${i}`),
            ),
            nextPageToken: Buffer.from(`cap-page-${pageNum + 1}`),
          });
        }
        runningCalls += 1;
        if (runningCalls === 1) {
          return Promise.resolve({ executions: [] });
        }
        return new Promise((resolve) => {
          resolveRunningRefresh = () => resolve({ executions: [] });
        });
      }
      if (method === "DescribeWorkflowExecution") {
        if (request.execution?.workflowId === "wf-cap-0") {
          // Recently scheduled (< 30s) Workflow Task on fresh-queue (not stalled yet).
          return Promise.resolve({
            pendingWorkflowTask: {
              attempt: 1,
              scheduledTime: {
                nanos: 0,
                seconds: Math.floor(
                  Date.parse("2026-12-01T00:00:04.000Z") / 1000,
                ),
              },
              state: 1,
            },
          });
        }
        return Promise.resolve({ pendingActivities: [] });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        // Poller probe fails so poller coverage is unknown.
        return Promise.reject(new Error("probe unavailable"));
      }
      return Promise.resolve({});
    }) as never);

    try {
      // t=0: prime an older empty Running list.
      await client.matchingRuns("default", 'ExecutionStatus = "Running"');
      // t=5s: Attention observes 151 running runs and checks 150.
      await vi.advanceTimersByTimeAsync(5_000);
      await client.getAttention("default");
      // t=16s: unfiltered scan grows past 10k so Task Queues falls back to the older Running list.
      await vi.advanceTimersByTimeAsync(11_000);
      await client.matchingRuns("default", "");
      for (let i = 0; i < 40; i++) {
        await Promise.resolve();
        const latestAll = await client.matchingRuns("default", "");
        if (latestAll.value === null) {
          break;
        }
      }
      expect((await client.matchingRuns("default", "")).value).toBeNull();

      const tq = await client.listTaskQueues("default");
      // Older empty Running list cannot shrink totalRunning from 151 down to 150.
      expect(tq.activityObservation?.checkedRunning).toBe(150);
      expect(tq.activityObservation?.totalRunning).toBe(151);
      expect(tq.activityObservation?.status).toBe("partial");
      // Queue created solely from a fresh (<30s) scheduled Workflow Task with failed probe is healthy, not idle.
      const freshQueue = tq.queues.find((q) => q.name === "fresh-queue");
      expect(freshQueue).toBeDefined();
      expect(freshQueue?.health).toBe("healthy");
    } finally {
      resolveRunningRefresh?.();
      client.close();
    }
  });

  it("reconciles fallback page and smaller CountWorkflowExecutions into partial coverage without checkedRunning > totalRunning", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let scanPage = 0;

    vi.spyOn(client, "unary").mockImplementation(((
      method: string,
      _req: unknown,
      _res: unknown,
      request: { pageSize?: number; query?: string },
    ) => {
      if (method === "ListWorkflowExecutions") {
        // Complete scans (>10k rows) fail to copy so both Attention and Task Queues use the fallback page + count.
        if (request.pageSize === 1_000 && (request.query ?? "") === "") {
          scanPage += 1;
          return Promise.resolve({
            executions: Array.from({ length: 1_000 }, (_, i) =>
              execution(`wf-all-${scanPage}-${i}`),
            ),
            nextPageToken: Buffer.from(`all-p-${scanPage}`),
          });
        }
        // Running scan exceeds page budget when matchingRuns loops pages; listWorkflows fallback reads 5 pages = 25 runs.
        scanPage += 1;
        return Promise.resolve({
          executions: Array.from({ length: 5 }, (_, i) => ({
            ...execution(`wf-run-${scanPage}-${i}`),
            taskQueue: "orders",
          })),
          nextPageToken: Buffer.from(`run-p-${scanPage}`),
        });
      }
      if (method === "CountWorkflowExecutions") {
        // Count lags behind the fallback page (reports 3 while fallback returned 25 running workflows).
        return Promise.resolve({ count: 3 });
      }
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({ pendingActivities: [] });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        return Promise.resolve({ pollers: [{ identity: "w-1" }] });
      }
      return Promise.resolve({});
    }) as never);

    const tq = await client.listTaskQueues("default");
    expect(tq.activityObservation?.checkedRunning).toBeLessThanOrEqual(
      tq.activityObservation?.totalRunning ?? 0,
    );
    expect(tq.activityObservation?.totalRunning).toBe(25);
    expect(tq.activityObservation?.checkedRunning).toBe(25);
    expect(tq.activityObservation?.status).toBe("partial");
    client.close();
  });

  it("leaves reused Activity IDs unresolved when occurrence evidence does not match", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });

    vi.spyOn(client, "unary").mockImplementation(((method: string) => {
      if (method === "ListWorkflowExecutions") {
        return Promise.resolve({
          executions: [{ ...execution("wf-reused"), taskQueue: "orders" }],
        });
      }
      if (method === "DescribeWorkflowExecution") {
        return Promise.resolve({
          pendingActivities: [
            {
              activityId: "charge",
              activityType: { name: "Charge" },
              attempt: 1,
              // Earlier occurrence timestamp (10:00:00Z).
              scheduledTime: {
                nanos: 0,
                seconds: Math.floor(
                  Date.parse("2026-12-01T10:00:00.000Z") / 1000,
                ),
              },
              state: "PENDING_ACTIVITY_STATE_SCHEDULED",
            },
          ],
        });
      }
      if (method === "GetWorkflowExecutionHistory") {
        // Complete history: occurrence #1 on billing closed, occurrence #2 on bank opened 500ms later.
        return Promise.resolve({
          history: {
            events: [
              {
                activityTaskScheduledEventAttributes: {
                  activityId: "charge",
                  activityType: { name: "Charge" },
                  taskQueue: { name: "billing" },
                },
                eventId: 5,
                eventTime: {
                  nanos: 0,
                  seconds: Math.floor(
                    Date.parse("2026-12-01T10:00:00.000Z") / 1000,
                  ),
                },
              },
              {
                activityTaskCompletedEventAttributes: { scheduledEventId: 5 },
                eventId: 6,
              },
              {
                activityTaskScheduledEventAttributes: {
                  activityId: "charge",
                  activityType: { name: "Charge" },
                  taskQueue: { name: "bank" },
                },
                eventId: 7,
                eventTime: {
                  nanos: 500_000_000,
                  seconds: Math.floor(
                    Date.parse("2026-12-01T10:00:00.000Z") / 1000,
                  ),
                },
              },
            ],
          },
        });
      }
      if (method === "ListSchedules") {
        return Promise.resolve({ schedules: [] });
      }
      if (method === "DescribeTaskQueue") {
        return Promise.resolve({ pollers: [{ identity: "w-1" }] });
      }
      return Promise.resolve({});
    }) as never);

    const tq = await client.listTaskQueues("default");
    expect(
      tq.queues.find((q) => q.name === "bank")?.pendingActivityCount ?? 0,
    ).toBe(0);
    expect(
      tq.queues.find((q) => q.name === "billing")?.pendingActivityCount ?? 0,
    ).toBe(0);
    expect(tq.unresolvedPendingActivityCount).toBe(1);
    client.close();
  });

  it("aborts memo codec encoding when the aggregate encode budget expires", async () => {
    vi.useFakeTimers();
    let callCount = 0;
    const activeSignals: AbortSignal[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((_url, init) => {
        callCount += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          payloads: Array<{ data: string; metadata: Record<string, string> }>;
        };
        const signal = init?.signal as AbortSignal | undefined;
        // Waves 1 (calls 1-4) and 2 (calls 5-8) take 6s each so wave 3 (calls 9-12)
        // starts at t=12s with individual 10s timeouts at t=22s (> 20s aggregate budget).
        if (callCount <= 8) {
          return new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => {
              resolve(
                Response.json({
                  payloads: [
                    {
                      data: body.payloads[0]!.data,
                      metadata: {
                        encoding:
                          Buffer.from("binary/encrypted").toString("base64"),
                      },
                    },
                  ],
                }),
              );
            }, 6_000);
            signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(
                signal.reason instanceof Error
                  ? signal.reason
                  : new Error("aborted"),
              );
            });
          });
        }
        if (signal) {
          activeSignals.push(signal);
        }
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            reject(
              signal.reason instanceof Error
                ? signal.reason
                : new Error("aborted"),
            );
          });
        });
      });

    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      codec: { endpoint: "http://127.0.0.1:8888" },
    });
    const unarySpy = vi.spyOn(client, "unary").mockResolvedValue({
      runId: "run-1",
    } as never);

    try {
      let caughtError: unknown;
      const memo = Object.fromEntries(
        Array.from({ length: 13 }, (_, i) => [`k${i}`, i]),
      );
      const settled = client
        .startWorkflow("default", {
          args: [],
          // 13 keys: 8 succeed across two 6s waves, 4 stay active across the 20s deadline, 1 stays queued.
          memo,
          taskQueue: "orders",
          workflowId: "wf-memo-timeout",
          workflowType: "Order",
        })
        .catch((error: unknown) => {
          caughtError = error;
        });

      // Just before 20s: waves 1 & 2 have completed, wave 3 (4 requests) is still active, 13th is queued.
      await vi.advanceTimersByTimeAsync(19_900);
      expect(caughtError).toBeUndefined();
      expect(fetchSpy).toHaveBeenCalledTimes(12);
      expect(activeSignals).toHaveLength(4);
      expect(activeSignals.every((signal) => !signal.aborted)).toBe(true);

      // Crossing the 20s aggregate deadline aborts all 4 active requests with 504 and skips the 13th key.
      await vi.advanceTimersByTimeAsync(200);
      await settled;
      expect(caughtError).toBeInstanceOf(Error);
      expect((caughtError as { httpStatus?: number }).httpStatus).toBe(504);
      expect((caughtError as Error).message).toMatch(/20s aggregate deadline/i);
      expect(fetchSpy).toHaveBeenCalledTimes(12);
      expect(activeSignals.every((signal) => signal.aborted)).toBe(true);
      expect(unarySpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      vi.useRealTimers();
      client.close();
    }
  });
});

describe("PR #1659 review fixes", () => {
  it("returns HTTP 400 for malformed percent encoding on namespace detail and history.json routes", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    try {
      const badPaths = [
        "/v1/namespaces/%E0%A4%A/detail",
        "/v1/namespaces/%E0%A4%A/workflows/wf-1/runs/run-1/history.json",
        "/v1/namespaces/default/workflows/%E0%A4%A/runs/run-1/history.json",
        "/v1/namespaces/default/workflows/wf-1/runs/%E0%A4%A/history.json",
      ];
      for (const subPath of badPaths) {
        const url = new URL(`http://127.0.0.1/api/temporal${subPath}`);
        const res = await handleTemporalBffRequest(
          client,
          new Request(url),
          subPath,
          url,
          { peerAddress: "127.0.0.1" },
        );
        expect(res.status).toBe(400);
      }
    } finally {
      client.close();
    }
  });

  it("streams multi-page replay history.json via temp staging and rejects incomplete 60-page exports", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    try {
      // Case 1: complete 2-page export streams valid replay JSON.
      vi.spyOn(client, "unary").mockImplementation(((
        method: string,
        _req: unknown,
        _res: unknown,
        request: { nextPageToken?: Uint8Array },
      ) => {
        if (method === "GetWorkflowExecutionHistory") {
          if (!request.nextPageToken) {
            return Promise.resolve({
              history: {
                events: [
                  { eventId: 1, eventType: 1 },
                  { eventId: 2, eventType: 2 },
                ],
              },
              nextPageToken: Buffer.from("page-2"),
            });
          }
          return Promise.resolve({
            history: { events: [{ eventId: 3, eventType: 3 }] },
          });
        }
        return Promise.resolve({});
      }) as never);

      const okPath =
        "/v1/namespaces/default/workflows/wf-export/runs/run-12345678/history.json";
      const okUrl = new URL(`http://127.0.0.1/api/temporal${okPath}`);
      const okRes = await handleTemporalBffRequest(
        client,
        new Request(okUrl),
        okPath,
        okUrl,
        { peerAddress: "127.0.0.1" },
      );
      expect(okRes.status).toBe(200);
      expect(Number(okRes.headers.get("content-length"))).toBeGreaterThan(0);
      const parsed = (await okRes.json()) as {
        events: Array<{ eventId: string }>;
      };
      expect(parsed.events.map((e) => e.eventId)).toEqual(["1", "2", "3"]);

      // Case 2: pagination still has nextPageToken after 60 pages -> rejected with 413.
      let pageIdx = 0;
      vi.spyOn(client, "unary").mockImplementation(((method: string) => {
        if (method === "GetWorkflowExecutionHistory") {
          pageIdx += 1;
          return Promise.resolve({
            history: { events: [{ eventId: pageIdx, eventType: 1 }] },
            nextPageToken: Buffer.from(`tok-${pageIdx}`),
          });
        }
        return Promise.resolve({});
      }) as never);

      const truncRes = await handleTemporalBffRequest(
        client,
        new Request(okUrl),
        okPath,
        okUrl,
        { peerAddress: "127.0.0.1" },
      );
      expect(truncRes.status).toBe(413);
      await expect(
        client.getFullWorkflowHistoryJson({
          namespace: "default",
          runId: "run-12345678",
          workflowId: "wf-export",
        }),
      ).rejects.toMatchObject({ httpStatus: 413 });
    } finally {
      client.close();
    }
  });

  it("maps supportsUpdate from syncUpdate (not eagerWorkflowStart) and propagates DescribeNamespace NOT_FOUND", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    try {
      vi.spyOn(client, "unary").mockImplementation(((
        method: string,
        _req: unknown,
        _res: unknown,
        request: { namespace?: string },
      ) => {
        if (method === "DescribeNamespace") {
          if (request.namespace === "sync-off") {
            return Promise.resolve({
              namespaceInfo: {
                capabilities: { eagerWorkflowStart: false, syncUpdate: false },
                id: "id-off",
                name: "sync-off",
                state: "Registered",
              },
            });
          }
          if (request.namespace === "sync-unknown") {
            return Promise.resolve({
              namespaceInfo: {
                capabilities: { eagerWorkflowStart: true },
                id: "id-unk",
                name: "sync-unknown",
                state: "Registered",
              },
            });
          }
          if (request.namespace === "sync-on") {
            return Promise.resolve({
              namespaceInfo: {
                capabilities: { eagerWorkflowStart: false, syncUpdate: true },
                id: "id-on",
                name: "sync-on",
                state: "Registered",
              },
            });
          }
          if (request.namespace === "missing-ns") {
            return Promise.reject(
              Object.assign(new Error("Namespace missing-ns is not found."), {
                code: grpc.status.NOT_FOUND,
              }),
            );
          }
          if (request.namespace === "listed-no-describe") {
            return Promise.reject(
              Object.assign(new Error("permission denied"), {
                code: grpc.status.PERMISSION_DENIED,
              }),
            );
          }
        }
        if (method === "ListNamespaces") {
          return Promise.resolve({
            namespaces: [
              {
                namespaceInfo: {
                  description: "Listed only",
                  id: "id-listed",
                  name: "listed-no-describe",
                  state: "Registered",
                },
              },
            ],
          });
        }
        return Promise.resolve({});
      }) as never);

      const off = await client.getNamespaceDetail("sync-off");
      expect(off.supportsUpdate).toBe(false);

      const unknown = await client.getNamespaceDetail("sync-unknown");
      expect(unknown.supportsUpdate).toBeUndefined();

      const on = await client.getNamespaceDetail("sync-on");
      expect(on.supportsUpdate).toBe(true);

      await expect(
        client.getNamespaceDetail("missing-ns"),
      ).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });

      await expect(
        client.getNamespaceDetail("listed-no-describe"),
      ).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    } finally {
      client.close();
    }

    // Even with defaultNamespace configured, DescribeNamespace PERMISSION_DENIED must never
    // fall back to a synthetic Registered entry from listNamespaces().
    const defaultNsClient = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      defaultNamespace: "tenant-prod",
    });
    try {
      vi.spyOn(defaultNsClient, "unary").mockRejectedValue(
        Object.assign(new Error("permission denied"), {
          code: grpc.status.PERMISSION_DENIED,
        }),
      );
      await expect(
        defaultNsClient.getNamespaceDetail("tenant-prod"),
      ).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    } finally {
      defaultNsClient.close();
    }
  });

  it("deduplicates overlapping events during delta history reads", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let historyLength = 1_000;
    const historyTokens: string[] = [];
    try {
      vi.spyOn(client, "unary").mockImplementation(((
        method: string,
        _req: unknown,
        _res: unknown,
        request: { nextPageToken?: Uint8Array },
      ) => {
        if (method === "DescribeWorkflowExecution") {
          return Promise.resolve({
            workflowExecutionInfo: {
              execution: { runId: "run-delta", workflowId: "wf-delta" },
              historyLength,
              status: 1,
              type: { name: "LongWorkflow" },
            },
          });
        }
        if (method === "GetWorkflowExecutionHistory") {
          const token = request.nextPageToken
            ? Buffer.from(request.nextPageToken).toString("utf8")
            : "";
          historyTokens.push(token);
          if (!token) {
            return Promise.resolve({
              history: {
                events: Array.from({ length: 800 }, (_, i) => ({
                  eventId: i + 1,
                  eventType: i === 0 ? 1 : 2,
                })),
              },
              nextPageToken: Buffer.from("after-800"),
            });
          }
          if (token === "after-800") {
            const end = historyLength;
            return Promise.resolve({
              history: {
                events: Array.from({ length: end - 800 }, (_, i) => ({
                  eventId: 801 + i,
                  eventType: 2,
                })),
              },
            });
          }
        }
        return Promise.resolve({});
      }) as never);

      const first = await client.getWorkflowDetail({
        namespace: "default",
        runId: "run-delta",
        workflowId: "wf-delta",
      });
      expect(first.rawEvents).toHaveLength(1_000);
      expect(first.rawHistoryJson.events).toHaveLength(1_000);
      expect(historyTokens).toEqual(["", "after-800"]);

      // Run grows to 1,002 events; delta read resumes from "after-800" returning 801..1002
      // without fetching the prefix again.
      historyTokens.length = 0;
      historyLength = 1_002;
      const second = await client.getWorkflowDetail({
        namespace: "default",
        runId: "run-delta",
        workflowId: "wf-delta",
      });
      expect(historyTokens).toEqual(["after-800"]);
      expect(second.rawEvents).toHaveLength(1_002);
      expect(second.rawHistoryJson.events).toHaveLength(1_002);

      // Run grows again to 1,004 events; the retained token lets a second delta
      // read resume from "after-800" instead of re-reading full history.
      historyTokens.length = 0;
      historyLength = 1_004;
      const third = await client.getWorkflowDetail({
        namespace: "default",
        runId: "run-delta",
        workflowId: "wf-delta",
      });
      expect(historyTokens).toEqual(["after-800"]);
      expect(third.rawEvents).toHaveLength(1_004);
      expect(third.rawHistoryJson.events).toHaveLength(1_004);
      expect(second.rawEvents.map((e) => e.eventId).slice(799, 803)).toEqual([
        800, 801, 802, 803,
      ]);
      expect(second.rawEvents.map((e) => e.eventId).slice(-3)).toEqual([
        1_000, 1_001, 1_002,
      ]);
    } finally {
      client.close();
    }
  });

  it("does not let interactive sorts wait behind a queued background scan for the same runs key", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const bgReleases: Array<() => void> = [];
    let interactiveCalls = 0;

    try {
      vi.spyOn(client, "unary").mockImplementation(((
        method: string,
        _req: unknown,
        _res: unknown,
        request: { query?: string },
      ) => {
        if (method === "CountWorkflowExecutions") {
          return Promise.resolve({ count: 2 });
        }
        if (method === "ListWorkflowExecutions") {
          if (request.query === "bg-hold-1" || request.query === "bg-hold-2") {
            return new Promise((resolve) => {
              bgReleases.push(() => resolve({ executions: [] }));
            });
          }
          interactiveCalls += 1;
          return Promise.resolve({
            executions: [execution("wf-b"), execution("wf-a")],
          });
        }
        return Promise.resolve({});
      }) as never);

      // Occupy the backgroundList visibility slot (capacity 1).
      const bg1 = client.matchingRuns("default", "bg-hold-1", {
        background: true,
      });
      await vi.waitFor(() => {
        expect(bgReleases).toHaveLength(1);
      });
      // Queue a background scan for the unfiltered runs key (simulating facets).
      const bgUnfiltered = client.matchingRuns("default", "", {
        background: true,
      });

      // Interactive sort must finish immediately on the interactive list lane without waiting for bg1.
      const sorted = await client.listWorkflows({
        includeCounts: false,
        namespace: "default",
        query: "",
        sort: { direction: "asc", field: "WorkflowId" },
      });
      expect(sorted.executions.map((e) => e.workflowId)).toEqual([
        "wf-a",
        "wf-b",
      ]);
      expect(interactiveCalls).toBe(1);

      // Release the held background slot so background promises settle cleanly.
      for (const release of bgReleases) {
        release();
      }
      await Promise.all([bg1, bgUnfiltered]);
      const callsAfterSettle = interactiveCalls;

      // Subsequent interactive sort shares the completed cached result without another scan.
      const cachedSorted = await client.listWorkflows({
        includeCounts: false,
        namespace: "default",
        query: "",
        sort: { direction: "desc", field: "WorkflowId" },
      });
      expect(cachedSorted.executions.map((e) => e.workflowId)).toEqual([
        "wf-b",
        "wf-a",
      ]);
      expect(interactiveCalls).toBe(callsAfterSettle);
    } finally {
      client.close();
    }
  });

  it("uses current elapsed runtime for long-running checks and keeps optional baseline read outside Describe budget", async () => {
    vi.useFakeTimers();
    const baseTime = Date.parse("2026-12-01T00:00:00.000Z");
    vi.setSystemTime(baseTime);

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    try {
      // 20 completed baseline runs of 60s -> p95 = 60s -> long-running threshold = max(180s, 120s) = 180s.
      const baselineRuns = Array.from({ length: 20 }, (_, i) => ({
        closeTime: { seconds: Math.floor((baseTime - 60_000) / 1000) },
        execution: { runId: `done-${i}`, workflowId: `done-${i}` },
        startTime: { seconds: Math.floor((baseTime - 120_000) / 1000) },
        status: 2, // Completed
        taskQueue: "orders",
        type: { name: "OrderWorkflow" },
      }));
      // One running execution started 170s before t0 (cached durationMs = 170s < 180s).
      const runningRun = {
        execution: { runId: "run-slow", workflowId: "wf-slow" },
        startTime: { seconds: Math.floor((baseTime - 170_000) / 1000) },
        status: 1, // Running
        taskQueue: "orders",
        type: { name: "OrderWorkflow" },
      };

      vi.spyOn(client, "unary").mockImplementation(((
        method: string,
        _req: unknown,
        _res: unknown,
        request: { query?: string },
      ) => {
        if (method === "CountWorkflowExecutions") {
          return Promise.resolve({ count: 50_000 }); // > 10k triggers separate baseline read
        }
        if (method === "ListWorkflowExecutions") {
          if (request.query?.includes('ExecutionStatus = "Completed"')) {
            // Simulate a slow 22-second baseline read (longer than the 20s Describe budget).
            return new Promise((resolve) => {
              setTimeout(() => resolve({ executions: baselineRuns }), 22_000);
            });
          }
          return Promise.resolve({ executions: [runningRun] });
        }
        if (method === "DescribeWorkflowExecution") {
          return Promise.resolve({
            workflowExecutionInfo: runningRun,
          });
        }
        return Promise.resolve({});
      }) as never);

      // Prime the running-runs cache at t0 when runningRun is 170s old.
      await client.matchingRuns("default", 'ExecutionStatus = "Running"');

      // Advance 8s (within 10s cache TTL, so cached run.durationMs is still 170s),
      // then start Attention whose baseline read takes 22s -> Describe runs at t0 + 30s (elapsed = 200s!).
      vi.advanceTimersByTime(8_000);
      const attentionPromise = client.getAttention("default");
      await vi.advanceTimersByTimeAsync(22_000);
      const attention = await attentionPromise;

      expect(attention.checkedRunning).toBe(1);
      const longRunning = attention.items.find(
        (item) => item.kind === "long-running",
      );
      expect(longRunning).toBeDefined();
      expect(longRunning?.detail).toContain("3m");
    } finally {
      vi.useRealTimers();
      client.close();
    }
  });

  it("does not promote exact WorkflowId hits outside a compound filter and preserves displaced rows across promoted pagination", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const seenQueries: string[] = [];

    try {
      vi.spyOn(client, "unary").mockImplementation(((
        method: string,
        _req: unknown,
        _res: unknown,
        request: { nextPageToken?: Uint8Array; query?: string },
      ) => {
        if (method === "ListWorkflowExecutions") {
          const q = request.query ?? "";
          seenQueries.push(q);
          if (q === 'WorkflowId = "exact-hit"') {
            return Promise.resolve({ executions: [execution("exact-hit")] });
          }
          if (q.includes('AND ExecutionStatus = "Failed"')) {
            return Promise.resolve({ executions: [execution("failed-1")] });
          }
          const tok = request.nextPageToken
            ? Buffer.from(request.nextPageToken).toString("utf8")
            : "";
          if (!tok) {
            return Promise.resolve({
              executions: [execution("row-a"), execution("row-b")],
              nextPageToken: Buffer.from("page-2"),
            });
          }
          if (tok === "page-2") {
            return Promise.resolve({
              executions: [execution("exact-hit"), execution("row-c")],
            });
          }
        }
        return Promise.resolve({});
      }) as never);

      // Compound filter must NOT issue an unconstrained `WorkflowId = "exact-hit"` probe.
      const compound = await client.listWorkflows({
        includeCounts: false,
        namespace: "default",
        pageSize: 10,
        query:
          '(WorkflowId STARTS_WITH "exact-hit" OR WorkflowType STARTS_WITH "exact-hit" OR RunId STARTS_WITH "exact-hit") AND ExecutionStatus = "Failed"',
      });
      expect(compound.executions.map((e) => e.workflowId)).toEqual([
        "failed-1",
      ]);
      expect(seenQueries).not.toContain('WorkflowId = "exact-hit"');

      // Pure plain-text search promotes exact-hit to page 1, displaces row-b to page 2,
      // and deduplicates exact-hit when page 2 arrives from the server.
      const plainQuery =
        'WorkflowId STARTS_WITH "exact-hit" OR WorkflowType STARTS_WITH "exact-hit" OR RunId STARTS_WITH "exact-hit"';
      const page1 = await client.listWorkflows({
        includeCounts: false,
        namespace: "default",
        pageSize: 2,
        query: plainQuery,
      });
      expect(page1.executions.map((e) => e.workflowId)).toEqual([
        "exact-hit",
        "row-a",
      ]);
      expect(page1.nextPageToken).toMatch(/^promoted:/);

      const page2 = await client.listWorkflows({
        includeCounts: false,
        namespace: "default",
        nextPageToken: page1.nextPageToken,
        pageSize: 2,
        query: plainQuery,
      });
      expect(page2.executions.map((e) => e.workflowId)).toEqual([
        "row-b",
        "row-c",
      ]);
      expect(page2.nextPageToken).toBeUndefined();
    } finally {
      client.close();
    }
  });

  it("coalesces first-page listWorkflows for a fixed 1.5s without 10s error backoff blocking retries", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let calls = 0;

    try {
      vi.spyOn(client, "unary").mockImplementation(((method: string) => {
        if (method === "ListWorkflowExecutions") {
          calls += 1;
          if (calls === 1) {
            return Promise.reject(new Error("transient outage"));
          }
          return Promise.resolve({ executions: [execution(`wf-${calls}`)] });
        }
        return Promise.resolve({});
      }) as never);

      // First call fails.
      await expect(
        client.listWorkflows({ includeCounts: false, namespace: "default" }),
      ).rejects.toThrow("transient outage");

      // Retrying 500ms later reaches the server immediately (no 10s error backoff).
      vi.advanceTimersByTime(500);
      const [r1, r2] = await Promise.all([
        client.listWorkflows({ includeCounts: false, namespace: "default" }),
        client.listWorkflows({ includeCounts: false, namespace: "default" }),
      ]);
      expect(calls).toBe(2);
      expect(r1.executions[0]?.workflowId).toBe("wf-2");
      expect(r2.executions[0]?.workflowId).toBe("wf-2");

      // After 1.6s, the fixed 1.5s cache expires and fetches fresh results.
      vi.advanceTimersByTime(1_600);
      const r3 = await client.listWorkflows({
        includeCounts: false,
        namespace: "default",
      });
      expect(calls).toBe(3);
      expect(r3.executions[0]?.workflowId).toBe("wf-3");
    } finally {
      vi.useRealTimers();
      client.close();
    }
  });

  it("applies OPEN_STATUS_QUERY in startBulkJob when ExecutionStatus only appears inside a quoted string literal", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const listQueries: string[] = [];

    try {
      vi.spyOn(client, "unary").mockImplementation(((
        method: string,
        _req: unknown,
        _res: unknown,
        request: { query?: string },
      ) => {
        if (method === "ListWorkflowExecutions") {
          listQueries.push(request.query ?? "");
          return Promise.resolve({ executions: [execution("wf-open")] });
        }
        return Promise.resolve({});
      }) as never);

      await client.startBulkJob("default", {
        action: "cancel",
        query: 'WorkflowType = "ExecutionStatus"',
      });
      expect(listQueries[0]).toBe(
        '(WorkflowType = "ExecutionStatus") AND ExecutionStatus IN ("Running", "Paused")',
      );

      await client.startBulkJob("default", {
        action: "cancel",
        query: 'WorkflowType = "Order" AND ExecutionStatus = "Running"',
      });
      expect(listQueries[1]).toBe(
        'WorkflowType = "Order" AND ExecutionStatus = "Running"',
      );
    } finally {
      client.close();
    }
  });

  it("does not cache pre-edit schedule metadata after a concurrent update and preserves authoritative schedule counters", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let releaseOldDescribe: (() => void) | undefined;
    let describeCalls = 0;

    try {
      vi.spyOn(client, "unary").mockImplementation(((
        method: string,
        _req: unknown,
        _res: unknown,
        request: { scheduleId?: string },
      ) => {
        if (method === "ListSchedules") {
          return Promise.resolve({
            schedules: [
              {
                info: {
                  recentActions: [{}, {}, {}, {}],
                  workflowType: { name: "ReportWorkflow" },
                },
                scheduleId: "sched-a",
              },
              {
                info: {
                  recentActions: [{}, {}],
                  workflowType: { name: "ReportWorkflow" },
                },
                scheduleId: "sched-b",
              },
            ],
          });
        }
        if (method === "DescribeSchedule") {
          if (request.scheduleId === "sched-b") {
            return Promise.reject(new Error("transient describe failure"));
          }
          describeCalls += 1;
          if (describeCalls === 1) {
            return new Promise((resolve) => {
              releaseOldDescribe = () =>
                resolve({
                  info: {
                    actionCount: 100,
                    missedCatchupWindow: 2,
                    overlapSkipped: 5,
                    recentActions: [{}, {}, {}, {}],
                  },
                  schedule: {
                    action: {
                      startWorkflow: {
                        taskQueue: { name: "queue-A" },
                        workflowType: { name: "ReportWorkflow" },
                      },
                    },
                  },
                });
            });
          }
          return Promise.resolve({
            info: {
              actionCount: 100,
              missedCatchupWindow: 2,
              overlapSkipped: 5,
              recentActions: [{}, {}, {}, {}],
            },
            schedule: {
              action: {
                startWorkflow: {
                  taskQueue: { name: "queue-B" },
                  workflowType: { name: "ReportWorkflow" },
                },
              },
            },
          });
        }
        if (method === "UpdateSchedule") {
          return Promise.resolve({});
        }
        return Promise.resolve({});
      }) as never);

      // Start listSchedules which begins DescribeSchedule for sched-a (reading queue-A).
      const list1Promise = client.listSchedules("default", { pageSize: 50 });
      await vi.waitFor(() => {
        expect(releaseOldDescribe).toBeDefined();
      });

      // Concurrent edit updates sched-a to queue-B and invalidates the schedule cache.
      await client.updateSchedule("default", "sched-a", {
        taskQueue: "queue-B",
      });

      // Now the older DescribeSchedule (queue-A) finishes; it must NOT populate #scheduleMetaCache.
      releaseOldDescribe!();
      await list1Promise;

      // Subsequent listSchedules must re-describe sched-a (getting queue-B and authoritative counters)
      // and leave sched-b's counters unknown (undefined) rather than substituting recentActions.length / 0.
      const list2 = await client.listSchedules("default", { pageSize: 50 });
      const schedA = list2.schedules.find(
        (s) => s.scheduleId === "sched-a",
      ) as (typeof list2.schedules)[number] & { recentActionCount?: number };
      const schedB = list2.schedules.find(
        (s) => s.scheduleId === "sched-b",
      ) as (typeof list2.schedules)[number] & { recentActionCount?: number };

      expect(schedA.taskQueue).toBe("queue-B");
      expect(schedA.actionCount).toBe(100);
      expect(schedA.missedCatchupWindow).toBe(2);
      expect(schedA.overlapSkipped).toBe(5);
      expect(schedA.recentActionCount).toBe(4);

      expect(schedB.actionCount).toBeUndefined();
      expect(schedB.missedCatchupWindow).toBeUndefined();
      expect(schedB.overlapSkipped).toBeUndefined();
      expect(schedB.recentActionCount).toBe(2);
    } finally {
      client.close();
    }
  });

  it("enforces concurrent and aggregate byte limits on staged history.json exports and releases budget on stream completion or abort", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    try {
      vi.spyOn(client, "unary").mockImplementation(((method: string) => {
        if (method === "GetWorkflowExecutionHistory") {
          return Promise.resolve({
            history: { events: [{ eventId: 1, eventType: 1 }] },
          });
        }
        return Promise.resolve({});
      }) as never);

      const subPath =
        "/v1/namespaces/default/workflows/wf-limit/runs/run-12345678/history.json";
      const url = new URL(`http://127.0.0.1/api/temporal${subPath}`);

      // Hold 4 concurrent exports open (default concurrency limit = 4) without consuming their bodies yet.
      const heldResponses = await Promise.all(
        Array.from({ length: 4 }, () =>
          handleTemporalBffRequest(client, new Request(url), subPath, url, {
            peerAddress: "127.0.0.1",
          }),
        ),
      );
      expect(heldResponses.every((res) => res.status === 200)).toBe(true);

      // A 5th overlapping export is rejected with 429 until one finishes or cancels.
      const fifth = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        { peerAddress: "127.0.0.1" },
      );
      expect(fifth.status).toBe(429);

      // Cancel one held stream -> slot is released and a new export succeeds.
      await heldResponses[0]!.body?.cancel();
      const afterCancel = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        { peerAddress: "127.0.0.1" },
      );
      expect(afterCancel.status).toBe(200);
      await afterCancel.text();

      // Clean up remaining held streams.
      await Promise.all(
        heldResponses.slice(1).map((res) => res.body?.cancel()),
      );

      // Reject non-finite limit overrides instead of disabling caps.
      const nanLimitRes = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        {
          maxConcurrentHistoryExports: Number.NaN,
          peerAddress: "127.0.0.1",
        },
      );
      expect(nanLimitRes.status).toBe(500);

      // Enforce single-export staged bytes limit (413).
      const overBytesRes = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        {
          maxStagedHistoryExportBytes: 10,
          peerAddress: "127.0.0.1",
        },
      );
      expect(overBytesRes.status).toBe(413);

      // Enforce shared aggregate staged bytes limit across two individually valid exports (503 -> 200 after cancel).
      const probeRes = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        { peerAddress: "127.0.0.1" },
      );
      expect(probeRes.status).toBe(200);
      const singleSize = Number(probeRes.headers.get("content-length"));
      await probeRes.body?.cancel();
      expect(singleSize).toBeGreaterThan(20);

      const sharedCap = singleSize + Math.floor(singleSize / 2);
      const firstHeld = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        {
          maxStagedHistoryExportBytes: sharedCap,
          peerAddress: "127.0.0.1",
        },
      );
      expect(firstHeld.status).toBe(200);

      const secondOverShared = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        {
          maxStagedHistoryExportBytes: sharedCap,
          peerAddress: "127.0.0.1",
        },
      );
      expect(secondOverShared.status).toBe(503);

      await firstHeld.body?.cancel();
      const secondAfterRelease = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        {
          maxStagedHistoryExportBytes: sharedCap,
          peerAddress: "127.0.0.1",
        },
      );
      expect(secondAfterRelease.status).toBe(200);
      await secondAfterRelease.text();
    } finally {
      client.close();
    }
  });

  it("stops staging history.json immediately when the request aborts during the final history RPC", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const abortController = new AbortController();
    try {
      vi.spyOn(
        client,
        "iterateFullWorkflowHistoryJsonPages",
      ).mockImplementation(async function* () {
        await Promise.resolve();
        // Simulate client disconnect right as the final page is produced.
        abortController.abort(new Error("client disconnected"));
        yield [
          { eventId: "1", eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED" },
        ];
      });

      const subPath =
        "/v1/namespaces/default/workflows/wf-abort/runs/run-12345678/history.json";
      const url = new URL(`http://127.0.0.1/api/temporal${subPath}`);
      const res = await handleTemporalBffRequest(
        client,
        new Request(url, { signal: abortController.signal }),
        subPath,
        url,
        { maxConcurrentHistoryExports: 1, peerAddress: "127.0.0.1" },
      );
      expect(res.status).toBe(499);

      // Ensure cleanup released the concurrency slot so a non-aborted request succeeds.
      vi.spyOn(
        client,
        "iterateFullWorkflowHistoryJsonPages",
      ).mockImplementation(async function* () {
        await Promise.resolve();
        yield [
          { eventId: "1", eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED" },
        ];
      });
      const okRes = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        { maxConcurrentHistoryExports: 1, peerAddress: "127.0.0.1" },
      );
      expect(okRes.status).toBe(200);
      const body = (await okRes.json()) as {
        events: Array<{ eventId: string }>;
      };
      expect(body.events.map((e) => e.eventId)).toEqual(["1"]);
    } finally {
      client.close();
    }
  });

  it("propagates abort to an in-flight GetWorkflowExecutionHistory RPC and immediately frees the export slot", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    const abortController = new AbortController();
    let seenSignal: AbortSignal | undefined;
    let notifyRpcStarted: (() => void) | undefined;
    const rpcStarted = new Promise<void>((resolve) => {
      notifyRpcStarted = resolve;
    });
    try {
      vi.spyOn(client, "unary").mockImplementation(((
        _method: string,
        _req: unknown,
        _res: unknown,
        _request: unknown,
        _timeoutMs?: number,
        signal?: AbortSignal,
      ) => {
        seenSignal = signal;
        notifyRpcStarted?.();
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              reject(
                Object.assign(
                  new Error("Workflow history export was aborted."),
                  { httpStatus: 499 },
                ),
              );
            },
            { once: true },
          );
        });
      }) as never);

      const subPath =
        "/v1/namespaces/default/workflows/wf-slow-rpc/runs/run-12345678/history.json";
      const url = new URL(`http://127.0.0.1/api/temporal${subPath}`);
      const pendingExport = handleTemporalBffRequest(
        client,
        new Request(url, { signal: abortController.signal }),
        subPath,
        url,
        { maxConcurrentHistoryExports: 1, peerAddress: "127.0.0.1" },
      );

      // Wait until the slow history RPC has received the request's AbortSignal, then abort mid-RPC.
      await rpcStarted;
      expect(seenSignal).toBeDefined();
      expect(seenSignal?.aborted).toBe(false);
      abortController.abort(new Error("client cancelled during slow RPC"));

      const abortedRes = await pendingExport;
      expect(abortedRes.status).toBe(499);
      expect(seenSignal?.aborted).toBe(true);

      // Concurrency slot must already be free without waiting for the 30s RPC deadline.
      vi.spyOn(client, "unary").mockResolvedValueOnce({
        history: {
          events: [{ eventId: 1, eventType: 1 }],
        },
      } as never);
      const nextRes = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        { maxConcurrentHistoryExports: 1, peerAddress: "127.0.0.1" },
      );
      expect(nextRes.status).toBe(200);
      await nextRes.text();
    } finally {
      client.close();
    }
  });

  it("blocks GET /v1/cluster/usage with 403 when supportsAdminApi is false even without an admin auth denial latch", async () => {
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminToken: "secret-admin-token",
      adminUrl: "http://127.0.0.1:27243",
    });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = String(input);
        if (url.endsWith("/v1/info") || url.endsWith("/readyz")) {
          // Simulate transient 500 during probes -> supportsAdminApi stays false, #adminAuthDenied stays false.
          return Promise.resolve(new Response("server error", { status: 500 }));
        }
        return Promise.resolve(
          Response.json({
            at_ms: 1_700_000_000_000,
            next: null,
            records: [{ actions: { activity: 42 }, namespace: "default" }],
          }),
        );
      });
    vi.spyOn(client, "unary").mockResolvedValue({
      persistenceStore: "slatedb",
      serverVersion: "0.1.0",
    } as never);
    const usageSpy = vi.spyOn(client, "getClusterUsage");

    try {
      const subPath = "/v1/cluster/usage";
      const url = new URL(`http://127.0.0.1/api/temporal${subPath}`);
      const denied = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        { peerAddress: "127.0.0.1" },
      );
      expect(denied.status).toBe(403);
      expect(usageSpy).not.toHaveBeenCalled();

      // Once capabilities report supportsAdminApi: true, /v1/cluster/usage succeeds.
      vi.spyOn(client, "getCapabilities").mockResolvedValue({
        address: "127.0.0.1:1",
        clusterName: "active",
        codec: { configured: false },
        nativeListOrder: "open-first",
        persistenceStore: "slatedb",
        serverKind: "slate-temporal-next",
        serverVersion: "0.1.0",
        shardCount: 1,
        supportsActivityOperations: false,
        supportsAdminApi: true,
        supportsCountGroupByStatus: true,
        supportsDescribeTaskQueue: true,
        supportsNativeBatch: false,
        supportsReset: false,
        supportsSchedules: true,
        supportsWorkflowPause: false,
      });
      const allowed = await handleTemporalBffRequest(
        client,
        new Request(url),
        subPath,
        url,
        { peerAddress: "127.0.0.1" },
      );
      expect(allowed.status).toBe(200);
      expect(usageSpy).toHaveBeenCalledTimes(1);
    } finally {
      client.close();
      fetchSpy.mockRestore();
    }
  });

  it("does not let a losing background too-many scan poison interactive sorts", async () => {
    vi.useFakeTimers();
    const baseTime = Date.parse("2026-12-01T00:00:00.000Z");
    vi.setSystemTime(baseTime);

    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let releaseBgCount: (() => void) | undefined;
    let countCall = 0;

    try {
      vi.spyOn(client, "unary").mockImplementation(((method: string) => {
        if (method === "CountWorkflowExecutions") {
          countCall += 1;
          if (countCall === 1) {
            return new Promise((resolve) => {
              releaseBgCount = () => resolve({ count: 50_000 });
            });
          }
          return Promise.resolve({ count: 2 });
        }
        if (method === "ListWorkflowExecutions") {
          return Promise.resolve({
            executions: [execution("wf-b"), execution("wf-a")],
          });
        }
        return Promise.resolve({});
      }) as never);

      // Start a background scan at t0 that will eventually return too-many.
      const bgPromise = client.matchingRuns("default", "", {
        background: true,
      });
      await vi.waitFor(() => {
        expect(releaseBgCount).toBeDefined();
      });

      // Advance 5ms so the interactive snapshot has a strictly newer startedAt and wins publication.
      vi.advanceTimersByTime(5);
      const interactive = await client.listWorkflows({
        includeCounts: false,
        namespace: "default",
        query: "",
        sort: { direction: "asc", field: "WorkflowId" },
      });
      expect(interactive.executions.map((e) => e.workflowId)).toEqual([
        "wf-a",
        "wf-b",
      ]);

      // Now the older background scan completes with too-many, losing publication.
      releaseBgCount!();
      await bgPromise;

      // Subsequent sort must still use the published under-limit snapshot, not the losing too-many marker.
      const sortedAgain = await client.listWorkflows({
        includeCounts: false,
        namespace: "default",
        query: "",
        sort: { direction: "desc", field: "WorkflowId" },
      });
      expect(sortedAgain.executions.map((e) => e.workflowId)).toEqual([
        "wf-b",
        "wf-a",
      ]);
      expect(sortedAgain.sortSkippedReason).toBeUndefined();
      expect(sortedAgain.sorted).toBeDefined();
    } finally {
      vi.useRealTimers();
      client.close();
    }
  });

  it("does not permanently cache a closed run failure when codec decoding returns an error", async () => {
    vi.useFakeTimers();
    const baseTime = Date.parse("2026-12-01T00:00:00.000Z");
    vi.setSystemTime(baseTime);

    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      codec: { endpoint: "http://codec.invalid" },
    });
    let codecAvailable = false;
    let closeHistoryCalls = 0;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      if (!codecAvailable) {
        return Promise.resolve(new Response("codec down", { status: 500 }));
      }
      return Promise.resolve(
        Response.json({
          payloads: [
            {
              data: Buffer.from(
                JSON.stringify({ message: "Decrypted root cause" }),
              ).toString("base64"),
              metadata: {
                encoding: Buffer.from("json/plain").toString("base64"),
              },
            },
          ],
        }),
      );
    });

    try {
      vi.spyOn(client, "unary").mockImplementation(((method: string) => {
        if (method === "CountWorkflowExecutions") {
          return Promise.resolve({ count: 1 });
        }
        if (method === "ListWorkflowExecutions") {
          return Promise.resolve({
            executions: [
              {
                closeTime: { seconds: Math.floor((baseTime - 5_000) / 1000) },
                execution: { runId: "run-enc-fail", workflowId: "wf-enc-fail" },
                startTime: { seconds: Math.floor((baseTime - 10_000) / 1000) },
                status: 3, // Failed
                taskQueue: "orders",
                type: { name: "OrderWorkflow" },
              },
            ],
          });
        }
        if (method === "GetWorkflowExecutionHistory") {
          closeHistoryCalls += 1;
          return Promise.resolve({
            history: {
              events: [
                {
                  eventId: 5,
                  eventType: 3,
                  workflowExecutionFailedEventAttributes: {
                    failure: {
                      encodedAttributes: {
                        data: Buffer.from("ciphertext"),
                        metadata: {
                          encoding: Buffer.from("binary/encrypted"),
                        },
                      },
                      message: "Encoded failure",
                    },
                  },
                },
              ],
            },
          });
        }
        return Promise.resolve({});
      }) as never);

      // First poll: codec fails -> fallback message returned, NOT cached permanently.
      const first = await client.getAttention("default");
      expect(closeHistoryCalls).toBe(1);
      expect(first.items[0]?.detail).toContain("Encoded failure");

      // Advance past attention cache TTL (30s) and recover the codec.
      codecAvailable = true;
      vi.advanceTimersByTime(35_000);
      await client.getAttention("default");
      await vi.advanceTimersByTimeAsync(0);
      vi.advanceTimersByTime(35_000);
      const second = await client.getAttention("default");
      expect(closeHistoryCalls).toBe(2);
      expect(second.items[0]?.detail).toContain("Decrypted root cause");

      // Third poll after cache TTL reuses the cached decoded close failure (no 3rd history RPC).
      vi.advanceTimersByTime(35_000);
      await client.getAttention("default");
      await vi.advanceTimersByTimeAsync(0);
      const third = await client.getAttention("default");
      expect(closeHistoryCalls).toBe(2);
      expect(third.items[0]?.detail).toContain("Decrypted root cause");
    } finally {
      vi.useRealTimers();
      client.close();
      fetchSpy.mockRestore();
    }
  });

  it("falls back to a full history read when the delta continuation token fails on a superseded branch", async () => {
    const client = new TemporalGrpcBffClient({ address: "127.0.0.1:1" });
    let historyLength = 1_000;
    let branchChanged = false;
    const seenTokens: string[] = [];

    try {
      vi.spyOn(client, "unary").mockImplementation(((
        method: string,
        _req: unknown,
        _res: unknown,
        request: { nextPageToken?: Uint8Array },
      ) => {
        if (method === "DescribeWorkflowExecution") {
          return Promise.resolve({
            workflowExecutionInfo: {
              execution: { runId: "run-failover", workflowId: "wf-failover" },
              historyLength,
              status: 1,
              type: { name: "FailoverWorkflow" },
            },
          });
        }
        if (method === "GetWorkflowExecutionHistory") {
          const token = request.nextPageToken
            ? Buffer.from(request.nextPageToken).toString("utf8")
            : "";
          seenTokens.push(token);
          if (branchChanged && token === "branch-a-800") {
            return Promise.reject(
              Object.assign(new Error("CurrentBranchChangedFailure"), {
                code: grpc.status.INVALID_ARGUMENT,
              }),
            );
          }
          if (!token) {
            return Promise.resolve({
              history: {
                events: Array.from({ length: 800 }, (_, i) => ({
                  eventId: i + 1,
                  eventType: i === 0 ? 1 : 2,
                })),
              },
              nextPageToken: Buffer.from(
                branchChanged ? "branch-b-800" : "branch-a-800",
              ),
            });
          }
          return Promise.resolve({
            history: {
              events: Array.from({ length: historyLength - 800 }, (_, i) => ({
                eventId: 801 + i,
                eventType: 2,
              })),
            },
          });
        }
        return Promise.resolve({});
      }) as never);

      const first = await client.getWorkflowDetail({
        namespace: "default",
        runId: "run-failover",
        workflowId: "wf-failover",
      });
      expect(first.rawEvents).toHaveLength(1_000);
      expect(seenTokens).toEqual(["", "branch-a-800"]);

      // Simulate failover: cached token "branch-a-800" is rejected, so detail falls through to full read.
      seenTokens.length = 0;
      branchChanged = true;
      historyLength = 1_002;
      const second = await client.getWorkflowDetail({
        namespace: "default",
        runId: "run-failover",
        workflowId: "wf-failover",
      });
      expect(seenTokens).toEqual(["branch-a-800", "", "branch-b-800"]);
      expect(second.rawEvents).toHaveLength(1_002);

      // Next growth uses the newly cached "branch-b-800" token cleanly.
      seenTokens.length = 0;
      historyLength = 1_004;
      const third = await client.getWorkflowDetail({
        namespace: "default",
        runId: "run-failover",
        workflowId: "wf-failover",
      });
      expect(seenTokens).toEqual(["branch-b-800"]);
      expect(third.rawEvents).toHaveLength(1_004);
    } finally {
      client.close();
    }
  });

  it("does not disable all Admin reads when optional /v1/cell or /v1/placement endpoints return 403", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input) => {
        const url = String(input);
        if (url.endsWith("/v1/cell") || url.endsWith("/v1/placement")) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: "forbidden" }), {
              status: 403,
            }),
          );
        }
        if (url.endsWith("/v1/info")) {
          return Promise.resolve(
            Response.json({
              schema_version: 8,
              server_id: "srv-1",
              version: "0.1.0",
            }),
          );
        }
        if (url.endsWith("/readyz")) {
          return Promise.resolve(
            Response.json({ phase: "serving", ready: true, subsystems: {} }),
          );
        }
        if (url.endsWith("/v1/storage")) {
          return Promise.resolve(
            Response.json({ active_bytes: 1024, shards: [] }),
          );
        }
        if (url.includes("/v1/load")) {
          return Promise.resolve(
            Response.json({
              health: { reasons: [], state: "ok", tags: [] },
              server: { boot_id: "boot-1", id: "srv-1" },
              shards: [],
            }),
          );
        }
        return Promise.resolve(Response.json({}));
      });
    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminToken: "scoped-token",
      adminUrl: "http://127.0.0.1:27243",
    });
    vi.spyOn(client, "unary").mockResolvedValue({
      persistenceStore: "slatedb",
      serverVersion: "0.1.0",
    } as never);

    try {
      const capsBefore = await client.getCapabilities();
      expect(capsBefore.supportsAdminApi).toBe(true);

      // Overview catches 403 on optional /v1/cell & /v1/placement without latching #adminAuthDenied.
      const overview = await client.getClusterOverview("10s");
      expect(overview.cell).toBeNull();
      expect(overview.placement).toBeNull();
      expect(overview.info.serverId).toBe("srv-1");

      // Capabilities and subsequent adminFetch("/v1/load") must continue working.
      const capsAfter = await client.getCapabilities();
      expect(capsAfter.supportsAdminApi).toBe(true);
      await expect(
        client.adminFetch("/v1/load?windows=10s"),
      ).resolves.toMatchObject({
        health: { state: "ok" },
      });
    } finally {
      client.close();
      fetchSpy.mockRestore();
    }
  });

  it("keys cluster overview history and shard sparklines by /v1/load server identity instead of cached /v1/info", async () => {
    vi.useFakeTimers();
    const baseTime = Date.parse("2026-12-01T00:00:00.000Z");
    vi.setSystemTime(baseTime);

    const client = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:27243",
    });
    let loadPoll = 0;

    try {
      vi.spyOn(client, "adminFetch").mockImplementation(((path: string) => {
        if (path === "/readyz") {
          return Promise.resolve({
            phase: "serving",
            ready: true,
            subsystems: {},
          });
        }
        if (path === "/v1/info") {
          // Cached /v1/info always reports srv-a.
          return Promise.resolve({ server_id: "srv-a", version: "0.1.0" });
        }
        if (path === "/v1/storage") {
          return Promise.resolve({ active_bytes: 0, shards: [] });
        }
        if (path.startsWith("/v1/load")) {
          loadPoll += 1;
          // Alternate load responses between srv-a (lag 10, 20) and srv-b (lag 900).
          const isServerB = loadPoll === 2;
          return Promise.resolve({
            health: { reasons: [], state: "ok", tags: [] },
            server: {
              boot_id: isServerB ? "boot-b" : "boot-a",
              id: isServerB ? "srv-b" : "srv-a",
            },
            shards: [
              {
                delay_ms: {
                  progress: { last: isServerB ? 900 : loadPoll * 10 },
                },
                id: 0,
              },
            ],
          });
        }
        return Promise.resolve(null);
      }) as never);

      const p1 = await client.getClusterOverview("10s");
      expect(p1.info.serverId).toBe("srv-a");
      expect(p1.shards[0]?.progressDelayHistory).toEqual([10]);
      expect(p1.history?.map((h) => h.progressDelayMs)).toEqual([10]);

      vi.advanceTimersByTime(3_000);
      const p2 = await client.getClusterOverview("10s");
      expect(p2.info.serverId).toBe("srv-b");
      expect(p2.shards[0]?.progressDelayHistory).toEqual([900]);
      expect(p2.history?.map((h) => h.progressDelayMs)).toEqual([900]);

      vi.advanceTimersByTime(3_000);
      const p3 = await client.getClusterOverview("10s");
      expect(p3.info.serverId).toBe("srv-a");
      expect(p3.shards[0]?.progressDelayHistory).toEqual([10, 30]);
      expect(p3.history?.map((h) => h.progressDelayMs)).toEqual([10, 30]);
    } finally {
      vi.useRealTimers();
      client.close();
    }
  });

  it("returns complete totals on a 5-page /v1/usage response without next cursor and rejects with 503 when cursor remains after page 5", async () => {
    const completePages = new Map<string, { next: string | null }>([
      ["/v1/usage?limit=1000", { next: "cursor-1" }],
      ["/v1/usage?limit=1000&cursor=cursor-1", { next: "cursor-2" }],
      ["/v1/usage?limit=1000&cursor=cursor-2", { next: "cursor-3" }],
      ["/v1/usage?limit=1000&cursor=cursor-3", { next: "cursor-4" }],
      ["/v1/usage?limit=1000&cursor=cursor-4", { next: null }],
    ]);
    const completeClient = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:27243",
    });
    try {
      const seenUrls: string[] = [];
      vi.spyOn(completeClient, "adminFetch").mockImplementation(((
        path: string,
      ) => {
        seenUrls.push(path);
        const page = completePages.get(path);
        if (!page) {
          return Promise.reject(new Error(`Unexpected usage URL: ${path}`));
        }
        return Promise.resolve({
          at_ms: 1_700_000_000_000,
          next: page.next,
          records: [
            {
              actions: { activity: 10 },
              namespace: "default",
              project_id: "p1",
            },
          ],
        });
      }) as never);

      const summary = await completeClient.getClusterUsage();
      expect(seenUrls).toEqual(Array.from(completePages.keys()));
      expect(summary.totalActions).toBe(50);
    } finally {
      completeClient.close();
    }

    const truncatedPages = new Map<string, { next: string }>([
      ["/v1/usage?limit=1000", { next: "cursor-1" }],
      ["/v1/usage?limit=1000&cursor=cursor-1", { next: "cursor-2" }],
      ["/v1/usage?limit=1000&cursor=cursor-2", { next: "cursor-3" }],
      ["/v1/usage?limit=1000&cursor=cursor-3", { next: "cursor-4" }],
      ["/v1/usage?limit=1000&cursor=cursor-4", { next: "cursor-5" }],
    ]);
    const truncatedClient = new TemporalGrpcBffClient({
      address: "127.0.0.1:1",
      adminUrl: "http://127.0.0.1:27243",
    });
    try {
      const seenUrls: string[] = [];
      vi.spyOn(truncatedClient, "adminFetch").mockImplementation(((
        path: string,
      ) => {
        seenUrls.push(path);
        const page = truncatedPages.get(path);
        if (!page) {
          return Promise.reject(new Error(`Unexpected usage URL: ${path}`));
        }
        return Promise.resolve({
          at_ms: 1_700_000_000_000,
          next: page.next,
          records: [
            {
              actions: { activity: 10 },
              namespace: "default",
              project_id: "p1",
            },
          ],
        });
      }) as never);

      await expect(truncatedClient.getClusterUsage()).rejects.toMatchObject({
        httpStatus: 503,
      });
      expect(seenUrls).toEqual(Array.from(truncatedPages.keys()));
    } finally {
      truncatedClient.close();
    }
  });
});
