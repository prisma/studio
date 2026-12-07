import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column } from "@/data/adapter";

import { JsonInput } from "./JsonInput";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createRequiredColumnWithoutDefault(): Column {
  return {
    datatype: {
      affinity: "JSON",
      group: "json",
      isArray: false,
      isNative: true,
      name: "jsonb",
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
    name: "settings",
    nullable: false,
    pkPosition: null,
    schema: "main",
    table: "things",
  } as Column;
}

function renderInsertInput(args: {
  onSubmit: (value: unknown) => void;
  startEmpty?: boolean;
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <JsonInput
        column={createRequiredColumnWithoutDefault()}
        context="insert"
        onSubmit={args.onSubmit}
        readonly={false}
        startEmpty={args.startEmpty}
        value={null}
      />,
    );
  });

  const textarea = container.querySelector("textarea");

  if (!textarea) {
    throw new Error("Expected json textarea element");
  }

  return {
    cleanup() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
    textarea,
  };
}

function inputText(element: HTMLTextAreaElement, value: string) {
  const valueSetter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set?.bind(element);

  valueSetter?.(value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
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

describe("JsonInput insert placeholder drafts", () => {
  it("stages nothing when the placeholder draft is untouched", () => {
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit });

    act(() => {
      pressEnter(harness.textarea);
    });

    expect(onSubmit).not.toHaveBeenCalled();

    harness.cleanup();
  });

  it("stages an explicitly typed placeholder object", () => {
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit });

    act(() => {
      inputText(harness.textarea, "");
    });
    act(() => {
      inputText(harness.textarea, "{}");
    });
    act(() => {
      pressEnter(harness.textarea);
    });

    expect(onSubmit).toHaveBeenCalledWith({});

    harness.cleanup();
  });

  it("stages a placeholder-equal edit that leaves the text unchanged", () => {
    // Selecting the placeholder and pasting `{}` back is an explicit
    // entry, but React suppresses the synthetic change event when the
    // text is identical. The native input event the browser fires for
    // the edit operation must still mark the draft touched. Plain
    // assignment goes through React's value tracker, which is exactly
    // the suppression path this test exercises.
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit });

    act(() => {
      harness.textarea.value = "{}";
      harness.textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      pressEnter(harness.textarea);
    });

    expect(onSubmit).toHaveBeenCalledWith({});

    harness.cleanup();
  });

  it("stages a typed object", () => {
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit });

    act(() => {
      inputText(harness.textarea, '{"a":1}');
    });
    act(() => {
      pressEnter(harness.textarea);
    });

    expect(onSubmit).toHaveBeenCalledWith({ a: 1 });

    harness.cleanup();
  });

  it("stages the placeholder when opened empty and confirmed", () => {
    // Backspace-open means the user wants to clear the cell; confirming
    // stages the required empty value.
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit, startEmpty: true });

    act(() => {
      pressEnter(harness.textarea);
    });

    expect(onSubmit).toHaveBeenCalledWith({});

    harness.cleanup();
  });
});
