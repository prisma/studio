import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column } from "@/data/adapter";

import { BooleanInput } from "./BooleanInput";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createRequiredColumnWithoutDefault(): Column {
  return {
    datatype: {
      affinity: "NONE",
      group: "boolean",
      isArray: false,
      isNative: true,
      name: "boolean",
      options: [],
      schema: "main",
    },
    defaultValue: null,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: true,
    name: "enabled",
    nullable: false,
    pkPosition: null,
    schema: "main",
    table: "things",
  } as Column;
}

function renderInsertInput(args: { onSubmit: (value: unknown) => void }) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <BooleanInput
        column={createRequiredColumnWithoutDefault()}
        context="insert"
        onSubmit={args.onSubmit}
        readonly={false}
        value={null}
      />,
    );
  });

  const checkbox = container.querySelector('[role="checkbox"]');

  if (!checkbox) {
    throw new Error("Expected checkbox element");
  }

  return {
    checkbox,
    cleanup() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
    container,
  };
}

function toggle(element: Element) {
  element.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true }),
  );
}

function pressEnter(element: Element) {
  element.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Enter",
    }),
  );
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("BooleanInput insert placeholder drafts", () => {
  it("stages nothing when the placeholder draft is untouched", () => {
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit });

    act(() => {
      pressEnter(harness.checkbox);
    });

    expect(onSubmit).not.toHaveBeenCalled();

    harness.cleanup();
  });

  it("stages the toggled value", () => {
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit });

    act(() => {
      toggle(harness.checkbox);
    });
    act(() => {
      pressEnter(harness.checkbox);
    });

    expect(onSubmit).toHaveBeenCalledWith(true);

    harness.cleanup();
  });

  it("stages false after toggling back to the placeholder", () => {
    // The placeholder draft is false, so toggling twice returns to it; the
    // user explicitly entered it and the value must still stage.
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit });

    act(() => {
      toggle(harness.checkbox);
    });
    act(() => {
      toggle(harness.checkbox);
    });
    act(() => {
      pressEnter(harness.checkbox);
    });

    expect(onSubmit).toHaveBeenCalledWith(false);

    harness.cleanup();
  });
});
