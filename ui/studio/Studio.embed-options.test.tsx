import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  Adapter,
  AdapterDeleteResult,
  AdapterError,
  AdapterInsertResult,
  AdapterIntrospectResult,
  AdapterQueryResult,
  AdapterRawResult,
  AdapterUpdateResult,
  Column,
} from "../../data";
import { StudioContextProvider } from "./context";
import { DataGridHeaderCell } from "./grid/DataGridHeaderCell";
import { ColumnTypeLabel } from "./input/ColumnTypeLabel";
import { Studio } from "./Studio";

vi.mock("../../checkpoint", () => ({
  check: vi.fn(() => Promise.resolve(undefined)),
}));

(
  globalThis as {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
    VERSION_INJECTED_AT_BUILD_TIME?: string;
  }
).IS_REACT_ACT_ENVIRONMENT = true;
(
  globalThis as { VERSION_INJECTED_AT_BUILD_TIME?: string }
).VERSION_INJECTED_AT_BUILD_TIME = "0.0.0-test";

const ID_COLUMN: Column = {
  datatype: {
    affinity: "numeric",
    format: "integer",
    group: "numeric",
    isArray: false,
    isNative: true,
    name: "int4",
    options: [],
    schema: "pg_catalog",
  },
  defaultValue: null,
  fkColumn: null,
  fkSchema: null,
  fkTable: null,
  isAutoincrement: true,
  isComputed: false,
  isRequired: false,
  name: "id",
  nullable: false,
  pkPosition: 1,
  schema: "public",
  table: "tasks",
};

const TITLE_COLUMN: Column = {
  datatype: {
    affinity: "string",
    format: "text",
    group: "string",
    isArray: false,
    isNative: true,
    name: "text",
    options: [],
    schema: "pg_catalog",
  },
  defaultValue: null,
  fkColumn: null,
  fkSchema: null,
  fkTable: null,
  isAutoincrement: false,
  isComputed: false,
  isRequired: true,
  name: "title",
  nullable: false,
  pkPosition: null,
  schema: "public",
  table: "tasks",
};

const INTROSPECTION: AdapterIntrospectResult = {
  filterOperators: ["=", "!="],
  query: { parameters: [], sql: "SELECT 1" },
  schemas: {
    public: {
      name: "public",
      tables: {
        lists: {
          columns: {
            id: { ...ID_COLUMN, table: "lists" },
          },
          name: "lists",
          schema: "public",
        },
        tasks: {
          columns: {
            id: ID_COLUMN,
            title: TITLE_COLUMN,
          },
          name: "tasks",
          schema: "public",
        },
      },
    },
  },
  timezone: "UTC",
};

function createTestAdapter(options?: { failQuery?: boolean }) {
  const queryMock = vi.fn(
    (): Promise<[AdapterError] | [null, AdapterQueryResult]> => {
      if (options?.failQuery) {
        return Promise.resolve([
          {
            adapterSource: "postgresql",
            message: "Simulated query failure",
            name: "AdapterError",
            query: { parameters: [], sql: "SELECT * FROM tasks" },
          },
        ]);
      }
      return Promise.resolve([
        null,
        {
          filteredRowCount: 1,
          query: { parameters: [], sql: "SELECT * FROM tasks" },
          rows: [{ id: 1, title: "Write tests" }],
        },
      ]);
    },
  );

  const adapter: Adapter = {
    capabilities: {
      sqlDialect: "postgresql",
    },
    defaultSchema: "public",
    introspect: vi.fn(
      (): Promise<[AdapterError] | [null, AdapterIntrospectResult]> =>
        Promise.resolve([null, INTROSPECTION]),
    ),
    query: queryMock,
    raw: vi.fn(
      (): Promise<[AdapterError] | [null, AdapterRawResult]> =>
        Promise.resolve([
          null,
          {
            query: { parameters: [], sql: "" },
            rowCount: 0,
            rows: [],
          },
        ]),
    ),
    insert: vi.fn(
      (): Promise<[AdapterError] | [null, AdapterInsertResult]> =>
        Promise.resolve([
          null,
          { query: { parameters: [], sql: "" }, rows: [] },
        ]),
    ),
    update: vi.fn(
      (): Promise<[AdapterError] | [null, AdapterUpdateResult]> =>
        Promise.resolve([
          null,
          {
            query: { parameters: [], sql: "" },
            row: { __ps_updated_at__: "2026-12-14T00:00:00.000Z" },
          },
        ]),
    ),
    delete: vi.fn(
      (): Promise<[AdapterError] | [null, AdapterDeleteResult]> =>
        Promise.resolve([
          null,
          { query: { parameters: [], sql: "" }, rows: [] },
        ]),
    ),
  };

  return { adapter, queryMock };
}

async function flushRender(ticks = 6) {
  for (let index = 0; index < ticks; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

describe("Studio embedding options (allowedViews, chrome, onLocationChange)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.localStorage.clear();
    window.location.hash = "";
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("preserves default chrome, views, and header metadata when optional props are omitted", async () => {
    const { adapter } = createTestAdapter();

    act(() => {
      root.render(<Studio adapter={adapter} />);
    });
    await flushRender();

    expect(
      container.querySelector('[data-testid="studio-navigation"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('button[aria-label="Close navigation"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('button[aria-label="Refresh schema"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="studio-main-pane"] h1')
        ?.textContent,
    ).toBe("lists");
    const mainPane = container.querySelector(
      '[data-testid="studio-main-pane"]',
    );
    expect(mainPane?.className).toContain("m-1.5");
  });

  it("hides navigation, inset framing, command palette, table heading, and refresh schema when chrome flags are disabled", async () => {
    const { adapter } = createTestAdapter();

    act(() => {
      root.render(
        <Studio
          adapter={adapter}
          chrome={{
            columnBadges: false,
            columnTypes: false,
            commandPalette: false,
            inset: false,
            navigation: false,
            refreshSchema: false,
            tableHeading: false,
          }}
        />,
      );
    });
    await flushRender();

    expect(
      container.querySelector('[data-testid="studio-navigation"]'),
    ).toBeNull();
    expect(
      container.querySelector('button[aria-label="Close navigation"]'),
    ).toBeNull();
    expect(
      container.querySelector('button[aria-label="Open navigation"]'),
    ).toBeNull();
    expect(
      container.querySelector('button[aria-label="Refresh schema"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="studio-main-pane"] h1'),
    ).toBeNull();

    const mainPane = container.querySelector(
      '[data-testid="studio-main-pane"]',
    );
    expect(mainPane?.className).not.toContain("m-1.5");
    expect(mainPane?.className).not.toContain("shadow-xs");

    // ⌘K must not open the Studio command palette when commandPalette is false.
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", metaKey: true }),
      );
    });
    await flushRender(2);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("enforces allowedViews on hash navigation, sidebar items, and error toast Console action", async () => {
    const toastErrorSpy = vi.spyOn(toast, "error");
    window.location.hash = "#view=sql";
    const { adapter, queryMock } = createTestAdapter({ failQuery: true });

    act(() => {
      root.render(<Studio adapter={adapter} allowedViews={["table"]} />);
    });
    await flushRender();

    // Disallowed views are not shown in Navigation.
    const navText =
      container.querySelector('[data-testid="studio-navigation"]')
        ?.textContent ?? "";
    expect(navText).not.toContain("Visualizer");
    expect(navText).not.toContain("Console");
    expect(navText).not.toContain("SQL");

    // `#view=sql` fell back to the allowed `table` view and ran the table query.
    expect(queryMock).toHaveBeenCalled();

    // Error toast omits the Console jump action because "console" is not allowed.
    expect(toastErrorSpy).toHaveBeenCalled();
    const toastOptions = toastErrorSpy.mock.calls[0]?.[1] as
      | { action?: unknown }
      | undefined;
    expect(toastOptions?.action).toBeUndefined();
  });

  it("reports resolved view, schema, and table via onLocationChange", async () => {
    const onLocationChange = vi.fn();
    const { adapter } = createTestAdapter();

    act(() => {
      root.render(
        <Studio adapter={adapter} onLocationChange={onLocationChange} />,
      );
    });
    await flushRender();

    expect(onLocationChange).toHaveBeenCalledWith({
      schema: "public",
      table: "lists",
      view: "table",
    });

    act(() => {
      window.location.hash = "#view=table&schema=public&table=tasks";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await flushRender();

    expect(onLocationChange).toHaveBeenLastCalledWith({
      schema: "public",
      table: "tasks",
      view: "table",
    });
  });

  it("hides column types and key badges in DataGridHeaderCell and ColumnTypeLabel when chrome flags are false", () => {
    const { adapter } = createTestAdapter();

    act(() => {
      root.render(
        <StudioContextProvider
          adapter={adapter}
          chrome={{ columnBadges: false, columnTypes: false }}
        >
          <DataGridHeaderCell column={ID_COLUMN} />
          <ColumnTypeLabel column={ID_COLUMN}>
            <input aria-label="cell-editor" />
          </ColumnTypeLabel>
        </StudioContextProvider>,
      );
    });

    expect(container.querySelector("[data-column-type-label]")).toBeNull();
    expect(container.querySelector('[aria-label="Primary key"]')).toBeNull();
    expect(container.querySelector('[aria-label="Auto-increment"]')).toBeNull();
    expect(container.textContent).not.toContain("type: int4");
    expect(
      container.querySelector('input[aria-label="cell-editor"]'),
    ).not.toBeNull();
  });
});
