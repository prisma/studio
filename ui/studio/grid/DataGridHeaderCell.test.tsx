import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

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
    const name = textNodes.find((node) =>
      node.textContent?.includes("very_long_header_name"),
    );
    const type = textNodes.find((node) =>
      node.textContent?.includes("character varying"),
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
                datatype: { schema: "main", ...datatype },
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
});
