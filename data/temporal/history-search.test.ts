import { describe, expect, it } from "vitest";

import { buildExecutionDetail } from "./history-grouping";
import {
  ancestorsOfPayloadPath,
  encodePayloadPathSegment,
  formatPayloadPath,
  joinPayloadPath,
  searchExecutionHistory,
} from "./history-search";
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
    const pCustomer = joinPayloadPath("", "customer");
    const pAddress = joinPayloadPath(pCustomer, "address");
    const pBilling = joinPayloadPath(pAddress, "billing");
    const pPostal = joinPayloadPath(pBilling, "postalCode");
    expect(wfPaths?.has(pCustomer)).toBe(true);
    expect(wfPaths?.has(pAddress)).toBe(true);
    expect(wfPaths?.has(pBilling)).toBe(true);
    expect(wfPaths?.has(pPostal)).toBe(true);

    const spanHit = searchExecutionHistory(detail, "stripe_req_42");
    expect(spanHit.matchingSpanIds.has("act-2")).toBe(true);
    expect(spanHit.matchingEventIds.has(2)).toBe(true);
    const spanPaths = spanHit.pathsByTarget.get("span:act-2:input");
    const pGateway = joinPayloadPath("", "gateway");
    const pMeta = joinPayloadPath(pGateway, "meta");
    const pReqTag = joinPayloadPath(pMeta, "requestTag");
    expect(spanPaths?.has(pGateway)).toBe(true);
    expect(spanPaths?.has(pMeta)).toBe(true);
    expect(spanPaths?.has(pReqTag)).toBe(true);

    const memoHit = searchExecutionHistory(detail, "payments-core");
    expect(
      memoHit.pathsByTarget
        .get("workflow:memo")
        ?.has(joinPayloadPath(joinPayloadPath("", "owner"), "team")),
    ).toBe(true);

    const empty = searchExecutionHistory(detail, "   ");
    expect(empty.matches).toEqual([]);
  });

  it("keeps literal dotted keys and object digit keys distinct from nested paths and array indices", () => {
    expect(encodePayloadPathSegment("a.orderId")).toBe('"a.orderId"');
    expect(encodePayloadPathSegment(0)).toBe("[0]");
    expect(encodePayloadPathSegment("0")).toBe('"0"');

    const literalDotted = joinPayloadPath("", "a.orderId");
    const nestedDotted = joinPayloadPath(joinPayloadPath("", "a"), "orderId");
    expect(literalDotted).not.toBe(nestedDotted);
    expect(formatPayloadPath(literalDotted)).toBe('["a.orderId"]');
    expect(formatPayloadPath(nestedDotted)).toBe("a.orderId");
    expect(
      formatPayloadPath(
        joinPayloadPath(joinPayloadPath(joinPayloadPath("", "items"), 0), "id"),
      ),
    ).toBe("items[0].id");
    expect(ancestorsOfPayloadPath(nestedDotted)).toEqual([
      '"a"',
      '"a"\0"orderId"',
    ]);

    const detail = buildExecutionDetail({
      execution: { ...BASE_EXEC, memo: {} },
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
                      "a.b": { leaf: "needle-literal" },
                      a: { b: { leaf: "other" } },
                      "0": "key-zero-needle",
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
      ],
    });

    const hit = searchExecutionHistory(detail, "needle-literal");
    const wfPaths = hit.pathsByTarget.get("workflow:input");
    expect(wfPaths?.has(joinPayloadPath("", "a.b"))).toBe(true);
    expect(
      wfPaths?.has(joinPayloadPath(joinPayloadPath("", "a.b"), "leaf")),
    ).toBe(true);
    expect(wfPaths?.has(joinPayloadPath("", "a"))).toBe(false);
    expect(wfPaths?.has(joinPayloadPath(joinPayloadPath("", "a"), "b"))).toBe(
      false,
    );

    const zeroHit = searchExecutionHistory(detail, "key-zero-needle");
    expect(
      zeroHit.pathsByTarget
        .get("workflow:input")
        ?.has(joinPayloadPath("", "0")),
    ).toBe(true);
    expect(
      zeroHit.pathsByTarget.get("workflow:input")?.has(joinPayloadPath("", 0)),
    ).toBe(false);
  });

  it("reserves a result for an exact event ID even when earlier spans exhaust MAX_TOTAL_MATCHES", () => {
    const rawEvents: Record<string, unknown>[] = [
      {
        eventId: 1,
        eventTime: "2026-12-01T00:00:00.000Z",
        eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
        workflowExecutionStartedEventAttributes: {},
      },
    ];
    for (let i = 2; i <= 270; i++) {
      rawEvents.push({
        activityTaskScheduledEventAttributes: {
          activityId: `act-123-${i}`,
          activityType: { name: "step123" },
        },
        eventId: i,
        eventTime: "2026-12-01T00:00:01.000Z",
        eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
      });
    }

    const detail = buildExecutionDetail({
      execution: { ...BASE_EXEC, memo: {} },
      rawEvents,
    });

    const result = searchExecutionHistory(detail, "123");
    expect(result.matches).toHaveLength(250);
    expect(result.matchingEventIds.has(123)).toBe(true);
    expect(
      result.matches.some((m) => m.scope === "raw-event" && m.eventId === 123),
    ).toBe(true);
  });
});
