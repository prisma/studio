import { describe, expect, it } from "vitest";

import { buildExecutionDetail } from "./history-grouping";
import { aggregateClusterUsage, computeRunMetering } from "./metering";
import type { TemporalWorkflowExecution } from "./types";

describe("metering", () => {
  it("computes per-run billable actions, payload hotspots, and Continue-As-New headroom", () => {
    const bigPayload = { data: "x".repeat(4000) };
    const exec: TemporalWorkflowExecution = {
      durationMs: 500,
      historyLength: 2500,
      historySizeBytes: 2_500_000,
      memo: {},
      namespace: "default",
      pendingActivities: [
        {
          activityId: "act-pending",
          activityType: "retryMe",
          attempt: 3,
          maximumAttempts: 5,
          state: "Scheduled",
        },
      ],
      runId: "run-1",
      searchAttributes: {},
      startTime: "2026-12-01T00:00:00.000Z",
      status: "Running",
      taskQueue: "default",
      workflowId: "wf-1",
      workflowType: "Demo",
    };

    const detail = buildExecutionDetail({
      execution: exec,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          activityTaskScheduledEventAttributes: {
            activityId: "1",
            activityType: { name: "fetchCatalog" },
            input: {
              payloads: [
                {
                  data: Buffer.from(JSON.stringify(bigPayload)).toString(
                    "base64",
                  ),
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
          activityTaskStartedEventAttributes: {
            attempt: 2,
            scheduledEventId: 2,
          },
          eventId: 3,
          eventTime: "2026-12-01T00:00:00.200Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_STARTED",
        },
        {
          eventId: 4,
          eventTime: "2026-12-01T00:00:00.250Z",
          eventType: "EVENT_TYPE_TIMER_STARTED",
          timerStartedEventAttributes: { startToFireTimeout: "10s" },
        },
        {
          eventId: 5,
          eventTime: "2026-12-01T00:00:00.300Z",
          eventType: "EVENT_TYPE_START_CHILD_WORKFLOW_EXECUTION_INITIATED",
          startChildWorkflowExecutionInitiatedEventAttributes: {
            workflowId: "child-1",
            workflowType: { name: "ChildWf" },
          },
        },
      ],
    });

    const summary = computeRunMetering(detail);
    // 1 start + 1 activity + 1 retry (event 3) + 2 pending retries + 1 timer + 2 child = 8
    expect(summary.totalActions).toBe(8);
    expect(summary.continueAsNewSuggested).toBe(true);
    expect(summary.payloadHotspots[0]?.label).toBe("fetchCatalog");
    expect(summary.payloadHotspots[0]?.bytes).toBeGreaterThan(4000);
  });

  it("aggregates multi-shard and retired-shard /v1/usage rows accurately", () => {
    const usage = aggregateClusterUsage(
      [
        {
          actions: { activity: 500_000, workflow_start: 100_000 },
          closed_byte_seconds: 3.6e12 * 10,
          namespace: "prod",
          open_byte_seconds: 3.6e12 * 2,
          project_id: "p1",
        },
        {
          actions: { activity: 300_000, timer: 100_000 },
          closed_byte_seconds: 3.6e12 * 5,
          namespace: "prod",
          open_byte_seconds: 3.6e12 * 1,
          project_id: "p1",
        },
      ],
      1_700_000_000_000,
    );

    expect(usage.totalActions).toBe(1_000_000);
    expect(usage.totalActiveGbHours).toBe(3);
    expect(usage.totalRetainedGbHours).toBe(15);
    // $25 actions + 3 * $0.042 + 15 * $0.00042 = 25 + 0.126 + 0.0063 = 25.1323
    expect(usage.totalEstimatedTemporalCloudCostUsd).toBe(25.1323);
    expect(usage.namespaces).toHaveLength(1);
    expect(usage.namespaces[0]!.actions.activity).toBe(800_000);
  });

  it("bills one local_activity action per Workflow Task completion recording local activity markers", () => {
    const exec: TemporalWorkflowExecution = {
      durationMs: 200,
      historyLength: 8,
      historySizeBytes: 1024,
      memo: {},
      namespace: "default",
      runId: "run-la",
      searchAttributes: {},
      startTime: "2026-12-01T00:00:00.000Z",
      status: "Completed",
      taskQueue: "default",
      workflowId: "wf-la",
      workflowType: "LocalActivityDemo",
    };

    const detail = buildExecutionDetail({
      execution: exec,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 5,
          eventTime: "2026-12-01T00:00:00.050Z",
          eventType: "EVENT_TYPE_MARKER_RECORDED",
          markerRecordedEventAttributes: {
            markerName: "core_local_activity",
            workflowTaskCompletedEventId: 4,
          },
        },
        {
          eventId: 6,
          eventTime: "2026-12-01T00:00:00.060Z",
          eventType: "EVENT_TYPE_MARKER_RECORDED",
          markerRecordedEventAttributes: {
            markerName: "core_local_activity",
            workflowTaskCompletedEventId: 4,
          },
        },
        {
          eventId: 7,
          eventTime: "2026-12-01T00:00:00.070Z",
          eventType: "EVENT_TYPE_MARKER_RECORDED",
          markerRecordedEventAttributes: {
            markerName: "LocalActivity",
            workflowTaskCompletedEventId: "4",
          },
        },
        {
          eventId: 10,
          eventTime: "2026-12-01T00:00:00.120Z",
          eventType: "EVENT_TYPE_MARKER_RECORDED",
          markerRecordedEventAttributes: {
            markerName: "LocalActivity",
            workflowTaskCompletedEventId: 9,
          },
        },
        {
          eventId: 11,
          eventTime: "2026-12-01T00:00:00.130Z",
          eventType: "EVENT_TYPE_MARKER_RECORDED",
          markerRecordedEventAttributes: {
            markerName: "Version",
            workflowTaskCompletedEventId: 9,
          },
        },
      ],
    });

    const summary = computeRunMetering(detail);
    const localActivityRow = summary.actionBreakdown.find(
      (r) => r.kind === "local_activity",
    );
    expect(localActivityRow?.count).toBe(2);
    // 1 workflow_start + 2 local_activity groups (wft 4 and wft 9) = 3
    expect(summary.totalActions).toBe(3);
  });
});
