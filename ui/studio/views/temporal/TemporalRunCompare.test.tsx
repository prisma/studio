import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TemporalExecutionDetail } from "@/data/temporal";

import { TemporalRunCompare } from "./TemporalRunCompare";

const baselineDetailMock = vi.fn<() => TemporalExecutionDetail | undefined>();

vi.mock("@/ui/hooks/use-temporal", () => ({
  useTemporalWorkflowDetail: () => ({
    data: baselineDetailMock(),
    error: null,
    isError: false,
    isLoading: false,
    refetch: vi.fn(),
  }),
  useTemporalWorkflows: () => ({
    data: { executions: [] },
    isLoading: false,
  }),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function makeDetail(args: {
  amount: number;
  previousRunId?: string;
  runId: string;
}): TemporalExecutionDetail {
  return {
    chain: {
      previousRunId: args.previousRunId,
    },
    execution: {
      durationMs: 1_000,
      historyLength: 5,
      historySizeBytes: 512,
      memo: {},
      namespace: "default",
      pendingActivities: [],
      pendingChildren: [],
      runId: args.runId,
      searchAttributes: {},
      startTime: "2026-11-22T10:00:00.000Z",
      status: "Completed",
      taskQueue: "orders",
      workflowId: "order-1",
      workflowType: "OrderWorkflow",
    },
    historyTruncated: false,
    input: { orderId: "ord-1" },
    rawEvents: [],
    rawHistoryJson: { events: [] },
    result: { ok: true },
    spans: [
      {
        closedEventId: 5,
        durationMs: 250,
        eventIds: [4, 5],
        id: "span-charge",
        input: { amount: args.amount },
        kind: "activity",
        label: "chargeCard",
        output: { receipt: `rcpt-${args.amount}` },
        startedEventId: 4,
        startOffsetMs: 100,
        status: "completed",
        timestamp: "2026-11-22T10:00:00.100Z",
      },
    ],
    totalDurationMs: 1_000,
  };
}

describe("TemporalRunCompare step-diff controls", () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
    baselineDetailMock.mockReset();
  });

  it("renders both step-diff toggles with shared Button focus styles and synced aria-expanded state", () => {
    const current = makeDetail({
      amount: 200,
      previousRunId: "run-baseline",
      runId: "run-current",
    });
    const baseline = makeDetail({
      amount: 100,
      runId: "run-baseline",
    });
    baselineDetailMock.mockReturnValue(baseline);

    act(() => {
      root.render(
        <TemporalRunCompare
          detail={current}
          namespace="default"
          onOpenExecution={vi.fn()}
        />,
      );
    });

    const chevronButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Inspect step 1 payload diffs"]',
    );
    const badgeButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("diff"),
    );

    expect(chevronButton).not.toBeNull();
    expect(badgeButton).not.toBeUndefined();
    expect(chevronButton!.className).toContain("focus-visible:ring-2");
    expect(badgeButton!.className).toContain("focus-visible:ring-2");
    expect(chevronButton!.getAttribute("aria-expanded")).toBe("false");
    expect(badgeButton!.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("Step Input Diff");

    // Clicking the outline diff button expands the step diff and updates both aria-expanded attributes.
    act(() => {
      badgeButton!.click();
    });
    expect(chevronButton!.getAttribute("aria-expanded")).toBe("true");
    expect(badgeButton!.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Step Input Diff");

    // Clicking the ghost chevron button collapses it again.
    act(() => {
      chevronButton!.click();
    });
    expect(chevronButton!.getAttribute("aria-expanded")).toBe("false");
    expect(badgeButton!.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("Step Input Diff");
  });
});
