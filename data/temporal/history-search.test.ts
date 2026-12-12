import { describe, expect, it } from "vitest";

import { buildExecutionDetail } from "./history-grouping";
import { searchExecutionHistory } from "./history-search";
import type { TemporalWorkflowExecution } from "./types";

const BASE_EXEC: TemporalWorkflowExecution = {
  durationMs: 1200,
  historyLength: 6,
  historySizeBytes: 2048,
  memo: { owner: { team: "payments-core" } },
  namespace: "default",
  runId: "run-1",
  searchAttributes: {},
  startTime: "2026-12-01T00:00:00.000Z",
  status: "Failed",
  taskQueue: "orders",
  workflowId: "order-991",
  workflowType: "OrderWorkflow",
};

describe("searchExecutionHistory", () => {
  it("finds deeply nested JSON payloads and records ancestor paths for auto-unfolding", () => {
    const detail = buildExecutionDetail({
      execution: BASE_EXEC,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {
            input: {
              payloads: [
                {
                  data: Buffer.from(
                    JSON.stringify({
                      customer: {
                        address: { billing: { postalCode: "94107-needle" } },
                      },
                    }),
                  ).toString("base64"),
                  metadata: {
                    encoding: Buffer.from("json/plain").toString("base64"),
                  },
                },
              ],
            },
          },
        },
        {
          activityTaskScheduledEventAttributes: {
            activityId: "charge-1",
            activityType: { name: "chargeCard" },
            input: {
              payloads: [
                {
                  data: Buffer.from(
                    JSON.stringify({
                      gateway: { meta: { requestTag: "stripe_req_42" } },
                    }),
                  ).toString("base64"),
                  metadata: {
                    encoding: Buffer.from("json/plain").toString("base64"),
                  },
                },
              ],
            },
          },
          eventId: 2,
          eventTime: "2026-12-01T00:00:00.100Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
        },
        {
          activityTaskFailedEventAttributes: {
            failure: { message: "ECONNREFUSED upstream stripe_req_42" },
            scheduledEventId: 2,
          },
          eventId: 3,
          eventTime: "2026-12-01T00:00:00.500Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_FAILED",
        },
      ],
    });

    const deep = searchExecutionHistory(detail, "94107-needle");
    expect(deep.matches.length).toBeGreaterThan(0);
    const wfPaths = deep.pathsByTarget.get("workflow:input");
    expect(wfPaths?.has("customer")).toBe(true);
    expect(wfPaths?.has("customer.address")).toBe(true);
    expect(wfPaths?.has("customer.address.billing")).toBe(true);
    expect(wfPaths?.has("customer.address.billing.postalCode")).toBe(true);

    const spanHit = searchExecutionHistory(detail, "stripe_req_42");
    expect(spanHit.matchingSpanIds.has("act-2")).toBe(true);
    expect(spanHit.matchingEventIds.has(2)).toBe(true);
    const spanPaths = spanHit.pathsByTarget.get("span:act-2:input");
    expect(spanPaths?.has("gateway")).toBe(true);
    expect(spanPaths?.has("gateway.meta")).toBe(true);
    expect(spanPaths?.has("gateway.meta.requestTag")).toBe(true);

    const memoHit = searchExecutionHistory(detail, "payments-core");
    expect(memoHit.pathsByTarget.get("workflow:memo")?.has("owner.team")).toBe(
      true,
    );

    const empty = searchExecutionHistory(detail, "   ");
    expect(empty.matches).toEqual([]);
  });
});
