import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column } from "@/data/adapter";

import { RawInput } from "./RawInput";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createStringColumn(overrides: Partial<Column> = {}): Column {
  return {
    datatype: {
      group: "string",
      isArray: false,
      isNative: true,
      name: "text",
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
    name: "name",
    nullable: true,
    pkPosition: null,
    schema: "main",
    table: "users",
    ...overrides,
  } as Column;
}

function renderRawInput(args: {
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
      <RawInput
        column={args.column ?? createStringColumn()}
        context={args.context ?? "edit"}
        onSubmit={args.onSubmit}
        readonly={false}
        value={args.value}
      />,
    );
  });

  const input = container.querySelector("input");

  if (!input) {
    throw new Error("Expected raw input element");
  }

  return {
    cleanup() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
    container,
    input,
  };
}

function inputText(element: HTMLInputElement, value: string) {
  const valueSetter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.bind(element);

  valueSetter?.(value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function pressEnter(element: HTMLInputElement) {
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

describe("RawInput", () => {
  it("submits typed text", () => {
    const onSubmit = vi.fn();
    const harness = renderRawInput({ onSubmit, value: "hello" });

    act(() => {
      inputText(harness.input, "world");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith("world");

    harness.cleanup();
  });

  describe("insert drafts", () => {
    function createRequiredStringColumn(): Column {
      return createStringColumn({ isRequired: true, nullable: false });
    }

    it("stages nothing for an untouched required cell", () => {
      // An untouched cell is omitted from the INSERT so the database applies
      // its own default (or rejects the insert) instead of silently storing
      // an empty string.
      const onSubmit = vi.fn();
      const harness = renderRawInput({
        column: createRequiredStringColumn(),
        context: "insert",
        onSubmit,
        value: undefined,
      });

      act(() => {
        pressEnter(harness.input);
      });

      expect(onSubmit).not.toHaveBeenCalled();

      harness.cleanup();
    });

    it("stages an explicit empty string on a required column when the edit is cleared", () => {
      const onSubmit = vi.fn();
      const harness = renderRawInput({
        column: createRequiredStringColumn(),
        context: "insert",
        onSubmit,
        value: undefined,
      });

      act(() => {
        inputText(harness.input, "x");
      });
      act(() => {
        inputText(harness.input, "");
      });
      act(() => {
        pressEnter(harness.input);
      });

      expect(onSubmit).toHaveBeenCalledWith("");

      harness.cleanup();
    });

    it("stages NULL when an edited nullable cell is cleared", () => {
      const onSubmit = vi.fn();
      const harness = renderRawInput({
        context: "insert",
        onSubmit,
        value: undefined,
      });

      act(() => {
        inputText(harness.input, "x");
      });
      act(() => {
        inputText(harness.input, "");
      });
      act(() => {
        pressEnter(harness.input);
      });

      expect(onSubmit).toHaveBeenCalledWith(null);

      harness.cleanup();
    });

    it("stages typed text on a required column", () => {
      const onSubmit = vi.fn();
      const harness = renderRawInput({
        column: createRequiredStringColumn(),
        context: "insert",
        onSubmit,
        value: undefined,
      });

      act(() => {
        inputText(harness.input, "hello");
      });
      act(() => {
        pressEnter(harness.input);
      });

      expect(onSubmit).toHaveBeenCalledWith("hello");

      harness.cleanup();
    });
  });
});
