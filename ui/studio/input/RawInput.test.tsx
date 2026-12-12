import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column, DataTypeGroup } from "@/data/adapter";

import { RawInput } from "./RawInput";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createColumn(group: DataTypeGroup, name: string): Column {
  return {
    datatype: {
      group,
      isArray: false,
      isNative: true,
      name,
      options: [],
      schema: "public",
    },
    defaultValue: null,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: false,
    name: "value",
    nullable: true,
    pkPosition: null,
    schema: "public",
    table: "things",
  } as Column;
}

const textColumn = createColumn("string", "text");
const uuidColumn = createColumn("raw", "uuid");

function renderRawInput(args: {
  column?: Column;
  initialDraft?: string;
  onSubmit?: (value: unknown) => void;
  value: unknown;
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <RawInput
        column={args.column ?? textColumn}
        context="edit"
        initialDraft={args.initialDraft}
        onSubmit={args.onSubmit ?? vi.fn()}
        readonly={false}
        value={args.value}
      />,
    );
  });

  const field = container.querySelector("input, textarea");

  if (
    !(field instanceof HTMLInputElement) &&
    !(field instanceof HTMLTextAreaElement)
  ) {
    throw new Error("Expected an input or textarea");
  }

  return {
    cleanup() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
    field,
  };
}

/** Sets the field's value the way typing does, so React sees the change. */
function typeValue(
  field: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;

  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      field,
      value,
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressKey(
  field: HTMLElement,
  key: string,
  modifiers: { shiftKey?: boolean } = {},
) {
  act(() => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
        ...modifiers,
      }),
    );
  });
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("RawInput", () => {
  it("edits text columns in a multi-line box", () => {
    const harness = renderRawInput({ value: "one line" });

    expect(harness.field.tagName).toBe("TEXTAREA");
    harness.cleanup();
  });

  it("keeps a single-line input for other types such as uuid", () => {
    const harness = renderRawInput({
      column: uuidColumn,
      value: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    });

    expect(harness.field.tagName).toBe("INPUT");
    harness.cleanup();
  });

  it("uses the multi-line box for any other type whose value has a line break", () => {
    // e.g. a Postgres `xml` value, or an untyped SQLite column: a single-line
    // input would drop the line break.
    const harness = renderRawInput({
      column: createColumn("raw", "xml"),
      value: "<a>\n  <b/>\n</a>",
    });

    expect(harness.field.tagName).toBe("TEXTAREA");
    expect(harness.field.value).toBe("<a>\n  <b/>\n</a>");
    harness.cleanup();
  });

  it("submits an edited multi-line value with its line breaks", () => {
    const onSubmit = vi.fn();
    const harness = renderRawInput({
      onSubmit,
      value: "Line one\nLine two\nLine three",
    });

    typeValue(harness.field, "Line one\nLine two\nLine 3");
    pressKey(harness.field, "Enter");

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
      "Line one\nLine two\nLine 3",
    );
    harness.cleanup();
  });

  it("keeps CRLF line breaks in an edited value", () => {
    const onSubmit = vi.fn();
    const harness = renderRawInput({ onSubmit, value: "Alpha\r\nBeta" });

    // A browser reports the textarea's value with LF line breaks.
    expect(harness.field.value).toBe("Alpha\nBeta");
    typeValue(harness.field, "Alpha\nGamma");
    pressKey(harness.field, "Enter");

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("Alpha\r\nGamma");
    harness.cleanup();
  });

  it("does not resubmit an unchanged CRLF value", () => {
    const onSubmit = vi.fn();
    const harness = renderRawInput({ onSubmit, value: "Alpha\r\nBeta" });

    pressKey(harness.field, "Enter");

    expect(onSubmit).not.toHaveBeenCalled();
    harness.cleanup();
  });

  it("does not save on Shift+Enter, which adds a line instead", () => {
    const onSubmit = vi.fn();
    const harness = renderRawInput({ onSubmit, value: "one" });

    typeValue(harness.field, "one!");
    pressKey(harness.field, "Enter", { shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();

    pressKey(harness.field, "Enter");
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("one!");
    harness.cleanup();
  });

  it("submits NULL for a cleared nullable text value", () => {
    const onSubmit = vi.fn();
    const harness = renderRawInput({ onSubmit, value: "a\nb" });

    typeValue(harness.field, "");
    pressKey(harness.field, "Enter");

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(null);
    harness.cleanup();
  });

  it("starts from a typed character in the multi-line box", () => {
    const harness = renderRawInput({ initialDraft: "x", value: "a\nb" });

    expect(harness.field.tagName).toBe("TEXTAREA");
    expect(harness.field.value).toBe("x");
    harness.cleanup();
  });
});
