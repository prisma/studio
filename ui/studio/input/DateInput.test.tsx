import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

describe("DateInput reads typed values without guessing (PRS-1212)", () => {
  const originalTimezone = process.env.TZ;
  const DATE = { format: "YYYY-MM-DD", group: "datetime" } as const;
  const TIMESTAMP = {
    format: "YYYY-MM-DD HH:mm:ss.SSS",
    group: "datetime",
  } as const;
  const TIMESTAMPTZ = {
    format: "YYYY-MM-DD HH:mm:ss.SSSZZ",
    group: "datetime",
  } as const;

  beforeEach(() => {
    process.env.TZ = "Europe/Berlin";
  });

  afterEach(() => {
    process.env.TZ = originalTimezone;
  });

  function getAlertText(container: HTMLElement) {
    return container.querySelector('[role="alert"]')?.textContent ?? null;
  }

  function getSaveButton(container: HTMLElement) {
    return [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Save changes"),
    );
  }

  it("blocks 30 February with a plain reason and keeps Save disabled", () => {
    const onSubmit = vi.fn();
    const view = renderDateInput(createColumn(DATE), {
      onSubmit,
      value: "2026-03-04",
    });

    typeAndPressEnter(view.container, "2026-02-30");

    expect(onSubmit).not.toHaveBeenCalled();
    expect(getAlertText(view.container)).toBe("February 2026 has 28 days.");
    expect(getSaveButton(view.container)?.disabled).toBe(true);
    view.cleanup();
  });

  it("blocks a day/month date and shows both ISO spellings", () => {
    const onSubmit = vi.fn();
    const view = renderDateInput(createColumn(DATE), {
      onSubmit,
      value: "2026-01-01",
    });

    typeAndPressEnter(view.container, "04/03/2026");

    expect(onSubmit).not.toHaveBeenCalled();
    expect(getAlertText(view.container)).toBe(
      "Day or month? 2026-03-04 or 2026-04-03",
    );
    view.cleanup();
  });

  it("saves a valid date exactly as typed, with nothing shown under the input", () => {
    const onSubmit = vi.fn();
    const view = renderDateInput(createColumn(DATE), {
      onSubmit,
      value: "2026-01-01",
    });

    typeAndPressEnter(view.container, "2026-03-04");

    expect(
      view.container.querySelector('[data-testid="date-input-reading"]')
        ?.textContent,
    ).toBe("");
    expect(onSubmit).toHaveBeenCalledWith("2026-03-04");
    view.cleanup();
  });

  it("blocks a timestamptz without an offset and offers the viewer's offset for that date", () => {
    const onSubmit = vi.fn();
    const view = renderDateInput(createColumn(TIMESTAMPTZ), { onSubmit });

    typeAndPressEnter(view.container, "2026-07-15 10:00");

    expect(onSubmit).not.toHaveBeenCalled();
    expect(getAlertText(view.container)).toBe(
      "Add a timezone, e.g. +02:00 or Z.",
    );
    view.cleanup();
  });

  it("saves a timestamptz with an offset exactly as typed", () => {
    const onSubmit = vi.fn();
    const view = renderDateInput(createColumn(TIMESTAMPTZ), { onSubmit });

    typeAndPressEnter(view.container, "2026-07-15 10:00+02:00");

    expect(onSubmit).toHaveBeenCalledWith("2026-07-15 10:00+02:00");
    view.cleanup();
  });

  it("saves a typed timestamp that only differs from the stored one by the viewer's offset", () => {
    // Studio shows a stored `timestamp` 10:00 as "…T10:00:00.000Z". Comparing
    // through the browser's zone (UTC+02:00 in July) made 12:00 look unchanged.
    const onSubmit = vi.fn();
    const view = renderDateInput(createColumn(TIMESTAMP), {
      onSubmit,
      value: "2026-07-15T10:00:00.000Z",
    });

    typeAndPressEnter(view.container, "2026-07-15 12:00:00");

    expect(onSubmit).toHaveBeenCalledWith("2026-07-15 12:00:00");
    view.cleanup();
  });

  it("keeps a timestamp's stored hour when only the minutes are changed", () => {
    const onSubmit = vi.fn();
    const view = renderDateInput(createColumn(TIMESTAMP), {
      onSubmit,
      value: "2026-07-15T10:00:00.000Z",
    });
    const minuteInput = view.container.querySelector<HTMLInputElement>(
      'input[placeholder="mm"]',
    );
    const hourInput = view.container.querySelector<HTMLInputElement>(
      'input[placeholder="HH"]',
    );

    if (!minuteInput || !hourInput) {
      throw new Error("Time fields not rendered");
    }

    expect(hourInput.value).toBe("10");

    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(minuteInput, "30");
      minuteInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const draft =
      view.container.querySelector<HTMLInputElement>('input[type="text"]');

    expect(draft?.value).toBe("2026-07-15 10:30:00.000");
    view.cleanup();
  });

  it("shows nothing while typing and the reason only when saving is tried", () => {
    vi.useFakeTimers();

    try {
      const onSubmit = vi.fn();
      const view = renderDateInput(createColumn(DATE), {
        onSubmit,
        value: "2026-02-03",
      });
      const input =
        view.container.querySelector<HTMLInputElement>('input[type="text"]')!;
      const type = (text: string) =>
        act(() => {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )?.set?.call(input, text);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
      const pressEnter = () =>
        act(() => {
          input.dispatchEvent(
            new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }),
          );
        });

      type("2026-02-30");

      expect(
        view.container.querySelector('[data-testid="date-input-reading"]')
          ?.textContent,
      ).toBe("");
      // Save is still unavailable while the draft can't be saved.
      expect(getSaveButton(view.container)?.disabled).toBe(true);

      // Pausing doesn't show it; only Enter does.
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(getAlertText(view.container)).toBeNull();

      pressEnter();

      expect(getAlertText(view.container)).toBe("February 2026 has 28 days.");
      expect(onSubmit).not.toHaveBeenCalled();

      // Typing again clears it until the next attempt to save.
      type("2026-02-3");
      expect(getAlertText(view.container)).toBeNull();
      view.cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a draft of only spaces instead of submitting the spaces", () => {
    const onSubmit = vi.fn();
    const view = renderDateInput(createColumn(DATE), {
      onSubmit,
      value: "2026-03-04",
    });

    typeAndPressEnter(view.container, "   ");

    expect(onSubmit).not.toHaveBeenCalled();
    expect(getAlertText(view.container)).toBe("Use the format YYYY-MM-DD.");
    view.cleanup();
  });

  it("does not block a stored value it would not accept as typed input", () => {
    // MySQL DATE values currently reach the editor with a time part
    // (PRS-1256). Opening such a cell must not show an error or lock Save.
    const onSubmit = vi.fn();
    const view = renderDateInput(createColumn(DATE), {
      onSubmit,
      value: "2026-03-03T22:00:00.000Z",
    });

    expect(getAlertText(view.container)).toBeNull();
    expect(getSaveButton(view.container)?.disabled).toBe(false);

    typeAndPressEnter(view.container, "2026-03-05");

    expect(onSubmit).toHaveBeenCalledWith("2026-03-05");
    view.cleanup();
  });

  it("does not claim a timestamp column is edited in local time", () => {
    const view = renderDateInput(createColumn(TIMESTAMP), {
      value: "2026-07-15T10:00:00.000Z",
    });

    expect(view.container.textContent).not.toContain("Editing in local time");
    view.cleanup();
  });
});
