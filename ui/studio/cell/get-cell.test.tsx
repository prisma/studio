import type { Cell as TableCell } from "@tanstack/react-table";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import type { Column } from "../../../data/adapter";
import { getCell } from "./get-cell";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createColumn(
  args: {
    affinity?: string;
    group: Column["datatype"]["group"];
    isArray?: boolean;
    typeName: string;
  },
  overrides: Partial<Column> = {},
): Column {
  const { affinity, group, isArray = false, typeName } = args;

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
    schema: "public",
    table: "users",
    ...overrides,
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

  describe("insert-row draft placeholders", () => {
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

    it.each([
      ["string", "text"],
      ["numeric", "int4"],
      ["datetime", "timestamp"],
      ["boolean", "bool"],
      ["json", "jsonb"],
    ])(
      "shows (required) instead of a made-up value for a required %s column without a default",
      (group, typeName) => {
        const column = createColumn(
          { group: group as Column["datatype"]["group"], typeName },
          { isRequired: true, nullable: false },
        );

        expect(renderText(undefined, column)).toBe("(required)");
      },
    );

    it("shows (required) for a required foreign-key column without a default", () => {
      const column = createColumn(
        { group: "numeric", typeName: "int4" },
        {
          fkColumn: "users.id",
          fkSchema: "public",
          fkTable: "users",
          isRequired: true,
          nullable: false,
        },
      );

      expect(renderText(undefined, column)).toBe("(required)");
    });

    it("shows (default value) for a column with a database default", () => {
      const column = createColumn(
        { group: "numeric", typeName: "int4" },
        { defaultValue: "42", nullable: false },
      );

      expect(renderText(undefined, column)).toBe("(default value)");
    });

    it("shows NULL for a nullable column without a default", () => {
      const column = createColumn({ group: "string", typeName: "text" });

      expect(renderText(undefined, column)).toBe("NULL");
    });

    it("shows typed values even for required columns", () => {
      const column = createColumn(
        { group: "string", typeName: "text" },
        { isRequired: true, nullable: false },
      );

      expect(renderText("hello", column)).toBe("hello");
    });
  });
});
