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

function createYearColumn(): Column {
  // Mirrors a MySQL `year` column: numeric group with a YYYY format.
  return {
    datatype: {
      format: "YYYY",
      group: "numeric",
      isArray: false,
      isNative: true,
      name: "year",
      options: [],
      schema: "db",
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
    schema: "db",
    table: "things",
  } as Column;
}

function renderNumericInput(args: {
  column?: Column;
  onSubmit: (value: unknown) => void;
  value: unknown;
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <NumericInput
        column={args.column ?? createNumericAffinityColumn()}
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
  it("submits numeric text as the validated string", () => {
    const onSubmit = vi.fn();
    const harness = renderNumericInput({ onSubmit, value: 1 });

    act(() => {
      inputText(harness.input, "42.5");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith("42.5");

    harness.cleanup();
  });

  it("submits precise decimals unchanged instead of rounding through Number", () => {
    // PRS-1211: `Number()` is a 64-bit float, so converting the draft
    // rounded decimals beyond ~15-17 significant digits. The validated
    // text must be staged as-is; the database applies the column's scale.
    const onSubmit = vi.fn();
    const harness = renderNumericInput({ onSubmit, value: 1 });

    act(() => {
      inputText(harness.input, "12345678901234.123456");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith("12345678901234.123456");

    harness.cleanup();
  });

  it("normalizes integer drafts to plain digits without going through Number", () => {
    // PostgreSQL's integer input rejects exponent and decimal-point forms
    // like "1e3" or "1000.0". Normalizing moves the decimal point exactly,
    // so "9007199254740993.0" still submits …993 instead of the
    // Number()-rounded …992 (PRS-1211, PRS-1210). Fractions stay as typed.
    for (const [draft, expected] of [
      ["1e3", "1000"],
      ["1000.0", "1000"],
      ["5.", "5"],
      ["+2.50e1", "+25"],
      ["9007199254740993.0", "9007199254740993"],
      ["1.5", "1.5"],
      ["1e-3", "1e-3"],
      ["0.100", "0.100"],
    ] as const) {
      const onSubmit = vi.fn();
      const harness = renderNumericInput({ onSubmit, value: 1 });

      act(() => {
        inputText(harness.input, draft);
      });
      act(() => {
        pressEnter(harness.input);
      });

      expect(onSubmit).toHaveBeenCalledWith(expected);

      harness.cleanup();
    }
  });

  it("submits a zero draft with a huge exponent as plain zero instead of throwing", () => {
    // "0e999…9" validates (it is a finite number, 0), but expanding its
    // exponent once overflowed Number(exponent) to Infinity and made
    // "0".repeat throw a RangeError. Zero with any exponent is simply
    // zero, so the check runs before the expansion.
    const onSubmit = vi.fn();
    const harness = renderNumericInput({ onSubmit, value: 1 });

    act(() => {
      inputText(harness.input, `0e${"9".repeat(400)}`);
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith("0");

    harness.cleanup();
  });

  it("submits a YEAR zero draft as the number 0 instead of the string '0'", () => {
    // MySQL reads the string '0' in a YEAR column as the two-digit year
    // 2000, while numeric 0 stores 0000. Nonzero YEAR drafts keep their
    // text form.
    const onSubmit = vi.fn();
    const harness = renderNumericInput({
      column: createYearColumn(),
      onSubmit,
      value: 1901,
    });

    act(() => {
      inputText(harness.input, "0");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith(0);

    harness.cleanup();

    const nonzeroOnSubmit = vi.fn();
    const nonzeroHarness = renderNumericInput({
      column: createYearColumn(),
      onSubmit: nonzeroOnSubmit,
      value: 2000,
    });

    act(() => {
      inputText(nonzeroHarness.input, "1901");
    });
    act(() => {
      pressEnter(nonzeroHarness.input);
    });

    expect(nonzeroOnSubmit).toHaveBeenCalledWith("1901");

    nonzeroHarness.cleanup();
  });

  it("rejects hex-style literals instead of staging them as text", () => {
    // `Number("0x1F")` is 31, but the staged text "0x1F" would sit as TEXT
    // under SQLite's NUMERIC affinity (PRS-1221) and make PostgreSQL's
    // numeric input fail. Only decimal literals validate.
    const onSubmit = vi.fn();
    const harness = renderNumericInput({ onSubmit, value: 1 });

    act(() => {
      inputText(harness.input, "0x1F");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).not.toHaveBeenCalled();
    expect(harness.container.querySelector('[role="alert"]')?.textContent).toBe(
      "Enter a valid number",
    );
    expect(harness.input.getAttribute("aria-invalid")).toBe("true");

    act(() => {
      inputText(harness.input, "31");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith("31");
    expect(harness.container.querySelector('[role="alert"]')).toBeNull();

    harness.cleanup();
  });

  it("rejects a long invalid draft without quadratic backtracking", () => {
    // `\d+\.?\d*` let `\d+` and `\d*` divide the same digits between them,
    // so a draft of thousands of digits followed by a stray character took
    // seconds to reject, blocking the synchronous save. The dot group owns
    // the dot now, so the same draft is rejected immediately.
    const draft = `1${"9".repeat(30000)}x`;
    const onSubmit = vi.fn();
    const harness = renderNumericInput({ onSubmit, value: 1 });
    const start = performance.now();

    act(() => {
      inputText(harness.input, draft);
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(performance.now() - start).toBeLessThan(1000);
    expect(onSubmit).not.toHaveBeenCalled();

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

    // Correcting the draft stages the validated text and clears the message.
    act(() => {
      inputText(harness.input, "42.5");
    });
    act(() => {
      pressEnter(harness.input);
    });

    expect(onSubmit).toHaveBeenCalledWith("42.5");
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
