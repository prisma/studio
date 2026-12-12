import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TemporalExecutionDetail } from "@/data/temporal";

import { TemporalExecutionDebugger } from "./TemporalExecutionDebugger";

const detailMock = vi.fn<() => Record<string, unknown>>();
const metadataMock = vi.fn<(args: unknown) => Record<string, unknown>>(
  () => ({}),
);
const idle = { isPending: false, mutateAsync: vi.fn() };

vi.mock("@/ui/hooks/use-temporal", () => ({
  temporalFullHistoryUrl: (args: {
    baseUrl: string;
    namespace: string;
    runId: string;
    workflowId: string;
  }) =>
    `${args.baseUrl}/v1/namespaces/${args.namespace}/workflows/${args.workflowId}/runs/${args.runId}/history.json`,
  useTemporalActions: () => ({
    activityOperation: idle,
    cancelWorkflow: idle,
    queryWorkflow: idle,
    resetStickyTaskQueue: idle,
    resetWorkflow: idle,
    setWorkflowPaused: idle,
    signalWorkflow: idle,
    terminateWorkflow: idle,
    updateWorkflow: idle,
  }),
  useTemporalCapabilities: () => ({ data: undefined }),
  useTemporalWorkflowCounts: () => ({}),
  useTemporalWorkflowDetail: () => detailMock(),
  useTemporalWorkflowDetails: () => [],
  useTemporalWorkflowMetadata: (args: unknown) => metadataMock(args),
  useTemporalTypeMap: () => ({}),
  useTemporalWorkflows: () => ({}),
  useTemporalWorkflowStack: () => ({}),
}));

vi.mock("@/ui/hooks/use-navigation", () => ({
  createUrl: () => "#",
  useNavigation: () => ({
    createUrl: () => "#",
    setTemporalEventParam: vi.fn(),
    setTemporalRunParam: vi.fn(),
    setTemporalWfParam: vi.fn(),
    temporalEventParam: null,
    temporalFollowParam: null,
  }),
}));

vi.mock("@/ui/hooks/use-introspection", () => ({
  useIntrospection: () => ({
    data: undefined,
    hasResolvedIntrospection: false,
    isFetching: false,
  }),
}));

vi.mock("@/ui/hooks/use-streams", () => ({
  useStreams: () => ({ streams: [] }),
}));

vi.mock("@/ui/hooks/use-ui-state", async () => {
  const { useState } = await import("react");

  return {
    useUiState: <T,>(_key: string, initial: T) => {
      const [value, setValue] = useState(initial);

      return [value, setValue, vi.fn()];
    },
  };
});

vi.mock("../../context", () => ({
  useStudio: () => ({
    hasDatabase: false,
    isNavigationOpen: true,
    toggleNavigation: vi.fn(),
  }),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function detailOf(workflowId: string, runId: string): TemporalExecutionDetail {
  return {
    chain: {},
    execution: {
      durationMs: 1_000,
      historyLength: 3,
      historySizeBytes: 100,
      memo: {},
      namespace: "default",
      runId,
      searchAttributes: {},
      startTime: "2026-11-22T10:00:00.000Z",
      status: "Running",
      taskQueue: "billing",
      workflowId,
      workflowType: `typeOf-${workflowId}`,
    },
    rawEvents: [],
    rawHistoryJson: { events: [] },
    spans: [],
    totalDurationMs: 1_000,
  };
}

const mountedRoots: Root[] = [];

function render(workflowId: string, runId?: string) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mountedRoots.push(root);

  act(() => {
    root.render(
      <TemporalExecutionDebugger
        followMode="paused"
        namespace="default"
        onClone={vi.fn()}
        onFollowModeChange={vi.fn()}
        onOpenExecution={vi.fn()}
        runId={runId}
        workflowId={workflowId}
      />,
    );
  });

  return { container };
}

describe("TemporalExecutionDebugger", () => {
  afterEach(() => {
    while (mountedRoots.length > 0) {
      const root = mountedRoots.pop()!;
      act(() => root.unmount());
    }
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    metadataMock.mockReturnValue({});
  });

  it("shows the run it was asked for", () => {
    detailMock.mockReturnValue({ data: detailOf("order-2", "run-2") });

    const { container } = render("order-2");

    expect(container.textContent).toContain("Run run-2");
    expect(
      container.querySelector('[data-testid="temporal-back-to-grid"]'),
    ).toBeNull();
  });

  it("shows the summary, the last details, the outcome and the facts only on the status, not as bars", () => {
    const detail = detailOf("order-2", "run-2");

    detail.execution.status = "Completed";
    detail.execution.closeTime = "2026-11-22T10:00:01.000Z";
    detail.summary = "Charge the order";
    detail.result = { charged: true };
    detailMock.mockReturnValue({ data: detail });
    metadataMock.mockReturnValue({
      data: { currentDetails: "Charged 3 items" },
    });

    const { container } = render("order-2");

    expect(container.textContent).not.toContain("Charge the order");
    expect(container.textContent).not.toContain("Namespace");
    expect(
      container.querySelector('[data-testid="temporal-debugger-summary"]'),
    ).toBeNull();

    const status = container.querySelector<HTMLButtonElement>(
      '[data-testid="temporal-run-status"]',
    )!;

    expect(status.textContent).toContain("Completed");
    expect(status.textContent).toContain("1.00s");

    act(() => {
      status.focus();
    });

    const card = document.querySelector(
      '[data-testid="temporal-run-status-card"]',
    )!;

    expect(card.textContent).toContain("Charge the order");
    expect(card.textContent).toContain("Last reported: Charged 3 items");
    expect(card.textContent).toContain('Result: {"charged":true}');
    expect(card.textContent).toContain("typeOf-order-2");
    expect(card.textContent).toContain("billing");
    expect(card.textContent).toContain("3 events");
  });

  it("keeps the loaded run on screen when a refresh fails", () => {
    detailMock.mockReturnValue({
      data: detailOf("order-2", "run-2"),
      error: new Error("14 UNAVAILABLE: connection lost"),
      isError: true,
    });

    const { container } = render("order-2");

    expect(container.textContent).toContain("Run run-2");
    expect(
      container.querySelector('[data-testid="temporal-refresh-error"]')!
        .textContent,
    ).toContain("14 UNAVAILABLE: connection lost");
    expect(
      container.querySelector('[data-testid="temporal-load-error"]'),
    ).toBeNull();
  });

  it("says that the run could not load when the first request fails, with a way to Workflows", () => {
    detailMock.mockReturnValue({
      error: new Error("workflow not found for ID: order-2"),
      isError: true,
    });

    const { container } = render("order-2");
    const error = container.querySelector(
      '[data-testid="temporal-load-error"]',
    )!;

    expect(error.textContent).toContain("Could not load this run");
    expect(error.textContent).toContain("workflow not found for ID: order-2");
    expect(error.querySelector("a")!.textContent).toBe("Open Workflows");
    expect(container.querySelector("h1")!.textContent).toContain("order-2");
  });

  it("says that a closed run had no input and recorded no span, without 'undefined' or 'yet'", () => {
    const detail = detailOf("order-2", "run-2");

    detail.execution.status = "Terminated";
    detailMock.mockReturnValue({ data: detail });

    const { container } = render("order-2");

    expect(container.textContent).not.toContain("undefined");
    expect(container.textContent).not.toContain("yet");
    expect(container.textContent).toContain(
      "This run was started with no input.",
    );
  });

  it("does not show or query the run shown before while another run loads", () => {
    // The query still holds the previous run as placeholder data.
    detailMock.mockReturnValue({
      data: detailOf("sub-1", "run-1"),
      isFetching: true,
    });

    const { container } = render("order-2");

    expect(container.textContent).not.toContain("typeOf-sub-1");
    expect(metadataMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: false, runId: undefined }),
    );
  });

  it("does not show or query an earlier run of the same workflow when pinned to another runId", () => {
    detailMock.mockReturnValue({
      data: detailOf("order-2", "run-1"),
      isFetching: true,
    });

    const { container } = render("order-2", "run-2");

    expect(container.textContent).not.toContain("Run run-1");
    expect(metadataMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: false, runId: undefined }),
    );
  });

  it("keeps the step the user moved to when switching between Grouped Spans and Raw Events", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const detail = detailOf("order-2", "run-2");
    const span = (id: number, label: string) => ({
      closedEventId: id + 2,
      durationMs: 10,
      eventIds: [id, id + 1, id + 2],
      id: `span-${id}`,
      kind: "activity" as const,
      label,
      startedEventId: id,
      startOffsetMs: 0,
      status: "completed" as const,
      timestamp: "2026-11-22T10:00:00.000Z",
    });
    const event = (eventId: number) => ({
      attributes: {},
      eventId,
      eventTime: "2026-11-22T10:00:00.000Z",
      eventType: "ActivityTaskScheduled",
      offsetMs: 0,
    });

    detail.spans = [span(5, "chargeCard"), span(9, "shipOrder")];
    detail.rawEvents = [5, 6, 7, 8, 9, 10, 11].map(event);
    detailMock.mockReturnValue({ data: detail });

    const { container } = render("order-2");
    const press = (label: string) =>
      act(() =>
        container
          .querySelector<HTMLElement>(`[aria-label="${label}"]`)!
          .click(),
      );
    const marked = (selector: string) =>
      [...container.querySelectorAll<HTMLElement>(selector)]
        .filter((row) => row.className.includes("var(--prism-cyan-500)"))
        .map((row) => row.dataset.temporalSpan ?? row.dataset.temporalEvent);

    press("Previous step");
    expect(
      container.querySelector('[data-testid="temporal-run-stepper-place"]')!
        .textContent,
    ).toBe("Step 2 of 2");
    expect(marked("[data-temporal-span]")).toEqual(["span-9"]);

    act(() =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent?.startsWith("Raw Events"))!
        .click(),
    );
    expect(marked("[data-temporal-event]")).toEqual(["9", "10", "11"]);

    press("Previous step");
    expect(marked("[data-temporal-event]")).toEqual(["5", "6", "7"]);
  });

  it("closes and opens the side panel from the header", () => {
    detailMock.mockReturnValue({ data: detailOf("order-2", "run-2") });

    const { container } = render("order-2");
    const toggle = () =>
      container.querySelector<HTMLButtonElement>(
        '[data-testid="temporal-inspector-toggle"]',
      )!;

    expect(container.querySelector("#temporal-inspector")).not.toBeNull();
    expect(toggle().getAttribute("aria-label")).toBe("Close the side panel");

    act(() => toggle().click());
    expect(container.querySelector("#temporal-inspector")).toBeNull();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");

    act(() => toggle().click());
    expect(container.querySelector("#temporal-inspector")).not.toBeNull();
  });

  it("surfaces Workflow Task Failure callout with Build ID drift and unlocks Compare on Completed runs without calling metadata", () => {
    const detail = detailOf("order-drift", "run-drift");
    detail.execution.status = "Completed";
    detail.execution.closeTime = "2026-11-22T10:01:00.000Z";
    detail.input = { order: { customerId: "cust_deep_search_99" } };
    detail.workflowTaskFailure = {
      cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
      eventId: 12,
      eventTime: "2026-11-22T10:00:30.000Z",
      failure: {
        message: "history mismatch at eventId=7",
        stackTrace: "",
      },
      previousBuildId: "v1.0.0",
      referencedEventId: 7,
      workerBuildId: "v2.0.0",
    };
    detail.rawEvents = [
      {
        attributes: {},
        eventId: 7,
        eventTime: "2026-11-22T10:00:10.000Z",
        eventType: "ActivityTaskScheduled",
        offsetMs: 100,
      },
    ];
    detailMock.mockReturnValue({ data: detail });

    const { container } = render("order-drift");

    // Metadata query must be disabled on closed runs so workers are never stormed.
    expect(metadataMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: false }),
    );

    // Workflow Task Failure callout and Build ID drift badge are shown.
    const wftCallout = container.querySelector(
      '[data-testid="temporal-wft-failure-callout"]',
    );
    expect(wftCallout).not.toBeNull();
    expect(wftCallout!.textContent).toContain(
      "Non-deterministic workflow replay",
    );
    expect(
      container.querySelector('[data-testid="temporal-build-drift-badge"]')!
        .textContent,
    ).toContain("v1.0.0 → v2.0.0");

    // Compare tab is unlocked for Completed runs too.
    const compareBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Compare",
    );
    expect(compareBtn).toBeDefined();

    // In-run search finds nested workflow payload values.
    const searchInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search run history and payloads"]',
    )!;
    expect(searchInput).not.toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )?.set?.call(searchInput, "cust_deep_search_99");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(
      container.querySelector('[data-testid="temporal-history-search-count"]')!
        .textContent,
    ).toBe("1/1");
  });

  it("dismisses error banners per instance, reappears on new errors, and shows +N more for multiple retrying activities", () => {
    const detail = detailOf("order-multi", "run-multi");
    detail.workflowTaskFailure = {
      cause: "NON_DETERMINISTIC_ERROR",
      eventId: 12,
      eventTime: "2026-11-22T10:00:30.000Z",
      failure: {
        message: "history mismatch at eventId=7",
        stackTrace: "",
      },
    };
    detail.execution.pendingActivities = [
      {
        activityId: "act-1",
        activityType: "chargeCard",
        attempt: 2,
        lastFailure: { message: "gateway timeout", stackTrace: "" },
        maximumAttempts: 5,
        state: "Scheduled",
      },
      {
        activityId: "act-2",
        activityType: "syncErp",
        attempt: 3,
        lastFailure: { message: "503 unavailable", stackTrace: "" },
        maximumAttempts: 5,
        state: "Scheduled",
      },
    ];
    detailMock.mockReturnValue({ data: detail });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const rerender = () =>
      act(() => {
        root.render(
          <TemporalExecutionDebugger
            followMode="paused"
            namespace="default"
            onClone={vi.fn()}
            onFollowModeChange={vi.fn()}
            onOpenExecution={vi.fn()}
            workflowId="order-multi"
          />,
        );
      });

    rerender();

    // Unprefixed cause normalizes cleanly and open runs say "Workflow Task Blocked".
    const wftBanner = container.querySelector(
      '[data-testid="temporal-wft-failure-callout"]',
    )!;
    expect(wftBanner.textContent).toContain(
      "Workflow Task Blocked · Non-deterministic workflow replay",
    );

    // Multiple retrying activities show a "+1 more" indicator.
    const retryBanner = container.querySelector(
      '[data-testid="temporal-retry-callout"]',
    )!;
    expect(retryBanner.textContent).toContain("+1 more");

    // Dismissing both banners hides them.
    act(() => {
      container
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Dismiss Workflow Task banner"]',
        )!
        .click();
      container
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Dismiss retrying activity banner"]',
        )!
        .click();
    });
    expect(
      container.querySelector('[data-testid="temporal-wft-failure-callout"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="temporal-retry-callout"]'),
    ).toBeNull();

    // When a newer WFT failure or newer retry attempt arrives, the banners reappear.
    const nextDetail = detailOf("order-multi", "run-multi");
    nextDetail.workflowTaskFailure = {
      cause: "NON_DETERMINISTIC_ERROR",
      eventId: 18,
      eventTime: "2026-11-22T10:01:00.000Z",
      failure: { message: "second mismatch", stackTrace: "" },
    };
    nextDetail.execution.pendingActivities = [
      {
        activityId: "act-1",
        activityType: "chargeCard",
        attempt: 3,
        lastFailure: { message: "gateway timeout", stackTrace: "" },
        maximumAttempts: 5,
        state: "Scheduled",
      },
    ];
    detailMock.mockReturnValue({ data: nextDetail });
    rerender();

    expect(
      container.querySelector('[data-testid="temporal-wft-failure-callout"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="temporal-retry-callout"]'),
    ).not.toBeNull();

    act(() => root.unmount());
  });
});
