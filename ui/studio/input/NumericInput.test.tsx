import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column } from "@/data/adapter";

import { NumericInput } from "./NumericInput";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createNumericAffinityColumn(): Column {
  // Mirrors a SQLite column declared as e.g. `datetime`/`decimal`, which gets
  // NUMERIC affinity and therefore the numeric input.
  return {
    datatype: {
      affinity: "NUMERIC",
      group: "numeric",
      isArray: false,
      isNative: true,
      name: "decimal",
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
    name: "value",
    nullable: true,
    pkPosition: null,
    schema: "main",
    table: "things",
  } as Column;
}

function renderNumericInput(args: {
  onSubmit: (value: unknown) => void;
  value: unknown;
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <NumericInput
        column={createNumericAffinityColumn()}
        context="edit"
        onSubmit={args.onSubmit}
        readonly={false}
        value={args.value}
      />,
    );
  });

  const input = container.querySelector("input");

  if (!input) {
    throw new Error("Expected numeric input element");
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

describe("NumericInput", () => {
  it("submits numeric text as a number", () => {
    const onSubmit = vi.fn();
    const harness = renderNumericInput({ onSubmit, value: 1 });

    act(() => {
      inputText(harness.input, "42.5");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith(42.5);

    harness.cleanup();
  });

  it("rejects non-numeric text with a validation message and stages nothing", () => {
    // Reproduces prisma/studio#1361 and PRS-1221: non-numeric text must
    // neither be written as NaN (which reached the database as NULL for
    // nullable columns) nor passed through as text. The editor refuses the
    // save with a short message until the value is a valid number.
    const onSubmit = vi.fn();
    const harness = renderNumericInput({
      onSubmit,
      value: "2021-11-01 21:30:00",
    });

    act(() => {
      inputText(harness.input, "2021-11-01 22:30:00");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).not.toHaveBeenCalled();
    expect(harness.container.querySelector('[role="alert"]')?.textContent).toBe(
      "Enter a valid number",
    );
    expect(harness.input.getAttribute("aria-invalid")).toBe("true");

    // Correcting the draft stages the parsed number and clears the message.
    act(() => {
      inputText(harness.input, "42.5");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith(42.5);
    expect(harness.container.querySelector('[role="alert"]')).toBeNull();

    harness.cleanup();
  });

  it("rejects whitespace-only text instead of saving it as a number", () => {
    // `Number(" ")` is 0, so whitespace must not sneak a 0 or a NULL in.
    const onSubmit = vi.fn();
    const harness = renderNumericInput({ onSubmit, value: 1 });

    act(() => {
      inputText(harness.input, "   ");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).not.toHaveBeenCalled();
    expect(harness.container.querySelector('[role="alert"]')?.textContent).toBe(
      "Enter a valid number",
    );

    harness.cleanup();
  });

  it("submits the empty value when cleared", () => {
    const onSubmit = vi.fn();
    const harness = renderNumericInput({ onSubmit, value: 1 });

    act(() => {
      inputText(harness.input, "");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith(null);

    harness.cleanup();
  });
});

describe("NumericInput insert placeholder drafts", () => {
  function createRequiredColumnWithoutDefault(): Column {
    return {
      datatype: {
        affinity: "INTEGER",
        group: "numeric",
        isArray: false,
        isNative: true,
        name: "integer",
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
      name: "count",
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
        <NumericInput
          column={createRequiredColumnWithoutDefault()}
          context="insert"
          onSubmit={args.onSubmit}
          readonly={false}
          value={null}
        />,
      );
    });

    const input = container.querySelector("input");

    if (!input) {
      throw new Error("Expected numeric input element");
    }

    return {
      cleanup() {
        act(() => {
          root.unmount();
        });
        container.remove();
      },
      input,
    };
  }

  it("stages nothing when the placeholder draft is untouched", () => {
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit });

    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).not.toHaveBeenCalled();

    harness.cleanup();
  });

  it("stages an explicitly typed placeholder value", () => {
    // The placeholder draft is "0", and React fires no change event when an
    // input is set to the value it already holds, so the realistic gesture
    // for entering 0 is clearing the draft first and typing it.
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit });

    act(() => {
      inputText(harness.input, "");
    });
    act(() => {
      inputText(harness.input, "0");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith(0);

    harness.cleanup();
  });

  it("stages a placeholder-equal edit that leaves the text unchanged", () => {
    // Selecting the placeholder and retyping it is an explicit entry, but
    // React suppresses the synthetic change event when the text is
    // identical. The native input event the browser fires for the edit
    // operation must still mark the draft touched. Plain assignment goes
    // through React's value tracker, which is exactly the suppression
    // path this test exercises.
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit });

    act(() => {
      harness.input.value = "0";
      harness.input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith(0);

    harness.cleanup();
  });

  it("stages the placeholder empty value after typing and clearing", () => {
    const onSubmit = vi.fn();
    const harness = renderInsertInput({ onSubmit });

    act(() => {
      inputText(harness.input, "5");
    });
    act(() => {
      inputText(harness.input, "");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith(0);

    harness.cleanup();
  });
});
