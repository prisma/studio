import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column } from "@/data/adapter";

import { TimeInput } from "./TimeInput";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createColumn(): Column {
  return {
    datatype: {
      format: "HH:mm:ss",
      group: "time",
      isArray: false,
      isNative: true,
      name: "time",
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
    name: "opens_at",
    nullable: true,
    pkPosition: null,
    schema: "public",
    table: "shops",
  } as Column;
}

function renderTimeInput(args: { startEmpty?: boolean; value: string }) {
  const onSubmit = vi.fn();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <TimeInput
        column={createColumn()}
        context="edit"
        onSubmit={onSubmit}
        readonly={false}
        startEmpty={args.startEmpty}
        value={args.value}
      />,
    );
  });

  const input = container.querySelector("input");

  if (!(input instanceof HTMLInputElement)) {
    throw new Error("Could not find the time input");
  }

  return {
    cleanup: () => act(() => root.unmount()),
    input,
    onSubmit,
    pressEnter() {
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            key: "Enter",
          }),
        );
      });
    },
  };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("TimeInput", () => {
  it("saves NULL when a stored midnight is cleared", () => {
    // An empty draft used to be formatted as 00:00:00, which equals a stored
    // midnight, so clearing that value was treated as no change.
    const view = renderTimeInput({ startEmpty: true, value: "00:00:00" });

    expect(view.input.value).toBe("");
    view.pressEnter();

    expect(view.onSubmit).toHaveBeenCalledTimes(1);
    expect(view.onSubmit).toHaveBeenCalledWith(null);
    view.cleanup();
  });

  it("does not save an unchanged time", () => {
    const view = renderTimeInput({ value: "00:00:00" });

    expect(view.input.value).toBe("00:00:00");
    view.pressEnter();

    expect(view.onSubmit).not.toHaveBeenCalled();
    view.cleanup();
  });
});
