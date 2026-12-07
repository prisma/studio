import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column } from "@/data/adapter";

import { DateInput } from "./DateInput";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createColumn(args: { format: string; group: "datetime" | "time" }) {
  return {
    datatype: {
      format: args.format,
      group: args.group,
      isArray: false,
      isNative: true,
      name: "timestamptz",
      options: [],
      schema: "pg_catalog",
    },
    defaultValue: null,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: false,
    name: "created_at",
    nullable: true,
    pkPosition: null,
    schema: "public",
    table: "users",
  } as Column;
}

function renderDateInput(
  column: Column,
  args: {
    onSubmit?: (value: string | null | undefined) => void;
    startEmpty?: boolean;
    value?: unknown;
  } = {},
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <DateInput
        column={column}
        context="edit"
        onSubmit={args.onSubmit ?? vi.fn()}
        readonly={false}
        startEmpty={args.startEmpty}
        value={"value" in args ? args.value : "2026-02-24T11:13:36.998Z"}
      />,
    );
  });

  return {
    cleanup() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
    container,
  };
}

function typeAndPressEnter(container: HTMLElement, text: string) {
  const input = container.querySelector<HTMLInputElement>('input[type="text"]');

  if (!input) {
    throw new Error("DateInput text field not rendered");
  }

  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  act(() => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }),
    );
  });
}

afterEach(() => {
  document.body.innerHTML = "";
});

const SELECTED_DAY = '[aria-selected="true"], [data-selected="true"]';

describe("DateInput", () => {
  it("shows an explicit local timezone indicator for datetime inputs", () => {
    const harness = renderDateInput(
      createColumn({
        format: "YYYY-MM-DD HH:mm:ss.SSSZZ",
        group: "datetime",
      }),
    );

    expect(harness.container.textContent).toContain(
      "Editing in local time (UTC",
    );

    harness.cleanup();
  });

  it("does not render timezone copy for date-only inputs", () => {
    const harness = renderDateInput(
      createColumn({
        format: "YYYY-MM-DD",
        group: "datetime",
      }),
    );

    expect(harness.container.textContent).not.toContain(
      "Editing in local time (UTC",
    );

    harness.cleanup();
  });

  it("shows an infinite timestamp as text and saves a switch to the opposite infinity", () => {
    const onSubmit = vi.fn();
    const harness = renderDateInput(
      createColumn({ format: "YYYY-MM-DD HH:mm:ss.SSSZZ", group: "datetime" }),
      { onSubmit, value: "infinity" },
    );

    expect(
      harness.container.querySelector<HTMLInputElement>('input[type="text"]')
        ?.value,
    ).toBe("infinity");

    typeAndPressEnter(harness.container, "-infinity");

    expect(onSubmit).toHaveBeenCalledWith("-infinity");

    harness.cleanup();
  });

  it("does not save an infinite timestamp that was left unchanged", () => {
    const onSubmit = vi.fn();
    const harness = renderDateInput(
      createColumn({ format: "YYYY-MM-DD", group: "datetime" }),
      { onSubmit, value: "infinity" },
    );

    typeAndPressEnter(harness.container, "infinity");

    expect(onSubmit).not.toHaveBeenCalled();

    harness.cleanup();
  });

  it("saves microseconds typed over a stored millisecond value", () => {
    // The stored value has 3 fractional digits; typing 6 must reach the
    // database, even though dayjs's formatter can only ever output 3.
    const onSubmit = vi.fn();
    const harness = renderDateInput(
      createColumn({ format: "YYYY-MM-DD HH:mm:ss.SSSZZ", group: "datetime" }),
      { onSubmit, value: "2026-03-29T00:59:59.999Z" },
    );

    typeAndPressEnter(harness.container, "2026-03-29T00:59:59.999999Z");

    expect(onSubmit).toHaveBeenCalledWith("2026-03-29T00:59:59.999999Z");

    harness.cleanup();
  });

  it("does not save typed digits that repeat the stored ones", () => {
    const onSubmit = vi.fn();
    const harness = renderDateInput(
      createColumn({ format: "YYYY-MM-DD HH:mm:ss.SSSZZ", group: "datetime" }),
      { onSubmit, value: "2026-03-29T00:59:59.999Z" },
    );

    typeAndPressEnter(harness.container, "2026-03-29T00:59:59.999Z");

    expect(onSubmit).not.toHaveBeenCalled();

    harness.cleanup();
  });

  it("marks the stored day as selected when opened normally", () => {
    const view = renderDateInput(
      createColumn({ format: "YYYY-MM-DD HH:mm:ss", group: "datetime" }),
    );

    expect(document.querySelectorAll(SELECTED_DAY).length).toBeGreaterThan(0);
    view.cleanup();
  });

  it("opens empty with no day selected when startEmpty is set", () => {
    // With the stored day still selected, clicking it to restore the date
    // would deselect it instead, and saving would then stage NULL.
    const view = renderDateInput(
      createColumn({ format: "YYYY-MM-DD HH:mm:ss", group: "datetime" }),
      { startEmpty: true },
    );
    const input = document.querySelector("input");

    expect(input instanceof HTMLInputElement && input.value).toBe("");
    expect(document.querySelectorAll(SELECTED_DAY).length).toBe(0);
    view.cleanup();
  });

  it("keeps a year change on the displayed month after opening empty", () => {
    // With no day selected, the year field used to start from today's date
    // instead of the month the calendar shows (the stored February 2026).
    const view = renderDateInput(
      createColumn({ format: "YYYY-MM-DD", group: "datetime" }),
      { startEmpty: true },
    );
    const yearInput = [...document.querySelectorAll("input")].find(
      (input) => input.value === "2026",
    );
    const draftInput = document.querySelector("input");

    if (!yearInput || !draftInput) {
      throw new Error("Could not find the year and draft inputs");
    }

    const setNativeValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;

    act(() => {
      setNativeValue?.call(yearInput, "2025");
      yearInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(draftInput.value).toBe("2025-02-24");
    view.cleanup();
  });
});
