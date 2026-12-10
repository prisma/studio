import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LARGE_PASTE_CELL_COUNT,
  usePasteConfirmation,
} from "./use-paste-confirmation";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = "";
});

function renderHarness(apply: (changes: number[]) => void) {
  let latest: ReturnType<typeof usePasteConfirmation<number>> | undefined;

  function Harness() {
    latest = usePasteConfirmation(apply);
    return null;
  }

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(<Harness />);
  });

  return {
    get: () => latest!,
    cleanup: () => act(() => root.unmount()),
  };
}

const cells = (count: number) => Array.from({ length: count }, (_, i) => i);

describe("usePasteConfirmation", () => {
  it("applies small pastes straight away", () => {
    const apply = vi.fn();
    const harness = renderHarness(apply);

    act(() => harness.get().request(cells(LARGE_PASTE_CELL_COUNT)));

    expect(apply).toHaveBeenCalledWith(cells(LARGE_PASTE_CELL_COUNT));
    expect(harness.get().isOpen).toBe(false);

    harness.cleanup();
  });

  it("asks before a paste that changes more than the limit, and applies only on confirm", () => {
    const apply = vi.fn();
    const harness = renderHarness(apply);

    act(() => harness.get().request(cells(108)));

    expect(apply).not.toHaveBeenCalled();
    expect(harness.get().isOpen).toBe(true);
    expect(harness.get().prompt).toBe("Paste into 108 cells?");

    act(() => harness.get().confirm());

    expect(apply).toHaveBeenCalledWith(cells(108));
    expect(harness.get().isOpen).toBe(false);

    harness.cleanup();
  });

  it("drops the paste when cancelled", () => {
    const apply = vi.fn();
    const harness = renderHarness(apply);

    act(() => harness.get().request(cells(30)));
    act(() => harness.get().cancel());

    expect(apply).not.toHaveBeenCalled();
    expect(harness.get().isOpen).toBe(false);

    harness.cleanup();
  });
});
