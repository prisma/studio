import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column } from "@/data/adapter";

import { EnumInput } from "./EnumInput";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const OPTIONS = ["draft", "open", "paid", "void"];

function createEnumColumn(args: {
  defaultValue?: string | null;
  dialect: "mysql" | "postgres";
  nullable: boolean;
}): Column {
  const { defaultValue = null, dialect, nullable } = args;

  // A PostgreSQL enum is a user-defined type; a MySQL enum is a native
  // column type that lists its values. Both reach the same editor.
  return {
    datatype:
      dialect === "postgres"
        ? {
            group: "enum",
            isArray: false,
            isNative: false,
            name: "invoice_status",
            options: OPTIONS,
            schema: "public",
          }
        : {
            group: "enum",
            isArray: false,
            isNative: true,
            name: "enum",
            options: OPTIONS,
            schema: "db",
          },
    defaultValue,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: !nullable && defaultValue == null,
    name: "status",
    nullable,
    pkPosition: null,
    schema: dialect === "postgres" ? "public" : "db",
    table: "invoices",
  } as Column;
}

let mounted: { container: HTMLElement; root: Root } | undefined;

afterEach(() => {
  if (mounted) {
    const { container, root } = mounted;

    act(() => {
      root.unmount();
    });
    container.remove();
    mounted = undefined;
  }

  document.body.innerHTML = "";
});

function renderEnumInput(args: {
  column: Column;
  context?: "edit" | "insert";
  onSubmit: (value: string | null | undefined) => void;
  value: unknown;
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { container, root };

  act(() => {
    root.render(
      <EnumInput
        column={args.column}
        context={args.context ?? "edit"}
        onSubmit={args.onSubmit}
        options={args.column.datatype.options}
        readonly={false}
        value={args.value}
      />,
    );
  });

  return container;
}

/** The value's button, found by its text (whatever its role). */
function option(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find((element) => element.textContent?.trim() === label);

  if (!button) {
    throw new Error(`No option "${label}"`);
  }

  return button;
}

function focusedLabel(): string | undefined {
  return document.activeElement?.textContent?.trim();
}

/** Presses a key on whatever has focus, and lets focus moves settle. */
async function press(key: string) {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }),
    );
    // Let any focus move settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("EnumInput keyboard", () => {
  describe("PostgreSQL enum", () => {
    const dialect = "postgres";

    it("moves focus onto the current value when the options get focus", () => {
      const container = renderEnumInput({
        column: createEnumColumn({ dialect, nullable: false }),
        onSubmit: vi.fn(),
        value: "open",
      });

      // The cell editor's popover focuses the first tabbable element.
      act(() => {
        container
          .querySelector<HTMLElement>('[role="group"][tabindex="0"]')
          ?.focus();
      });

      expect(focusedLabel()).toBe("open");
      expect(option(container, "open").getAttribute("aria-checked")).toBe(
        "true",
      );
    });

    it("arrow keys move to a value and Enter submits it", async () => {
      const onSubmit = vi.fn();
      const container = renderEnumInput({
        column: createEnumColumn({ dialect, nullable: false }),
        onSubmit,
        value: "open",
      });

      act(() => {
        option(container, "open").focus();
      });
      await press("ArrowDown");
      await press("ArrowDown");

      expect(focusedLabel()).toBe("void");
      expect(option(container, "void").getAttribute("aria-checked")).toBe(
        "true",
      );

      await press("Enter");

      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit).toHaveBeenCalledWith("void");
    });

    it("the up arrow wraps from the first value to the last", async () => {
      const onSubmit = vi.fn();
      const container = renderEnumInput({
        column: createEnumColumn({ dialect, nullable: false }),
        onSubmit,
        value: "draft",
      });

      act(() => {
        option(container, "draft").focus();
      });
      await press("ArrowUp");
      await press("Enter");

      expect(onSubmit).toHaveBeenCalledWith("void");
    });

    it("End and PageUp move to the last and first value", async () => {
      const onSubmit = vi.fn();
      const container = renderEnumInput({
        column: createEnumColumn({ dialect, nullable: false }),
        onSubmit,
        value: "open",
      });

      act(() => {
        option(container, "open").focus();
      });
      await press("End");

      expect(focusedLabel()).toBe("void");

      await press("PageUp");

      expect(focusedLabel()).toBe("draft");

      await press("Enter");

      expect(onSubmit).toHaveBeenCalledWith("draft");
    });

    it("clicking the picked value again keeps it picked", async () => {
      const onSubmit = vi.fn();
      const container = renderEnumInput({
        column: createEnumColumn({ dialect, nullable: false }),
        onSubmit,
        value: "open",
      });

      act(() => {
        option(container, "open").click();
      });

      expect(option(container, "open").getAttribute("aria-checked")).toBe(
        "true",
      );

      await press("Enter");

      expect(onSubmit).not.toHaveBeenCalled();
    });

    it("arrow keys move from the current value when the row itself has focus", async () => {
      // A click on the row's empty padding focuses the row, not a value.
      const onSubmit = vi.fn();
      const container = renderEnumInput({
        column: createEnumColumn({ dialect, nullable: false }),
        onSubmit,
        value: "open",
      });
      const row = container.querySelector<HTMLElement>('[role="group"]');

      if (!row) {
        throw new Error("No values row");
      }

      act(() => {
        row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        row.focus();
      });

      expect(document.activeElement).toBe(row);

      await press("ArrowDown");

      expect(focusedLabel()).toBe("paid");

      await press("Enter");

      expect(onSubmit).toHaveBeenCalledWith("paid");
    });

    it("Escape submits nothing after the arrow keys moved", async () => {
      const onSubmit = vi.fn();
      const container = renderEnumInput({
        column: createEnumColumn({ dialect, nullable: false }),
        onSubmit,
        value: "open",
      });

      act(() => {
        option(container, "open").focus();
      });
      await press("ArrowDown");
      await press("Escape");

      expect(onSubmit).not.toHaveBeenCalled();
    });

    it("Enter without moving submits nothing", async () => {
      const onSubmit = vi.fn();
      const container = renderEnumInput({
        column: createEnumColumn({ dialect, nullable: false }),
        onSubmit,
        value: "open",
      });

      act(() => {
        option(container, "open").focus();
      });
      await press("Enter");

      expect(onSubmit).not.toHaveBeenCalled();
    });

    it("arrow keys reach (NULL) in a nullable column", async () => {
      const onSubmit = vi.fn();
      const container = renderEnumInput({
        column: createEnumColumn({ dialect, nullable: true }),
        onSubmit,
        value: "draft",
      });

      act(() => {
        option(container, "draft").focus();
      });
      await press("ArrowLeft");

      expect(focusedLabel()).toBe("(NULL)");

      await press("Enter");

      expect(onSubmit).toHaveBeenCalledWith(null);
    });

    it("arrow keys reach the untouched choice in the insert row", async () => {
      const onSubmit = vi.fn();
      const container = renderEnumInput({
        column: createEnumColumn({
          defaultValue: "open",
          dialect,
          nullable: false,
        }),
        context: "insert",
        onSubmit,
        value: "paid",
      });

      act(() => {
        option(container, "paid").focus();
      });
      await press("Home");

      expect(focusedLabel()).toBe("(default value)");

      await press("Enter");

      expect(onSubmit).toHaveBeenCalledWith(undefined);
    });
  });

  // EnumInput never reads the column's type, so this only shows that a
  // column shaped like a MySQL `enum` reaches the same behaviour.
  describe("MySQL enum column", () => {
    it("arrow keys move to a value and Enter submits it", async () => {
      const onSubmit = vi.fn();
      const container = renderEnumInput({
        column: createEnumColumn({ dialect: "mysql", nullable: false }),
        onSubmit,
        value: "open",
      });

      act(() => {
        option(container, "open").focus();
      });
      await press("ArrowDown");
      await press("Enter");

      expect(onSubmit).toHaveBeenCalledWith("paid");
    });
  });
});
