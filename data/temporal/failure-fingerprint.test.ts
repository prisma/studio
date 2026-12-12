import { describe, expect, it } from "vitest";

import {
  clusterAttentionItems,
  fingerprintFailure,
  normalizeFailureMessage,
} from "./failure-fingerprint";
import type { TemporalAttentionItem } from "./types";

describe("failure-fingerprint", () => {
  it("normalizes UUIDs, timestamps, IPs, hex hashes, and numeric IDs", () => {
    expect(
      normalizeFailureMessage(
        "Order 991234 failed for user 550e8400-e29b-41d4-a716-446655440000 at 2026-12-01T10:20:30Z on 10.0.1.42:8080",
      ),
    ).toBe("Order <n> failed for user <uuid> at <ts> on <addr>");
  });

  it("clusters identical root-cause failures across multiple runs", () => {
    const mkItem = (idx: number, orderNum: number): TemporalAttentionItem => ({
      activityType: "chargeCard",
      detail: `Attempt 3 · Stripe 503 for order ${orderNum}`,
      failure: {
        message: "Activity failed",
        cause: {
          message: `Stripe 503 for order ${orderNum}`,
          stackTrace:
            "ApplicationFailure: Stripe 503\n    at chargeCard (/app/src/activities/stripe.ts:48:11)",
          type: "StripeUnavailableError",
        },
      },
      kind: "failed",
      runId: `run-${idx}`,
      since: `2026-12-01T00:0${idx}:00.000Z`,
      startTime: `2026-12-01T00:0${idx}:00.000Z`,
      status: "Failed",
      taskQueue: "payments",
      workflowId: `order-${orderNum}`,
      workflowType: "OrderWorkflow",
    });

    const other: TemporalAttentionItem = {
      detail: "Timed out after 60s",
      failure: { message: "Inventory lock expired", type: "InventoryError" },
      kind: "failed",
      runId: "run-99",
      since: "2026-12-01T00:05:00.000Z",
      startTime: "2026-12-01T00:05:00.000Z",
      status: "Failed",
      taskQueue: "payments",
      workflowId: "order-777",
      workflowType: "OrderWorkflow",
    };

    const clusters = clusterAttentionItems([
      mkItem(1, 1001),
      mkItem(2, 1002),
      other,
      mkItem(3, 1003),
    ]);

    expect(clusters).toHaveLength(2);
    expect(clusters[0]!.count).toBe(3);
    expect(clusters[0]!.originFrame).toBe(
      "activities/stripe.ts:48 (chargeCard)",
    );
    expect(clusters[0]!.sampleItem.runId).toBe("run-3");
    expect(clusters[1]!.count).toBe(1);
    expect(clusters[1]!.label).toContain("InventoryError");

    const fp = fingerprintFailure({
      activityType: "chargeCard",
      failure: mkItem(1, 1001).failure,
      kind: "failed",
      workflowType: "OrderWorkflow",
    });
    expect(fp.originFrame).toBe("activities/stripe.ts:48 (chargeCard)");
  });

  it("counts distinct runIds when one run has multiple retrying activities with the same fingerprint", () => {
    const base: Omit<TemporalAttentionItem, "activityId"> = {
      activityType: "chargeCard",
      attempt: 3,
      detail: "Attempt 3 · Stripe 503",
      failure: {
        message: "Stripe 503",
        type: "StripeUnavailableError",
      },
      kind: "activity-retrying",
      runId: "run-shared",
      since: "2026-12-01T00:01:00.000Z",
      startTime: "2026-12-01T00:00:00.000Z",
      status: "Running",
      taskQueue: "payments",
      workflowId: "order-1",
      workflowType: "OrderWorkflow",
    };

    const clusters = clusterAttentionItems([
      { ...base, activityId: "act-1" },
      { ...base, activityId: "act-2" },
    ]);

    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.count).toBe(1);
    expect(clusters[0]!.itemCount).toBe(2);
    expect(clusters[0]!.items).toHaveLength(2);
  });

  it("keeps workflowType and activityType separate in fingerprint keys even when names contain delimiters", () => {
    const sharedFailure = {
      message: "Card declined",
      type: "PaymentError",
    };

    const fpA = fingerprintFailure({
      activityType: "Charge",
      failure: sharedFailure,
      kind: "failed",
      workflowType: "Billing:Nightly",
    });
    const fpB = fingerprintFailure({
      activityType: "Nightly:Charge",
      failure: sharedFailure,
      kind: "failed",
      workflowType: "Billing",
    });
    const fpC = fingerprintFailure({
      failure: sharedFailure,
      kind: "failed",
      workflowType: "Billing:Charge",
    });
    const fpD = fingerprintFailure({
      activityType: "Charge",
      failure: sharedFailure,
      kind: "failed",
      workflowType: "Billing",
    });
    const fpADuplicate = fingerprintFailure({
      activityType: "Charge",
      failure: { message: "Card declined", type: "PaymentError" },
      kind: "failed",
      workflowType: "Billing:Nightly",
    });

    expect(new Set([fpA.key, fpB.key, fpC.key, fpD.key]).size).toBe(4);
    expect(fpA.key).toBe(fpADuplicate.key);

    const mkRun = (
      runId: string,
      workflowType: string,
      activityType?: string,
    ): TemporalAttentionItem => ({
      ...(activityType ? { activityType } : {}),
      detail: "Card declined",
      failure: sharedFailure,
      kind: "failed",
      runId,
      since: "2026-12-01T00:01:00.000Z",
      startTime: "2026-12-01T00:00:00.000Z",
      status: "Failed",
      taskQueue: "payments",
      workflowId: `wf-${runId}`,
      workflowType,
    });

    const clusters = clusterAttentionItems([
      mkRun("run-1", "Billing:Nightly", "Charge"),
      mkRun("run-2", "Billing", "Nightly:Charge"),
      mkRun("run-3", "Billing:Nightly", "Charge"),
    ]);

    expect(clusters).toHaveLength(2);
    expect(clusters[0]!.workflowType).toBe("Billing:Nightly");
    expect(clusters[0]!.activityType).toBe("Charge");
    expect(clusters[0]!.count).toBe(2);
    expect(clusters[1]!.workflowType).toBe("Billing");
    expect(clusters[1]!.activityType).toBe("Nightly:Charge");
    expect(clusters[1]!.count).toBe(1);
  });
});
