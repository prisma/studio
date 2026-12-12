import { type ChildProcess, execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as proto from "@temporalio/proto";

import { decodePayloads } from "../../data/temporal/history-grouping";
import { ensurePortAvailable } from "./startup-diagnostics";
import { encodeJsonPayloads, TemporalGrpcBffClient } from "./temporal-bff";

const ws = proto.temporal.api.workflowservice.v1;
const enums = proto.temporal.api.enums.v1;
const ADMIN_KEY_MINT_TIMEOUT_MS = 5_000;

function sec(seconds: number) {
  return proto.google.protobuf.Duration.fromObject({ seconds });
}

export interface DemoTemporalRuntime {
  address: string;
  adminUrl?: string;
  client: TemporalGrpcBffClient;
  cleanup: () => Promise<void>;
  mode: "external" | "local";
}

export interface StartDemoTemporalRuntimeOptions {
  /** When false, only connect to an explicitly configured external server. */
  allowLocal?: boolean;
}

function findLocalTemporalNextBinary(): string | null {
  const candidates = [
    process.env.STUDIO_TEMPORAL_BIN,
    path.join(
      os.homedir(),
      ".prisma-composer",
      "runtimes",
      "temporal",
      "stn-0.1.0-3eed2002-1",
      `${process.platform}-${process.arch}`,
      "bin",
      "slate-temporal-next",
    ),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function waitForReadyz(
  adminUrl: string,
  child: ChildProcess,
  spawnErrorPromise: Promise<never>,
): Promise<void> {
  const deadline = Date.now() + 15_000;
  let aborted = false;

  const pollPromise = (async () => {
    while (!aborted && Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `slate-temporal-next exited early with ${
            child.exitCode !== null
              ? `code ${child.exitCode}`
              : `signal ${child.signalCode}`
          }`,
        );
      }
      try {
        const res = await fetch(`${adminUrl}/readyz`, {
          signal: AbortSignal.timeout(1000),
        });
        if (res.ok) return;
      } catch {
        // retry
      }
      if (aborted) return;
      await sleep(50);
    }
    if (!aborted) {
      throw new Error(
        `slate-temporal-next did not become ready at ${adminUrl}/readyz`,
      );
    }
  })();
  // Avoid an unhandled rejection if spawnErrorPromise wins the race first.
  pollPromise.catch(() => {});

  try {
    await Promise.race([pollPromise, spawnErrorPromise]);
  } finally {
    aborted = true;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Lightweight pure-gRPC Temporal worker for the demo server (no native worker
 * bridge required). Executes ChargeOrder, MoneyTransfer, SubscriptionRenewal,
 * and arbitrary user-started workflows live against either slate-temporal-next
 * or temporal server start-dev.
 */
function startDemoTemporalWorker(
  client: TemporalGrpcBffClient,
  namespace: string,
  taskQueues: string[],
): () => void {
  let stopped = false;

  const processWorkflowTask = async (
    task: proto.temporal.api.workflowservice.v1.IPollWorkflowTaskQueueResponse,
  ) => {
    if (!task.taskToken || task.taskToken.length === 0) return;

    const wfType = task.workflowType?.name ?? "CustomWorkflow";
    const wfId = task.workflowExecution?.workflowId ?? "";
    const events: proto.temporal.api.history.v1.IHistoryEvent[] = [
      ...(task.history?.events ?? []),
    ];

    let nextPageToken: Uint8Array | undefined =
      task.nextPageToken && task.nextPageToken.length > 0
        ? task.nextPageToken
        : undefined;

    if (nextPageToken) {
      try {
        while (nextPageToken) {
          const page: proto.temporal.api.workflowservice.v1.GetWorkflowExecutionHistoryResponse =
            await client.unary(
              "GetWorkflowExecutionHistory",
              ws.GetWorkflowExecutionHistoryRequest,
              ws.GetWorkflowExecutionHistoryResponse,
              {
                execution: {
                  ...(task.workflowExecution?.runId
                    ? { runId: task.workflowExecution.runId }
                    : {}),
                  workflowId: wfId,
                },
                namespace,
                nextPageToken,
              },
            );
          if (page.history?.events?.length) {
            events.push(...page.history.events);
          }
          const next =
            page.nextPageToken && page.nextPageToken.length > 0
              ? page.nextPageToken
              : undefined;
          if (
            next &&
            Buffer.compare(Buffer.from(next), Buffer.from(nextPageToken)) === 0
          ) {
            throw new Error("History pagination token did not advance");
          }
          nextPageToken = next;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (task.query) {
          await client.unary(
            "RespondQueryTaskCompleted",
            ws.RespondQueryTaskCompletedRequest,
            ws.RespondQueryTaskCompletedResponse,
            {
              completedType: enums.QueryResultType.QUERY_RESULT_TYPE_FAILED,
              errorMessage: message,
              namespace,
              taskToken: task.taskToken,
            },
          );
        } else {
          await client.unary(
            "RespondWorkflowTaskFailed",
            ws.RespondWorkflowTaskFailedRequest,
            ws.RespondWorkflowTaskFailedResponse,
            {
              cause:
                enums.WorkflowTaskFailedCause
                  .WORKFLOW_TASK_FAILED_CAUSE_WORKFLOW_WORKER_UNHANDLED_FAILURE,
              failure: {
                message,
                source: "studio-demo-worker",
              },
              identity: "studio-demo-worker",
              namespace,
              taskToken: task.taskToken,
            },
          );
        }
        return;
      }
    }

    let input: Record<string, unknown> = {};
    let cancelRequested = false;
    let workflowTerminalState:
      | "canceled"
      | "completed"
      | "failed"
      | "terminated"
      | "timed_out"
      | null = null;
    const completedActivities = new Map<string, unknown>();
    const failedActivities = new Map<
      string,
      {
        failure?: proto.temporal.api.failure.v1.IFailure | null;
        message: string;
      }
    >();
    const activityAttempts = new Map<string, number>();
    const scheduledActivities = new Set<string>();
    const firedTimers = new Set<string>();
    const startedTimers = new Set<string>();
    const signals: Array<{ args: unknown; name: string }> = [];

    for (const evt of events) {
      if (evt.workflowExecutionStartedEventAttributes) {
        const decoded = decodePayloads(
          evt.workflowExecutionStartedEventAttributes.input as never,
        );
        if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
          input = decoded as Record<string, unknown>;
        } else if (decoded !== undefined) {
          input = { value: decoded };
        }
      } else if (evt.workflowExecutionCancelRequestedEventAttributes) {
        cancelRequested = true;
      } else if (evt.activityTaskScheduledEventAttributes) {
        const actId = evt.activityTaskScheduledEventAttributes.activityId ?? "";
        scheduledActivities.add(actId);
      } else if (evt.activityTaskStartedEventAttributes) {
        const schedId = Number(
          evt.activityTaskStartedEventAttributes.scheduledEventId ?? 0,
        );
        const schedEvt = events.find((e) => Number(e.eventId) === schedId);
        const actId =
          schedEvt?.activityTaskScheduledEventAttributes?.activityId ??
          String(schedId);
        const attempt = evt.activityTaskStartedEventAttributes.attempt;
        if (typeof attempt === "number" && attempt > 0) {
          activityAttempts.set(actId, attempt);
        }
      } else if (evt.activityTaskCompletedEventAttributes) {
        const schedId = Number(
          evt.activityTaskCompletedEventAttributes.scheduledEventId ?? 0,
        );
        const schedEvt = events.find((e) => Number(e.eventId) === schedId);
        const actId =
          schedEvt?.activityTaskScheduledEventAttributes?.activityId ??
          String(schedId);
        completedActivities.set(
          actId,
          decodePayloads(
            evt.activityTaskCompletedEventAttributes.result as never,
          ),
        );
      } else if (evt.activityTaskFailedEventAttributes) {
        const schedId = Number(
          evt.activityTaskFailedEventAttributes.scheduledEventId ?? 0,
        );
        const schedEvt = events.find((e) => Number(e.eventId) === schedId);
        const actId =
          schedEvt?.activityTaskScheduledEventAttributes?.activityId ??
          String(schedId);
        const failure = evt.activityTaskFailedEventAttributes.failure;
        failedActivities.set(actId, {
          failure,
          message: failure?.message || "Activity failed",
        });
      } else if (evt.activityTaskTimedOutEventAttributes) {
        const schedId = Number(
          evt.activityTaskTimedOutEventAttributes.scheduledEventId ?? 0,
        );
        const schedEvt = events.find((e) => Number(e.eventId) === schedId);
        const actId =
          schedEvt?.activityTaskScheduledEventAttributes?.activityId ??
          String(schedId);
        const failure = evt.activityTaskTimedOutEventAttributes.failure;
        const timeoutType = failure?.timeoutFailureInfo?.timeoutType;
        const timeoutTypeName =
          timeoutType != null &&
          timeoutType !== enums.TimeoutType.TIMEOUT_TYPE_UNSPECIFIED
            ? enums.TimeoutType[timeoutType]
            : undefined;
        const message =
          failure?.message ||
          (timeoutTypeName
            ? `Activity timed out (${timeoutTypeName})`
            : "Activity timed out");
        failedActivities.set(actId, {
          failure: failure
            ? { ...failure, message }
            : {
                message,
                timeoutFailureInfo: {
                  timeoutType:
                    timeoutType ??
                    enums.TimeoutType.TIMEOUT_TYPE_SCHEDULE_TO_CLOSE,
                },
              },
          message,
        });
      } else if (evt.timerStartedEventAttributes) {
        startedTimers.add(evt.timerStartedEventAttributes.timerId ?? "");
      } else if (evt.timerFiredEventAttributes) {
        const startedId = Number(
          evt.timerFiredEventAttributes.startedEventId ?? 0,
        );
        const startEvt = events.find((e) => Number(e.eventId) === startedId);
        firedTimers.add(
          startEvt?.timerStartedEventAttributes?.timerId ?? String(startedId),
        );
      } else if (evt.workflowExecutionSignaledEventAttributes) {
        signals.push({
          args: decodePayloads(
            evt.workflowExecutionSignaledEventAttributes.input as never,
          ),
          name: evt.workflowExecutionSignaledEventAttributes.signalName ?? "",
        });
      } else if (evt.workflowExecutionCompletedEventAttributes) {
        workflowTerminalState = "completed";
      } else if (evt.workflowExecutionFailedEventAttributes) {
        workflowTerminalState = "failed";
      } else if (evt.workflowExecutionCanceledEventAttributes) {
        workflowTerminalState = "canceled";
      } else if (evt.workflowExecutionTerminatedEventAttributes) {
        workflowTerminalState = "terminated";
      } else if (evt.workflowExecutionTimedOutEventAttributes) {
        workflowTerminalState = "timed_out";
      }
    }

    const evaluateQuery = (qName: string): unknown => {
      if (qName === "__temporal_workflow_metadata") {
        const phase =
          workflowTerminalState === "completed"
            ? "Completed"
            : workflowTerminalState === "failed"
              ? "Failed"
              : workflowTerminalState === "canceled"
                ? "Canceled"
                : workflowTerminalState === "terminated"
                  ? "Terminated"
                  : workflowTerminalState === "timed_out"
                    ? "Timed Out"
                    : completedActivities.has("deposit")
                      ? "Completed"
                      : failedActivities.has("deposit")
                        ? "Failed"
                        : scheduledActivities.has("deposit")
                          ? "Retrying depositFunds after withdrawFunds"
                          : startedTimers.has("fraudHoldTimer")
                            ? "Waiting on fraudHoldTimer"
                            : "Running withdrawFunds";

        if (wfType === "MoneyTransfer") {
          return {
            currentDetails: `Phase: ${phase}`,
            definition: {
              queryDefinitions: [
                {
                  description:
                    "Returns current phase, withdrawal status, and retry state.",
                  name: "transferStatus",
                },
              ],
              signalDefinitions: [
                {
                  description:
                    "Approve deposit manually and complete the transfer.",
                  name: "approveDeposit",
                },
                {
                  description: "Skip remaining deposit retries and settle now.",
                  name: "skipRetry",
                },
              ],
              type: wfType,
              updateDefinitions: [],
            },
          };
        }
        if (wfType === "SubscriptionRenewal") {
          return {
            currentDetails: startedTimers.has("renewalWindow")
              ? "Waiting for renewalWindow timer or renewNow signal."
              : "Starting renewal cycle.",
            definition: {
              queryDefinitions: [
                {
                  description:
                    "Returns subscription input and received signals.",
                  name: "renewalStatus",
                },
              ],
              signalDefinitions: [
                {
                  description:
                    "Trigger renewal immediately without waiting for the timer.",
                  name: "renewNow",
                },
              ],
              type: wfType,
              updateDefinitions: [],
            },
          };
        }
        if (wfType === "ChargeOrder") {
          return {
            currentDetails: completedActivities.has("issueReceipt")
              ? "Receipt issued."
              : failedActivities.has("chargeCard")
                ? "Card charge failed."
                : "Processing order charge.",
            definition: {
              queryDefinitions: [
                {
                  description: "Returns completed order steps and input.",
                  name: "orderStatus",
                },
              ],
              signalDefinitions: [],
              type: wfType,
              updateDefinitions: [],
            },
          };
        }
        return {
          definition: {
            queryDefinitions: [],
            signalDefinitions: [],
            type: wfType,
            updateDefinitions: [],
          },
        };
      }
      if (qName === "__stack_trace") {
        return wfType === "MoneyTransfer"
          ? `at depositFunds (activities/banking.ts:42:9)\nat MoneyTransfer (workflows/moneyTransfer.ts:31:16)`
          : wfType === "SubscriptionRenewal"
            ? `at sleep("renewalWindow") (workflows/subscriptionRenewal.ts:18:10)\nat SubscriptionRenewal (workflows/subscriptionRenewal.ts:12:5)`
            : `at ${wfType} (workflows/${wfType}.ts:1:1)`;
      }

      if (wfType === "MoneyTransfer") {
        const depositAttempts = activityAttempts.get("deposit");
        return {
          ...(depositAttempts !== undefined
            ? { attempts: depositAttempts }
            : {}),
          depositApprovedBySignal: signals.some(
            (s) => s.name === "approveDeposit" || s.name === "skipRetry",
          ),
          fraudHoldCleared: firedTimers.has("fraudHoldTimer"),
          phase:
            workflowTerminalState ??
            (completedActivities.has("deposit")
              ? "completed"
              : failedActivities.has("deposit")
                ? "failed"
                : scheduledActivities.has("deposit")
                  ? "depositing"
                  : startedTimers.has("fraudHoldTimer")
                    ? "fraud_hold"
                    : "withdrawing"),
          query: qName,
          refundable: completedActivities.has("withdraw"),
          withdrawn: completedActivities.has("withdraw"),
        };
      }

      return {
        completedSteps: Array.from(completedActivities.keys()),
        input,
        query: qName,
        signalsReceived: signals.map((s) => s.name),
        workflowId: wfId,
        workflowType: wfType,
      };
    };

    // Legacy query-only task (QueryWorkflow)
    if (task.query) {
      const answer = evaluateQuery(task.query.queryType ?? "");

      await client.unary(
        "RespondQueryTaskCompleted",
        ws.RespondQueryTaskCompletedRequest,
        ws.RespondQueryTaskCompletedResponse,
        {
          completedType: enums.QueryResultType.QUERY_RESULT_TYPE_ANSWERED,
          namespace,
          queryResult: encodeJsonPayloads([answer]),
          taskToken: task.taskToken,
        },
      );
      return;
    }

    const commands: proto.temporal.api.command.v1.ICommand[] = [];
    const queueName = task.workflowExecutionTaskQueue?.name || "billing";

    if (cancelRequested) {
      commands.push({
        cancelWorkflowExecutionCommandAttributes: {},
        commandType: enums.CommandType.COMMAND_TYPE_CANCEL_WORKFLOW_EXECUTION,
      });
    } else if (wfType === "ChargeOrder") {
      if (!scheduledActivities.has("validateCart")) {
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_SCHEDULE_ACTIVITY_TASK,
          scheduleActivityTaskCommandAttributes: {
            activityId: "validateCart",
            activityType: { name: "validateCart" },
            input: encodeJsonPayloads([input]),
            scheduleToCloseTimeout: sec(30),
            startToCloseTimeout: sec(10),
            taskQueue: { name: queueName },
          },
        });
      } else if (failedActivities.has("validateCart")) {
        const validateFailure = failedActivities.get("validateCart")!;
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_FAIL_WORKFLOW_EXECUTION,
          failWorkflowExecutionCommandAttributes: {
            failure: validateFailure.failure
              ? {
                  ...validateFailure.failure,
                  message: validateFailure.message,
                  source: validateFailure.failure.source || "billing-worker",
                }
              : {
                  message: validateFailure.message,
                  source: "billing-worker",
                },
          },
        });
      } else if (
        completedActivities.has("validateCart") &&
        !scheduledActivities.has("chargeCard")
      ) {
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_SCHEDULE_ACTIVITY_TASK,
          scheduleActivityTaskCommandAttributes: {
            activityId: "chargeCard",
            activityType: { name: "chargeCard" },
            input: encodeJsonPayloads([{ ...input, workflowId: wfId }]),
            retryPolicy: { maximumAttempts: 2 },
            scheduleToCloseTimeout: sec(30),
            startToCloseTimeout: sec(10),
            taskQueue: { name: queueName },
          },
        });
      } else if (failedActivities.has("chargeCard")) {
        const chargeFailure = failedActivities.get("chargeCard")!;
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_FAIL_WORKFLOW_EXECUTION,
          failWorkflowExecutionCommandAttributes: {
            failure: chargeFailure.failure?.timeoutFailureInfo
              ? {
                  ...chargeFailure.failure,
                  message: chargeFailure.message,
                  source: chargeFailure.failure.source || "billing-worker",
                }
              : {
                  applicationFailureInfo: {
                    nonRetryable: true,
                    type: "StripeCardDeclined",
                  },
                  message: chargeFailure.message,
                  source: "billing-worker",
                  stackTrace:
                    "at chargeCard (activities/stripe.ts:48:11)\nat ChargeOrder (workflows/chargeOrder.ts:24:18)",
                },
          },
        });
      } else if (
        completedActivities.has("chargeCard") &&
        !scheduledActivities.has("issueReceipt")
      ) {
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_SCHEDULE_ACTIVITY_TASK,
          scheduleActivityTaskCommandAttributes: {
            activityId: "issueReceipt",
            activityType: { name: "issueReceipt" },
            input: encodeJsonPayloads([
              { charge: completedActivities.get("chargeCard"), ...input },
            ]),
            scheduleToCloseTimeout: sec(30),
            startToCloseTimeout: sec(10),
            taskQueue: { name: queueName },
          },
        });
      } else if (failedActivities.has("issueReceipt")) {
        const receiptFailure = failedActivities.get("issueReceipt")!;
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_FAIL_WORKFLOW_EXECUTION,
          failWorkflowExecutionCommandAttributes: {
            failure: receiptFailure.failure
              ? {
                  ...receiptFailure.failure,
                  message: receiptFailure.message,
                  source: receiptFailure.failure.source || "billing-worker",
                }
              : {
                  message: receiptFailure.message,
                  source: "billing-worker",
                },
          },
        });
      } else if (completedActivities.has("issueReceipt")) {
        commands.push({
          commandType:
            enums.CommandType.COMMAND_TYPE_COMPLETE_WORKFLOW_EXECUTION,
          completeWorkflowExecutionCommandAttributes: {
            result: encodeJsonPayloads([
              {
                charged: true,
                orderId: input.orderId ?? wfId,
                receipt: completedActivities.get("issueReceipt"),
              },
            ]),
          },
        });
      }
    } else if (wfType === "MoneyTransfer") {
      const skipRequested = signals.some(
        (s) => s.name === "approveDeposit" || s.name === "skipRetry",
      );
      if (!scheduledActivities.has("withdraw")) {
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_SCHEDULE_ACTIVITY_TASK,
          scheduleActivityTaskCommandAttributes: {
            activityId: "withdraw",
            activityType: { name: "withdrawFunds" },
            input: encodeJsonPayloads([input]),
            scheduleToCloseTimeout: sec(30),
            startToCloseTimeout: sec(10),
            taskQueue: { name: queueName },
          },
        });
      } else if (failedActivities.has("withdraw")) {
        const withdrawFailure = failedActivities.get("withdraw")!;
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_FAIL_WORKFLOW_EXECUTION,
          failWorkflowExecutionCommandAttributes: {
            failure: withdrawFailure.failure
              ? {
                  ...withdrawFailure.failure,
                  message: withdrawFailure.message,
                  source: withdrawFailure.failure.source || "bank-connector",
                }
              : {
                  message: withdrawFailure.message,
                  source: "bank-connector",
                },
          },
        });
      } else if (
        completedActivities.has("withdraw") &&
        !startedTimers.has("fraudHoldTimer")
      ) {
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_START_TIMER,
          startTimerCommandAttributes: {
            startToFireTimeout: sec(1),
            timerId: "fraudHoldTimer",
          },
        });
      } else if (completedActivities.has("deposit")) {
        commands.push({
          commandType:
            enums.CommandType.COMMAND_TYPE_COMPLETE_WORKFLOW_EXECUTION,
          completeWorkflowExecutionCommandAttributes: {
            result: encodeJsonPayloads([
              {
                deposit: completedActivities.get("deposit"),
                settled: true,
                transferId: wfId,
              },
            ]),
          },
        });
      } else if (
        skipRequested &&
        completedActivities.has("withdraw") &&
        firedTimers.has("fraudHoldTimer")
      ) {
        commands.push({
          commandType:
            enums.CommandType.COMMAND_TYPE_COMPLETE_WORKFLOW_EXECUTION,
          completeWorkflowExecutionCommandAttributes: {
            result: encodeJsonPayloads([
              { completedViaSignal: true, transferId: wfId },
            ]),
          },
        });
      } else if (
        firedTimers.has("fraudHoldTimer") &&
        !scheduledActivities.has("deposit")
      ) {
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_SCHEDULE_ACTIVITY_TASK,
          scheduleActivityTaskCommandAttributes: {
            activityId: "deposit",
            activityType: { name: "depositFunds" },
            input: encodeJsonPayloads([{ ...input, workflowId: wfId }]),
            retryPolicy: {
              backoffCoefficient: 1.5,
              initialInterval: sec(6),
              maximumAttempts: 25,
              maximumInterval: sec(12),
            },
            scheduleToCloseTimeout: sec(3600),
            startToCloseTimeout: sec(10),
            taskQueue: { name: queueName },
          },
        });
      } else if (failedActivities.has("deposit")) {
        const depositFailure = failedActivities.get("deposit")!;
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_FAIL_WORKFLOW_EXECUTION,
          failWorkflowExecutionCommandAttributes: {
            failure: depositFailure.failure
              ? {
                  ...depositFailure.failure,
                  message: depositFailure.message,
                  source: depositFailure.failure.source || "bank-connector",
                }
              : {
                  message: depositFailure.message,
                  source: "bank-connector",
                },
          },
        });
      }
    } else if (wfType === "SubscriptionRenewal") {
      if (
        signals.some((s) => s.name === "renewNow") ||
        firedTimers.has("renewalWindow")
      ) {
        commands.push({
          commandType:
            enums.CommandType.COMMAND_TYPE_COMPLETE_WORKFLOW_EXECUTION,
          completeWorkflowExecutionCommandAttributes: {
            result: encodeJsonPayloads([
              { renewed: true, subscriptionId: wfId },
            ]),
          },
        });
      } else if (!startedTimers.has("renewalWindow")) {
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_START_TIMER,
          startTimerCommandAttributes: {
            startToFireTimeout: sec(1800),
            timerId: "renewalWindow",
          },
        });
      }
    } else {
      // Generic echo workflow for user-started playground tests
      if (!scheduledActivities.has("step1")) {
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_SCHEDULE_ACTIVITY_TASK,
          scheduleActivityTaskCommandAttributes: {
            activityId: "step1",
            activityType: { name: "executeStep" },
            input: encodeJsonPayloads([input]),
            scheduleToCloseTimeout: sec(30),
            startToCloseTimeout: sec(10),
            taskQueue: { name: queueName },
          },
        });
      } else if (completedActivities.has("step1")) {
        commands.push({
          commandType:
            enums.CommandType.COMMAND_TYPE_COMPLETE_WORKFLOW_EXECUTION,
          completeWorkflowExecutionCommandAttributes: {
            result: encodeJsonPayloads([
              {
                echo: input,
                ok: true,
                stepResult: completedActivities.get("step1"),
                workflowType: wfType,
              },
            ]),
          },
        });
      } else if (failedActivities.has("step1")) {
        const stepFailure = failedActivities.get("step1")!;
        commands.push({
          commandType: enums.CommandType.COMMAND_TYPE_FAIL_WORKFLOW_EXECUTION,
          failWorkflowExecutionCommandAttributes: {
            failure: stepFailure.failure
              ? {
                  ...stepFailure.failure,
                  message: stepFailure.message,
                  source: stepFailure.failure.source || "studio-demo-worker",
                }
              : {
                  message: stepFailure.message,
                  source: "studio-demo-worker",
                },
          },
        });
      }
    }

    let queryResults:
      | Record<string, proto.temporal.api.query.v1.IWorkflowQueryResult>
      | undefined;
    if (task.queries && Object.keys(task.queries).length > 0) {
      queryResults = {};
      for (const [queryId, query] of Object.entries(task.queries)) {
        const answer = evaluateQuery(query.queryType ?? "");
        queryResults[queryId] = {
          answer: encodeJsonPayloads([answer]),
          resultType: enums.QueryResultType.QUERY_RESULT_TYPE_ANSWERED,
        };
      }
    }

    await client.unary(
      "RespondWorkflowTaskCompleted",
      ws.RespondWorkflowTaskCompletedRequest,
      ws.RespondWorkflowTaskCompletedResponse,
      {
        commands,
        identity: "studio-demo-worker",
        namespace,
        ...(queryResults ? { queryResults } : {}),
        taskToken: task.taskToken,
      },
    );
  };

  const processActivityTask = async (
    task: proto.temporal.api.workflowservice.v1.IPollActivityTaskQueueResponse,
  ) => {
    if (!task.taskToken || task.taskToken.length === 0) return;

    const actType = task.activityType?.name ?? "executeStep";
    const decoded = decodePayloads(task.input as never);
    const input =
      decoded && typeof decoded === "object" && !Array.isArray(decoded)
        ? (decoded as Record<string, unknown>)
        : {};
    const wfId = String(
      input.workflowId ?? task.workflowExecution?.workflowId ?? "",
    );

    await sleep(60);

    if (
      actType === "chargeCard" &&
      (wfId.includes("fail") ||
        wfId === "ord-8492" ||
        wfId === "ord-8488" ||
        input.simulateDecline === true) &&
      !wfId.includes("retry")
    ) {
      await client.unary(
        "RespondActivityTaskFailed",
        ws.RespondActivityTaskFailedRequest,
        ws.RespondActivityTaskFailedResponse,
        {
          failure: {
            applicationFailureInfo: {
              nonRetryable: true,
              type: "StripeCardDeclined",
            },
            message: "StripeCardDeclined: card_declined (insufficient_funds)",
            source: "stripe-gateway",
            stackTrace: "at chargeCard (activities/stripe.ts:48:11)",
          },
          identity: "studio-demo-worker",
          namespace,
          taskToken: task.taskToken,
        },
      );
      return;
    }

    if (actType === "depositFunds" && input.simulateBankOutage === true) {
      await client.unary(
        "RespondActivityTaskFailed",
        ws.RespondActivityTaskFailedRequest,
        ws.RespondActivityTaskFailedResponse,
        {
          failure: {
            applicationFailureInfo: {
              nonRetryable: false,
              type: "BankGateway503",
            },
            message: "BankGateway503: upstream settlement service unavailable",
            source: "bank-connector",
            stackTrace: "at depositFunds (activities/bank.ts:91:15)",
          },
          identity: "studio-demo-worker",
          namespace,
          taskToken: task.taskToken,
        },
      );
      return;
    }

    const resultByActivity: Record<string, unknown> = {
      chargeCard: {
        amountCents: input.amountCents ?? 4900,
        chargeId: `ch_${wfId.replace(/[^a-z0-9]/gi, "").slice(-6) || "demo"}`,
        status: "succeeded",
      },
      depositFunds: {
        depositedAt: new Date().toISOString(),
        reference: `dep_${wfId}`,
      },
      executeStep: {
        executedAt: new Date().toISOString(),
        worker: "studio-demo-worker",
      },
      issueReceipt: {
        receiptId: `rcpt_${wfId}`,
        sentTo: input.email ?? "customer@acme.dev",
      },
      validateCart: {
        items: 3,
        valid: true,
      },
      withdrawFunds: {
        fromAccount: input.from ?? "acct_checking_01",
        withdrawnCents: input.amountCents ?? 25_000,
      },
    };

    await client.unary(
      "RespondActivityTaskCompleted",
      ws.RespondActivityTaskCompletedRequest,
      ws.RespondActivityTaskCompletedResponse,
      {
        identity: "studio-demo-worker",
        namespace,
        result: encodeJsonPayloads([
          resultByActivity[actType] ?? { ok: true, actType },
        ]),
        taskToken: task.taskToken,
      },
    );
  };

  for (const queue of taskQueues) {
    void (async () => {
      while (!stopped) {
        try {
          const task = await client.unary(
            "PollWorkflowTaskQueue",
            ws.PollWorkflowTaskQueueRequest,
            ws.PollWorkflowTaskQueueResponse,
            {
              identity: `studio-demo-wf-${queue}`,
              namespace,
              taskQueue: { name: queue },
            },
            15_000,
          );
          if (!stopped && task.taskToken && task.taskToken.length > 0) {
            await processWorkflowTask(task);
          }
        } catch {
          if (!stopped) await sleep(250);
        }
      }
    })();

    void (async () => {
      while (!stopped) {
        try {
          const task = await client.unary(
            "PollActivityTaskQueue",
            ws.PollActivityTaskQueueRequest,
            ws.PollActivityTaskQueueResponse,
            {
              identity: `studio-demo-act-${queue}`,
              namespace,
              taskQueue: { name: queue },
            },
            15_000,
          );
          if (!stopped && task.taskToken && task.taskToken.length > 0) {
            await processActivityTask(task);
          }
        } catch {
          if (!stopped) await sleep(250);
        }
      }
    })();
  }

  return () => {
    stopped = true;
  };
}

async function seedDemoWorkflows(client: TemporalGrpcBffClient): Promise<void> {
  const ns = "default";
  const seeds = [
    {
      args: [{ amountCents: 4900, currency: "USD", orderId: "ord-8491" }],
      memo: { customer: "acme-corp", owner: "billing-team" },
      taskQueue: "billing",
      workflowId: "ord-8491",
      workflowType: "ChargeOrder",
    },
    {
      args: [{ amountCents: 12900, currency: "USD", orderId: "ord-8490" }],
      memo: { customer: "globex", owner: "billing-team" },
      taskQueue: "billing",
      workflowId: "ord-8490",
      workflowType: "ChargeOrder",
    },
    {
      args: [{ amountCents: 4900, currency: "USD", orderId: "ord-8492" }],
      memo: { customer: "initech", owner: "billing-team" },
      taskQueue: "billing",
      workflowId: "ord-8492",
      workflowType: "ChargeOrder",
    },
    {
      args: [{ amountCents: 8900, currency: "USD", orderId: "ord-8488" }],
      memo: { customer: "umbrella", owner: "billing-team" },
      taskQueue: "billing",
      workflowId: "ord-8488",
      workflowType: "ChargeOrder",
    },
    {
      args: [
        {
          amountCents: 25000,
          from: "acct_checking_01",
          simulateBankOutage: true,
          to: "acct_savings_09",
        },
      ],
      memo: { priority: "high", region: "us-east-1" },
      taskQueue: "billing",
      workflowId: "xfer-901",
      workflowType: "MoneyTransfer",
    },
    {
      args: [
        {
          amountCents: 15000,
          from: "acct_ops_02",
          simulateBankOutage: false,
          to: "acct_vendor_14",
        },
      ],
      memo: { priority: "normal" },
      taskQueue: "billing",
      workflowId: "xfer-900",
      workflowType: "MoneyTransfer",
    },
    {
      args: [
        { nextChargeCents: 2900, plan: "pro-monthly", workspaceId: "ws_4401" },
      ],
      memo: { tier: "pro" },
      taskQueue: "default",
      workflowId: "sub-4401",
      workflowType: "SubscriptionRenewal",
    },
    {
      args: [
        {
          nextChargeCents: 9900,
          plan: "scale-monthly",
          workspaceId: "ws_4402",
        },
      ],
      memo: { tier: "scale" },
      taskQueue: "default",
      workflowId: "sub-4402",
      workflowType: "SubscriptionRenewal",
    },
  ];

  for (const s of seeds) {
    try {
      await client.startWorkflow(ns, s);
    } catch {
      // Ignore ALREADY_EXISTS when reconnecting to an external server
    }
  }

  // Wait briefly for activities to complete / enter retry, then terminate sub-4402 so Terminated status is represented
  await sleep(600);
  try {
    await client.terminateWorkflow({
      namespace: ns,
      reason: "Superseded by annual upgrade",
      workflowId: "sub-4402",
    });
  } catch {
    // ignore
  }

  // Seed realistic schedules for the Schedules Workbench
  const schedulesToSeed = [
    {
      args: [
        { amountCents: 19900, currency: "USD", orderId: "reconcile-batch" },
      ],
      intervalSeconds: 900,
      notes: "Reconciles settled Stripe charges every 15 minutes",
      overlapPolicy: "SKIP" as const,
      paused: false,
      scheduleId: "nightly-billing-reconcile",
      taskQueue: "billing",
      workflowIdPrefix: "billing-reconcile",
      workflowType: "ChargeOrder",
    },
    {
      args: [{ plan: "pro", sweep: true }],
      intervalSeconds: 300,
      notes: "Checks expiring subscriptions and schedules renewal runs",
      overlapPolicy: "BUFFER_ONE" as const,
      paused: false,
      scheduleId: "subscription-renewal-sweep",
      taskQueue: "default",
      workflowIdPrefix: "sub-sweep",
      workflowType: "SubscriptionRenewal",
    },
    {
      args: [
        {
          amountCents: 50000,
          fromAccount: "treasury_main",
          toAccount: "ledger_cold",
        },
      ],
      cronExpression: "0 2 * * 1",
      notes: "Paused for Q4 ledger schema cutover",
      overlapPolicy: "SKIP" as const,
      paused: true,
      scheduleId: "weekly-ledger-export",
      taskQueue: "billing",
      workflowIdPrefix: "ledger-export",
      workflowType: "MoneyTransfer",
    },
  ];

  for (const sched of schedulesToSeed) {
    try {
      await client.createSchedule(ns, sched);
    } catch {
      // ignore if already exists
    }
  }
}

async function mintLocalAdminKey(binPath: string): Promise<{
  adminKey: string;
  adminToken: string;
} | null> {
  return await new Promise((resolve) => {
    let settled = false;
    const finish = (
      result: { adminKey: string; adminToken: string } | null,
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let child: ChildProcess;
    try {
      child = execFile(
        binPath,
        ["admin", "token", "new", "--id", "studio-demo"],
        { encoding: "utf8" },
        (error, stdout) => {
          if (error) {
            finish(null);
            return;
          }
          const tokenMatch = stdout.match(/^token:\s*(\S+)/m);
          const keyMatch = stdout.match(/^admin-key:\s*(\S+)/m);
          if (tokenMatch?.[1] && keyMatch?.[1]) {
            finish({ adminKey: keyMatch[1], adminToken: tokenMatch[1] });
            return;
          }
          finish(null);
        },
      );
    } catch {
      resolve(null);
      return;
    }

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore if already exited
      }
      finish(null);
    }, ADMIN_KEY_MINT_TIMEOUT_MS);

    child.once("error", () => {
      finish(null);
    });
  });
}

export async function startDemoTemporalRuntime(
  options: StartDemoTemporalRuntimeOptions = {},
): Promise<DemoTemporalRuntime | null> {
  const externalAddress = process.env.STUDIO_TEMPORAL_ADDRESS?.trim();
  if (externalAddress) {
    const client = new TemporalGrpcBffClient({
      address: externalAddress,
      adminToken: process.env.STUDIO_TEMPORAL_ADMIN_TOKEN,
      adminUrl: process.env.STUDIO_TEMPORAL_ADMIN_URL,
      apiKey: process.env.STUDIO_TEMPORAL_API_KEY,
      ...(process.env.STUDIO_TEMPORAL_CODEC_ENDPOINT
        ? {
            codec: {
              authorization: process.env.STUDIO_TEMPORAL_CODEC_AUTH,
              encodeOutgoing: process.env.STUDIO_TEMPORAL_CODEC_ENCODE !== "0",
              endpoint: process.env.STUDIO_TEMPORAL_CODEC_ENDPOINT,
            },
          }
        : {}),
      tls: process.env.STUDIO_TEMPORAL_TLS === "1",
    });
    return {
      address: externalAddress,
      adminUrl: process.env.STUDIO_TEMPORAL_ADMIN_URL,
      cleanup: () => {
        client.close();
        return Promise.resolve();
      },
      client,
      mode: "external",
    };
  }

  if (
    options.allowLocal === false ||
    process.env.STUDIO_TEMPORAL_DISABLED === "1"
  ) {
    return null;
  }

  const binPath = findLocalTemporalNextBinary();
  if (!binPath) {
    return null;
  }

  const grpcPort = Number.parseInt(
    process.env.STUDIO_TEMPORAL_PORT ?? "17233",
    10,
  );
  const adminPort = Number.parseInt(
    process.env.STUDIO_TEMPORAL_ADMIN_PORT ?? "17243",
    10,
  );

  if (grpcPort === adminPort) {
    throw new Error(
      `Local Temporal gRPC port and admin port cannot both be ${grpcPort}. Set STUDIO_TEMPORAL_PORT and STUDIO_TEMPORAL_ADMIN_PORT to distinct ports.`,
    );
  }

  await Promise.all([
    ensurePortAvailable({
      envVar: "STUDIO_TEMPORAL_PORT",
      port: grpcPort,
      serviceName: "Local Temporal gRPC server",
    }),
    ensurePortAvailable({
      envVar: "STUDIO_TEMPORAL_ADMIN_PORT",
      port: adminPort,
      serviceName: "Local Temporal admin server",
    }),
  ]);

  const address = `127.0.0.1:${grpcPort}`;
  const adminUrl = `http://127.0.0.1:${adminPort}`;
  const minted = await mintLocalAdminKey(binPath);

  const serveArgs = [
    "serve",
    "--listen",
    address,
    "--admin-listen",
    `127.0.0.1:${adminPort}`,
    "--insecure-local",
    "--shards",
    "1",
    "--store",
    "memory",
    "--namespace",
    "default",
    "--namespace",
    "staging",
  ];
  if (minted) {
    serveArgs.push("--admin-key", minted.adminKey);
  }

  const child = spawn(binPath, serveArgs, { stdio: "ignore" });

  let childExited = false;
  let rejectSpawnError: ((error: Error) => void) | null = null;
  const spawnErrorPromise = new Promise<never>((_, reject) => {
    rejectSpawnError = reject;
  });
  // Avoid unhandled rejection if spawn emits error after startup already completed.
  spawnErrorPromise.catch(() => {});

  const childExitPromise = new Promise<void>((resolve) => {
    const markDone = () => {
      childExited = true;
      resolve();
    };
    child.once("exit", markDone);
    child.once("error", (error: Error) => {
      markDone();
      rejectSpawnError?.(error);
    });
  });

  const stopChild = async () => {
    if (!childExited && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGTERM");
      } catch {
        // Child may have exited before kill() was delivered.
      }
      const forceKillTimer = setTimeout(() => {
        if (
          !childExited &&
          child.exitCode === null &&
          child.signalCode === null
        ) {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }, 3_000);
      try {
        await childExitPromise;
      } finally {
        clearTimeout(forceKillTimer);
      }
      return;
    }

    await childExitPromise;
  };

  let client: TemporalGrpcBffClient | null = null;
  let stopWorker: (() => void) | null = null;

  try {
    await waitForReadyz(adminUrl, child, spawnErrorPromise);

    client = new TemporalGrpcBffClient({
      address,
      adminToken: minted?.adminToken,
      adminUrl,
    });
    stopWorker = startDemoTemporalWorker(client, "default", [
      "billing",
      "default",
    ]);
    await seedDemoWorkflows(client);
    if (childExited || child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Local Temporal server exited during demo seeding.");
    }
  } catch (error) {
    stopWorker?.();
    client?.close();
    if (!childExited && child.exitCode === null && child.signalCode === null) {
      await stopChild();
    }
    throw error;
  }

  const activeClient = client;
  const activeStopWorker = stopWorker;

  return {
    address,
    adminUrl,
    cleanup: async () => {
      activeStopWorker();
      activeClient.close();
      await stopChild();
    },
    client: activeClient,
    mode: "local",
  };
}
