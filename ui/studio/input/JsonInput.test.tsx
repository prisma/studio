import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column } from "@/data/adapter";

import { JsonInput } from "./JsonInput";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const column = {
  datatype: {
    group: "json",
    isArray: false,
    isNative: true,
    name: "jsonb",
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
  name: "doc",
  nullable: true,
  pkPosition: null,
  schema: "public",
  table: "things",
} as unknown as Column;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

function renderJsonInput() {
  const onNavigate = vi.fn();
  const onSubmit = vi.fn();
  const nextContainer = document.createElement("div");
  container = nextContainer;
  document.body.appendChild(nextContainer);
  const nextRoot = createRoot(nextContainer);
  root = nextRoot;

  act(() => {
    nextRoot.render(
      <JsonInput
        column={column}
        context="edit"
        onNavigate={onNavigate}
        onSubmit={onSubmit}
        readonly={false}
        value={{ a: 1 }}
      />,
    );
  });

  const textarea = nextContainer.querySelector("textarea")!;
  const type = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(textarea, value);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const press = (key: string) =>
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }),
      );
    });
  const alert = () => nextContainer.querySelector('[role="alert"]');

  return { alert, onNavigate, onSubmit, press, textarea, type };
}

describe("JsonInput", () => {
  it.each(['{"a": 1,', '{"a": 1,}', "{broken", "   "])(
    "blocks %j with a message and keeps the text",
    (draft) => {
      const { alert, onNavigate, onSubmit, press, textarea, type } =
        renderJsonInput();

      type(draft);
      press("Enter");
      press("Tab");

      expect(alert()?.textContent).toContain("Not valid JSON");
      expect(textarea.getAttribute("aria-invalid")).toBe("true");
      expect(textarea.value).toBe(draft);
      expect(onSubmit).not.toHaveBeenCalled();
      expect(onNavigate).not.toHaveBeenCalled();
    },
  );

  it("clears the message on typing and submits once the JSON is valid", () => {
    const { alert, onSubmit, press, type } = renderJsonInput();

    type('{"a": 1,');
    press("Enter");
    type('{"a": 2}');
    expect(alert()).toBeNull();

    press("Enter");
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ a: 2 });
  });

  it("submits null when the text is cleared", () => {
    const { onSubmit, press, type } = renderJsonInput();

    type("");
    press("Enter");
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(null);
  });
});
