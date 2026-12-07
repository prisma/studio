import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column } from "@/data/adapter";

import { BooleanInput } from "./BooleanInput";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createBooleanColumn(overrides: Partial<Column> = {}): Column {
  return {
    datatype: {
      group: "boolean",
      isArray: false,
      isNative: true,
      name: "bool",
      options: [],
      schema: "main",
    },
    defaultValue: null,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: false,
    name: "flag",
    nullable: true,
    pkPosition: null,
    schema: "main",
    table: "users",
    ...overrides,
  } as Column;
}

function renderBooleanInput(args: {
  column?: Column;
  context?: "edit" | "insert";
  onSubmit: (value: unknown) => void;
  value: unknown;
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <BooleanInput
        column={args.column ?? createBooleanColumn()}
        context={args.context ?? "edit"}
        onSubmit={args.onSubmit}
        readonly={false}
        value={args.value}
      />,
    );
  });

  const checkbox = container.querySelector('[role="checkbox"]');

  if (!checkbox) {
    throw new Error("Expected boolean checkbox element");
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

function clickCheckbox(element: Element) {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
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

describe("BooleanInput", () => {
  it("submits the checked state", () => {
    const onSubmit = vi.fn();
    const harness = renderBooleanInput({ onSubmit, value: false });

    act(() => {
      clickCheckbox(harness.checkbox);
    });
    act(() => {
      pressEnter(harness.checkbox);
    });

    expect(onSubmit).toHaveBeenCalledWith(true);

    harness.cleanup();
  });

  describe("insert drafts", () => {
    function createRequiredBooleanColumn(): Column {
      return createBooleanColumn({ isRequired: true, nullable: false });
    }

    it("stages nothing for an untouched cell", () => {
      // An untouched cell is omitted from the INSERT so the database applies
      // its own default (or rejects the insert).
      const onSubmit = vi.fn();
      const harness = renderBooleanInput({
        column: createRequiredBooleanColumn(),
        context: "insert",
        onSubmit,
        value: undefined,
      });

      act(() => {
        pressEnter(harness.checkbox);
      });

      expect(onSubmit).not.toHaveBeenCalled();

      harness.cleanup();
    });

    it("stages an explicit false for a required column", () => {
      // Toggling twice ends on false again; the explicit interaction must
      // still be staged.
      const onSubmit = vi.fn();
      const harness = renderBooleanInput({
        column: createRequiredBooleanColumn(),
        context: "insert",
        onSubmit,
        value: undefined,
      });

      act(() => {
        clickCheckbox(harness.checkbox);
      });
      act(() => {
        clickCheckbox(harness.checkbox);
      });
      act(() => {
        pressEnter(harness.checkbox);
      });

      expect(onSubmit).toHaveBeenCalledWith(false);

      harness.cleanup();
    });

    it("stages true when checked once", () => {
      const onSubmit = vi.fn();
      const harness = renderBooleanInput({
        column: createRequiredBooleanColumn(),
        context: "insert",
        onSubmit,
        value: undefined,
      });

      act(() => {
        clickCheckbox(harness.checkbox);
      });
      act(() => {
        pressEnter(harness.checkbox);
      });

      expect(onSubmit).toHaveBeenCalledWith(true);

      harness.cleanup();
    });
  });
});
