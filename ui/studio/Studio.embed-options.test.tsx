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
  nullable: true,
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

const MANY_TABLES_INTROSPECTION: AdapterIntrospectResult = {
  ...INTROSPECTION,
  schemas: {
    public: {
      name: "public",
      tables: {
        alpha: { columns: { id: ID_COLUMN }, name: "alpha", schema: "public" },
        beta: { columns: { id: ID_COLUMN }, name: "beta", schema: "public" },
        gamma: { columns: { id: ID_COLUMN }, name: "gamma", schema: "public" },
        delta: { columns: { id: ID_COLUMN }, name: "delta", schema: "public" },
      },
    },
  },
};

const PIPE_IDENTIFIERS_INTROSPECTION: AdapterIntrospectResult = {
  ...INTROSPECTION,
  schemas: {
    "a|b": {
      name: "a|b",
      tables: {
        c: { columns: { id: ID_COLUMN }, name: "c", schema: "a|b" },
      },
    },
    a: {
      name: "a",
      tables: {
        "b|c": { columns: { id: ID_COLUMN }, name: "b|c", schema: "a" },
      },
    },
  },
};

function createTestAdapter(options?: {
  defaultSchema?: string;
  failQuery?: boolean;
  introspect?: () => Promise<[AdapterError] | [null, AdapterIntrospectResult]>;
  introspection?: AdapterIntrospectResult;
}) {
  const introspectionData = options?.introspection ?? INTROSPECTION;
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

  const introspectMock = vi.fn(
    options?.introspect ??
      ((): Promise<[AdapterError] | [null, AdapterIntrospectResult]> =>
        Promise.resolve([null, introspectionData])),
  );

  const adapter: Adapter = {
    capabilities: {
      sqlDialect: "postgresql",
    },
    defaultSchema: options?.defaultSchema ?? "public",
    introspect: introspectMock,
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

  return { adapter, introspectMock, queryMock };
}

async function flushRender(ticks = 6) {
  for (let index = 0; index < ticks; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

function pressCommandK() {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", metaKey: true }),
    );
  });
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

  it("preserves default chrome, views, ⌘K palette, and header metadata when optional props are omitted", async () => {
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
      container.querySelector('[data-testid="studio-navigation"]')?.textContent,
    ).toContain("Commands");

    const heading = container.querySelector(
      '[data-testid="studio-main-pane"] h1',
    );
    expect(heading?.textContent).toBe("lists");
    expect(heading?.className).not.toContain("sr-only");

    const mainPane = container.querySelector(
      '[data-testid="studio-main-pane"]',
    );
    expect(mainPane?.className).toContain("m-1.5");

    // ⌘K opens the Studio command palette by default.
    pressCommandK();
    await flushRender(3);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("applies chrome.navigation: false independently (hides sidebar, toggle, 'N more...', and surfaces refresh errors in main pane)", async () => {
    let failNext = false;
    const { adapter } = createTestAdapter({
      introspect: () => {
        if (failNext) {
          return Promise.resolve([
            {
              adapterSource: "postgresql",
              message: "Simulated refresh error",
              name: "AdapterError",
              query: { parameters: [], sql: "SELECT 1" },
            },
          ]);
        }
        return Promise.resolve([null, MANY_TABLES_INTROSPECTION]);
      },
    });

    act(() => {
      root.render(<Studio adapter={adapter} chrome={{ navigation: false }} />);
    });
    await flushRender();

    expect(
      container.querySelector('[data-testid="studio-navigation"]'),
    ).toBeNull();
    expect(
      container.querySelector('button[aria-label="Close navigation"]'),
    ).toBeNull();
    // Other chrome flags remain enabled.
    expect(
      container.querySelector('button[aria-label="Refresh schema"]'),
    ).not.toBeNull();
    const heading = container.querySelector(
      '[data-testid="studio-main-pane"] h1',
    );
    expect(heading?.className).not.toContain("sr-only");
    expect(
      container.querySelector('[data-testid="studio-main-pane"]')?.className,
    ).toContain("m-1.5");

    // With 4 tables and navigation disabled, palette omits "1 more...".
    pressCommandK();
    await flushRender(3);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).not.toContain("1 more...");

    // Close palette and trigger a failing schema refresh: warning surfaces in main pane.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    failNext = true;
    const refreshSchemaBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Refresh schema"]',
    );
    act(() => {
      refreshSchemaBtn?.click();
    });
    await flushRender();
    expect(
      container.querySelector('[data-testid="studio-main-pane"]')?.textContent,
    ).toContain("Schema refresh failed");
  });

  it("omits sidebar instructions in DatabaseUnavailableView when chrome.navigation is false", async () => {
    const { adapter } = createTestAdapter();

    act(() => {
      root.render(
        <Studio
          adapter={adapter}
          chrome={{ navigation: false }}
          hasDatabase={false}
        />,
      );
    });
    await flushRender();

    const text = container.textContent ?? "";
    expect(text).toContain(
      "This Studio session was started without a database URL.",
    );
    expect(text).not.toContain("sidebar");
  });

  it("applies chrome.inset: false independently while preserving sidebar divider", async () => {
    const { adapter } = createTestAdapter();

    act(() => {
      root.render(<Studio adapter={adapter} chrome={{ inset: false }} />);
    });
    await flushRender();

    const mainPane = container.querySelector(
      '[data-testid="studio-main-pane"]',
    );
    expect(mainPane?.className).not.toContain("m-1.5");
    expect(mainPane?.className).not.toContain("shadow-xs");
    // Sidebar remains mounted with a border divider.
    const nav = container.querySelector('[data-testid="studio-navigation"]');
    expect(nav).not.toBeNull();
    expect(nav?.parentElement?.className).toContain("border-r");
  });

  it("applies chrome.commandPalette: false independently (hides Commands hint, ignores ⌘K, and clears open state)", async () => {
    const { adapter } = createTestAdapter();

    // First mount with commandPalette enabled and open it via ⌘K.
    act(() => {
      root.render(
        <Studio adapter={adapter} chrome={{ commandPalette: true }} />,
      );
    });
    await flushRender();
    expect(
      container.querySelector('[data-testid="studio-navigation"]')?.textContent,
    ).toContain("Commands");
    pressCommandK();
    await flushRender(3);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    // Dynamically disabling commandPalette hides Commands hint and closes the open palette.
    act(() => {
      root.render(
        <Studio adapter={adapter} chrome={{ commandPalette: false }} />,
      );
    });
    await flushRender(3);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="studio-navigation"]')?.textContent,
    ).not.toContain("Commands");

    // ⌘K does not open the palette while disabled.
    pressCommandK();
    await flushRender(2);
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // Re-enabling commandPalette does NOT unexpectedly re-open the previously open palette.
    act(() => {
      root.render(
        <Studio adapter={adapter} chrome={{ commandPalette: true }} />,
      );
    });
    await flushRender(2);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("applies chrome.tableHeading: false independently using an sr-only accessible heading", async () => {
    const { adapter } = createTestAdapter();

    act(() => {
      root.render(
        <Studio adapter={adapter} chrome={{ tableHeading: false }} />,
      );
    });
    await flushRender();

    const heading = container.querySelector(
      '[data-testid="studio-main-pane"] h1',
    );
    expect(heading?.textContent).toBe("lists");
    expect(heading?.className).toContain("sr-only");
    // Navigation and refresh schema stay visible.
    expect(
      container.querySelector('[data-testid="studio-navigation"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('button[aria-label="Refresh schema"]'),
    ).not.toBeNull();
  });

  it("applies chrome.refreshSchema: false independently (hides toolbar button and ColumnTypeLabel tooltip instruction)", async () => {
    const { adapter } = createTestAdapter();

    act(() => {
      root.render(
        <Studio adapter={adapter} chrome={{ refreshSchema: false }} />,
      );
    });
    await flushRender();

    expect(
      container.querySelector('button[aria-label="Refresh schema"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="studio-navigation"]'),
    ).not.toBeNull();

    // ColumnTypeLabel renders the type label, and focusing its trigger opens the
    // tooltip WITHOUT the "Refresh schema" hint when chrome.refreshSchema is false.
    act(() => {
      root.render(
        <StudioContextProvider
          adapter={adapter}
          chrome={{ refreshSchema: false }}
        >
          <ColumnTypeLabel column={ID_COLUMN}>
            <input aria-label="cell-editor" />
          </ColumnTypeLabel>
        </StudioContextProvider>,
      );
    });
    await flushRender(2);

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Column type: integer"]',
    );
    expect(trigger).not.toBeNull();
    act(() => {
      trigger?.focus();
    });
    await flushRender(3);
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toContain("Database column type Studio uses");
    expect(tooltip?.textContent).not.toContain("Refresh schema");
  });

  it("applies chrome.columnTypes and chrome.columnBadges independently and never shows 'No declared type' on truncated headers", async () => {
    const { adapter } = createTestAdapter();

    // Default renders formatted type ("integer"), nullable, and key badges.
    act(() => {
      root.render(
        <StudioContextProvider adapter={adapter}>
          <DataGridHeaderCell column={ID_COLUMN} />
          <ColumnTypeLabel column={TITLE_COLUMN}>
            <input aria-label="cell-editor" />
          </ColumnTypeLabel>
        </StudioContextProvider>,
      );
    });
    expect(
      container.querySelector("[data-column-type-label]")?.textContent,
    ).toBe("integer");
    expect(
      container.querySelector('[aria-label="Primary key"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("type: text");
    expect(container.textContent).toContain("nullable");

    // columnTypes: false alone hides type labels and ColumnTypeLabel strip, but keeps key badges.
    act(() => {
      root.render(
        <StudioContextProvider
          adapter={adapter}
          chrome={{ columnTypes: false }}
        >
          <DataGridHeaderCell column={ID_COLUMN} />
          <ColumnTypeLabel column={TITLE_COLUMN}>
            <input aria-label="cell-editor" />
          </ColumnTypeLabel>
        </StudioContextProvider>,
      );
    });
    expect(container.querySelector("[data-column-type-label]")).toBeNull();
    expect(
      container.querySelector('[aria-label="Primary key"]'),
    ).not.toBeNull();
    expect(container.textContent).not.toContain("type: text");
    expect(container.textContent).not.toContain("nullable");
    expect(
      container.querySelector('input[aria-label="cell-editor"]'),
    ).not.toBeNull();

    // columnBadges: false alone hides PK/auto-increment badges while keeping type labels and required `*`.
    act(() => {
      root.render(
        <StudioContextProvider
          adapter={adapter}
          chrome={{ columnBadges: false }}
        >
          <DataGridHeaderCell column={ID_COLUMN} />
          <DataGridHeaderCell column={TITLE_COLUMN} />
        </StudioContextProvider>,
      );
    });
    expect(container.querySelector('[aria-label="Primary key"]')).toBeNull();
    expect(container.querySelector('[aria-label="Auto-increment"]')).toBeNull();
    expect(container.querySelector('[aria-label="Required"]')).not.toBeNull();
    expect(
      container.querySelector("[data-column-type-label]")?.textContent,
    ).toBe("integer");

    // Truncated column name with columnTypes: false shows full name tooltip and NEVER "No declared type".
    const origScrollWidth = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollWidth",
    );
    const origClientWidth = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
      configurable: true,
      get: () => 240,
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 60,
    });

    try {
      act(() => {
        root.render(
          <StudioContextProvider
            adapter={adapter}
            chrome={{ columnTypes: false }}
          >
            <DataGridHeaderCell
              column={{ ...ID_COLUMN, name: "very_long_column_name" }}
            />
          </StudioContextProvider>,
        );
      });
      await flushRender(2);

      const trigger = container.querySelector<HTMLElement>(
        "[data-column-type-trigger]",
      );
      expect(trigger?.getAttribute("tabindex")).toBe("0");
      act(() => {
        trigger?.focus();
      });
      await flushRender(3);

      const tooltip = document.querySelector('[role="tooltip"]');
      expect(tooltip?.textContent).toContain("very_long_column_name");
      expect(tooltip?.textContent).not.toContain("No declared type");
    } finally {
      if (origScrollWidth) {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollWidth",
          origScrollWidth,
        );
      }
      if (origClientWidth) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientWidth",
          origClientWidth,
        );
      }
    }
  });

  it("enforces allowedViews across hash rewrite, sidebar services, command palette, and error toast", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("[]", { status: 200 }));
    const toastErrorSpy = vi.spyOn(toast, "error");
    window.location.hash = "#view=sql";
    const { adapter, queryMock } = createTestAdapter({ failQuery: true });

    act(() => {
      root.render(
        <Studio
          adapter={adapter}
          allowedViews={["table"]}
          streamsUrl="/api/streams"
          temporalUrl="/api/temporal"
        />,
      );
    });
    await flushRender();

    // Disallowed #view=sql was cleared/replaced in place so the hash no longer points at sql.
    expect(window.location.hash).not.toContain("view=sql");

    // Disallowed views and services are hidden from Navigation and never fetched.
    const navText =
      container.querySelector('[data-testid="studio-navigation"]')
        ?.textContent ?? "";
    expect(navText).not.toContain("Visualizer");
    expect(navText).not.toContain("Console");
    expect(navText).not.toContain("SQL");
    expect(navText).not.toContain("Streams");
    expect(navText).not.toContain("Temporal");
    expect(fetchSpy).not.toHaveBeenCalled();

    // Command palette hides Visualizer, Console, SQL, and Temporal items while keeping table items.
    pressCommandK();
    await flushRender(3);
    const dialogText =
      document.querySelector('[role="dialog"]')?.textContent ?? "";
    expect(dialogText).toContain("lists");
    expect(dialogText).not.toContain("Visualizer");
    expect(dialogText).not.toContain("Console");
    expect(dialogText).not.toContain("SQL");
    expect(dialogText).not.toContain("Workflows");

    // `#view=sql` fell back to the allowed `table` view and ran the table query.
    expect(queryMock).toHaveBeenCalled();

    // Error toast omits the Console jump action because "console" is not allowed.
    expect(toastErrorSpy).toHaveBeenCalled();
    const toastOptions = toastErrorSpy.mock.calls[0]?.[1] as
      | { action?: unknown }
      | undefined;
    expect(toastOptions?.action).toBeUndefined();
  });

  it("defaults to the first runnable allowed view when 'table' is excluded or an earlier view lacks capabilities", async () => {
    const onLocationChange = vi.fn();
    const { adapter } = createTestAdapter();

    // When only "sql" is allowed, defaults to "sql" and hides Tables from sidebar and palette.
    act(() => {
      root.render(
        <Studio
          adapter={adapter}
          allowedViews={["sql"]}
          onLocationChange={onLocationChange}
        />,
      );
    });
    await flushRender();

    expect(onLocationChange).toHaveBeenCalledWith({
      schema: "public",
      table: null,
      view: "sql",
    });
    const navText =
      container.querySelector('[data-testid="studio-navigation"]')
        ?.textContent ?? "";
    expect(navText).toContain("SQL");
    expect(navText).not.toContain("Tables");
    expect(navText).not.toContain("lists");

    pressCommandK();
    await flushRender(3);
    const dialogText =
      document.querySelector('[role="dialog"]')?.textContent ?? "";
    expect(dialogText).not.toContain("lists");
    expect(dialogText).toContain("SQL");

    // Close palette and verify capability-aware fallback: "queries" without queryInsights skips to "table".
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    onLocationChange.mockClear();
    window.location.hash = "";
    act(() => {
      root.render(
        <Studio
          adapter={adapter}
          allowedViews={["queries", "table"]}
          onLocationChange={onLocationChange}
        />,
      );
    });
    await flushRender();

    expect(onLocationChange).toHaveBeenLastCalledWith({
      schema: "public",
      table: "lists",
      view: "table",
    });
  });

  it("fails closed when allowedViews is empty or contains only unrunnable views", async () => {
    const { adapter, queryMock } = createTestAdapter();

    act(() => {
      root.render(<Studio adapter={adapter} allowedViews={[]} />);
    });
    await flushRender();

    expect(
      container.querySelector('[data-testid="studio-no-allowed-views"]'),
    ).not.toBeNull();
    expect(queryMock).not.toHaveBeenCalled();

    // "temporal" without temporalUrl is unrunnable -> also fails closed.
    act(() => {
      root.render(<Studio adapter={adapter} allowedViews={["temporal"]} />);
    });
    await flushRender();

    expect(
      container.querySelector('[data-testid="studio-no-allowed-views"]'),
    ).not.toBeNull();
  });

  it("surfaces startup introspection errors in the main pane when the sidebar Tables block is hidden", async () => {
    const { adapter } = createTestAdapter({
      introspect: () =>
        Promise.resolve([
          {
            adapterSource: "postgresql",
            message: "Simulated startup introspection failure",
            name: "AdapterError",
            query: { parameters: [], sql: "SELECT 1" },
          },
        ]),
    });

    // Sidebar visible, but "table" is disallowed so the Tables block (and its sidebar notice) is hidden.
    act(() => {
      root.render(
        <Studio adapter={adapter} allowedViews={["schema", "sql"]} />,
      );
    });
    await flushRender();

    expect(
      container.querySelector('[data-testid="studio-main-pane"]')?.textContent,
    ).toContain("Could not load schema metadata");
    expect(
      container.querySelector('[data-testid="studio-main-pane"]')?.textContent,
    ).toContain("Retry");
  });

  it("uses the latest allowedViews in onEvent when an in-flight introspection rejects", async () => {
    const toastErrorSpy = vi.spyOn(toast, "error");
    let resolveIntrospect!: (
      value: [AdapterError] | [null, AdapterIntrospectResult],
    ) => void;
    const { adapter } = createTestAdapter({
      introspect: () =>
        new Promise((resolve) => {
          resolveIntrospect = resolve;
        }),
    });

    // Start with all views allowed while introspection is in flight.
    act(() => {
      root.render(<Studio adapter={adapter} />);
    });
    await flushRender(2);

    // Restrict allowedViews to exclude "console" before introspection settles.
    act(() => {
      root.render(<Studio adapter={adapter} allowedViews={["table"]} />);
    });
    await flushRender(2);

    // Reject introspection: error toast must read current allowlist and omit Console action.
    act(() => {
      resolveIntrospect([
        {
          adapterSource: "postgresql",
          message: "Introspection rejected after restriction",
          name: "AdapterError",
          query: { parameters: [], sql: "SELECT 1" },
        },
      ]);
    });
    await flushRender();

    expect(toastErrorSpy).toHaveBeenCalled();
    const toastOptions = toastErrorSpy.mock.calls[0]?.[1] as
      | { action?: unknown }
      | undefined;
    expect(toastOptions?.action).toBeUndefined();
  });

  it("waits for introspection, deduplicates, supports late attachment, validates unknown views, and avoids '|' key collisions in onLocationChange", async () => {
    let resolveIntrospect!: (
      value: [AdapterError] | [null, AdapterIntrospectResult],
    ) => void;
    const { adapter } = createTestAdapter({
      introspect: () =>
        new Promise((resolve) => {
          resolveIntrospect = resolve;
        }),
    });
    const onLocationChange = vi.fn();

    act(() => {
      root.render(
        <Studio adapter={adapter} onLocationChange={onLocationChange} />,
      );
    });
    await flushRender(2);

    // Must NOT emit before introspection resolves.
    expect(onLocationChange).toHaveBeenCalledTimes(0);

    act(() => {
      resolveIntrospect([null, INTROSPECTION]);
    });
    await flushRender();

    expect(onLocationChange).toHaveBeenCalledTimes(1);
    expect(onLocationChange).toHaveBeenLastCalledWith({
      schema: "public",
      table: "lists",
      view: "table",
    });

    // Re-rendering with a new inline closure must not emit a duplicate event.
    const nextCallback = vi.fn();
    act(() => {
      root.render(<Studio adapter={adapter} onLocationChange={nextCallback} />);
    });
    await flushRender(2);
    expect(nextCallback).toHaveBeenCalledTimes(0);

    // Switching table emits once.
    act(() => {
      window.location.hash = "#view=table&schema=public&table=tasks";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await flushRender();
    expect(nextCallback).toHaveBeenCalledTimes(1);
    expect(nextCallback).toHaveBeenLastCalledWith({
      schema: "public",
      table: "tasks",
      view: "table",
    });

    // Non-table views report table: null (never stale table names).
    act(() => {
      window.location.hash = "#view=sql&schema=public&table=tasks";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await flushRender();
    expect(nextCallback).toHaveBeenCalledTimes(2);
    expect(nextCallback).toHaveBeenLastCalledWith({
      schema: "public",
      table: null,
      view: "sql",
    });

    // Unknown hash view emits view: null rather than leaking an invalid string.
    act(() => {
      window.location.hash = "#view=bogus";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await flushRender();
    expect(nextCallback).toHaveBeenCalledTimes(3);
    expect(nextCallback).toHaveBeenLastCalledWith({
      schema: "public",
      table: null,
      view: null,
    });

    // Detaching then re-attaching a callback emits the current location once.
    act(() => {
      root.render(<Studio adapter={adapter} />);
    });
    await flushRender(2);
    const lateCallback = vi.fn();
    act(() => {
      root.render(<Studio adapter={adapter} onLocationChange={lateCallback} />);
    });
    await flushRender(2);
    expect(lateCallback).toHaveBeenCalledTimes(1);
    expect(lateCallback).toHaveBeenLastCalledWith({
      schema: "public",
      table: null,
      view: null,
    });
  });

  it("reports empty schema without placeholder when hasDatabase is false and distinguishes '|' in identifiers", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("[]", { status: 200 }),
    );
    const noDbLocation = vi.fn();
    const { adapter: noDbAdapter } = createTestAdapter({
      defaultSchema: undefined,
    });

    act(() => {
      root.render(
        <Studio
          adapter={noDbAdapter}
          hasDatabase={false}
          onLocationChange={noDbLocation}
          streamsUrl="/api/streams"
        />,
      );
    });
    await flushRender();

    expect(noDbLocation).toHaveBeenCalledTimes(1);
    expect(noDbLocation).toHaveBeenLastCalledWith({
      schema: "",
      table: null,
      view: "stream",
    });

    // Distinct schemas/tables containing '|' do not collide in deduplication.
    const pipeLocation = vi.fn();
    const { adapter: pipeAdapter } = createTestAdapter({
      defaultSchema: "a|b",
      introspection: PIPE_IDENTIFIERS_INTROSPECTION,
    });
    window.location.hash = "#view=table&schema=a%7Cb&table=c";

    act(() => {
      root.render(
        <Studio adapter={pipeAdapter} onLocationChange={pipeLocation} />,
      );
    });
    await flushRender();
    expect(pipeLocation).toHaveBeenCalledTimes(1);
    expect(pipeLocation).toHaveBeenLastCalledWith({
      schema: "a|b",
      table: "c",
      view: "table",
    });

    act(() => {
      window.location.hash = "#view=table&schema=a&table=b%7Cc";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await flushRender();
    expect(pipeLocation).toHaveBeenCalledTimes(2);
    expect(pipeLocation).toHaveBeenLastCalledWith({
      schema: "a",
      table: "b|c",
      view: "table",
    });
  });
});
