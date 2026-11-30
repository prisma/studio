import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SqlEditorPanel } from "./SqlEditorPanel";

const uiState = vi.hoisted(() => ({
  calls: [] as unknown[][],
  setValue: vi.fn(),
  value: null as number | null,
}));

vi.mock("../../../hooks/use-ui-state", () => ({
  useUiState: (...args: unknown[]) => {
    uiState.calls.push(args);
    return [uiState.value, uiState.setValue, vi.fn()];
  },
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function pointerEvent(type: string, clientY: number, pointerId = 1) {
  const event = new MouseEvent(type, {
    bubbles: true,
    button: 0,
    cancelable: true,
    clientY,
  });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  return event;
}

function renderPanel() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <SqlEditorPanel>
        <textarea />
      </SqlEditorPanel>,
    );
  });

  const panel = container.querySelector<HTMLElement>(
    '[data-testid="sql-editor-panel"]',
  )!;
  const handle = container.querySelector<HTMLElement>(
    '[data-testid="sql-editor-resize-handle"]',
  )!;

  // The panel may use 70% of its 600px parent, so 420px at most.
  Object.defineProperty(container, "clientHeight", { value: 600 });
  panel.getBoundingClientRect = () =>
    ({ height: Math.min(420, parseFloat(panel.style.height)) }) as DOMRect;

  return {
    cleanup() {
      act(() => root.unmount());
      container.remove();
    },
    dispatch(target: EventTarget, event: Event) {
      act(() => {
        target.dispatchEvent(event);
      });
    },
    handle,
    panel,
  };
}

describe("SqlEditorPanel", () => {
  beforeEach(() => {
    uiState.calls = [];
    uiState.value = null;
    uiState.setValue.mockReset();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("follows the drag and saves the height for the next visit on release", () => {
    const { cleanup, dispatch, handle, panel } = renderPanel();

    expect(uiState.calls[0]).toEqual([
      "sql-editor:height",
      null,
      { persistent: true },
    ]);

    dispatch(handle, pointerEvent("pointerdown", 200));
    dispatch(window, pointerEvent("pointermove", 320));
    expect(panel.style.height).toBe("320px");
    expect(uiState.setValue).not.toHaveBeenCalled();

    dispatch(window, pointerEvent("pointerup", 320));
    expect(uiState.setValue).toHaveBeenCalledExactlyOnceWith(320);

    cleanup();
  });

  it("keeps the dragged height when the browser cancels the drag", () => {
    const { cleanup, dispatch, handle } = renderPanel();

    dispatch(handle, pointerEvent("pointerdown", 200));
    dispatch(window, pointerEvent("pointermove", 260));
    dispatch(window, pointerEvent("pointercancel", 0));
    expect(uiState.setValue).toHaveBeenCalledExactlyOnceWith(260);

    cleanup();
  });

  it("ignores other pointers while dragging", () => {
    const { cleanup, dispatch, handle, panel } = renderPanel();

    dispatch(handle, pointerEvent("pointerdown", 200));
    dispatch(window, pointerEvent("pointermove", 260));
    dispatch(handle, pointerEvent("pointerdown", 210, 2));
    dispatch(window, pointerEvent("pointermove", 400, 2));
    dispatch(window, pointerEvent("pointerup", 400, 2));
    dispatch(window, pointerEvent("pointercancel", 0, 2));
    expect(panel.style.height).toBe("260px");
    expect(uiState.setValue).not.toHaveBeenCalled();

    dispatch(window, pointerEvent("pointermove", 300));
    dispatch(window, pointerEvent("pointerup", 300));
    expect(uiState.setValue).toHaveBeenCalledExactlyOnceWith(300);

    cleanup();
  });

  it("does not save a height when the handle is clicked without dragging", () => {
    const { cleanup, dispatch, handle } = renderPanel();

    dispatch(handle, pointerEvent("pointerdown", 200));
    dispatch(window, pointerEvent("pointerup", 200));
    expect(uiState.setValue).not.toHaveBeenCalled();

    cleanup();
  });

  it("limits the height so the editor and the results both stay usable", () => {
    const { cleanup, dispatch, handle, panel } = renderPanel();

    dispatch(handle, pointerEvent("pointerdown", 200));
    dispatch(window, pointerEvent("pointermove", -500));
    expect(panel.style.height).toBe("96px");
    dispatch(window, pointerEvent("pointermove", 2000));
    expect(panel.style.height).toBe("420px");
    dispatch(window, pointerEvent("pointerup", 2000));
    expect(uiState.setValue).toHaveBeenCalledExactlyOnceWith(420);

    cleanup();
  });

  it("starts from the visible height when a saved height no longer fits", () => {
    uiState.value = 900;
    const { cleanup, dispatch, handle } = renderPanel();

    dispatch(
      handle,
      new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" }),
    );
    expect(uiState.setValue).toHaveBeenCalledExactlyOnceWith(404);

    cleanup();
  });

  it.each([
    ["ArrowUp", 284],
    ["ArrowDown", 316],
    ["Home", 96],
    ["End", 420],
  ])("resizes with %s", (key, expected) => {
    uiState.value = 300;
    const { cleanup, dispatch, handle } = renderPanel();

    dispatch(handle, new KeyboardEvent("keydown", { bubbles: true, key }));
    expect(uiState.setValue).toHaveBeenCalledExactlyOnceWith(expected);

    cleanup();
  });

  it("returns to the default height on double click", () => {
    uiState.value = 300;
    const { cleanup, dispatch, handle } = renderPanel();

    dispatch(handle, new MouseEvent("dblclick", { bubbles: true }));
    expect(uiState.setValue).toHaveBeenCalledExactlyOnceWith(null);

    cleanup();
  });
});
