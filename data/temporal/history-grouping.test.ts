import { describe, expect, it, vi } from "vitest";

import {
  buildExecutionDetail,
  buildExecutionDetailFromHistory,
  containsPayloadMarker,
  decodeAttributePayloads,
  decodeFailure,
  decodePayloads,
  decodeSinglePayload,
  decodeTimestampIso,
  enumName,
  isBinaryPayloadMarker,
  isEncodedPayloadMarker,
  normalizeWorkflowStatus,
  toProto3Json,
} from "./history-grouping";
import type { TemporalWorkflowExecution } from "./types";

function jsonPayload(value: unknown) {
  return {
    data: Buffer.from(JSON.stringify(value), "utf8"),
    metadata: {
      encoding: Buffer.from("json/plain", "utf8"),
    },
  };
}

describe("Temporal history grouping & payload decoding", () => {
  it("normalizes numeric and enum-string workflow statuses", () => {
    expect(normalizeWorkflowStatus(1)).toBe("Running");
    expect(normalizeWorkflowStatus(3)).toBe("Failed");
    expect(normalizeWorkflowStatus("WORKFLOW_EXECUTION_STATUS_COMPLETED")).toBe(
      "Completed",
    );
    expect(normalizeWorkflowStatus("TIMED_OUT")).toBe("TimedOut");
  });

  it("decodes single and multi-argument json/plain payloads", () => {
    expect(
      decodePayloads({ payloads: [jsonPayload({ orderId: "o-1" })] }),
    ).toEqual({
      orderId: "o-1",
    });
    expect(
      decodePayloads({
        payloads: [jsonPayload("a"), jsonPayload(42)],
      }),
    ).toEqual(["a", 42]);
  });

  it("groups activity triplets, timers, signals, and merges retrying pending activities", () => {
    const startTime = "2026-11-22T10:00:00.000Z";
    const execution: TemporalWorkflowExecution = {
      durationMs: 12_000,
      historyLength: 10,
      historySizeBytes: 2048,
      memo: { owner: "billing" },
      namespace: "default",
      pendingActivities: [
        {
          activityId: "2",
          activityType: "depositFunds",
          attempt: 4,
          lastFailure: {
            message: "BankGateway503",
            type: "ServiceUnavailable",
          },
          maximumAttempts: 5,
          nextAttemptScheduleTime: "2026-11-22T10:00:18.000Z",
          state: "Scheduled",
        },
      ],
      runId: "run-1",
      searchAttributes: {},
      startTime,
      status: "Running",
      taskQueue: "billing",
      workflowId: "xfer-901",
      workflowType: "MoneyTransfer",
    };

    const detail = buildExecutionDetail({
      execution,
      nowMs: Date.parse("2026-11-22T10:00:12.000Z"),
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-11-22T10:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {
            input: { payloads: [jsonPayload({ amountCents: 25000 })] },
          },
        },
        {
          eventId: 5,
          eventTime: "2026-11-22T10:00:00.100Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
          activityTaskScheduledEventAttributes: {
            activityId: "1",
            activityType: { name: "withdrawFunds" },
            input: { payloads: [jsonPayload({ from: "acct_1" })] },
            taskQueue: { name: "billing" },
          },
        },
        {
          eventId: 6,
          eventTime: "2026-11-22T10:00:00.120Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_STARTED",
          activityTaskStartedEventAttributes: {
            attempt: 1,
            scheduledEventId: 5,
          },
        },
        {
          eventId: 7,
          eventTime: "2026-11-22T10:00:00.310Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_COMPLETED",
          activityTaskCompletedEventAttributes: {
            result: { payloads: [jsonPayload({ withdrawn: true })] },
            scheduledEventId: 5,
          },
        },
        {
          eventId: 8,
          eventTime: "2026-11-22T10:00:00.350Z",
          eventType: "EVENT_TYPE_TIMER_STARTED",
          timerStartedEventAttributes: {
            startToFireTimeout: { nanos: 500_000_000, seconds: 4 },
            timerId: "fraudHoldTimer",
          },
        },
        {
          eventId: 9,
          eventTime: "2026-11-22T10:00:05.350Z",
          eventType: "EVENT_TYPE_TIMER_FIRED",
          timerFiredEventAttributes: { startedEventId: 8 },
        },
        {
          eventId: 10,
          eventTime: "2026-11-22T10:00:05.400Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
          activityTaskScheduledEventAttributes: {
            activityId: "2",
            activityType: { name: "depositFunds" },
            input: { payloads: [jsonPayload({ to: "acct_2" })] },
            taskQueue: { name: "billing" },
          },
        },
      ],
    });

    expect(detail.input).toEqual({ amountCents: 25000 });
    expect(detail.rawEvents).toHaveLength(7);
    expect(detail.rawEvents[0]?.attributes).toEqual({
      input: { amountCents: 25000 },
    });
    expect(detail.rawEvents[1]?.attributes).toEqual({
      activityId: "1",
      activityType: { name: "withdrawFunds" },
      input: { from: "acct_1" },
      taskQueue: { name: "billing" },
    });
    expect(detail.spans).toHaveLength(3);

    const [withdraw, timer, deposit] = detail.spans;
    expect(withdraw?.label).toBe("withdrawFunds");
    expect(withdraw?.status).toBe("completed");
    expect(withdraw?.queueWaitMs).toBe(20);
    expect(withdraw?.durationMs).toBe(210);
    expect(withdraw?.output).toEqual({ withdrawn: true });

    expect(timer?.kind).toBe("timer");
    expect(timer?.status).toBe("fired");
    expect(timer?.durationMs).toBe(5000);
    // How long the Workflow asked the Timer to wait.
    expect(timer?.timerMs).toBe(4_500);
    expect(timer?.label).toBe("Timer 4.5s");

    expect(deposit?.label).toBe("depositFunds");
    expect(deposit?.status).toBe("retrying");
    expect(deposit?.attempt).toBe(4);
    expect(deposit?.error?.message).toBe("BankGateway503");
  });
  it("keeps why an Activity failed for good: the type, the non-retryable mark and the retry state", () => {
    const detail = buildExecutionDetail({
      execution: {
        durationMs: 1_000,
        historyLength: 3,
        historySizeBytes: 100,
        memo: {},
        namespace: "default",
        runId: "run-1",
        searchAttributes: {},
        startTime: "2026-11-22T10:00:00.000Z",
        status: "Running",
        taskQueue: "billing",
        workflowId: "sub-1",
        workflowType: "subscriptionBilling",
      },
      rawEvents: [
        {
          activityTaskScheduledEventAttributes: {
            activityType: { name: "chargeSubscription" },
          },
          eventId: 5,
          eventTime: "2026-11-22T10:00:00.100Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
        },
        {
          activityTaskFailedEventAttributes: {
            failure: {
              applicationFailureInfo: {
                details: { payloads: [jsonPayload({ card: "card_0005" })] },
                nonRetryable: true,
                type: "CardExpired",
              },
              message: "payment method card_0005 expired",
              stackTrace: "at chargeSubscription (/app/activities.ts:171:32)",
            },
            retryState: "RETRY_STATE_NON_RETRYABLE_FAILURE",
            scheduledEventId: 5,
          },
          eventId: 7,
          eventTime: "2026-11-22T10:00:00.500Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_FAILED",
        },
      ],
    });

    expect(detail.spans[0]!.error).toEqual({
      details: { card: "card_0005" },
      isNonRetryable: true,
      message: "payment method card_0005 expired",
      retryState: "NON_RETRYABLE_FAILURE",
      stackTrace: "at chargeSubscription (/app/activities.ts:171:32)",
      type: "CardExpired",
    });
  });

  it("does not call a Timer or an Activity running once the run has closed", () => {
    const detail = buildExecutionDetail({
      execution: {
        closeTime: "2026-11-22T10:03:00.000Z",
        durationMs: 180_000,
        historyLength: 4,
        historySizeBytes: 512,
        memo: {},
        namespace: "default",
        runId: "run-1",
        searchAttributes: {},
        startTime: "2026-11-22T10:00:00.000Z",
        status: "TimedOut",
        taskQueue: "shipping",
        workflowId: "shipment-1",
        workflowType: "shipment",
      },
      nowMs: Date.parse("2026-11-22T12:00:00.000Z"),
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-11-22T10:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 5,
          eventTime: "2026-11-22T10:00:01.000Z",
          eventType: "EVENT_TYPE_TIMER_STARTED",
          timerStartedEventAttributes: { timerId: "1" },
        },
        {
          eventId: 6,
          eventTime: "2026-11-22T10:00:02.000Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
          activityTaskScheduledEventAttributes: {
            activityId: "1",
            activityType: { name: "trackPackage" },
          },
        },
        {
          eventId: 7,
          eventTime: "2026-11-22T10:03:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_TIMED_OUT",
          workflowExecutionTimedOutEventAttributes: {},
        },
      ],
    });

    expect(
      detail.spans.map((span) => [span.label, span.status, span.summary]),
    ).toEqual([
      ["Timer: 1", "canceled", "Open when the run closed"],
      ["trackPackage", "canceled", "Open when the run closed"],
    ]);
  });

  it("says which timeout closed a run that timed out", () => {
    const timedOut = (started: Record<string, unknown>, closedAt: string) =>
      buildExecutionDetail({
        execution: {
          closeTime: closedAt,
          durationMs: Date.parse(closedAt) - Date.parse("2026-11-22T10:00:00Z"),
          historyLength: 2,
          historySizeBytes: 256,
          memo: {},
          namespace: "default",
          runId: "run-1",
          searchAttributes: {},
          startTime: "2026-11-22T10:00:00.000Z",
          status: "TimedOut",
          taskQueue: "shipping",
          workflowId: "shipment-1",
          workflowType: "shipment",
        },
        rawEvents: [
          {
            eventId: 1,
            eventTime: "2026-11-22T10:00:00.000Z",
            eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
            workflowExecutionStartedEventAttributes: started,
          },
          {
            eventId: 2,
            eventTime: closedAt,
            eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_TIMED_OUT",
            workflowExecutionTimedOutEventAttributes: {
              retryState: "RETRY_STATE_RETRY_POLICY_NOT_SET",
            },
          },
        ],
      }).failure;

    expect(
      timedOut(
        { workflowExecutionTimeout: {}, workflowRunTimeout: { seconds: 180 } },
        "2026-11-22T10:03:00.002Z",
      ),
    ).toEqual({
      message: "The run did not close within 3m.",
      retryState: "RETRY_POLICY_NOT_SET",
      type: "Workflow Run Timeout",
    });
    // The Execution Timeout counts from the first run of the chain, so it can pass early in a later run.
    expect(
      timedOut(
        {
          workflowExecutionTimeout: { seconds: 3600 },
          workflowRunTimeout: { seconds: 3600 },
        },
        "2026-11-22T10:10:00.000Z",
      ),
    ).toMatchObject({
      message:
        "The Workflow did not close within 1h, counted from its first run.",
      type: "Workflow Execution Timeout",
    });
    expect(timedOut({}, "2026-11-22T10:10:00.000Z")).toMatchObject({
      message: "The run did not close in time.",
      type: "Workflow Timeout",
    });
  });

  it("reads the run chain, the summary and the details from the history", () => {
    const execution: TemporalWorkflowExecution = {
      durationMs: 5_000,
      historyLength: 2,
      historySizeBytes: 100,
      memo: {},
      namespace: "default",
      runId: "run-2",
      searchAttributes: {},
      startTime: "2026-11-22T10:00:00.000Z",
      status: "ContinuedAsNew",
      taskQueue: "billing",
      workflowId: "sub-1",
      workflowType: "subscriptionBilling",
    };
    const detail = buildExecutionDetail({
      execution,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-11-22T10:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          userMetadata: {
            details: jsonPayload("Renews every month."),
            summary: jsonPayload("Subscription of Ada"),
          },
          workflowExecutionStartedEventAttributes: {
            continuedExecutionRunId: "run-1",
            firstExecutionRunId: "run-1",
          },
        },
        {
          eventId: 2,
          eventTime: "2026-11-22T10:00:05.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_CONTINUED_AS_NEW",
          workflowExecutionContinuedAsNewEventAttributes: {
            newExecutionRunId: "run-3",
          },
        },
      ],
    });

    expect(detail.chain).toEqual({
      firstRunId: "run-1",
      nextRunId: "run-3",
      previousRunId: "run-1",
    });
    expect(detail.summary).toBe("Subscription of Ada");
    expect(detail.details).toBe("Renews every month.");
  });

  it("marks a payload that a codec wrote and nothing decoded", () => {
    expect(
      decodePayloads({
        payloads: [
          {
            data: Buffer.from("sealed-bytes"),
            metadata: { encoding: Buffer.from("binary/encrypted") },
          },
        ],
      }),
    ).toEqual({
      $encodedPayload: { encoding: "binary/encrypted", sizeBytes: 12 },
    });
  });
  it("writes timestamps and durations in proto3 JSON form for history export", () => {
    expect(
      toProto3Json({
        eventTime: { nanos: 164293000, seconds: "1795372937" },
        workflowExecutionStartedEventAttributes: {
          attempt: 1,
          workflowRunTimeout: { seconds: 180 },
          workflowTaskTimeout: { nanos: 500000000, seconds: 10 },
        },
      }),
    ).toEqual({
      eventTime: "2026-11-22T18:42:17.164293000Z",
      workflowExecutionStartedEventAttributes: {
        attempt: 1,
        workflowRunTimeout: "180s",
        workflowTaskTimeout: "10.5s",
      },
    });
  });

  it("writes a zero duration as a string, so the SDK replayers accept the export", () => {
    // protobuf.js drops the fields of a zero Duration and leaves an empty object.
    expect(
      toProto3Json({
        activityTaskScheduledEventAttributes: {
          header: {},
          heartbeatTimeout: {},
          retryPolicy: { initialInterval: {}, maximumInterval: { seconds: 5 } },
          scheduleToStartTimeout: {},
        },
        workflowExecutionStartedEventAttributes: {
          firstWorkflowTaskBackoff: {},
        },
      }),
    ).toEqual({
      activityTaskScheduledEventAttributes: {
        header: {},
        heartbeatTimeout: "0s",
        retryPolicy: { initialInterval: "0s", maximumInterval: "5s" },
        scheduleToStartTimeout: "0s",
      },
      workflowExecutionStartedEventAttributes: {
        firstWorkflowTaskBackoff: "0s",
      },
    });
  });

  it("builds a run from a history file in the Temporal CLI's JSON form", () => {
    const base64 = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64");
    const detail = buildExecutionDetailFromHistory({
      history: {
        events: [
          {
            eventId: "1",
            eventTime: "2026-11-22T10:00:00Z",
            eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
            workflowExecutionStartedEventAttributes: {
              input: {
                payloads: [
                  {
                    data: base64({ orderId: "o-1" }),
                    metadata: {
                      encoding: Buffer.from("json/plain").toString("base64"),
                    },
                  },
                ],
              },
              originalExecutionRunId: "run-9",
              taskQueue: { name: "orders" },
              workflowType: { name: "orderFulfillment" },
            },
          },
          {
            eventId: "2",
            eventTime: "2026-11-22T10:00:04Z",
            eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_FAILED",
            workflowExecutionFailedEventAttributes: {
              failure: { message: "card declined" },
            },
          },
        ],
      },
      workflowId: "order-from-file",
    });

    expect(detail.execution).toMatchObject({
      durationMs: 4_000,
      runId: "run-9",
      status: "Failed",
      taskQueue: "orders",
      workflowId: "order-from-file",
      workflowType: "orderFulfillment",
    });
    expect(detail.input).toEqual({ orderId: "o-1" });
    expect(detail.failure?.message).toBe("card declined");
    expect(() =>
      buildExecutionDetailFromHistory({ history: {}, workflowId: "x" }),
    ).toThrow("The file holds no history events.");
  });

  it("handles numeric eventType fallback, event-level retryState, child start failure, __proto__ keys, and exact large durations", () => {
    const protoPayload = JSON.parse('{"__proto__":{"data":"e30="}}') as Record<
      string,
      unknown
    >;
    const detail = buildExecutionDetailFromHistory({
      history: {
        events: [
          {
            eventId: "1",
            eventTime: "2026-11-22T10:00:00Z",
            eventType: 1,
            workflowExecutionStartedEventAttributes: {
              memo: { fields: protoPayload },
              originalExecutionRunId: "run-numeric",
              taskQueue: { name: "orders" },
              workflowType: { name: "orderFulfillment" },
            },
          },
          {
            activityTaskScheduledEventAttributes: {
              activityId: "act-1",
              activityType: { name: "charge" },
            },
            eventId: "2",
            eventTime: "2026-11-22T10:00:01Z",
            eventType: 10,
          },
          {
            activityTaskTimedOutEventAttributes: {
              retryState: "RETRY_STATE_TIMEOUT",
              scheduledEventId: "2",
            },
            eventId: "3",
            eventTime: "2026-11-22T10:00:02Z",
            eventType: 14,
          },
          {
            eventId: "4",
            eventTime: "2026-11-22T10:00:02Z",
            eventType: 29,
            startChildWorkflowExecutionInitiatedEventAttributes: {
              workflowId: "child-dup",
              workflowType: { name: "reserve" },
            },
          },
          {
            eventId: "5",
            eventTime: "2026-11-22T10:00:03Z",
            eventType: 30,
            startChildWorkflowExecutionFailedEventAttributes: {
              cause:
                "START_CHILD_WORKFLOW_EXECUTION_FAILED_CAUSE_WORKFLOW_ALREADY_EXISTS",
              initiatedEventId: "4",
            },
          },
          {
            eventId: "6",
            eventTime: "2026-11-22T10:00:05Z",
            eventType: 3,
            workflowExecutionFailedEventAttributes: {
              failure: { message: "boom" },
              retryState: "RETRY_STATE_MAXIMUM_ATTEMPTS_REACHED",
            },
          },
        ],
      },
      workflowId: "order-numeric",
    });

    expect(detail.execution.status).toBe("Failed");
    expect(detail.failure).toMatchObject({
      message: "boom",
      retryState: "MAXIMUM_ATTEMPTS_REACHED",
    });
    expect(detail.spans[0]).toMatchObject({
      error: { message: "Activity timed out", retryState: "TIMEOUT" },
      status: "timed-out",
    });
    expect(detail.spans[1]).toMatchObject({
      closedEventId: 5,
      error: {
        message: "Failed to start child workflow (WORKFLOW_ALREADY_EXISTS)",
        type: "WORKFLOW_ALREADY_EXISTS",
      },
      status: "failed",
    });
    const memoFields = (
      detail.rawEvents[0]?.attributes.memo as {
        fields: Record<string, unknown>;
      }
    ).fields;
    expect(Object.prototype.hasOwnProperty.call(memoFields, "__proto__")).toBe(
      true,
    );
    expect(Object.getPrototypeOf(memoFields)).toBe(Object.prototype);

    expect(
      toProto3Json({
        firstWorkflowTaskBackoff: { nanos: -500_000_000, seconds: -1 },
        initialInterval: { nanos: 0, seconds: 180 },
        memo: {
          fields: {
            seconds: {
              data: "e30=",
              metadata: { encoding: "anNvbi9wbGFpbg==" },
            },
          },
        },
        workflowRunTimeout: { nanos: 1, seconds: "100000000" },
      }),
    ).toEqual({
      firstWorkflowTaskBackoff: "-1.5s",
      initialInterval: "180s",
      memo: {
        fields: {
          seconds: {
            data: "e30=",
            metadata: { encoding: "anNvbi9wbGFpbg==" },
          },
        },
      },
      workflowRunTimeout: "100000000.000000001s",
    });
  });

  it("keeps binary payloads out of UTF-8/JSON, parses scalar json/protobuf, measures decoded bytes, and decodes URL-safe base64 in browsers", () => {
    const rawBytes = Uint8Array.from([0xff, 0x00, 0x01]);
    expect(
      decodeSinglePayload({
        data: rawBytes,
        metadata: { encoding: Buffer.from("binary/plain") },
      }),
    ).toEqual({
      $binaryPayload: {
        base64: Buffer.from(rawBytes).toString("base64"),
        encoding: "binary/plain",
        sizeBytes: 3,
      },
    });

    const jsonLookingBytes = Buffer.from('{"x":1}', "utf8");
    expect(
      decodeSinglePayload({
        data: jsonLookingBytes,
        metadata: { encoding: Buffer.from("binary/plain") },
      }),
    ).toEqual({
      $binaryPayload: {
        base64: jsonLookingBytes.toString("base64"),
        encoding: "binary/plain",
        sizeBytes: 7,
      },
    });

    expect(
      decodeSinglePayload({
        data: Buffer.from("false", "utf8"),
        metadata: { encoding: Buffer.from("json/protobuf") },
      }),
    ).toBe(false);

    // 12 raw bytes encoded in base64 are 16 chars; sizeBytes must report 12.
    expect(
      decodeSinglePayload({
        data: Buffer.from("sealed-bytes").toString("base64"),
        metadata: {
          encoding: Buffer.from("binary/encrypted").toString("base64"),
        },
      }),
    ).toEqual({
      $encodedPayload: { encoding: "binary/encrypted", sizeBytes: 12 },
    });

    // Browser path (without Buffer) must normalize URL-safe base64 (`Ij4-PiI=` -> `">>>"`)
    // and decode multi-byte UTF-8 payloads (`"café"`) via TextDecoder.
    vi.stubGlobal("Buffer", undefined);
    try {
      expect(
        decodeSinglePayload({
          data: "Ij4-PiI=",
          metadata: { encoding: "anNvbi9wbGFpbg==" },
        }),
      ).toBe(">>>");
      expect(
        decodeSinglePayload({
          data: "ImNhZsOpIg==",
          metadata: { encoding: "anNvbi9wbGFpbg==" },
        }),
      ).toBe("café");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the Unix epoch as a valid timestamp and preserves timeline bounds", () => {
    expect(decodeTimestampIso({ nanos: 0, seconds: 0 })).toBe(
      "1970-01-01T00:00:00.000Z",
    );
    expect(decodeTimestampIso({})).toBeUndefined();

    const detail = buildExecutionDetail({
      execution: {
        closeTime: "1970-01-01T00:00:01.000Z",
        durationMs: 1_000,
        historyLength: 2,
        historySizeBytes: 100,
        memo: {},
        namespace: "default",
        runId: "run-epoch",
        searchAttributes: {},
        startTime: "1970-01-01T00:00:00.000Z",
        status: "Completed",
        taskQueue: "q",
        workflowId: "wf-epoch",
        workflowType: "epochWf",
      },
      nowMs: Date.parse("2026-11-22T10:00:00.000Z"),
      rawEvents: [
        {
          eventId: 1,
          eventTime: { nanos: 0, seconds: 0 },
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 2,
          eventTime: { nanos: 0, seconds: 1 },
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED",
          workflowExecutionCompletedEventAttributes: {},
        },
      ],
    });

    expect(detail.totalDurationMs).toBe(1_000);
    expect(detail.rawEvents[0]?.offsetMs).toBe(0);
    expect(detail.rawEvents[1]?.offsetMs).toBe(1_000);
  });

  it("decodes standalone Payload fields in imported attributes without altering ordinary objects", () => {
    const decoded = decodeAttributePayloads({
      details: {
        sideEffect: {
          data: Buffer.from(JSON.stringify({ token: "abc" })).toString(
            "base64",
          ),
          metadata: {
            encoding: Buffer.from("json/plain").toString("base64"),
          },
        },
      },
      ordinary: { data: "not-base64-payload" },
    });

    expect(decoded).toEqual({
      details: { sideEffect: { token: "abc" } },
      ordinary: { data: "not-base64-payload" },
    });
  });

  it("restores decoded common failure attributes, validates message types, and normalizes numeric enums", () => {
    expect(
      decodeFailure({
        encodedAttributes: jsonPayload({
          message: "Real failure message",
          stack_trace: '  File "/app/worker.py", line 10, in run',
        }),
        message: "Encoded failure",
        source: "PythonSDK",
      }),
    ).toEqual({
      message: "Real failure message",
      source: "PythonSDK",
      stackTrace: '  File "/app/worker.py", line 10, in run',
    });

    // When encodedAttributes is still encrypted, preserve the fallback message.
    expect(
      decodeFailure({
        encodedAttributes: {
          data: Buffer.from("ciphertext"),
          metadata: { encoding: Buffer.from("binary/encrypted") },
        },
        message: "Encoded failure",
      }),
    ).toEqual({ message: "Encoded failure" });

    // Non-string failure.message from untrusted JSON falls back safely.
    expect(
      decodeFailure({
        applicationFailureInfo: { type: "BadInput" },
        message: 123 as unknown as string,
      }),
    ).toEqual({ message: "Unknown failure", type: "BadInput" });

    expect(enumName(2, "RETRY_STATE_")).toBe("NON_RETRYABLE_FAILURE");
    expect(enumName(0, "RETRY_STATE_")).toBeUndefined();
    expect(enumName("RETRY_STATE_NON_RETRYABLE_FAILURE", "RETRY_STATE_")).toBe(
      "NON_RETRYABLE_FAILURE",
    );
  });

  it("uses workflowExecutionExpirationTime to distinguish run and execution timeouts", () => {
    const runTimedOut = (started: Record<string, unknown>, closedAt: string) =>
      buildExecutionDetail({
        execution: {
          closeTime: closedAt,
          durationMs: Date.parse(closedAt) - Date.parse("2026-11-22T10:00:00Z"),
          historyLength: 2,
          historySizeBytes: 256,
          memo: {},
          namespace: "default",
          runId: "run-1",
          searchAttributes: {},
          startTime: "2026-11-22T10:00:00.000Z",
          status: "TimedOut",
          taskQueue: "shipping",
          workflowId: "shipment-1",
          workflowType: "shipment",
        },
        rawEvents: [
          {
            eventId: 1,
            eventTime: "2026-11-22T10:00:00.000Z",
            eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
            workflowExecutionStartedEventAttributes: started,
          },
          {
            eventId: 2,
            eventTime: closedAt,
            eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_TIMED_OUT",
            workflowExecutionTimedOutEventAttributes: {},
          },
        ],
      }).failure;

    // Execution chain expired at 9.5s before the 10s run deadline.
    expect(
      runTimedOut(
        {
          workflowExecutionExpirationTime: "2026-11-22T10:00:09.500Z",
          workflowExecutionTimeout: { seconds: 60 },
          workflowRunTimeout: { seconds: 10 },
        },
        "2026-11-22T10:00:09.500Z",
      ),
    ).toMatchObject({ type: "Workflow Execution Timeout" });

    // Run deadline at 10s fired well before the 60s execution expiration.
    expect(
      runTimedOut(
        {
          workflowExecutionExpirationTime: "2026-11-22T10:01:00.000Z",
          workflowExecutionTimeout: { seconds: 60 },
          workflowRunTimeout: { seconds: 10 },
        },
        "2026-11-22T10:00:10.050Z",
      ),
    ).toMatchObject({
      message: "The run did not close within 10s.",
      type: "Workflow Run Timeout",
    });

    // Without expiration time, a close near the run deadline when execution timeout also applies is ambiguous.
    expect(
      runTimedOut(
        {
          workflowExecutionTimeout: { seconds: 60 },
          workflowRunTimeout: { seconds: 10 },
        },
        "2026-11-22T10:00:09.500Z",
      ),
    ).toMatchObject({
      message: "The run did not close in time.",
      type: "Workflow Timeout",
    });
  });

  it("preserves argument boundaries in inputArgs, handles retried activities, pending matching, updates, timers, and child spans", () => {
    const startTime = "2026-11-22T10:00:00.000Z";
    const detail = buildExecutionDetail({
      execution: {
        durationMs: 20_000,
        historyLength: 14,
        historySizeBytes: 2048,
        memo: {},
        namespace: "default",
        pendingActivities: [
          // Stale pending activity from an earlier closed instance with activityId "reuse-1"
          {
            activityId: "reuse-1",
            activityType: "doWork",
            attempt: 3,
            lastFailure: { message: "stale failure from instance A" },
            maximumAttempts: 5,
            nextAttemptScheduleTime: "2026-11-22T10:00:04.000Z",
            scheduledTime: "2026-11-22T10:00:01.000Z",
            state: "Scheduled",
          },
          // Active started retry (attempt 2 is running right now)
          {
            activityId: "active-retry",
            activityType: "charge",
            attempt: 2,
            lastFailure: { message: "transient 503" },
            maximumAttempts: 5,
            scheduledTime: "2026-11-22T10:00:10.000Z",
            state: "Started",
          },
        ],
        runId: "run-1",
        searchAttributes: {},
        startTime,
        status: "Running",
        taskQueue: "billing",
        workflowId: "wf-complex",
        workflowType: "ComplexWorkflow",
      },
      nowMs: Date.parse("2026-11-22T10:00:20.000Z"),
      rawEvents: [
        {
          eventId: 1,
          eventTime: startTime,
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {
            input: { payloads: [jsonPayload([1, 2])] },
          },
        },
        // Activity that fails attempt 1 and succeeds on attempt 2 (30s backoff must not count as queueWaitMs)
        {
          eventId: 2,
          eventTime: "2026-11-22T10:00:00.100Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
          activityTaskScheduledEventAttributes: {
            activityId: "retried-ok",
            activityType: { name: "fetchRate" },
          },
        },
        {
          eventId: 3,
          eventTime: "2026-11-22T10:00:05.100Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_STARTED",
          activityTaskStartedEventAttributes: {
            attempt: 2,
            lastFailure: { message: "rate limit" },
            scheduledEventId: 2,
          },
        },
        {
          eventId: 4,
          eventTime: "2026-11-22T10:00:05.200Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_COMPLETED",
          activityTaskCompletedEventAttributes: {
            result: { payloads: [jsonPayload({ rate: 1.25 })] },
            scheduledEventId: 2,
          },
        },
        // Reused activityId: instance A closes, instance B opens
        {
          eventId: 5,
          eventTime: "2026-11-22T10:00:01.000Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
          activityTaskScheduledEventAttributes: {
            activityId: "reuse-1",
            activityType: { name: "doWork" },
          },
        },
        {
          eventId: 6,
          eventTime: "2026-11-22T10:00:05.000Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_COMPLETED",
          activityTaskCompletedEventAttributes: {
            result: { payloads: [jsonPayload("done-A")] },
            scheduledEventId: 5,
          },
        },
        {
          eventId: 7,
          eventTime: "2026-11-22T10:00:08.000Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
          activityTaskScheduledEventAttributes: {
            activityId: "reuse-1",
            activityType: { name: "doWork" },
          },
        },
        // Started retry activity
        {
          eventId: 8,
          eventTime: "2026-11-22T10:00:10.000Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
          activityTaskScheduledEventAttributes: {
            activityId: "active-retry",
            activityType: { name: "charge" },
          },
        },
        // Timer fired summary is "Fired"
        {
          eventId: 9,
          eventTime: "2026-11-22T10:00:01.000Z",
          eventType: "EVENT_TYPE_TIMER_STARTED",
          timerStartedEventAttributes: {
            startToFireTimeout: { seconds: 1 },
            timerId: "t1",
          },
        },
        {
          eventId: 10,
          eventTime: "2026-11-22T10:00:03.000Z",
          eventType: "EVENT_TYPE_TIMER_FIRED",
          timerFiredEventAttributes: { startedEventId: 9 },
        },
        // Child workflow in another namespace that gets terminated
        {
          eventId: 11,
          eventTime: "2026-11-22T10:00:02.000Z",
          eventType: "EVENT_TYPE_START_CHILD_WORKFLOW_EXECUTION_INITIATED",
          startChildWorkflowExecutionInitiatedEventAttributes: {
            namespace: "payments",
            workflowId: "child-1",
            workflowType: { name: "Settle" },
          },
        },
        {
          eventId: 12,
          eventTime: "2026-11-22T10:00:02.100Z",
          eventType: "EVENT_TYPE_CHILD_WORKFLOW_EXECUTION_STARTED",
          childWorkflowExecutionStartedEventAttributes: {
            initiatedEventId: 11,
            namespace: "payments",
            workflowExecution: { runId: "crun-1", workflowId: "child-1" },
          },
        },
        {
          eventId: 13,
          eventTime: "2026-11-22T10:00:04.000Z",
          eventType: "EVENT_TYPE_CHILD_WORKFLOW_EXECUTION_TERMINATED",
          childWorkflowExecutionTerminatedEventAttributes: {
            initiatedEventId: 11,
          },
        },
        // Open update accepted at 5s extends to 20s sample time (15s duration)
        {
          eventId: 14,
          eventTime: "2026-11-22T10:00:05.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_UPDATE_ACCEPTED",
          workflowExecutionUpdateAcceptedEventAttributes: {
            acceptedRequest: { input: { name: "approve" } },
          },
        },
      ],
    });

    expect(detail.input).toEqual([1, 2]);
    expect(detail.inputArgs).toEqual([[1, 2]]);

    const retriedOk = detail.spans.find((s) => s.id === "act-2");
    expect(retriedOk?.status).toBe("completed");
    expect(retriedOk?.output).toEqual({ rate: 1.25 });
    expect(retriedOk?.error).toBeUndefined();
    expect(retriedOk?.lastFailure?.message).toBe("rate limit");
    expect(retriedOk?.queueWaitMs).toBeUndefined();

    const reusedB = detail.spans.find((s) => s.id === "act-7");
    expect(reusedB?.status).toBe("running");
    expect(reusedB?.attempt).toBe(1);
    expect(reusedB?.error).toBeUndefined();

    const activeRetry = detail.spans.find((s) => s.id === "act-8");
    expect(activeRetry?.status).toBe("running");
    expect(activeRetry?.attempt).toBe(2);
    expect(activeRetry?.error?.message).toBe("transient 503");

    const timer = detail.spans.find((s) => s.id === "timer-9");
    expect(timer?.summary).toBe("Fired");

    const child = detail.spans.find((s) => s.id === "child-11");
    expect(child?.childNamespace).toBe("payments");
    expect(child?.status).toBe("terminated");

    const update = detail.spans.find((s) => s.id === "upd-14");
    expect(update?.status).toBe("running");
    expect(update?.durationMs).toBe(15_000);
  });

  it("reconciles open updates on close, skips Unspecified, avoids stale retries on closed history, and marks truncated unmatched spans unknown", () => {
    const baseExecution: TemporalWorkflowExecution = {
      closeTime: "2026-11-22T10:01:00.000Z",
      durationMs: 60_000,
      historyLength: 4,
      historySizeBytes: 256,
      memo: {},
      namespace: "default",
      runId: "run-1",
      searchAttributes: {},
      startTime: "2026-11-22T10:00:00.000Z",
      status: "Completed",
      taskQueue: "q",
      workflowId: "wf-1",
      workflowType: "Wf",
    };

    // Unspecified status with no close event must NOT mark open timer canceled.
    const unspecified = buildExecutionDetail({
      execution: {
        ...baseExecution,
        closeTime: undefined,
        status: "Unspecified",
      },
      nowMs: Date.parse("2026-11-22T10:01:00.000Z"),
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-11-22T10:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 2,
          eventTime: "2026-11-22T10:00:01.000Z",
          eventType: "EVENT_TYPE_TIMER_STARTED",
          timerStartedEventAttributes: { timerId: "1" },
        },
      ],
    });
    expect(unspecified.spans[0]?.status).toBe("running");

    // Stale Describe says Running with retrying activity, but history has WorkflowExecutionCompleted + open update.
    const staleDescribeClosed = buildExecutionDetail({
      execution: {
        ...baseExecution,
        closeTime: undefined,
        pendingActivities: [
          {
            activityId: "1",
            activityType: "pay",
            attempt: 3,
            lastFailure: { message: "503" },
            maximumAttempts: 5,
            nextAttemptScheduleTime: "2026-11-22T10:01:30.000Z",
            state: "Scheduled",
          },
        ],
        status: "Running",
      },
      nowMs: Date.parse("2026-11-22T10:05:00.000Z"),
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-11-22T10:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 2,
          eventTime: "2026-11-22T10:00:01.000Z",
          eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
          activityTaskScheduledEventAttributes: {
            activityId: "1",
            activityType: { name: "pay" },
          },
        },
        {
          eventId: 3,
          eventTime: "2026-11-22T10:00:02.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_UPDATE_ACCEPTED",
          workflowExecutionUpdateAcceptedEventAttributes: {
            acceptedRequest: { input: { name: "edit" } },
          },
        },
        {
          eventId: 4,
          eventTime: "2026-11-22T10:01:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED",
          workflowExecutionCompletedEventAttributes: {},
        },
      ],
    });
    expect(staleDescribeClosed.execution.status).toBe("Completed");
    expect(staleDescribeClosed.execution.closeTime).toBe(
      "2026-11-22T10:01:00.000Z",
    );
    expect(staleDescribeClosed.execution.durationMs).toBe(60_000);
    expect(staleDescribeClosed.execution.pendingActivities).toBeUndefined();
    expect(staleDescribeClosed.totalDurationMs).toBe(60_000);
    expect(staleDescribeClosed.spans[0]?.status).toBe("canceled");
    expect(staleDescribeClosed.spans[0]?.durationMs).toBe(59_000);
    expect(staleDescribeClosed.spans[1]?.status).toBe("canceled");
    expect(staleDescribeClosed.spans[1]?.durationMs).toBe(58_000);
    expect(
      staleDescribeClosed.spans[0]?.nextAttemptScheduleTime,
    ).toBeUndefined();
    expect(staleDescribeClosed.spans[1]?.status).toBe("canceled");

    // Truncated closed history reports unmatched timer as unknown, not canceled.
    const truncated = buildExecutionDetail({
      execution: baseExecution,
      historyTruncated: true,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-11-22T10:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 2,
          eventTime: "2026-11-22T10:00:01.000Z",
          eventType: "EVENT_TYPE_TIMER_STARTED",
          timerStartedEventAttributes: { timerId: "t1" },
        },
        {
          eventId: 50,
          eventTime: "2026-11-22T10:01:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED",
          workflowExecutionCompletedEventAttributes: {},
        },
      ],
    });
    expect(truncated.historyTruncated).toBe(true);
    expect(truncated.spans[0]?.status).toBe("unknown");
  });

  it("imports snake_case, reversed, reset, non-ASCII, memo/search-attribute, and gap-truncated histories accurately", () => {
    const b64 = (value: unknown) =>
      Buffer.from(JSON.stringify(value), "utf8").toString("base64");
    const enc = Buffer.from("json/plain", "utf8").toString("base64");

    // Reversed snake_case reset history with memo, search attributes, and non-ASCII failure message.
    const detail = buildExecutionDetailFromHistory({
      history: {
        events: [
          {
            event_id: "3",
            event_time: "2026-11-22T10:00:05Z",
            event_type: "EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED",
            workflow_execution_completed_event_attributes: {
              result: {
                payloads: [
                  {
                    data: b64({ note: "café" }),
                    metadata: { encoding: enc },
                  },
                ],
              },
            },
          },
          {
            event_id: "2",
            event_time: "2026-11-22T10:00:02Z",
            event_type: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
            workflow_task_failed_event_attributes: {
              failure: { message: "café timeout" },
              new_run_id: "run-reset-B",
            },
          },
          {
            event_id: "1",
            event_time: "2026-11-22T10:00:00Z",
            event_type: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
            workflow_execution_started_event_attributes: {
              memo: {
                fields: {
                  my_memo_key: {
                    data: b64({ nested_key: "café" }),
                    metadata: { encoding: enc },
                  },
                },
              },
              original_execution_run_id: "run-original-A",
              search_attributes: {
                indexed_fields: {
                  custom_sa: {
                    data: b64("vip"),
                    metadata: { encoding: enc },
                  },
                },
              },
              task_queue: { name: "orders" },
              workflow_type: { name: "OrderWorkflow" },
            },
          },
        ],
      },
      workflowId: "wf-snake",
    });

    expect(detail.execution.status).toBe("Completed");
    expect(detail.execution.runId).toBe("run-reset-B");
    expect(detail.execution.durationMs).toBe(5_000);
    expect(detail.execution.workflowType).toBe("OrderWorkflow");
    expect(detail.execution.memo).toEqual({
      my_memo_key: { nested_key: "café" },
    });
    expect(detail.execution.searchAttributes).toEqual({ custom_sa: "vip" });
    expect(detail.result).toEqual({ note: "café" });

    // Non-ASCII historySizeBytes counts UTF-8 bytes (> UTF-16 code units).
    const utf16Length = JSON.stringify(detail.rawHistoryJson.events).length;
    const utf8Length = new TextEncoder().encode(
      JSON.stringify(detail.rawHistoryJson.events),
    ).byteLength;
    expect(detail.execution.historySizeBytes).toBe(utf8Length);
    expect(utf8Length).toBeGreaterThan(utf16Length);

    // Reimporting a Studio download with an omitted middle detects the gap.
    const gapped = buildExecutionDetailFromHistory({
      history: {
        events: [
          {
            eventId: "1",
            eventTime: "2026-11-22T10:00:00Z",
            eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
            workflowExecutionStartedEventAttributes: {
              taskQueue: { name: "orders" },
              workflowType: { name: "LongWorkflow" },
            },
          },
          {
            eventId: "2",
            eventTime: "2026-11-22T10:00:01Z",
            eventType: "EVENT_TYPE_TIMER_STARTED",
            timerStartedEventAttributes: { timerId: "t1" },
          },
          {
            eventId: "100",
            eventTime: "2026-11-22T10:05:00Z",
            eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED",
            workflowExecutionCompletedEventAttributes: {},
          },
        ],
      },
      workflowId: "wf-gap",
    });
    expect(gapped.historyTruncated).toBe(true);
    expect(gapped.spans[0]?.status).toBe("unknown");

    // Numeric retryState in imported history is preserved.
    const numericRetry = buildExecutionDetailFromHistory({
      history: {
        events: [
          {
            eventId: "1",
            eventTime: "2026-11-22T10:00:00Z",
            eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
            workflowExecutionStartedEventAttributes: {
              taskQueue: { name: "orders" },
              workflowType: { name: "FailWorkflow" },
            },
          },
          {
            eventId: "2",
            eventTime: "2026-11-22T10:00:01Z",
            eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
            activityTaskScheduledEventAttributes: {
              activityId: "a1",
              activityType: { name: "charge" },
            },
          },
          {
            eventId: "3",
            eventTime: "2026-11-22T10:00:02Z",
            eventType: "EVENT_TYPE_ACTIVITY_TASK_FAILED",
            activityTaskFailedEventAttributes: {
              failure: { message: "declined" },
              retryState: 2,
              scheduledEventId: "2",
            },
          },
        ],
      },
      workflowId: "wf-num-retry",
    });
    expect(numericRetry.spans[0]?.error?.retryState).toBe(
      "NON_RETRYABLE_FAILURE",
    );
  });

  it("preserves empty binary payloads when ProtoJSON omits data and detects payload markers", () => {
    expect(decodeSinglePayload(undefined)).toBeUndefined();
    expect(decodeSinglePayload(null)).toBeUndefined();

    const emptyPlain = decodeSinglePayload({
      metadata: {
        encoding: Buffer.from("binary/plain", "utf8").toString("base64"),
      },
    });
    expect(emptyPlain).toEqual({
      $binaryPayload: {
        base64: "",
        encoding: "binary/plain",
        sizeBytes: 0,
      },
    });

    const emptyProto = decodeSinglePayload({
      metadata: {
        encoding: Buffer.from("binary/protobuf", "utf8").toString("base64"),
        messageType: Buffer.from("acme.v1.Empty", "utf8").toString("base64"),
      },
    });
    expect(emptyProto).toEqual({
      $binaryPayload: {
        base64: "",
        encoding: "binary/protobuf",
        messageType: "acme.v1.Empty",
        sizeBytes: 0,
      },
    });

    expect(isBinaryPayloadMarker(emptyPlain)).toBe(true);
    expect(isBinaryPayloadMarker(emptyProto)).toBe(true);
    expect(
      isBinaryPayloadMarker({
        $binaryPayload: { encoding: "binary/plain", sizeBytes: 4 },
      }),
    ).toBe(true);
    expect(isEncodedPayloadMarker(emptyPlain)).toBe(false);
    expect(containsPayloadMarker([emptyPlain])).toBe(true);
    expect(
      containsPayloadMarker({
        nested: {
          $encodedPayload: { encoding: "binary/encrypted", sizeBytes: 12 },
        },
      }),
    ).toBe(true);
    expect(containsPayloadMarker([{ orderId: "ord-1" }])).toBe(false);

    // Ordinary JSON objects that happen to use marker-like property names are not payload markers.
    expect(isBinaryPayloadMarker({ $binaryPayload: false })).toBe(false);
    expect(isEncodedPayloadMarker({ $encodedPayload: false })).toBe(false);
    expect(containsPayloadMarker([{ $binaryPayload: false }])).toBe(false);
    expect(containsPayloadMarker([{ $encodedPayload: false }])).toBe(false);
    expect(
      containsPayloadMarker({
        $encodedPayload: { encoding: "binary/encrypted" },
      }),
    ).toBe(false);
    expect(
      containsPayloadMarker({
        $encodedPayload: { encoding: "binary/encrypted", sizeBytes: -1 },
      }),
    ).toBe(false);
    expect(
      containsPayloadMarker({
        $encodedPayload: {
          encoding: "binary/encrypted",
          extra: true,
          sizeBytes: 12,
        },
      }),
    ).toBe(false);
    expect(
      containsPayloadMarker({
        $encodedPayload: { encoding: "binary/encrypted", sizeBytes: 12 },
        other: true,
      }),
    ).toBe(false);
    expect(
      containsPayloadMarker({
        $binaryPayload: {
          base64: "AA==",
          encoding: "binary/plain",
          extra: true,
          sizeBytes: 1,
        },
      }),
    ).toBe(false);
    expect(
      containsPayloadMarker({
        $binaryPayload: {
          base64: "AA==",
          encoding: "binary/plain",
          sizeBytes: 1,
        },
        other: true,
      }),
    ).toBe(false);
  });

  it("decodes payload maps with a user key named metadata before testing single-payload shape", () => {
    const decoded = decodeAttributePayloads({
      failure: {
        applicationFailureInfo: {
          details: {
            payloads: [jsonPayload({ code: "E_DECLINED" })],
          },
        },
      },
      header: {
        fields: {
          metadata: {
            data: Buffer.from('"trace-123"', "utf8"),
          },
        },
      },
    });

    expect(decoded).toEqual({
      failure: {
        applicationFailureInfo: {
          details: { code: "E_DECLINED" },
        },
      },
      header: {
        fields: {
          metadata: "trace-123",
        },
      },
    });
  });

  it("preserves Nexus completion callback header map keys while normalizing Temporal Header messages", () => {
    const enc = Buffer.from("json/plain", "utf8").toString("base64");
    const detail = buildExecutionDetailFromHistory({
      history: {
        events: [
          {
            event_id: "1",
            event_time: "2026-11-22T10:00:00Z",
            event_type: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
            workflow_execution_started_event_attributes: {
              completion_callbacks: [
                {
                  nexus: {
                    header: {
                      content_type: "application/json",
                      x_trace_id: "trace-abc",
                    },
                    url: "https://example.com/callback",
                  },
                },
              ],
              header: {
                fields: {
                  x_custom_field: {
                    data: Buffer.from('"v1"', "utf8").toString("base64"),
                    metadata: { encoding: enc },
                  },
                },
              },
              task_queue: { name: "orders" },
              workflow_type: { name: "OrderWorkflow" },
            },
          },
          {
            event_id: "2",
            event_time: "2026-11-22T10:00:01Z",
            event_type: "EVENT_TYPE_WORKFLOW_EXECUTION_OPTIONS_UPDATED",
            workflow_execution_options_updated_event_attributes: {
              attached_completion_callbacks: [
                {
                  nexus: {
                    header: {
                      content_type: "application/json",
                      x_trace_id: "trace-updated",
                    },
                    url: "https://example.com/attached-callback",
                  },
                },
              ],
            },
          },
        ],
      },
      workflowId: "wf-nexus-cb",
    });

    const firstEvent = detail.rawHistoryJson.events[0] as
      | Record<string, unknown>
      | undefined;
    const secondEvent = detail.rawHistoryJson.events[1] as
      | Record<string, unknown>
      | undefined;
    const startedAttrs = firstEvent?.workflowExecutionStartedEventAttributes as
      | Record<string, unknown>
      | undefined;
    const updatedAttrs =
      secondEvent?.workflowExecutionOptionsUpdatedEventAttributes as
        | Record<string, unknown>
        | undefined;

    expect(startedAttrs?.completionCallbacks).toEqual([
      {
        nexus: {
          header: {
            content_type: "application/json",
            x_trace_id: "trace-abc",
          },
          url: "https://example.com/callback",
        },
      },
    ]);
    expect(updatedAttrs?.attachedCompletionCallbacks).toEqual([
      {
        nexus: {
          header: {
            content_type: "application/json",
            x_trace_id: "trace-updated",
          },
          url: "https://example.com/attached-callback",
        },
      },
    ]);
    expect(
      (startedAttrs?.header as { fields?: Record<string, unknown> } | undefined)
        ?.fields,
    ).toHaveProperty("x_custom_field");
    expect(
      toProto3Json(detail.rawHistoryJson.events[0]) as Record<string, unknown>,
    ).toMatchObject({
      workflowExecutionStartedEventAttributes: {
        completionCallbacks: [
          {
            nexus: {
              header: {
                content_type: "application/json",
                x_trace_id: "trace-abc",
              },
            },
          },
        ],
      },
    });
    expect(
      toProto3Json(detail.rawHistoryJson.events[1]) as Record<string, unknown>,
    ).toMatchObject({
      workflowExecutionOptionsUpdatedEventAttributes: {
        attachedCompletionCallbacks: [
          {
            nexus: {
              header: {
                content_type: "application/json",
                x_trace_id: "trace-updated",
              },
            },
          },
        ],
      },
    });
  });

  it("decodes WorkflowTaskFailed non-determinism, Build ID drift, diverging event ID, and timeouts", () => {
    const detail = buildExecutionDetail({
      execution: {
        durationMs: 4000,
        historyLength: 6,
        historySizeBytes: 1024,
        memo: {},
        namespace: "default",
        pendingWorkflowTask: { attempt: 4, state: "Scheduled" },
        runId: "run-nd",
        searchAttributes: {},
        startTime: "2026-12-01T00:00:00.000Z",
        status: "Running",
        taskQueue: "orders",
        workflowId: "order-nd",
        workflowType: "OrderWorkflow",
      },
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {
            workflowExecutionTimeout: "3600s",
            workflowRunTimeout: "600s",
            workflowTaskTimeout: "15s",
          },
        },
        {
          eventId: 4,
          eventTime: "2026-12-01T00:00:01.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_COMPLETED",
          workflowTaskCompletedEventAttributes: {
            workerVersion: { buildId: "v1.2.0" },
          },
        },
        {
          eventId: 15,
          eventTime: "2026-12-01T00:00:03.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
          workflowTaskFailedEventAttributes: {
            cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
            failure: {
              message:
                "Replay mismatch at HistoryEvent(id=14, type=TimerStarted): expected ActivityTaskScheduled",
            },
            identity: "worker-pod-9",
            scheduledEventId: 13,
            workerVersion: { buildId: "v1.3.0" },
          },
        },
      ],
    });

    expect(detail.timeouts).toEqual({
      executionTimeoutSeconds: 3600,
      runTimeoutSeconds: 600,
      taskTimeoutSeconds: 15,
    });
    expect(detail.workerBuildId).toBe("v1.2.0");
    expect(detail.workflowTaskFailure).toMatchObject({
      cause: "NON_DETERMINISTIC_ERROR",
      eventId: 15,
      identity: "worker-pod-9",
      previousBuildId: "v1.2.0",
      referencedEventId: 14,
      workerBuildId: "v1.3.0",
    });
    expect(
      detail.spans.some(
        (s) =>
          s.kind === "workflow-task" && s.label === "Non-Determinism Error",
      ),
    ).toBe(true);
  });

  it("clears workflowTaskFailure once a later WorkflowTaskCompleted succeeds and ignores transient UNHANDLED_COMMAND retries", () => {
    const recovered = buildExecutionDetail({
      execution: {
        closeTime: "2026-12-01T00:00:06.000Z",
        durationMs: 6000,
        historyLength: 5,
        historySizeBytes: 512,
        memo: {},
        namespace: "default",
        runId: "run-recovered",
        searchAttributes: {},
        startTime: "2026-12-01T00:00:00.000Z",
        status: "Completed",
        taskQueue: "orders",
        workflowId: "order-recovered",
        workflowType: "OrderWorkflow",
      },
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 5,
          eventTime: "2026-12-01T00:00:02.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
          workflowTaskFailedEventAttributes: {
            cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
            failure: { message: "transient bad deploy" },
            scheduledEventId: 4,
          },
        },
        {
          eventId: 8,
          eventTime: "2026-12-01T00:00:05.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_COMPLETED",
          workflowTaskCompletedEventAttributes: {
            workerVersion: { buildId: "v1.3.1" },
          },
        },
        {
          eventId: 9,
          eventTime: "2026-12-01T00:00:06.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED",
          workflowExecutionCompletedEventAttributes: {},
        },
      ],
    });

    expect(recovered.workflowTaskFailure).toBeUndefined();
    expect(
      recovered.spans.some(
        (s) =>
          s.kind === "workflow-task" && s.label === "Non-Determinism Error",
      ),
    ).toBe(true);

    const unhandled = buildExecutionDetail({
      execution: {
        durationMs: 2000,
        historyLength: 3,
        historySizeBytes: 256,
        memo: {},
        namespace: "default",
        pendingWorkflowTask: { attempt: 1, state: "Scheduled" },
        runId: "run-unhandled",
        searchAttributes: {},
        startTime: "2026-12-01T00:00:00.000Z",
        status: "Running",
        taskQueue: "orders",
        workflowId: "order-unhandled",
        workflowType: "OrderWorkflow",
      },
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 4,
          eventTime: "2026-12-01T00:00:01.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
          workflowTaskFailedEventAttributes: {
            cause: "WORKFLOW_TASK_FAILED_CAUSE_UNHANDLED_COMMAND",
            scheduledEventId: 2,
          },
        },
      ],
    });

    expect(unhandled.workflowTaskFailure).toBeUndefined();
  });

  it("decodes numeric WorkflowTaskFailed cause and WorkflowTaskTimedOut timeoutType enums", () => {
    const baseExecution = {
      durationMs: 2000,
      historyLength: 4,
      historySizeBytes: 256,
      memo: {},
      namespace: "default",
      runId: "run-num-enum",
      searchAttributes: {},
      startTime: "2026-12-01T00:00:00.000Z",
      status: "Running" as const,
      taskQueue: "orders",
      workflowId: "order-num-enum",
      workflowType: "OrderWorkflow",
    };

    const nonDet = buildExecutionDetail({
      execution: baseExecution,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 4,
          eventTime: "2026-12-01T00:00:01.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
          workflowTaskFailedEventAttributes: {
            cause: 24,
            failure: { message: "non-determinism" },
            scheduledEventId: 2,
          },
        },
      ],
    });
    expect(nonDet.workflowTaskFailure?.cause).toBe("NON_DETERMINISTIC_ERROR");
    expect(nonDet.spans.find((s) => s.id === "wft-4")?.label).toBe(
      "Non-Determinism Error",
    );

    const timedOut = buildExecutionDetail({
      execution: baseExecution,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 4,
          eventTime: "2026-12-01T00:00:01.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_TIMED_OUT",
          workflowTaskTimedOutEventAttributes: {
            scheduledEventId: 2,
            timeoutType: 2,
          },
        },
      ],
    });
    expect(timedOut.workflowTaskFailure?.cause).toBe(
      "TIMEOUT_SCHEDULE_TO_START",
    );
    expect(timedOut.workflowTaskFailure?.failure?.timeoutType).toBe(
      "SCHEDULE_TO_START",
    );
  });

  it("does not apply a later pending Workflow Task attempt to recovered historical tasks", () => {
    const detail = buildExecutionDetail({
      execution: {
        durationMs: 8000,
        historyLength: 9,
        historySizeBytes: 512,
        memo: {},
        namespace: "default",
        pendingWorkflowTask: {
          attempt: 4,
          originalScheduledTime: "2026-12-01T00:00:06.000Z",
          state: "Scheduled",
        },
        runId: "run-hist-attempt",
        searchAttributes: {},
        startTime: "2026-12-01T00:00:00.000Z",
        status: "Running",
        taskQueue: "orders",
        workflowId: "order-hist-attempt",
        workflowType: "OrderWorkflow",
      },
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 2,
          eventTime: "2026-12-01T00:00:01.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_SCHEDULED",
          workflowTaskScheduledEventAttributes: { attempt: 1 },
        },
        {
          eventId: 3,
          eventTime: "2026-12-01T00:00:02.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
          workflowTaskFailedEventAttributes: {
            cause: "WORKFLOW_TASK_FAILED_CAUSE_UNHANDLED_COMMAND",
            scheduledEventId: 2,
          },
        },
        {
          eventId: 4,
          eventTime: "2026-12-01T00:00:02.500Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_SCHEDULED",
          workflowTaskScheduledEventAttributes: { attempt: 1 },
        },
        {
          eventId: 5,
          eventTime: "2026-12-01T00:00:03.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
          workflowTaskFailedEventAttributes: {
            cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
            failure: { message: "historical failure A" },
            scheduledEventId: 4,
          },
        },
        {
          eventId: 6,
          eventTime: "2026-12-01T00:00:04.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_COMPLETED",
          workflowTaskCompletedEventAttributes: {},
        },
        {
          eventId: 7,
          eventTime: "2026-12-01T00:00:06.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_SCHEDULED",
          workflowTaskScheduledEventAttributes: { attempt: 1 },
        },
      ],
    });

    // Transient historical UNHANDLED_COMMAND on task A must remain hidden.
    expect(detail.spans.find((s) => s.id === "wft-3")).toBeUndefined();
    // Retained historical failure on task A must not inherit task B's pending attempt 4.
    const historicalSpan = detail.spans.find((s) => s.id === "wft-5");
    expect(historicalSpan).toBeDefined();
    expect(historicalSpan?.attempt).toBeUndefined();
    expect(detail.workflowTaskFailure).toBeUndefined();
  });

  it("omits active workflowTaskFailure on truncated histories unless proven active at the tip", () => {
    const baseExecution = {
      durationMs: 10_000,
      historyLength: 5000,
      historySizeBytes: 100_000,
      memo: {},
      namespace: "default",
      runId: "run-trunc-wft",
      searchAttributes: {},
      startTime: "2026-12-01T00:00:00.000Z",
      status: "Running" as const,
      taskQueue: "orders",
      workflowId: "order-trunc-wft",
      workflowType: "OrderWorkflow",
    };

    // Failure at event 2000 before an unloaded gap (2001..4998) may already have recovered,
    // even when the reverse tail was loaded.
    const beforeGap = buildExecutionDetail({
      execution: baseExecution,
      historyTailIncluded: true,
      historyTruncated: true,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 2000,
          eventTime: "2026-12-01T00:00:02.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
          workflowTaskFailedEventAttributes: {
            cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
            failure: { message: "possibly recovered in gap" },
            scheduledEventId: 1998,
          },
        },
        {
          eventId: 4999,
          eventTime: "2026-12-01T00:00:08.000Z",
          eventType: "EVENT_TYPE_TIMER_STARTED",
          timerStartedEventAttributes: { startToFireTimeout: "60s" },
        },
        {
          eventId: 5000,
          eventTime: "2026-12-01T00:00:09.000Z",
          eventType: "EVENT_TYPE_TIMER_FIRED",
          timerFiredEventAttributes: { startedEventId: 4999 },
        },
      ],
    });
    expect(beforeGap.workflowTaskFailure).toBeUndefined();
    expect(beforeGap.spans.some((s) => s.id === "wft-2000")).toBe(true);

    // Tail read failed (historyTailIncluded is false/omitted): omit current diagnostic even if
    // an earlier Describe reported historyLength === 2000 before recovery happened in the suffix.
    const missingTailStaleDescribe = buildExecutionDetail({
      execution: { ...baseExecution, historyLength: 2000 },
      historyTailIncluded: false,
      historyTruncated: true,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 2000,
          eventTime: "2026-12-01T00:00:02.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
          workflowTaskFailedEventAttributes: {
            cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
            failure: { message: "tail missing" },
            scheduledEventId: 1998,
          },
        },
      ],
    });
    expect(missingTailStaleDescribe.workflowTaskFailure).toBeUndefined();
    expect(
      missingTailStaleDescribe.spans.some((s) => s.id === "wft-2000"),
    ).toBe(true);

    // Failure in the contiguous tail at the tip is proven unresolved when tail coverage is explicit,
    // even if Describe had reported an earlier historyLength.
    const atTip = buildExecutionDetail({
      execution: { ...baseExecution, historyLength: 2000 },
      historyTailIncluded: true,
      historyTruncated: true,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 4999,
          eventTime: "2026-12-01T00:00:08.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_SCHEDULED",
          workflowTaskScheduledEventAttributes: { attempt: 1 },
        },
        {
          eventId: 5000,
          eventTime: "2026-12-01T00:00:09.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
          workflowTaskFailedEventAttributes: {
            cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
            failure: { message: "failing at tip" },
            scheduledEventId: 4999,
          },
        },
      ],
    });
    expect(atTip.historyTailIncluded).toBe(true);
    expect(atTip.workflowTaskFailure?.eventId).toBe(5000);
    expect(atTip.workflowTaskFailure?.cause).toBe("NON_DETERMINISTIC_ERROR");
  });

  it("does not report previousBuildId across an unloaded history gap, but uses completions in the loaded tail", () => {
    const baseExecution = {
      durationMs: 10_000,
      historyLength: 5000,
      historySizeBytes: 100_000,
      memo: {},
      namespace: "default",
      runId: "run-trunc-drift",
      searchAttributes: {},
      startTime: "2026-12-01T00:00:00.000Z",
      status: "Running" as const,
      taskQueue: "orders",
      workflowId: "order-trunc-drift",
      workflowType: "OrderWorkflow",
    };

    // Head completed on build-a, omitted interval may have completed on build-b,
    // and tail failed on build-b: must NOT report previousBuildId: "build-a".
    const acrossGap = buildExecutionDetail({
      execution: baseExecution,
      historyTailIncluded: true,
      historyTruncated: true,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 2,
          eventTime: "2026-12-01T00:00:01.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_COMPLETED",
          workflowTaskCompletedEventAttributes: {
            workerVersion: { buildId: "build-a" },
          },
        },
        {
          eventId: 4999,
          eventTime: "2026-12-01T00:00:08.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_SCHEDULED",
          workflowTaskScheduledEventAttributes: { attempt: 1 },
        },
        {
          eventId: 5000,
          eventTime: "2026-12-01T00:00:09.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
          workflowTaskFailedEventAttributes: {
            cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
            failure: { message: "failing in tail" },
            scheduledEventId: 4999,
            workerVersion: { buildId: "build-b" },
          },
        },
      ],
    });
    expect(acrossGap.workflowTaskFailure).toBeDefined();
    expect(acrossGap.workflowTaskFailure?.workerBuildId).toBe("build-b");
    expect(acrossGap.workflowTaskFailure?.previousBuildId).toBeUndefined();

    // A completion in the same contiguous tail DOES supply previousBuildId.
    const inTail = buildExecutionDetail({
      execution: baseExecution,
      historyTailIncluded: true,
      historyTruncated: true,
      rawEvents: [
        {
          eventId: 1,
          eventTime: "2026-12-01T00:00:00.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_STARTED",
          workflowExecutionStartedEventAttributes: {},
        },
        {
          eventId: 2,
          eventTime: "2026-12-01T00:00:01.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_COMPLETED",
          workflowTaskCompletedEventAttributes: {
            workerVersion: { buildId: "build-a" },
          },
        },
        {
          eventId: 4998,
          eventTime: "2026-12-01T00:00:07.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_COMPLETED",
          workflowTaskCompletedEventAttributes: {
            workerVersion: { buildId: "build-b" },
          },
        },
        {
          eventId: 4999,
          eventTime: "2026-12-01T00:00:08.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_SCHEDULED",
          workflowTaskScheduledEventAttributes: { attempt: 1 },
        },
        {
          eventId: 5000,
          eventTime: "2026-12-01T00:00:09.000Z",
          eventType: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
          workflowTaskFailedEventAttributes: {
            cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
            failure: { message: "drifted in tail" },
            scheduledEventId: 4999,
            workerVersion: { buildId: "build-c" },
          },
        },
      ],
    });
    expect(inTail.workflowTaskFailure).toMatchObject({
      eventId: 5000,
      previousBuildId: "build-b",
      workerBuildId: "build-c",
    });
  });
});
