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
  vi.restoreAllMocks();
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

  async function renderOpenEditor(onSave: () => boolean) {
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
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    const root = createRoot(container);

    act(() => {
      // Kept open even after cancel, so a later outside interaction can still
      // reach the registered commit action.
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

    return {
      input,
      interactOutside: async () => {
        act(() => {
          outside.dispatchEvent(
            new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
          );
        });
        await flushMicrotasks();
      },
      unmount: () => act(() => root.unmount()),
    };
  }

  it("commits a changed edit when interacting outside the editor", async () => {
    const onSave = vi.fn(() => true);
    const editor = await renderOpenEditor(onSave);

    await editor.interactOutside();

    expect(onSave).toHaveBeenCalledTimes(1);
    editor.unmount();
  });

  it("does not commit after Escape cancels, even if an outside interaction follows", async () => {
    const onSave = vi.fn(() => true);
    const editor = await renderOpenEditor(onSave);

    act(() => {
      editor.input.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Escape",
        }),
      );
    });
    await editor.interactOutside();

    expect(onSave).not.toHaveBeenCalled();
    editor.unmount();
  });

  it("leaves focus where saving moved it instead of blurring it", async () => {
    // Saving closes the table view's editor synchronously, and that hands
    // focus back to the grid. The follow-up blur must not undo that, or
    // keyboard focus lands on <body> and typing no longer reaches the grid.
    const grid = document.createElement("div");
    grid.tabIndex = 0;
    document.body.appendChild(grid);
    const onSave = vi.fn(() => {
      grid.focus();
      return true;
    });
    const editor = await renderOpenEditor(onSave);

    act(() => {
      editor.input.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
        }),
      );
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(grid);
    editor.unmount();
  });

  it("still blurs the editor input when saving leaves focus on it", async () => {
    const onSave = vi.fn(() => true);
    const editor = await renderOpenEditor(onSave);

    act(() => {
      editor.input.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
        }),
      );
    });

    expect(document.activeElement).not.toBe(editor.input);
    editor.unmount();
  });

  async function renderKeyboardEditor(actions: {
    onNavigate?: (
      direction: "down" | "left" | "right" | "shift-tab" | "tab" | "up",
    ) => void;
    onSave: () => boolean | "block";
  }) {
    function Editor() {
      const { handleKeyDown } = usePopoverActions(actions);

      return <input data-testid="editor" onKeyDown={handleKeyDown} />;
    }

    const openChanges: boolean[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <PopoverCell
          open
          onOpenChange={(open) => {
            openChanges.push(open);
          }}
        >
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

    return {
      input,
      openChanges,
      pressKey(
        key: string,
        modifiers: {
          isComposing?: boolean;
          keyCode?: number;
          shiftKey?: boolean;
        } = {},
      ) {
        let defaultPrevented = false;

        act(() => {
          const event = new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            key,
            ...modifiers,
          });

          input.dispatchEvent(event);
          defaultPrevented = event.defaultPrevented;
        });

        return defaultPrevented;
      },
      /** Fires an input method's composition or key-up event. */
      fire(type: "compositionend" | "compositionstart" | "keyup") {
        act(() => {
          input.dispatchEvent(
            type === "keyup"
              ? new KeyboardEvent("keyup", { bubbles: true, key: "Enter" })
              : new CompositionEvent(type, { bubbles: true }),
          );
        });
      },
      unmount: () => act(() => root.unmount()),
    };
  }

  it("ignores Enter, Escape and Tab while an input method is composing", async () => {
    // PRS-1239: the Enter that confirms a Japanese or Chinese composition
    // must not save the half-typed text, and Escape that abandons the
    // composition must not cancel the edit.
    const onNavigate = vi.fn();
    const onSave = vi.fn(() => true);
    const editor = await renderKeyboardEditor({ onNavigate, onSave });

    // `isComposing` alone, with each key's ordinary key code, so this test
    // fails if the `isComposing` check is dropped; the keyCode 229 check has
    // its own test below. The browser's own handling of Enter (confirming
    // the composition) must not be prevented.
    expect(editor.pressKey("Enter", { isComposing: true, keyCode: 13 })).toBe(
      false,
    );
    editor.pressKey("Escape", { isComposing: true, keyCode: 27 });
    editor.pressKey("Tab", { isComposing: true, keyCode: 9 });

    expect(onSave).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(editor.openChanges).toEqual([]);
    expect(document.activeElement).toBe(editor.input);
    editor.unmount();
  });

  it("ignores the keyCode 229 Enter Safari sends just after a composition ends", async () => {
    // Safari ends the composition first, then sends the Enter that confirmed
    // it with keyCode 229 and isComposing false.
    vi.spyOn(navigator, "vendor", "get").mockReturnValue(
      "Apple Computer, Inc.",
    );
    const onSave = vi.fn(() => true);
    const editor = await renderKeyboardEditor({ onSave });

    editor.fire("compositionstart");
    editor.fire("compositionend");
    expect(editor.pressKey("Enter", { keyCode: 229 })).toBe(false);
    editor.fire("keyup");
    expect(onSave).not.toHaveBeenCalled();

    // The next Enter saves as usual, even with keyCode 229.
    expect(editor.pressKey("Enter", { keyCode: 229 })).toBe(true);
    expect(onSave).toHaveBeenCalledTimes(1);
    editor.unmount();
  });

  it("ignores a keyCode 229 Enter while a composition is active", async () => {
    const onSave = vi.fn(() => true);
    const editor = await renderKeyboardEditor({ onSave });

    editor.fire("compositionstart");
    expect(editor.pressKey("Enter", { keyCode: 229 })).toBe(false);
    expect(onSave).not.toHaveBeenCalled();
    editor.unmount();
  });

  it("saves on a keyCode 229 Enter right after a composition ends outside Safari", async () => {
    // An Android keyboard ends the composition of the word being typed,
    // then sends Enter, which some report with keyCode 229.
    vi.spyOn(navigator, "vendor", "get").mockReturnValue("Google Inc.");
    const onSave = vi.fn(() => true);
    const editor = await renderKeyboardEditor({ onSave });

    editor.fire("compositionstart");
    editor.fire("compositionend");
    expect(editor.pressKey("Enter", { keyCode: 229 })).toBe(true);
    expect(onSave).toHaveBeenCalledTimes(1);
    editor.unmount();
  });

  it("in Safari, treats only the one key after a composition as its confirmation", async () => {
    // A composition can also end with a click on a candidate, with no key.
    vi.spyOn(navigator, "vendor", "get").mockReturnValue(
      "Apple Computer, Inc.",
    );
    const onSave = vi.fn(() => true);
    const editor = await renderKeyboardEditor({ onSave });

    editor.fire("compositionstart");
    editor.fire("compositionend");
    expect(editor.pressKey("a", { keyCode: 229 })).toBe(false);
    expect(editor.pressKey("Enter", { keyCode: 229 })).toBe(true);
    expect(onSave).toHaveBeenCalledTimes(1);
    editor.unmount();
  });

  it("saves on an Enter with keyCode 229 outside a composition", async () => {
    // Some Android soft keyboards (Gboard among them) report keyCode 229
    // for ordinary keys. Without a composition, that Enter must save.
    const onSave = vi.fn(() => true);
    const editor = await renderKeyboardEditor({ onSave });

    expect(editor.pressKey("Enter", { keyCode: 229 })).toBe(true);
    expect(onSave).toHaveBeenCalledTimes(1);
    editor.unmount();
  });

  it("keeps the editor open when the save is rejected", async () => {
    const editor = await renderKeyboardEditor({ onSave: () => "block" });

    expect(editor.pressKey("Enter")).toBe(true);

    expect(editor.openChanges).toEqual([]);
    expect(document.activeElement).toBe(editor.input);
    editor.unmount();
  });

  it("does not navigate with Tab when the save is rejected", async () => {
    const onNavigate = vi.fn();
    const editor = await renderKeyboardEditor({
      onNavigate,
      onSave: () => "block",
    });

    expect(editor.pressKey("Tab")).toBe(true);

    expect(onNavigate).not.toHaveBeenCalled();
    editor.unmount();
  });

  it("navigates forward with Tab", async () => {
    const onNavigate = vi.fn();
    const editor = await renderKeyboardEditor({
      onNavigate,
      onSave: () => true,
    });

    expect(editor.pressKey("Tab")).toBe(true);

    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("tab");
    editor.unmount();
  });

  it("saves and navigates backwards with Shift+Tab", async () => {
    const onNavigate = vi.fn();
    const onSave = vi.fn(() => true);
    const editor = await renderKeyboardEditor({ onNavigate, onSave });

    expect(editor.pressKey("Tab", { shiftKey: true })).toBe(true);

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("shift-tab");
    editor.unmount();
  });

  it("does not navigate with Shift+Tab when the save is rejected", async () => {
    const onNavigate = vi.fn();
    const editor = await renderKeyboardEditor({
      onNavigate,
      onSave: () => "block",
    });

    expect(editor.pressKey("Tab", { shiftKey: true })).toBe(true);

    expect(onNavigate).not.toHaveBeenCalled();
    expect(editor.openChanges).toEqual([]);
    expect(document.activeElement).toBe(editor.input);
    editor.unmount();
  });

  it("evaluates the save on Tab even without a navigation callback", async () => {
    const onSave = vi.fn(() => "block" as const);
    const editor = await renderKeyboardEditor({ onSave });

    expect(editor.pressKey("Tab")).toBe(true);

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(editor.openChanges).toEqual([]);
    expect(document.activeElement).toBe(editor.input);
    editor.unmount();
  });
});
