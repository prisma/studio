import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column, DataTypeGroup } from "@/data/adapter";

import { normalizeLineBreaks, restoreLineBreaks } from "./line-breaks";
import { RawInput } from "./RawInput";

vi.mock("./line-breaks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./line-breaks")>();

  return {
    ...actual,
    normalizeLineBreaks: vi.fn(actual.normalizeLineBreaks),
    restoreLineBreaks: vi.fn(actual.restoreLineBreaks),
  };
});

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

const mounted: Array<() => void> = [];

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

  mounted.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  return { field };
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
  for (const unmount of mounted.splice(0)) {
    unmount();
  }

  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("RawInput", () => {
  it("edits text columns in a multi-line box", () => {
    const harness = renderRawInput({ value: "one line" });

    expect(harness.field.tagName).toBe("TEXTAREA");
  });

  it("keeps a single-line input for other types such as uuid", () => {
    const harness = renderRawInput({
      column: uuidColumn,
      value: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    });

    expect(harness.field.tagName).toBe("INPUT");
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
  });

  it("keeps CRLF line breaks in an edited value", () => {
    const onSubmit = vi.fn();
    const harness = renderRawInput({ onSubmit, value: "Alpha\r\nBeta" });

    // A browser reports the textarea's value with LF line breaks.
    expect(harness.field.value).toBe("Alpha\nBeta");
    typeValue(harness.field, "Alpha\nGamma");
    pressKey(harness.field, "Enter");

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("Alpha\r\nGamma");
  });

  it("does not resubmit an unchanged CRLF value", () => {
    const onSubmit = vi.fn();
    const harness = renderRawInput({ onSubmit, value: "Alpha\r\nBeta" });

    pressKey(harness.field, "Enter");

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("does not save on Shift+Enter, which adds a line instead", () => {
    const onSubmit = vi.fn();
    const harness = renderRawInput({ onSubmit, value: "one" });

    typeValue(harness.field, "one!");
    pressKey(harness.field, "Enter", { shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();

    pressKey(harness.field, "Enter");
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("one!");
  });

  it("submits NULL for a cleared nullable text value", () => {
    const onSubmit = vi.fn();
    const harness = renderRawInput({ onSubmit, value: "a\nb" });

    typeValue(harness.field, "");
    pressKey(harness.field, "Enter");

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("starts from a typed character in the multi-line box", () => {
    const harness = renderRawInput({ initialDraft: "x", value: "a\nb" });

    expect(harness.field.tagName).toBe("TEXTAREA");
    expect(harness.field.value).toBe("x");
  });

  it("does not rewrite the textarea's text on each keystroke", () => {
    // React writes a controlled textarea's whole text (its defaultValue, the
    // element's text node) on every update. On a large value that restyles
    // the field on every keystroke.
    const value = Array.from({ length: 50 }, (_, line) => `Line ${line}`).join(
      "\r\n",
    );
    const harness = renderRawInput({ value });
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "defaultValue",
    )!;
    const setDefaultValue = vi.fn((field: HTMLTextAreaElement, text: string) =>
      descriptor.set?.call(field, text),
    );
    Object.defineProperty(harness.field, "defaultValue", {
      configurable: true,
      get(this: HTMLTextAreaElement) {
        return descriptor.get?.call(this) as string;
      },
      set(this: HTMLTextAreaElement, text: string) {
        setDefaultValue(this, text);
      },
    });

    typeValue(harness.field, `${harness.field.value}a`);
    typeValue(harness.field, `${harness.field.value}b`);
    typeValue(harness.field, `${harness.field.value}c`);

    expect(setDefaultValue).not.toHaveBeenCalled();
    expect(harness.field.value).toBe(`${normalizeLineBreaks(value)}abc`);
  });

  it("works out line breaks once when it opens and on save, never while typing", () => {
    const onSubmit = vi.fn();
    const harness = renderRawInput({ onSubmit, value: "Alpha\r\nBeta" });
    vi.mocked(normalizeLineBreaks).mockClear();

    typeValue(harness.field, "Alpha\nBetaX");
    typeValue(harness.field, "Alpha\nBetaXY");
    typeValue(harness.field, "Alpha\nBetaXYZ");

    expect(normalizeLineBreaks).not.toHaveBeenCalled();
    expect(restoreLineBreaks).not.toHaveBeenCalled();

    pressKey(harness.field, "Enter");

    expect(restoreLineBreaks).toHaveBeenCalledExactlyOnceWith(
      "Alpha\r\nBeta",
      "Alpha\nBetaXYZ",
    );
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("Alpha\r\nBetaXYZ");
  });
});
