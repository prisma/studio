import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Column } from "../../../data/adapter";
import { DataGridHeaderCell } from "./DataGridHeaderCell";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = "";
});

describe("DataGridHeaderCell", () => {
  it("keeps header content shrinkable so narrow columns clip instead of forcing width", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <DataGridHeaderCell
          column={
            {
              datatype: {
                name: "character varying",
              },
              isRequired: true,
              name: "very_long_header_name",
            } as Column
          }
        />,
      );
    });

    const contentRow = container.querySelector("div");
    const textNodes = Array.from(container.querySelectorAll("span"));
    const name = textNodes.find(
      (node) => node.textContent === "very_long_header_name",
    );
    const type = textNodes.find(
      (node) => node.textContent === "character varying",
    );

    expect(contentRow?.className).toContain("min-w-0");
    expect(contentRow?.className).toContain("overflow-hidden");
    expect(name?.className).toContain("min-w-0");
    expect(name?.className).toContain("truncate");
    expect(type?.className).toContain("min-w-0");
    expect(type?.className).toContain("truncate");
    // The type gives way before the column name (see the e2e check with a
    // long SQLite declared type).
    expect(type?.className).toContain("flex-1");

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("shows the common alias for native PostgreSQL catalog type names", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <DataGridHeaderCell
          column={
            {
              datatype: {
                name: "int8",
                schema: "pg_catalog",
              },
              name: "id",
            } as Column
          }
        />,
      );
    });

    expect(container.textContent).toContain("bigint");
    expect(container.textContent).not.toContain("int8");

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  describe("type label casing (PRS-1501)", () => {
    let cleanup: (() => void) | undefined;

    afterEach(() => {
      cleanup?.();
      cleanup = undefined;
    });

    /** Renders a header and returns its type label; `afterEach` unmounts it. */
    function renderTypeLabel(datatype: Partial<Column["datatype"]>) {
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);

      cleanup = () => {
        act(() => {
          root.unmount();
        });
        container.remove();
      };

      act(() => {
        root.render(
          <DataGridHeaderCell
            column={{ datatype, name: "status" } as Column}
          />,
        );
      });

      return container.querySelector<HTMLElement>("[data-column-type-label]");
    }

    it("keeps the original casing of a user-defined PostgreSQL enum type", () => {
      const label = renderTypeLabel({
        group: "enum",
        isNative: false,
        name: "OrderStatus",
        options: ["PENDING", "SHIPPED"],
        schema: "public",
      });

      expect(label?.textContent).toBe("OrderStatus");
      // happy-dom ignores `text-transform`; the e2e test checks what a real
      // browser shows. Here: nothing lowercases the name on screen.
      expect(label?.className).not.toContain("lowercase");
    });

    it("keeps the original casing of a user-defined PostgreSQL enum array type", () => {
      const label = renderTypeLabel({
        group: "enum",
        isArray: true,
        isNative: false,
        name: "OrderStatus[]",
        options: ["PENDING", "SHIPPED"],
        schema: "public",
      });

      expect(label?.textContent).toBe("OrderStatus[]");
      expect(label?.className).not.toContain("lowercase");
    });

    it("still lowercases native types, as every dialect's header does", () => {
      const label = renderTypeLabel({
        isNative: true,
        name: "DateTime",
        schema: "main",
      });

      expect(label?.className).toContain("lowercase");
    });
  });

  it("wraps tooltip icons in trigger spans instead of rendering raw svg triggers", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <DataGridHeaderCell
          column={
            {
              datatype: {
                affinity: "uuid",
                name: "uuid",
              },
              fkColumn: "id",
              fkSchema: "public",
              fkTable: "accounts",
              isAutoincrement: true,
              isComputed: true,
              isRequired: true,
              name: "account_id",
              pkPosition: 1,
            } as Column
          }
        />,
      );
    });

    const iconSvgs = Array.from(container.querySelectorAll("svg"));
    const wrappedTriggerSpans = iconSvgs.filter(
      (svg) =>
        svg.parentElement instanceof HTMLSpanElement &&
        svg.parentElement.className.includes("inline-flex"),
    );

    expect(iconSvgs).toHaveLength(5);
    expect(wrappedTriggerSpans).toHaveLength(5);

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  describe("SQLite declared types (#1386)", () => {
    function renderHeader(datatype: Partial<Column["datatype"]>) {
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);

      act(() => {
        root.render(
          <DataGridHeaderCell
            column={
              {
                // The SQLite adapter marks every type native.
                datatype: { isNative: true, schema: "main", ...datatype },
                name: "col",
              } as Column
            }
          />,
        );
      });

      const typeLabel = container.querySelector<HTMLElement>(
        "[data-column-type-label]",
      );

      return {
        cleanup() {
          act(() => {
            root.unmount();
          });
          container.remove();
        },
        /** Header text: the column name followed by the type label. */
        text: container.textContent,
        /** Opens the label's tooltip (if any) and returns its text. */
        openTooltip(): string | null {
          act(() => {
            typeLabel?.dispatchEvent(
              new FocusEvent("focusin", { bubbles: true }),
            );
          });

          return (
            document.querySelector('[role="tooltip"]')?.textContent ?? null
          );
        },
        typeLabel,
      };
    }

    it("labels the column with its declared type instead of its affinity", () => {
      const header = renderHeader({ affinity: "NUMERIC", name: "datetime" });

      expect(header.text).toBe("coldatetime");

      header.cleanup();
    });

    it("shows long declared types in full", () => {
      const header = renderHeader({ affinity: "TEXT", name: "varchar(255)" });

      expect(header.text).toBe("colvarchar(255)");

      header.cleanup();
    });

    it("shows the declared type as written and the affinity in a tooltip when they differ", () => {
      const header = renderHeader({ affinity: "NUMERIC", name: "DateTime" });

      expect(header.text).toBe("colDateTime");
      expect(header.typeLabel?.className).toContain("lowercase");

      const tooltip = header.openTooltip();

      expect(tooltip).toContain("DateTime");
      expect(tooltip).toContain("SQLite affinity: NUMERIC");

      header.cleanup();
    });

    it("adds no tooltip when the declared type is the affinity", () => {
      const header = renderHeader({ affinity: "INTEGER", name: "integer" });

      expect(header.text).toBe("colinteger");
      expect(header.openTooltip()).toBeNull();

      header.cleanup();
    });

    it("falls back to the affinity for an untyped column and explains it", () => {
      const header = renderHeader({ affinity: "BLOB", name: "" });

      expect(header.text).toBe("colBLOB");

      const tooltip = header.openTooltip();

      expect(tooltip).toContain("No declared type");
      expect(tooltip).toContain("SQLite affinity: BLOB");

      header.cleanup();
    });

    it("keeps dialects without an affinity unchanged", () => {
      const header = renderHeader({
        name: "timestamptz",
        schema: "pg_catalog",
      });

      expect(header.text).toBe("coltimestamptz");
      expect(header.openTooltip()).toBeNull();

      header.cleanup();
    });
  });

  describe("keyboard access and truncated types", () => {
    /** Makes every type label report it is clipped, as in a narrow column. */
    function stubTruncatedTypeLabels() {
      vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
        function (this: HTMLElement) {
          return this.hasAttribute("data-column-type-label") ? 200 : 0;
        },
      );
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
        function (this: HTMLElement) {
          return this.hasAttribute("data-column-type-label") ? 40 : 0;
        },
      );
    }

    afterEach(() => {
      vi.restoreAllMocks();
    });

    function render(column: Partial<Column>) {
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);

      act(() => {
        root.render(
          <DataGridHeaderCell column={{ name: "col", ...column } as Column} />,
        );
      });

      const typeLabel = container.querySelector<HTMLElement>(
        "[data-column-type-label]",
      )!;
      const trigger = container.querySelector<HTMLElement>(
        "[data-column-type-trigger]",
      )!;

      return {
        container,
        trigger,
        typeLabel,
        /** Focuses `element` and returns the open tooltip's text, if any. */
        focus(element: HTMLElement): string | null {
          act(() => {
            element.focus();
          });

          return (
            document.querySelector('[role="tooltip"]')?.textContent ?? null
          );
        },
        cleanup() {
          act(() => {
            root.unmount();
          });
          container.remove();
        },
      };
    }

    it("makes the name and type one keyboard tab stop that opens the affinity tooltip on focus", () => {
      const header = render({
        datatype: { affinity: "NUMERIC", name: "datetime", schema: "main" },
      } as Partial<Column>);

      expect(header.trigger.getAttribute("tabindex")).toBe("0");
      // The column name is part of the trigger: a cut-off type sits under
      // the pin/sort pill on hover, but the name never does.
      expect(header.trigger.textContent).toBe("coldatetime");
      expect(header.focus(header.trigger)).toContain(
        "SQLite affinity: NUMERIC",
      );

      header.cleanup();
    });

    it.each([
      [
        "PostgreSQL",
        { name: "datemultirange", schema: "pg_catalog" },
        "datemultirange",
      ],
      ["MySQL", { name: "varchar", schema: "shop" }, "varchar"],
      [
        "SQLite",
        { affinity: "INTEGER", name: "INTEGER", schema: "main" },
        "INTEGER",
      ],
    ])(
      "shows the full type when a %s type label is truncated",
      (_dialect, datatype, expected) => {
        stubTruncatedTypeLabels();
        const header = render({ datatype } as Partial<Column>);

        expect(header.trigger.getAttribute("tabindex")).toBe("0");
        expect(header.focus(header.trigger)).toBe(expected);

        header.cleanup();
      },
    );

    it.each([
      ["PostgreSQL", { name: "int4", schema: "pg_catalog" }],
      ["MySQL", { name: "int", schema: "shop" }],
      ["SQLite", { affinity: "TEXT", name: "text", schema: "main" }],
    ])(
      "adds no tooltip and no tab stop when a %s type fits and has no differing affinity",
      (_dialect, datatype) => {
        const header = render({ datatype } as Partial<Column>);

        expect(header.trigger.hasAttribute("tabindex")).toBe(false);
        expect(header.focus(header.trigger)).toBeNull();

        header.cleanup();
      },
    );

    it("shows one tooltip with the declared type and affinity when a SQLite label is also truncated", () => {
      stubTruncatedTypeLabels();
      const header = render({
        datatype: {
          affinity: "TEXT",
          name: "CHARACTER VARYING(64)",
          schema: "main",
        },
      } as Partial<Column>);

      const tooltip = header.focus(header.trigger);

      expect(tooltip).toContain("CHARACTER VARYING(64)");
      expect(tooltip).toContain("SQLite affinity: TEXT");
      expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1);

      header.cleanup();
    });

    it("gives every header icon an accessible name and a keyboard tab stop", () => {
      const header = render({
        datatype: { name: "uuid", schema: "pg_catalog" },
        fkColumn: "id",
        fkSchema: "public",
        fkTable: "accounts",
        isAutoincrement: true,
        isComputed: true,
        isRequired: true,
        pkPosition: 1,
      } as Partial<Column>);

      const icons = Array.from(
        header.container.querySelectorAll<HTMLElement>('[role="img"]'),
      );

      // Short names: the header cell is a button whose spoken name includes
      // these, so the details stay in the tooltips.
      expect(icons.map((icon) => icon.getAttribute("aria-label"))).toEqual([
        "Primary key",
        "Foreign key",
        "Auto-increment",
        "Computed",
        "Required",
      ]);
      expect(icons.every((icon) => icon.getAttribute("tabindex") === "0")).toBe(
        true,
      );
      expect(header.focus(icons[0]!)).toBe("Primary key");
      expect(header.focus(icons[1]!)).toBe(
        "Foreign key - references public.accounts.id",
      );

      header.cleanup();
    });

    it("puts a cut-off column name in the tooltip", () => {
      vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(
        200,
      );
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(40);
      const header = render({
        datatype: { name: "text", schema: "pg_catalog" },
        name: "a_rather_long_column_name_that_is_long_and_longer",
      } as Partial<Column>);

      const tooltip = header.focus(header.trigger);

      expect(tooltip).toContain(
        "a_rather_long_column_name_that_is_long_and_longer",
      );
      expect(tooltip).toContain("text");

      header.cleanup();
    });

    it("does not open by itself when a label that was focused without a tooltip gets cut off", () => {
      const observers: ResizeObserverCallback[] = [];

      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: ResizeObserverCallback) {
            observers.push(callback);
          }

          observe() {}

          disconnect() {}

          unobserve() {}
        },
      );

      const header = render({
        datatype: { name: "datemultirange", schema: "pg_catalog" },
      } as Partial<Column>);

      try {
        // Focus while the type fits: there is nothing to show.
        expect(header.focus(header.trigger)).toBeNull();

        // The column is narrowed and the type is now cut off.
        stubTruncatedTypeLabels();
        act(() => {
          for (const callback of observers) {
            callback([], {} as ResizeObserver);
          }
        });

        expect(header.trigger.getAttribute("tabindex")).toBe("0");
        expect(document.querySelector('[role="tooltip"]')).toBeNull();
      } finally {
        vi.unstubAllGlobals();
        header.cleanup();
      }
    });

    it("renders a type name containing markup as text", () => {
      stubTruncatedTypeLabels();
      const markup = '<img src=x onerror="window.__pwned=1">';
      const header = render({
        datatype: { name: markup, schema: "main" },
      } as Partial<Column>);

      expect(header.typeLabel.textContent).toBe(markup);
      expect(header.focus(header.trigger)).toBe(markup);
      expect(document.querySelector("img")).toBeNull();

      header.cleanup();
    });
  });
});
