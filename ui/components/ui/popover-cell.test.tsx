import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PopoverCell,
  PopoverCellContent,
  PopoverCellTrigger,
  usePopoverActions,
} from "./popover-cell";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => {
  document.body.innerHTML = "";
  delete document.body.dataset.studioSuppressCellOpenUntil;
});

describe("PopoverCell", () => {
  it("opens on regular primary click", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <PopoverCell>
          <PopoverCellTrigger>open</PopoverCellTrigger>
          <PopoverCellContent>
            <div data-testid="popover-content">content</div>
          </PopoverCellContent>
        </PopoverCell>,
      );
    });

    const trigger = container.querySelector("button");

    if (!(trigger instanceof HTMLButtonElement)) {
      throw new Error("Could not find popover trigger");
    }

    act(() => {
      trigger.click();
    });

    await flushMicrotasks();

    expect(
      document.querySelector('[data-testid="popover-content"]'),
    ).not.toBeNull();

    act(() => {
      root.unmount();
    });
  });

  it("does not open when copy-action suppression window is active", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    document.body.dataset.studioSuppressCellOpenUntil = String(
      Date.now() + 5000,
    );

    act(() => {
      root.render(
        <PopoverCell>
          <PopoverCellTrigger>open</PopoverCellTrigger>
          <PopoverCellContent>
            <div data-testid="popover-content">content</div>
          </PopoverCellContent>
        </PopoverCell>,
      );
    });

    const trigger = container.querySelector("button");

    if (!(trigger instanceof HTMLButtonElement)) {
      throw new Error("Could not find popover trigger");
    }

    act(() => {
      trigger.click();
    });

    await flushMicrotasks();

    expect(
      document.querySelector('[data-testid="popover-content"]'),
    ).toBeNull();

    delete document.body.dataset.studioSuppressCellOpenUntil;

    act(() => {
      root.unmount();
    });
  });

  it("does not commit the edit when Escape cancels it", async () => {
    const onSave = vi.fn(() => true);

    function Editor() {
      const [value, setValue] = useState("changed");
      const { handleKeyDown } = usePopoverActions({ onSave });

      return (
        <input
          data-testid="editor"
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={handleKeyDown}
          value={value}
        />
      );
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <PopoverCell open onOpenChange={() => {}}>
          <PopoverCellTrigger>open</PopoverCellTrigger>
          <PopoverCellContent>
            <Editor />
          </PopoverCellContent>
        </PopoverCell>,
      );
    });
    await flushMicrotasks();

    const input = document.querySelector('[data-testid="editor"]');

    if (!(input instanceof HTMLInputElement)) {
      throw new Error("Could not find the editor input");
    }

    act(() => {
      input.focus();
    });

    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Escape",
        }),
      );
    });
    await flushMicrotasks();

    expect(onSave).not.toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
  });
});
