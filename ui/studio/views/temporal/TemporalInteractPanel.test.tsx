import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TemporalInteractPanel } from "./TemporalInteractPanel";

const uiStateStore = new Map<string, unknown>();

const queryWorkflow = vi.fn().mockResolvedValue({
  durationMs: 12,
  result: { ok: true },
});
const signalWorkflow = vi.fn().mockResolvedValue({ ok: true });
const updateWorkflow = vi.fn().mockResolvedValue({
  durationMs: 15,
  outcome: "completed",
  result: { ok: true },
  updateId: "u1",
});

vi.mock("@/ui/studio/context", () => ({
  useStudio: () => ({ temporalUrl: "http://localhost:4000/temporal" }),
}));

vi.mock("@/ui/hooks/use-temporal", () => ({
  useTemporalActions: () => ({
    queryWorkflow: { mutateAsync: queryWorkflow },
    signalWorkflow: { mutateAsync: signalWorkflow },
    updateWorkflow: { mutateAsync: updateWorkflow },
  }),
  useTemporalWorkflowMetadata: () => ({
    data: { queries: [], signals: [], updates: [] },
    isError: false,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/ui/hooks/use-ui-state", async () => {
  const React = await import("react");
  return {
    useUiState: <T,>(key: string, initial: T) => {
      const [state, setState] = React.useState<T>(() =>
        uiStateStore.has(key) ? (uiStateStore.get(key) as T) : initial,
      );
      const setShared = React.useCallback(
        (updater: T | ((prev: T) => T)) => {
          setState((prev) => {
            const next =
              typeof updater === "function"
                ? (updater as (prev: T) => T)(prev)
                : updater;
            uiStateStore.set(key, next);
            return next;
          });
        },
        [key],
      );
      return [state, setShared, vi.fn()] as const;
    },
  };
});

vi.mock("./TemporalJsonEditor", () => ({
  TemporalJsonEditor: (props: {
    ariaLabel?: string;
    ariaLabelledBy?: string;
    id: string;
    onChange: (value: string) => void;
    value: string;
  }) => (
    <textarea
      aria-label={props.ariaLabel}
      aria-labelledby={props.ariaLabelledBy}
      id={props.id}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
    />
  ),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("TemporalInteractPanel", () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    uiStateStore.clear();
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("hides Signal and Update controls in the custom form on closed runs", () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    act(() => {
      root!.render(
        <TemporalInteractPanel
          isRunning={false}
          namespace="default"
          runId="run-1"
          spans={[]}
          workflowId="ord-1"
          workflowType="ChargeOrder"
        />,
      );
    });

    expect(container.textContent).toContain("This run is closed.");
    expect(
      container.querySelector('[aria-label="Interaction type"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="temporal-interact-submit"]')!
        .textContent,
    ).toContain("Run Query");
  });

  it("remembers custom interactions per workflow type", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    act(() => {
      root!.render(
        <TemporalInteractPanel
          isRunning={true}
          namespace="default"
          runId="run-1"
          spans={[]}
          workflowId="xfer-1"
          workflowType="MoneyTransfer"
        />,
      );
    });

    const input = container.querySelector<HTMLInputElement>(
      "#temporal-interact-name",
    )!;
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!;

    act(() => {
      descriptor.set!.call(input, "transferStatus");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="temporal-interact-submit"]',
        )!
        .click();
      await Promise.resolve();
    });

    expect(queryWorkflow).toHaveBeenCalledWith({
      args: [],
      queryType: "transferStatus",
      runId: "run-1",
      workflowId: "xfer-1",
    });
    expect(
      container.querySelector('[data-testid="temporal-interact-recent"]')!
        .textContent,
    ).toContain("transferStatus");

    // Switching to another workflow type must not show MoneyTransfer's recents.
    act(() => {
      root!.render(
        <TemporalInteractPanel
          isRunning={true}
          namespace="default"
          runId="run-2"
          spans={[]}
          workflowId="ord-2"
          workflowType="ChargeOrder"
        />,
      );
    });

    expect(
      container.querySelector('[data-testid="temporal-interact-recent"]'),
    ).toBeNull();

    // Switching back restores MoneyTransfer's recent entry.
    act(() => {
      root!.render(
        <TemporalInteractPanel
          isRunning={true}
          namespace="default"
          runId="run-1"
          spans={[]}
          workflowId="xfer-1"
          workflowType="MoneyTransfer"
        />,
      );
    });

    expect(
      container.querySelector('[data-testid="temporal-interact-recent"]')!
        .textContent,
    ).toContain("transferStatus");
  });
});
