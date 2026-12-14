import type { Cell as TableCell } from "@tanstack/react-table";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import type { Column } from "../../../data/adapter";
import {
  formatDefaultExpression,
  getExactDefaultExpression,
} from "./DefaultValueCell";
import { getCell } from "./get-cell";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createColumn(args: {
  affinity?: string;
  defaultValue?: string | null;
  group: Column["datatype"]["group"];
  isArray?: boolean;
  nullable?: boolean;
  typeName: string;
}): Column {
  const {
    affinity,
    defaultValue = null,
    group,
    isArray = false,
    nullable = true,
    typeName,
  } = args;

  return {
    datatype: {
      affinity,
      group,
      isArray,
      isNative: true,
      name: typeName,
      options: [],
      schema: "pg_catalog",
    },
    defaultValue,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: !nullable && defaultValue == null,
    name: "value",
    nullable,
    pkPosition: null,
    schema: "public",
    table: "users",
  };
}

function createCell(
  value: unknown,
): TableCell<Record<string, unknown>, unknown> {
  return {
    getValue: () => value,
  } as unknown as TableCell<Record<string, unknown>, unknown>;
}

describe("getCell", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("highlights matches for non-string displayed values", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const column = createColumn({ group: "numeric", typeName: "int4" });

    act(() => {
      root.render(
        <>{getCell({ cell: createCell(12345), column, searchTerm: "23" })}</>,
      );
    });

    const matches = container.querySelectorAll(
      'mark[data-search-match="true"]',
    );

    expect(matches).toHaveLength(1);
    expect(matches[0]?.textContent).toBe("23");
    expect(container.textContent).toBe("12345");

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("renders infinite and BC temporal values as their Postgres text", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const values: Array<[string, string]> = [
      ["timestamp", "infinity"],
      ["timestamptz", "-infinity"],
      ["date", "infinity"],
      ["timestamp", "2000-01-01 00:00:00 BC"],
    ];

    for (const [typeName, value] of values) {
      const column = createColumn({ group: "datetime", typeName });

      act(() => {
        root.render(<>{getCell({ cell: createCell(value), column })}</>);
      });

      expect(container.textContent).toBe(value);
    }

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  describe("bytes columns", () => {
    function renderText(value: unknown, column: Column): string {
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);

      act(() => {
        root.render(<>{getCell({ cell: createCell(value), column })}</>);
      });

      const text = container.textContent ?? "";

      act(() => {
        root.unmount();
      });
      container.remove();

      return text;
    }

    const hello = [72, 101, 108, 108, 111];
    const bufferJson = { type: "Buffer", data: hello };

    it.each([
      ["Postgres bytea", createColumn({ group: "string", typeName: "bytea" })],
      ["MySQL blob", createColumn({ group: "string", typeName: "blob" })],
      [
        "MySQL varbinary",
        createColumn({ group: "string", typeName: "varbinary" }),
      ],
    ])("renders %s as hex", (_label, column) => {
      expect(renderText(bufferJson, column)).toBe("\\x48656c6c6f");
      expect(renderText({ type: "Buffer", data: [] }, column)).toBe("\\x");
      expect(renderText(null, column)).toBe("NULL");
    });

    it("renders a SQLite BLOB as hex", () => {
      const column = createColumn({
        affinity: "BLOB",
        group: "raw",
        typeName: "BLOB",
      });

      expect(renderText(Uint8Array.from(hello), column)).toBe("\\x48656c6c6f");
      expect(
        renderText(JSON.parse(JSON.stringify(Uint8Array.from(hello))), column),
      ).toBe("\\x48656c6c6f");
    });

    it("cuts long values short and says how many bytes there are", () => {
      const column = createColumn({ group: "string", typeName: "bytea" });
      const data = Array.from({ length: 100 }, () => 0xab);

      expect(renderText({ type: "Buffer", data }, column)).toBe(
        `\\x${"ab".repeat(64)}… (100 bytes)`,
      );
    });

    it("leaves JSON and text columns as they were", () => {
      const jsonb = createColumn({ group: "json", typeName: "jsonb" });
      const text = createColumn({ group: "string", typeName: "text" });

      expect(renderText(bufferJson, jsonb)).toBe(
        JSON.stringify(bufferJson, null, 2),
      );
      expect(renderText("hello", text)).toBe("hello");
    });
  });

  describe("untouched cells in the insert row (PRS-1370)", () => {
    const mountedRoots: Root[] = [];

    afterEach(() => {
      act(() => {
        for (const root of mountedRoots.splice(0)) {
          root.unmount();
        }
      });
    });

    function renderUntouched(column: Column) {
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      mountedRoots.push(root);

      act(() => {
        root.render(<>{getCell({ cell: createCell(undefined), column })}</>);
      });

      return { container };
    }

    it.each([
      ["string", "text"],
      ["numeric", "int4"],
      ["boolean", "bool"],
      ["datetime", "timestamp"],
      ["json", "jsonb"],
    ] as const)(
      "marks a required %s column with no database default as required, not as a value Studio will fill in",
      (group, typeName) => {
        const harness = renderUntouched(
          createColumn({ group, nullable: false, typeName }),
        );

        expect(harness.container.textContent).toBe("(required)");
      },
    );

    it("shows the database default expression", () => {
      const harness = renderUntouched(
        createColumn({
          defaultValue: "now()",
          group: "datetime",
          nullable: false,
          typeName: "timestamptz",
        }),
      );

      expect(harness.container.textContent).toBe("(default) now()");
    });

    it("shows a Postgres literal default without its type cast", () => {
      const harness = renderUntouched(
        createColumn({
          defaultValue: "'User'::user_role",
          group: "enum",
          nullable: false,
          typeName: "user_role",
        }),
      );

      expect(harness.container.textContent).toBe("(default) 'User'");
    });

    it("shows an empty-string default as '' instead of nothing (MySQL reports it unquoted)", () => {
      const harness = renderUntouched(
        createColumn({
          defaultValue: "",
          group: "string",
          nullable: false,
          typeName: "varchar",
        }),
      );

      expect(harness.container.textContent).toBe("(default) ''");
    });

    it("renders a hostile default expression as plain text", () => {
      const harness = renderUntouched(
        createColumn({
          defaultValue: "'<img src=x onerror=alert(1)>'::text",
          group: "string",
          nullable: false,
          typeName: "text",
        }),
      );

      expect(harness.container.querySelector("img")).toBeNull();
      expect(harness.container.textContent).toBe(
        "(default) '<img src=x onerror=alert(1)>'",
      );
    });

    it("shortens a very long default expression", () => {
      const harness = renderUntouched(
        createColumn({
          defaultValue: `'${"x".repeat(100_000)}'`,
          group: "string",
          nullable: false,
          typeName: "text",
        }),
      );

      expect(harness.container.textContent.length).toBeLessThan(200);
      expect(harness.container.textContent).toMatch(/…$/);
    });

    it("keeps the exact expression for the tooltip, cast included", () => {
      expect(formatDefaultExpression("'-1'::integer")).toBe("'-1'");
      expect(getExactDefaultExpression("'-1'::integer")).toBe("'-1'::integer");
      expect(getExactDefaultExpression("")).toBe("''");
    });

    it("shows NULL for a nullable column with no default", () => {
      const harness = renderUntouched(
        createColumn({ group: "string", nullable: true, typeName: "text" }),
      );

      expect(harness.container.textContent).toBe("NULL");
    });
  });
});
