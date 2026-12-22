import "vitest-canvas-mock";

import { EditorView } from "@codemirror/view";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Adapter, AdapterError, AdapterSqlLintResult } from "@/data";
import type { StudioLlmRequest } from "@/data/llm";

import { SqlView } from "./SqlView";

type StudioMock = ReturnType<typeof createStudioMock>;
const useStudioMock = vi.fn<() => StudioMock>();
const useNavigationMock =
  vi.fn<() => { schemaParam?: string | null | undefined }>();
const setPinnedColumnIdsMock = vi.fn();
let mockEditorCursorHead = 0;
let mockEditorDocLength = 0;
let mockEditorDocText = "";
let mockCodeMirrorOnChange: ((value: string) => void) | undefined;
let mockCodeMirrorExtensions: unknown[] = [];
const mockEditorDispatch = vi.fn((transaction: unknown) => {
  if (
    typeof transaction === "object" &&
    transaction !== null &&
    "selection" in transaction
  ) {
    const selection = (
      transaction as {
        selection?: { anchor?: number; head?: number };
      }
    ).selection;

    if (typeof selection?.head === "number") {
      mockEditorCursorHead = selection.head;
    } else if (typeof selection?.anchor === "number") {
      mockEditorCursorHead = selection.anchor;
    }
  }
});
const mockEditorFocus = vi.fn();

vi.mock("../../context", () => ({
  useStudio: () => useStudioMock(),
  useOptionalStudio: () => undefined,
}));

vi.mock("../../../hooks/use-column-pinning", () => ({
  useColumnPinning: () => ({
    pinnedColumnIds: [],
    setPinnedColumnIds: (columnIds: string[]) => {
      setPinnedColumnIdsMock(columnIds);
    },
  }),
}));

vi.mock("../../../hooks/use-introspection", () => ({
  useIntrospection: () => ({
    data: {
      filterOperators: [],
      query: { parameters: [], sql: "select 1" },
      schemas: {
        public: {
          name: "public",
          tables: {
            organizations: {
              columns: {
                id: {
                  datatype: {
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
                  table: "organizations",
                },
              },
              name: "organizations",
              schema: "public",
            },
          },
        },
      },
      timezone: "UTC",
    },
  }),
}));

vi.mock("../../../hooks/use-navigation", () => ({
  useNavigation: () => useNavigationMock(),
}));

vi.mock("@uiw/react-codemirror", () => ({
  default: (props: {
    "aria-label"?: string;
    extensions?: unknown[];
    onCreateEditor?: (view: {
      dispatch: (transaction: unknown) => void;
      focus: () => void;
      state: {
        doc: { length: number; toString: () => string };
        selection: { main: { head: number } };
      };
    }) => void;
    onChange?: (value: string) => void;
    value?: string;
  }) => {
    mockCodeMirrorOnChange = props.onChange;
    mockCodeMirrorExtensions = props.extensions ?? [];
    mockEditorDocLength = (props.value ?? "").length;
    mockEditorDocText = props.value ?? "";
    props.onCreateEditor?.({
      dispatch: mockEditorDispatch,
      focus: mockEditorFocus,
      state: {
        doc: {
          get length() {
            return mockEditorDocLength;
          },
          toString() {
            return mockEditorDocText;
          },
        },
        selection: {
          main: {
            get head() {
              return mockEditorCursorHead;
            },
          },
        },
      },
    });

    return (
      <textarea
        aria-label={props["aria-label"] ?? "SQL editor"}
        onChange={(event) => {
          mockEditorDocText = event.currentTarget.value;
          mockEditorDocLength = event.currentTarget.value.length;
          props.onChange?.(event.currentTarget.value);
        }}
        value={props.value ?? ""}
      />
    );
  },
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function createAdapterMock(args?: {
  capabilities?: Adapter["capabilities"];
  defaultSchema?: string;
  raw?: Adapter["raw"];
  sqlLint?: Adapter["sqlLint"];
}): {
  adapter: Adapter;
  rawSpy: ReturnType<typeof vi.fn<Adapter["raw"]>>;
} {
  const raw: Adapter["raw"] =
    args?.raw ??
    (() => {
      return Promise.resolve([
        null,
        {
          query: { parameters: [], sql: "select 1 as one" },
          rowCount: 1,
          rows: [{ one: 1 }],
        },
      ]);
    });

  const rawSpy = vi.fn<Adapter["raw"]>(raw);

  return {
    adapter: {
      ...(args?.capabilities ? { capabilities: args.capabilities } : {}),
      defaultSchema: args?.defaultSchema ?? "public",
      delete: vi.fn(),
      insert: vi.fn(),
      introspect: vi.fn(),
      query: vi.fn(),
      raw: rawSpy,
      ...(args?.sqlLint ? { sqlLint: args.sqlLint } : {}),
      update: vi.fn(),
    } as unknown as Adapter,
    rawSpy,
  };
}

function createDeferred<T>() {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((innerResolve) => {
    resolve = innerResolve;
  });

  return {
    promise,
    resolve(value: T) {
      resolve?.(value);
    },
  };
}

// A fresh SQL view opens empty, so tests that run a query without typing one
// start from a saved draft.
const SAVED_SQL_DRAFT = "select * from users";

function createStudioMock(
  adapter: Adapter,
  options?: { sqlDraft?: string },
): {
  adapter: Adapter;
  getOrCreateRowsCollection: ReturnType<typeof vi.fn>;
  hasAiSql: boolean;
  hasCustomTheme: boolean;
  isDarkMode: boolean;
  isNavigationOpen: boolean;
  llm: ((request: StudioLlmRequest) => Promise<string>) | undefined;
  onEvent: ReturnType<typeof vi.fn>;
  operationEvents: [];
  queryClient: { clear: ReturnType<typeof vi.fn> };
  requestLlm: ReturnType<
    typeof vi.fn<(request: { prompt: string; task: string }) => Promise<string>>
  >;
  sqlEditorStateCollection: {
    delete: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    has: ReturnType<typeof vi.fn>;
    insert: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  tableQueryMetaCollection: { get: ReturnType<typeof vi.fn> };
  tableUiStateCollection: { get: ReturnType<typeof vi.fn> };
  toggleNavigation: ReturnType<typeof vi.fn>;
  uiLocalStateCollection: {
    delete: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    has: ReturnType<typeof vi.fn>;
    insert: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
} {
  const sqlEditorRows = new Map<
    string,
    { aiPromptHistory?: string[]; id: string; queryText?: string }
  >();

  if (options?.sqlDraft !== undefined) {
    sqlEditorRows.set("sql-editor:draft", {
      id: "sql-editor:draft",
      queryText: options.sqlDraft,
    });
  }
  const sqlEditorStateCollection = {
    delete: vi.fn(),
    get: vi.fn((id: string) => sqlEditorRows.get(id)),
    has: vi.fn((id: string) => sqlEditorRows.has(id)),
    insert: vi.fn(
      (item: {
        aiPromptHistory?: string[];
        id: string;
        queryText?: string;
      }) => {
        sqlEditorRows.set(item.id, item);
      },
    ),
    update: vi.fn(
      (
        id: string,
        updater: (draft: {
          aiPromptHistory?: string[];
          id: string;
          queryText?: string;
        }) => void,
      ) => {
        const existing = sqlEditorRows.get(id);
        if (!existing) {
          return;
        }

        const draft = { ...existing };
        updater(draft);
        sqlEditorRows.set(id, draft);
      },
    ),
  };
  let llm: ((request: StudioLlmRequest) => Promise<string>) | undefined;

  const studio = {
    adapter,
    get llm() {
      return llm;
    },
    set llm(
      value: ((request: StudioLlmRequest) => Promise<string>) | undefined,
    ) {
      llm = value;
    },
    getOrCreateRowsCollection: vi.fn(),
    get hasAiSql() {
      return typeof llm === "function";
    },
    hasCustomTheme: false,
    isDarkMode: false,
    isNavigationOpen: true,
    onEvent: vi.fn(),
    operationEvents: [] as [],
    queryClient: { clear: vi.fn() },
    requestLlm: vi.fn(async (request: { prompt: string; task: string }) => {
      if (typeof llm === "function") {
        return await llm(request as StudioLlmRequest);
      }

      throw new Error("Studio AI is not configured.");
    }),
    tableQueryMetaCollection: { get: vi.fn() },
    tableUiStateCollection: { get: vi.fn() },
    toggleNavigation: vi.fn(),
    sqlEditorStateCollection,
    uiLocalStateCollection: {
      delete: vi.fn(),
      get: vi.fn(),
      has: vi.fn(),
      insert: vi.fn(),
      update: vi.fn(),
    },
  };

  return studio;
}

function setInputValue(element: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  );

  if (!descriptor?.set) {
    throw new Error("Input value setter is unavailable");
  }

  descriptor.set.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function dispatchInputKey(
  element: HTMLInputElement,
  key: string,
  args?: {
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
  },
) {
  element.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      key,
      ...args,
    }),
  );
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(assertion: () => boolean): Promise<void> {
  const timeoutMs = 3000;
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    if (assertion()) {
      return;
    }

    await flush();
  }

  throw new Error("Timed out waiting for SQL view state");
}

function findButtonByText(text: string) {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>("button"),
  ).find((button) => button.textContent?.trim() === text);
}

function findMenuItemByText(text: string) {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ).find((item) => item.textContent?.trim() === text);
}

function dispatchPointerClick(element: Element | null | undefined) {
  if (!element) {
    return;
  }

  const PointerEventConstructor = window.PointerEvent ?? MouseEvent;

  act(() => {
    element.dispatchEvent(
      new PointerEventConstructor("pointerdown", {
        bubbles: true,
        button: 0,
        cancelable: true,
      }),
    );
    element.dispatchEvent(
      new MouseEvent("click", { bubbles: true, button: 0, cancelable: true }),
    );
  });
}

function selectResultRow(
  container: HTMLElement,
  rowIndex: number,
  options?: { shiftKey?: boolean },
) {
  const cell = container.querySelector(
    `td[data-grid-row-index="${rowIndex}"][data-grid-column-id="__ps_select"]`,
  );

  if (!cell) {
    throw new Error(`Could not find row selection cell for row ${rowIndex}`);
  }

  act(() => {
    cell.dispatchEvent(
      new MouseEvent("mousedown", {
        bubbles: true,
        button: 0,
        cancelable: true,
        shiftKey: options?.shiftKey ?? false,
      }),
    );
  });
}

// Set per suite run so every SqlView test also runs under React.StrictMode,
// as Studio does inside a Next.js dev host (prisma/studio#1563).
let renderInStrictMode = false;

function renderSqlView(args?: { strictMode?: boolean }) {
  const strictMode = args?.strictMode ?? renderInStrictMode;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      strictMode ? (
        <StrictMode>
          <SqlView />
        </StrictMode>
      ) : (
        <SqlView />
      ),
    );
  });

  return {
    cleanup() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
    container,
  };
}

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
  window.localStorage.clear();
  mockEditorCursorHead = 0;
  mockEditorDocLength = 0;
  mockEditorDocText = "";
  mockCodeMirrorOnChange = undefined;
  mockCodeMirrorExtensions = [];
});

beforeEach(() => {
  useNavigationMock.mockReturnValue({
    schemaParam: "public",
  });
});

function sqlViewSuite({ strictMode }: { strictMode: boolean }) {
  beforeEach(() => {
    renderInStrictMode = strictMode;
  });

  afterEach(() => {
    renderInStrictMode = false;
  });

  it("hides SQL AI controls and visualization affordances without llm", async () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT });
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("SQL view run control not rendered");
    }

    expect(
      harness.container.querySelector(
        'input[aria-label="Generate SQL with AI"]',
      ),
    ).toBeNull();
    expect(
      [...harness.container.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("Generate SQL"),
      ),
    ).toBeUndefined();

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes("1 row(s) returned in") ?? false
      );
    });

    expect(
      harness.container.querySelector(
        '[data-testid="sql-result-visualization-action"]',
      ),
    ).toBeNull();
    expect(
      harness.container.querySelector(
        '[data-testid="sql-result-visualization-row"]',
      ),
    ).toBeNull();

    harness.cleanup();
  });

  it("executes unqualified SQL against the selected schema", async () => {
    useNavigationMock.mockReturnValue({
      schemaParam: "test_app",
    });
    const { adapter, rawSpy } = createAdapterMock();
    const studio = createStudioMock(adapter);
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("SQL view run control not rendered");
    }

    act(() => {
      mockCodeMirrorOnChange?.("select * from order_items");
    });

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes("1 row(s) returned") ?? false
      );
    });

    expect(rawSpy).toHaveBeenCalledWith(
      { schema: "test_app", sql: "select * from order_items" },
      expect.any(Object),
    );

    harness.cleanup();
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
  ] as const)(
    "falls back to the adapter default schema when the navigation schema is %s",
    async (_label, schemaParam) => {
      useNavigationMock.mockReturnValue({
        schemaParam,
      });
      const { adapter, rawSpy } = createAdapterMock({
        defaultSchema: "tenant_default",
      });
      const studio = createStudioMock(adapter);
      useStudioMock.mockReturnValue(studio);

      const harness = renderSqlView();
      const runButton = [...harness.container.querySelectorAll("button")].find(
        (button) => button.textContent?.includes("Run SQL"),
      );

      if (!runButton) {
        throw new Error("SQL view run control not rendered");
      }

      act(() => {
        mockCodeMirrorOnChange?.("select * from organizations");
      });

      act(() => {
        runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      await waitFor(() => {
        return (
          harness.container.textContent?.includes("1 row(s) returned") ?? false
        );
      });

      expect(rawSpy).toHaveBeenCalledWith(
        {
          schema: "tenant_default",
          sql: "select * from organizations",
        },
        expect.any(Object),
      );

      harness.cleanup();
    },
  );

  it("generates SQL, focuses the editor, and waits for a manual run", async () => {
    const { adapter, rawSpy } = createAdapterMock();
    const studio = createStudioMock(adapter);
    const llmMock = vi.fn<(request: StudioLlmRequest) => Promise<string>>(() =>
      Promise.resolve(
        JSON.stringify({
          rationale: "Matched the organizations table.",
          sql: "select * from public.organizations limit 5;",
          shouldGenerateVisualization: false,
        }),
      ),
    );
    studio.llm = llmMock;
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const promptInput = harness.container.querySelector<HTMLInputElement>(
      'input[aria-label="Generate SQL with AI"]',
    );
    const generateButton = [
      ...harness.container.querySelectorAll("button"),
    ].find((button) => button.textContent?.includes("Generate SQL"));
    const editor = harness.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="SQL editor"]',
    );

    if (!promptInput || !generateButton || !editor) {
      throw new Error("Expected SQL generation controls and editor");
    }

    act(() => {
      setInputValue(promptInput, "show me organizations");
    });

    mockEditorDispatch.mockClear();
    mockEditorFocus.mockClear();

    act(() => {
      generateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return editor.value === "select * from public.organizations limit 5;";
    });

    expect(llmMock).toHaveBeenCalledTimes(1);
    expect(rawSpy).not.toHaveBeenCalled();
    expect(harness.container.textContent).toContain(
      "Matched the organizations table.",
    );
    expect(harness.container.textContent).not.toContain("1 row(s) returned");
    expect(
      harness.container.querySelector('[data-testid="sql-result-summary"]'),
    ).toBeNull();
    expect(mockEditorFocus).toHaveBeenCalled();
    expect(mockEditorDispatch).toHaveBeenCalledWith({
      selection: {
        anchor: "select * from public.organizations limit 5;".length,
        head: "select * from public.organizations limit 5;".length,
      },
    });

    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("Expected Run SQL button");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes("1 row(s) returned") ?? false
      );
    });

    expect(rawSpy).toHaveBeenCalledWith(
      { schema: "public", sql: "select * from public.organizations limit 5" },
      expect.any(Object),
    );
    expect(llmMock).toHaveBeenCalledWith(
      expect.objectContaining({
        task: "sql-generation",
      }),
    );
    expect(llmMock.mock.calls[0]?.[0].prompt).toContain(
      '"shouldGenerateVisualization":true',
    );
    const summary = harness.container.querySelector(
      '[data-testid="sql-result-summary"]',
    );
    const visualizeAction = harness.container.querySelector(
      '[data-testid="sql-result-visualization-action"]',
    );

    expect(summary?.textContent).toContain("1 row(s) returned in");
    expect(visualizeAction?.textContent).toContain("Visualize data with AI");

    harness.cleanup();
  });

  it("validates and corrects generated SQL before placing it in the editor", async () => {
    const invalidSql =
      "select tm.skills as skill, count(*) from public.team_members tm group by skill;";
    const correctedSql =
      "select skill, count(*) from public.team_members tm cross join lateral unnest(tm.skills) as skill group by skill;";
    const invalidLintResult: AdapterSqlLintResult = {
      diagnostics: [
        {
          from: 7,
          message:
            'column "tm.skills" must appear in the GROUP BY clause or be used in an aggregate function',
          severity: "error",
          source: "postgres",
          to: 16,
        },
      ],
    };
    const validLintResult: AdapterSqlLintResult = { diagnostics: [] };
    const sqlLintMock = vi
      .fn<NonNullable<Adapter["sqlLint"]>>()
      .mockResolvedValueOnce([null, invalidLintResult])
      .mockResolvedValueOnce([null, validLintResult]);
    const { adapter, rawSpy } = createAdapterMock({
      capabilities: {
        sqlDialect: "postgresql",
        sqlEditorLint: true,
      },
      sqlLint: sqlLintMock,
    });
    const studio = createStudioMock(adapter);
    const llmMock = vi
      .fn<(request: StudioLlmRequest) => Promise<string>>()
      .mockResolvedValueOnce(
        JSON.stringify({
          rationale: "Uses the skills column directly.",
          sql: invalidSql,
          shouldGenerateVisualization: true,
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          rationale: "Unnests skills before grouping.",
          sql: correctedSql,
          shouldGenerateVisualization: true,
        }),
      );
    studio.llm = llmMock;
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const promptInput = harness.container.querySelector<HTMLInputElement>(
      'input[aria-label="Generate SQL with AI"]',
    );
    const generateButton = [
      ...harness.container.querySelectorAll("button"),
    ].find((button) => button.textContent?.includes("Generate SQL"));
    const editor = harness.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="SQL editor"]',
    );

    if (!promptInput || !generateButton || !editor) {
      throw new Error("Expected SQL generation controls and editor");
    }

    act(() => {
      setInputValue(promptInput, "count team members by skill");
    });

    act(() => {
      generateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => editor.value === correctedSql);

    expect(rawSpy).not.toHaveBeenCalled();
    expect(sqlLintMock).toHaveBeenCalledTimes(2);
    expect(sqlLintMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ schema: "public", sql: invalidSql }),
      expect.any(Object),
    );
    expect(sqlLintMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ schema: "public", sql: correctedSql }),
      expect.any(Object),
    );
    expect(llmMock).toHaveBeenCalledTimes(2);
    expect(llmMock.mock.calls[1]?.[0].prompt).toContain(
      `Previous SQL statement: ${invalidSql}`,
    );
    expect(llmMock.mock.calls[1]?.[0].prompt).toContain(
      'Database error from that SQL: column "tm.skills" must appear in the GROUP BY clause or be used in an aggregate function',
    );
    expect(harness.container.textContent).not.toContain(
      "Uses the skills column directly.",
    );
    expect(harness.container.textContent).toContain(
      "Unnests skills before grouping.",
    );

    harness.cleanup();
  });

  it("leaves the editor unchanged when generated SQL validation cannot be corrected", async () => {
    const invalidSql = "select * from missing_table;";
    const stillInvalidSql = "select id from missing_table;";
    const invalidLintResult: AdapterSqlLintResult = {
      diagnostics: [
        {
          from: 14,
          message: 'relation "missing_table" does not exist',
          severity: "error",
          source: "postgres",
          to: 27,
        },
      ],
    };
    const sqlLintMock = vi
      .fn<NonNullable<Adapter["sqlLint"]>>()
      .mockResolvedValueOnce([null, invalidLintResult])
      .mockResolvedValueOnce([null, invalidLintResult]);
    const { adapter, rawSpy } = createAdapterMock({
      capabilities: {
        sqlDialect: "postgresql",
        sqlEditorLint: true,
      },
      sqlLint: sqlLintMock,
    });
    const studio = createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT });
    const llmMock = vi
      .fn<(request: StudioLlmRequest) => Promise<string>>()
      .mockResolvedValueOnce(
        JSON.stringify({
          rationale: "Uses a missing table.",
          sql: invalidSql,
          shouldGenerateVisualization: false,
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          rationale: "Still uses a missing table.",
          sql: stillInvalidSql,
          shouldGenerateVisualization: false,
        }),
      );
    studio.llm = llmMock;
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const promptInput = harness.container.querySelector<HTMLInputElement>(
      'input[aria-label="Generate SQL with AI"]',
    );
    const generateButton = [
      ...harness.container.querySelectorAll("button"),
    ].find((button) => button.textContent?.includes("Generate SQL"));
    const editor = harness.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="SQL editor"]',
    );

    if (!promptInput || !generateButton || !editor) {
      throw new Error("Expected SQL generation controls and editor");
    }

    act(() => {
      setInputValue(promptInput, "show me the missing table");
    });

    act(() => {
      generateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes(
          "AI-generated SQL did not pass validation",
        ) ?? false
      );
    });

    expect(editor.value).toBe(SAVED_SQL_DRAFT);
    expect(rawSpy).not.toHaveBeenCalled();
    expect(sqlLintMock).toHaveBeenCalledTimes(2);
    expect(llmMock).toHaveBeenCalledTimes(2);
    expect(harness.container.textContent).not.toContain(
      "Still uses a missing table.",
    );

    harness.cleanup();
  });

  it("auto-generates a chart after the user runs AI-generated SQL marked as graph-worthy", async () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter);
    const llmMock = vi
      .fn<(request: StudioLlmRequest) => Promise<string>>()
      .mockResolvedValueOnce(
        JSON.stringify({
          rationale: "This should chart well by count.",
          sql: "select * from public.organizations limit 5;",
          shouldGenerateVisualization: true,
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          config: {
            data: [{ label: "Organizations with a very long label", rows: 1 }],
            series: [{ key: "rows", label: "Rows" }],
            type: "horizontal-bar",
            xKey: "label",
          },
        }),
      );
    studio.llm = llmMock;
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const promptInput = harness.container.querySelector<HTMLInputElement>(
      'input[aria-label="Generate SQL with AI"]',
    );
    const generateButton = [
      ...harness.container.querySelectorAll("button"),
    ].find((button) => button.textContent?.includes("Generate SQL"));

    if (!promptInput || !generateButton) {
      throw new Error("Expected SQL generation controls");
    }

    act(() => {
      setInputValue(promptInput, "show me organizations");
    });

    act(() => {
      generateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="SQL editor"]',
        )?.value === "select * from public.organizations limit 5;"
      );
    });

    expect(llmMock).toHaveBeenCalledTimes(1);
    expect(
      harness.container.querySelector('[data-testid="sql-result-summary"]'),
    ).toBeNull();
    expect(
      harness.container.querySelector(
        '[data-testid="sql-result-visualization-chart"]',
      ),
    ).toBeNull();

    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("Expected Run SQL button");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        (harness.container.textContent?.includes("1 row(s) returned") ??
          false) &&
        harness.container.querySelector(
          '[data-testid="sql-result-visualization-chart"]',
        ) != null
      );
    });

    expect(llmMock).toHaveBeenCalledTimes(2);
    expect(llmMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        task: "sql-visualization",
      }),
    );
    expect(llmMock.mock.calls[1]?.[0].prompt).toContain(
      "Bklit chart components",
    );
    expect(llmMock.mock.calls[1]?.[0].prompt).toContain("SQL: select 1 as one");
    expect(llmMock.mock.calls[1]?.[0].prompt).toContain(
      "AI query request: show me organizations",
    );
    expect(llmMock.mock.calls[1]?.[0].prompt).toContain(
      JSON.stringify([{ one: 1 }]),
    );
    expect(
      harness.container.querySelector(
        '[data-testid="sql-result-visualization-action"]',
      ),
    ).toBeNull();

    harness.cleanup();
  });

  it("feeds AI-generated SQL execution errors back into the model without auto-running the correction", async () => {
    const badSql = "select typeof(json_col) from public.organizations limit 5;";
    const correctedSql = "select id from public.organizations limit 5;";
    const raw: Adapter["raw"] = (details) => {
      const error = new Error(
        "function typeof(json) does not exist",
      ) as AdapterError;
      error.query = { parameters: [], sql: details.sql };
      return Promise.resolve([error]);
    };
    const { adapter, rawSpy } = createAdapterMock({ raw });
    const studio = createStudioMock(adapter);
    const llmMock = vi
      .fn<(request: StudioLlmRequest) => Promise<string>>()
      .mockResolvedValueOnce(
        JSON.stringify({
          rationale: "Tried a typeof helper.",
          sql: badSql,
          shouldGenerateVisualization: false,
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          rationale: "Uses plain selectable columns after the database error.",
          sql: correctedSql,
          shouldGenerateVisualization: true,
        }),
      );
    studio.llm = llmMock;
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const promptInput = harness.container.querySelector<HTMLInputElement>(
      'input[aria-label="Generate SQL with AI"]',
    );
    const generateButton = [
      ...harness.container.querySelectorAll("button"),
    ].find((button) => button.textContent?.includes("Generate SQL"));
    const editor = harness.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="SQL editor"]',
    );

    if (!promptInput || !generateButton || !editor) {
      throw new Error("Expected SQL generation controls and editor");
    }

    act(() => {
      setInputValue(promptInput, "aggregate the data types table in a fun way");
    });

    act(() => {
      generateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return editor.value === badSql;
    });

    expect(rawSpy).not.toHaveBeenCalled();

    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("Expected Run SQL button");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => editor.value === correctedSql);

    expect(llmMock).toHaveBeenCalledTimes(2);
    expect(llmMock.mock.calls[1]?.[0]).toMatchObject({
      task: "sql-generation",
    });
    expect(llmMock.mock.calls[1]?.[0].prompt).toContain(
      "Previous SQL statement: select typeof(json_col) from public.organizations limit 5",
    );
    expect(llmMock.mock.calls[1]?.[0].prompt).toContain(
      "Database error from that SQL: function typeof(json) does not exist",
    );
    expect(rawSpy).toHaveBeenCalledTimes(1);
    expect(rawSpy).toHaveBeenCalledWith(
      {
        schema: "public",
        sql: "select typeof(json_col) from public.organizations limit 5",
      },
      expect.any(Object),
    );
    expect(harness.container.textContent).toContain(
      "Uses plain selectable columns after the database error.",
    );
    expect(harness.container.textContent).not.toContain("Query error:");

    harness.cleanup();
  });

  it("keeps normal manual SQL execution errors inline without asking AI for a correction", async () => {
    const raw: Adapter["raw"] = (details) => {
      const error = new Error(
        "relation missing_table does not exist",
      ) as AdapterError;
      error.query = { parameters: [], sql: details.sql };
      return Promise.resolve([error]);
    };
    const { adapter, rawSpy } = createAdapterMock({ raw });
    const studio = createStudioMock(adapter);
    const llmMock = vi.fn<(request: StudioLlmRequest) => Promise<string>>();
    studio.llm = llmMock;
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const editor = harness.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="SQL editor"]',
    );
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!editor || !runButton) {
      throw new Error("Expected SQL editor and Run SQL button");
    }

    act(() => {
      editor.value = "select * from missing_table";
      mockCodeMirrorOnChange?.("select * from missing_table");
    });

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes(
          "relation missing_table does not exist",
        ) ?? false
      );
    });

    expect(llmMock).not.toHaveBeenCalled();
    expect(rawSpy).toHaveBeenCalledTimes(1);
    expect(harness.container.textContent).toContain("Query error:");

    harness.cleanup();
  });

  it("scrolls the feedback area to reveal execution feedback after a failed query", async () => {
    const raw: Adapter["raw"] = (details) => {
      const error = new Error(
        "relation missing_table does not exist",
      ) as AdapterError;
      error.query = { parameters: [], sql: details.sql };
      return Promise.resolve([error]);
    };
    const { adapter } = createAdapterMock({ raw });
    const studio = createStudioMock(adapter);
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const panel = harness.container.querySelector<HTMLDivElement>(
      '[data-testid="sql-feedback-panel"]',
    );
    const editor = harness.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="SQL editor"]',
    );
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!panel || !editor || !runButton) {
      throw new Error(
        "Expected SQL feedback panel, SQL editor and Run SQL button",
      );
    }

    const scrollToMock = vi.fn();
    panel.scrollTo = scrollToMock;

    act(() => {
      editor.value = "select * from missing_table";
      mockCodeMirrorOnChange?.("select * from missing_table");
    });

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes(
          "relation missing_table does not exist",
        ) ?? false
      );
    });

    expect(harness.container.textContent).toContain("Query error:");
    expect(scrollToMock).toHaveBeenCalledWith({ top: panel.scrollHeight });

    harness.cleanup();
  });

  it("aborts in-flight SQL execution when the view unmounts", async () => {
    let executionSignal: AbortSignal | undefined;
    const pendingExecution =
      createDeferred<Awaited<ReturnType<Adapter["raw"]>>>();
    const raw: Adapter["raw"] = (_details, options) => {
      executionSignal = options?.abortSignal;
      return pendingExecution.promise;
    };
    const { adapter } = createAdapterMock({ raw });
    useStudioMock.mockReturnValue(
      createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT }),
    );

    const harness = renderSqlView();
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("Expected Run SQL button");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => executionSignal !== undefined);

    expect(executionSignal?.aborted).toBe(false);

    harness.cleanup();

    expect(executionSignal?.aborted).toBe(true);
  });

  it("aborts in-flight AI SQL validation when the view unmounts", async () => {
    let validationSignal: AbortSignal | undefined;
    const pendingValidation =
      createDeferred<Awaited<ReturnType<NonNullable<Adapter["sqlLint"]>>>>();
    const sqlLint: NonNullable<Adapter["sqlLint"]> = (_details, options) => {
      validationSignal = options?.abortSignal;
      return pendingValidation.promise;
    };
    const { adapter } = createAdapterMock({
      capabilities: {
        sqlDialect: "postgresql",
        sqlEditorLint: true,
      },
      sqlLint,
    });
    const studio = createStudioMock(adapter);
    studio.llm = vi.fn(() =>
      Promise.resolve(
        JSON.stringify({
          rationale: "Reads organizations.",
          sql: "select * from public.organizations",
          shouldGenerateVisualization: false,
        }),
      ),
    );
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const promptInput = harness.container.querySelector<HTMLInputElement>(
      'input[aria-label="Generate SQL with AI"]',
    );
    const generateButton = [
      ...harness.container.querySelectorAll("button"),
    ].find((button) => button.textContent?.includes("Generate SQL"));

    if (!promptInput || !generateButton) {
      throw new Error("Expected SQL generation controls");
    }

    act(() => {
      setInputValue(promptInput, "show me organizations");
    });

    act(() => {
      generateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => validationSignal !== undefined);

    expect(validationSignal?.aborted).toBe(false);

    harness.cleanup();

    expect(validationSignal?.aborted).toBe(true);
  });

  it("persists generated AI SQL prompts in the local SQL editor collection", async () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter);
    studio.llm = vi.fn(() =>
      Promise.resolve(
        JSON.stringify({
          rationale: "Matched the organizations table.",
          sql: "select * from public.organizations limit 5;",
          shouldGenerateVisualization: false,
        }),
      ),
    );
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const promptInput = harness.container.querySelector<HTMLInputElement>(
      'input[aria-label="Generate SQL with AI"]',
    );
    const generateButton = [
      ...harness.container.querySelectorAll("button"),
    ].find((button) => button.textContent?.includes("Generate SQL"));

    if (!promptInput || !generateButton) {
      throw new Error("Expected SQL generation controls");
    }

    act(() => {
      setInputValue(promptInput, "show me organizations");
    });

    act(() => {
      generateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      const promptHistoryRow = (
        studio.sqlEditorStateCollection.get as (id: string) =>
          | {
              aiPromptHistory?: string[];
              id: string;
              queryText?: string;
            }
          | undefined
      )("sql-editor:ai-prompt-history");

      return (
        !generateButton.disabled &&
        JSON.stringify(promptHistoryRow?.aiPromptHistory) ===
          JSON.stringify(["show me organizations"])
      );
    });

    act(() => {
      setInputValue(promptInput, "show me team members");
    });

    act(() => {
      generateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return !generateButton.disabled;
    });

    expect(
      (
        studio.sqlEditorStateCollection.get as (id: string) =>
          | {
              aiPromptHistory?: string[];
              id: string;
              queryText?: string;
            }
          | undefined
      )("sql-editor:ai-prompt-history"),
    ).toEqual({
      aiPromptHistory: ["show me team members", "show me organizations"],
      id: "sql-editor:ai-prompt-history",
    });

    harness.cleanup();
  });

  it("cycles AI prompt history as placeholder text and materializes it on keypress or click", () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter);
    studio.llm = vi.fn(() =>
      Promise.resolve(
        JSON.stringify({
          rationale: "Matched the organizations table.",
          sql: "select * from public.organizations limit 5;",
          shouldGenerateVisualization: false,
        }),
      ),
    );
    window.localStorage.setItem(
      "prisma-studio-sql-editor-state-v1",
      JSON.stringify({
        "s:sql-editor:ai-prompt-history": {
          data: {
            aiPromptHistory: ["show me team members", "show me organizations"],
            id: "sql-editor:ai-prompt-history",
          },
          versionKey: "test-version",
        },
      }),
    );
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const promptInput = harness.container.querySelector<HTMLInputElement>(
      'input[aria-label="Generate SQL with AI"]',
    );

    if (!promptInput) {
      throw new Error("Expected AI SQL input");
    }

    act(() => {
      promptInput.focus();
      dispatchInputKey(promptInput, "ArrowUp");
    });

    expect(promptInput.value).toBe("");
    expect(promptInput.placeholder).toBe("show me team members");

    act(() => {
      dispatchInputKey(promptInput, "ArrowUp");
    });

    expect(promptInput.value).toBe("");
    expect(promptInput.placeholder).toBe("show me organizations");

    act(() => {
      dispatchInputKey(promptInput, "ArrowDown");
    });

    expect(promptInput.value).toBe("");
    expect(promptInput.placeholder).toBe("show me team members");

    act(() => {
      dispatchInputKey(promptInput, "Enter");
    });

    expect(promptInput.value).toBe("show me team members");
    expect(promptInput.placeholder).toBe("Generate SQL with AI ...");

    act(() => {
      setInputValue(promptInput, "");
      dispatchInputKey(promptInput, "ArrowUp");
    });

    expect(promptInput.value).toBe("");
    expect(promptInput.placeholder).toBe("show me team members");

    act(() => {
      promptInput.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });

    expect(promptInput.value).toBe("show me team members");
    expect(promptInput.placeholder).toBe("Generate SQL with AI ...");

    harness.cleanup();
  });

  it("renders AI SQL generation errors inline", async () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter);
    studio.llm = vi.fn(() =>
      Promise.reject(new Error("AI SQL generation exploded.")),
    );
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const promptInput = harness.container.querySelector<HTMLInputElement>(
      'input[aria-label="Generate SQL with AI"]',
    );
    const generateButton = [
      ...harness.container.querySelectorAll("button"),
    ].find((button) => button.textContent?.includes("Generate SQL"));

    if (!promptInput || !generateButton) {
      throw new Error("Expected SQL generation controls");
    }

    act(() => {
      setInputValue(promptInput, "show me organizations");
    });

    act(() => {
      generateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes(
          "AI SQL generation exploded.",
        ) ?? false
      );
    });

    expect(harness.container.textContent).toContain(
      "AI SQL generation exploded.",
    );

    harness.cleanup();
  });

  it("scrolls the feedback area to reveal AI SQL generation errors", async () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter);
    studio.llm = vi.fn(() =>
      Promise.reject(new Error("AI SQL generation exploded.")),
    );
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const panel = harness.container.querySelector<HTMLDivElement>(
      '[data-testid="sql-feedback-panel"]',
    );
    const promptInput = harness.container.querySelector<HTMLInputElement>(
      'input[aria-label="Generate SQL with AI"]',
    );
    const generateButton = [
      ...harness.container.querySelectorAll("button"),
    ].find((button) => button.textContent?.includes("Generate SQL"));

    if (!panel || !promptInput || !generateButton) {
      throw new Error(
        "Expected SQL feedback panel and SQL generation controls",
      );
    }

    const scrollToMock = vi.fn();
    panel.scrollTo = scrollToMock;

    act(() => {
      setInputValue(promptInput, "show me organizations");
    });

    act(() => {
      generateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes(
          "AI SQL generation exploded.",
        ) ?? false
      );
    });

    expect(harness.container.textContent).toContain(
      "AI SQL generation exploded.",
    );
    expect(scrollToMock).toHaveBeenCalledWith({ top: panel.scrollHeight });

    harness.cleanup();
  });

  it("renders the AI SQL correction error after the query error so scrolling reveals it", async () => {
    const raw: Adapter["raw"] = (details) => {
      const error = new Error(
        'relation "public.missing_table" does not exist',
      ) as AdapterError;
      error.query = { parameters: [], sql: details.sql };
      return Promise.resolve([error]);
    };
    const { adapter } = createAdapterMock({ raw });
    const studio = createStudioMock(adapter);
    const llmMock = vi
      .fn<(request: StudioLlmRequest) => Promise<string>>()
      .mockResolvedValueOnce(
        JSON.stringify({
          rationale: "Uses the missing table.",
          sql: "select * from public.missing_table;",
          shouldGenerateVisualization: false,
        }),
      )
      .mockRejectedValueOnce(new Error("AI SQL correction exploded."));
    studio.llm = llmMock;
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const panel = harness.container.querySelector<HTMLDivElement>(
      '[data-testid="sql-feedback-panel"]',
    );
    const promptInput = harness.container.querySelector<HTMLInputElement>(
      'input[aria-label="Generate SQL with AI"]',
    );
    const generateButton = [
      ...harness.container.querySelectorAll("button"),
    ].find((button) => button.textContent?.includes("Generate SQL"));

    if (!panel || !promptInput || !generateButton) {
      throw new Error(
        "Expected SQL feedback panel and SQL generation controls",
      );
    }

    const scrollToMock = vi.fn();
    panel.scrollTo = scrollToMock;

    act(() => {
      setInputValue(promptInput, "show me the missing table");
    });

    act(() => {
      generateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="SQL editor"]',
        )?.value === "select * from public.missing_table;"
      );
    });

    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("Expected Run SQL button");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes(
          "AI SQL correction exploded.",
        ) ?? false
      );
    });

    expect(harness.container.textContent).toContain("Query error:");
    expect(harness.container.textContent).toContain("AI SQL correction error:");
    expect(panel.lastElementChild?.textContent).toContain(
      "AI SQL correction error:",
    );
    expect(scrollToMock).toHaveBeenCalledWith({ top: panel.scrollHeight });

    harness.cleanup();
  });

  it("renders an in-grid graph action and swaps it for a chart after generation", async () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT });
    const llmMock = vi.fn<(request: StudioLlmRequest) => Promise<string>>(() =>
      Promise.resolve(
        JSON.stringify({
          config: {
            data: [{ label: "organizations", rows: 1 }],
            series: [{ key: "rows", label: "Rows" }],
            type: "bar",
            xKey: "label",
          },
        }),
      ),
    );
    studio.llm = llmMock;
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("SQL view controls not rendered");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes("1 row(s) returned") ?? false
      );
    });

    const summary = harness.container.querySelector<HTMLElement>(
      '[data-testid="sql-result-summary"]',
    );
    const visualizeAction = harness.container.querySelector<HTMLElement>(
      '[data-testid="sql-result-visualization-action"]',
    );

    if (!summary || !visualizeAction) {
      throw new Error("Expected visualization action in SQL result summary");
    }

    expect(
      harness.container.querySelector(
        '[data-testid="sql-result-visualization-row"]',
      ),
    ).toBeNull();
    expect(summary.textContent).toContain("1 row(s) returned in");
    expect(harness.container.textContent?.includes("AI visualization")).toBe(
      false,
    );
    expect(
      harness.container.textContent?.includes(
        "Generate a Bklit chart from the current SQL result set.",
      ),
    ).toBe(false);
    expect(visualizeAction.textContent).toContain("Visualize data with AI");
    expect(visualizeAction.className.includes("border")).toBe(false);

    act(() => {
      visualizeAction.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.querySelector(
          '[data-testid="sql-result-visualization-chart"]',
        ) != null
      );
    });

    const firstVisualizationPrompt = llmMock.mock.calls.at(0)?.[0].prompt ?? "";
    const visualizationBand = harness.container.querySelector<HTMLElement>(
      '[data-testid="sql-result-visualization-band"]',
    );
    const chart = harness.container.querySelector<HTMLElement>(
      '[data-testid="sql-result-visualization-chart"]',
    );

    expect(llmMock).toHaveBeenCalledTimes(1);
    expect(firstVisualizationPrompt).toContain("Bklit chart components");
    expect(firstVisualizationPrompt).toContain("horizontal-bar");
    expect(firstVisualizationPrompt).toContain("SQL: select 1 as one");
    expect(firstVisualizationPrompt).toContain(JSON.stringify([{ one: 1 }]));
    expect(visualizationBand?.className).toContain("sticky");
    expect(visualizationBand?.className).toContain("w-[100cqw]");
    expect(visualizationBand?.className).toContain("bg-background");
    expect(visualizationBand?.className).toContain("border-b");
    expect(chart?.className).toContain("mx-auto");
    expect(chart?.className).toContain(
      "w-[clamp(300px,calc(100cqw-2rem),1200px)]",
    );
    expect(chart?.className).toContain("min-w-[300px]");
    expect(chart?.className).toContain("max-w-[1200px]");
    expect(firstVisualizationPrompt).not.toContain("AI query request:");
    expect(
      harness.container.querySelector(
        '[data-testid="sql-result-visualization-action"]',
      ),
    ).toBeNull();

    harness.cleanup();
  });

  it.each([
    { name: "AbortError", text: "Query cancelled." },
    { name: "Error", text: "division by zero" },
  ])(
    "clears the previous result when a query starts and after it ends with $text",
    async ({ name, text }) => {
      const secondQuery = createDeferred<[AdapterError]>();
      let rawCallCount = 0;
      const raw: Adapter["raw"] = async (details) => {
        rawCallCount += 1;

        return rawCallCount === 1
          ? [
              null,
              {
                query: { parameters: [], sql: details.sql },
                rowCount: 1,
                rows: [{ one: 1 }],
              },
            ]
          : await secondQuery.promise;
      };
      const { adapter } = createAdapterMock({ raw });
      useStudioMock.mockReturnValue(
        createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT }),
      );

      const harness = renderSqlView();
      const find = (testId: string) =>
        harness.container.querySelector(`[data-testid="${testId}"]`);
      const clickRun = () =>
        act(() => {
          [...harness.container.querySelectorAll("button")]
            .find((button) => button.textContent?.includes("Run SQL"))!
            .dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

      clickRun();
      await waitFor(() => find("sql-result-summary") !== null);
      expect(harness.container.querySelector("table")).not.toBeNull();

      clickRun();
      await waitFor(() => find("sql-result-running-state") !== null);
      expect(find("sql-result-summary")).toBeNull();
      expect(harness.container.querySelector("table")).toBeNull();

      await act(async () => {
        const error = new Error(text) as AdapterError;
        error.name = name;
        secondQuery.resolve([error]);
        await Promise.resolve();
      });
      await waitFor(
        () => harness.container.textContent?.includes(text) ?? false,
      );
      expect(find("sql-result-running-state")).toBeNull();
      expect(find("sql-result-summary")).toBeNull();
      expect(harness.container.querySelector("table")).toBeNull();

      harness.cleanup();
    },
  );

  it("resets the generated chart when another query starts running", async () => {
    const secondQueryDeferred = createDeferred<
      [
        null,
        {
          query: { parameters: never[]; sql: string };
          rowCount: number;
          rows: { one: number }[];
        },
      ]
    >();
    let rawCallCount = 0;
    const raw: Adapter["raw"] = async (details) => {
      rawCallCount += 1;

      if (rawCallCount === 1) {
        return [
          null,
          {
            query: { parameters: [], sql: details.sql },
            rowCount: 1,
            rows: [{ one: 1 }],
          },
        ];
      }

      return await secondQueryDeferred.promise;
    };
    const { adapter } = createAdapterMock({ raw });
    const studio = createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT });
    studio.llm = vi.fn(() =>
      Promise.resolve(
        JSON.stringify({
          config: {
            data: [{ label: "organizations", rows: 1 }],
            series: [{ key: "rows", label: "Rows" }],
            type: "bar",
            xKey: "label",
          },
        }),
      ),
    );
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("SQL view controls not rendered");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes("1 row(s) returned") ?? false
      );
    });

    const visualizeAction = harness.container.querySelector<HTMLElement>(
      '[data-testid="sql-result-visualization-action"]',
    );

    if (!visualizeAction) {
      throw new Error("Expected visualization action");
    }

    act(() => {
      visualizeAction.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.querySelector(
          '[data-testid="sql-result-visualization-chart"]',
        ) != null
      );
    });

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        [...harness.container.querySelectorAll("button")].some((button) =>
          button.textContent?.includes("Cancel"),
        ) &&
        harness.container.querySelector(
          '[data-testid="sql-result-visualization-chart"]',
        ) == null
      );
    });

    expect(
      [...harness.container.querySelectorAll("button")].some((button) =>
        button.textContent?.includes("Cancel"),
      ),
    ).toBe(true);
    expect(
      harness.container.querySelector(
        '[data-testid="sql-result-visualization-chart"]',
      ),
    ).toBeNull();
    expect(
      harness.container.querySelector(
        '[data-testid="sql-result-visualization-action"]',
      ),
    ).toBeNull();

    await act(async () => {
      secondQueryDeferred.resolve([
        null,
        {
          query: { parameters: [], sql: "select * from" },
          rowCount: 1,
          rows: [{ one: 2 }],
        },
      ]);
      await Promise.resolve();
    });

    await waitFor(() => {
      return (
        harness.container
          .querySelector('[data-testid="sql-result-visualization-action"]')
          ?.textContent?.includes("Visualize data with AI") ?? false
      );
    });

    harness.cleanup();
  });

  it("executes SQL and renders rows in read-only DataGrid mode", async () => {
    const { adapter, rawSpy } = createAdapterMock();
    const studio = createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT });
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();

    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("SQL view controls not rendered");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes("1 row(s) returned") ?? false
      );
    });

    expect(rawSpy).toHaveBeenCalledWith(
      { schema: "public", sql: SAVED_SQL_DRAFT },
      expect.any(Object),
    );
    const [firstRawCallArgs] = rawSpy.mock.calls;
    expect(firstRawCallArgs?.[1]?.abortSignal).toBeInstanceOf(AbortSignal);
    expect(harness.container.textContent).not.toContain("History");
    expect(
      harness.container.querySelector('button[aria-label="Pin column"]'),
    ).toBeTruthy();
    expect(
      harness.container.querySelector('button[aria-label="Sort ascending"]'),
    ).toBeNull();
    expect(harness.container.querySelector('input[type="number"]')).toBeNull();
    expect(
      harness.container.querySelector(
        '[data-testid="sql-result-grid-container"]',
      )?.className,
    ).toContain("min-h-32");
    expect(studio.onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "studio_operation_success",
      }),
    );

    harness.cleanup();
  });

  it("exports selected SQL result rows through the shared copy-as menu", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText,
      },
    });

    const { adapter } = createAdapterMock({
      raw: () => {
        return Promise.resolve([
          null,
          {
            query: { parameters: [], sql: "select * from users" },
            rowCount: 2,
            rows: [
              { email: "alice@example.com", id: "user_1" },
              { email: "bob@example.com", id: "user_2" },
            ],
          },
        ]);
      },
    });
    const studio = createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT });
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("SQL view controls not rendered");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes("2 row(s) returned") ?? false
      );
    });

    expect(findButtonByText("Copy as")).toBeUndefined();

    selectResultRow(harness.container, 0);
    selectResultRow(harness.container, 1, { shiftKey: true });
    await flush();

    dispatchPointerClick(findButtonByText("Copy as"));
    await flush();

    dispatchPointerClick(findMenuItemByText("copy csv"));

    expect(writeText).toHaveBeenCalledWith(
      "email,id\nalice@example.com,user_1\nbob@example.com,user_2",
    );

    harness.cleanup();
  });

  it("focuses the SQL editor and places cursor at end on mount", () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT });
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();

    // The CodeMirror mock creates its editor on every render, and StrictMode
    // renders twice.
    expect(mockEditorFocus).toHaveBeenCalledTimes(strictMode ? 2 : 1);
    expect(mockEditorDispatch).toHaveBeenCalledWith({
      selection: {
        anchor: SAVED_SQL_DRAFT.length,
        head: SAVED_SQL_DRAFT.length,
      },
    });

    harness.cleanup();
  });

  it("opens empty with Run SQL disabled when there is no saved draft", () => {
    const { adapter, rawSpy } = createAdapterMock();
    const studio = createStudioMock(adapter);
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const editor = harness.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="SQL editor"]',
    );
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!editor || !runButton) {
      throw new Error("SQL view controls not rendered");
    }

    expect(editor.value).toBe("");
    expect(runButton.disabled).toBe(true);
    expect(mockEditorFocus).toHaveBeenCalled();
    expect(mockEditorDispatch).toHaveBeenCalledWith({
      selection: { anchor: 0, head: 0 },
    });

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(rawSpy).not.toHaveBeenCalled();

    harness.cleanup();
  });

  it("enables line wrapping in the SQL editor", () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter);
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();

    expect(mockCodeMirrorExtensions).toContain(EditorView.lineWrapping);

    harness.cleanup();
  });

  it("keeps the SQL editor at its set height before and after running a query", async () => {
    const { adapter } = createAdapterMock();
    useStudioMock.mockReturnValue(
      createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT }),
    );

    const harness = renderSqlView();
    const getPanel = () =>
      harness.container.querySelector<HTMLElement>(
        '[data-testid="sql-editor-panel"]',
      );
    const expectSetHeight = () => {
      expect(getPanel()?.style.height).toBe("200px");
      // Results start from no height of their own, so they never squeeze the
      // editor; in short views it gives way to their minimum height instead.
      expect(getPanel()?.className.split(/\s+/)).toEqual(
        expect.arrayContaining(["shrink", "min-h-24", "max-h-[70%]"]),
      );
      expect(
        harness.container
          .querySelector('[data-testid="sql-result-grid-container"]')
          ?.className.split(/\s+/),
      ).toEqual(expect.arrayContaining(["grow", "basis-0", "min-h-32"]));
    };

    expectSetHeight();

    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );
    act(() => {
      runButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await waitFor(
      () =>
        harness.container.querySelector(
          '[data-testid="sql-result-summary"]',
        ) !== null,
    );

    expectSetHeight();
    // Execution feedback lives outside the editor so it cannot take its space.
    expect(
      getPanel()?.querySelector('[data-testid="sql-result-summary"]'),
    ).toBeNull();

    harness.cleanup();
  });

  it("supports cancelling a running query", async () => {
    const raw: Adapter["raw"] = async (_details, options) => {
      return await new Promise((resolve) => {
        options.abortSignal.addEventListener("abort", () => {
          const error = new Error("aborted") as AdapterError;
          error.name = "AbortError";
          resolve([error]);
        });
      });
    };
    const { adapter } = createAdapterMock({ raw });
    const studio = createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT });
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();

    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("SQL view run control not rendered");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    let cancelButton: HTMLButtonElement | undefined;
    await waitFor(() => {
      cancelButton = [...harness.container.querySelectorAll("button")].find(
        (candidate): candidate is HTMLButtonElement =>
          candidate.textContent?.includes("Cancel") ?? false,
      );
      return Boolean(cancelButton && !cancelButton.disabled);
    });

    if (!cancelButton) {
      throw new Error("Cancel control not rendered");
    }
    const readyCancelButton = cancelButton;

    act(() => {
      readyCancelButton.dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes("Query cancelled.") ?? false
      );
    });
    expect(studio.onEvent).not.toHaveBeenCalled();

    harness.cleanup();
  });

  it("runs the statement that contains the cursor when multiple statements are present", async () => {
    const { adapter, rawSpy } = createAdapterMock();
    const studio = createStudioMock(adapter);
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton || !mockCodeMirrorOnChange) {
      throw new Error("SQL editor controls not rendered");
    }

    const sql = "select 1 as one;\nselect 2 as two;";
    mockEditorCursorHead = sql.lastIndexOf("2");

    act(() => {
      mockCodeMirrorOnChange?.(sql);
    });

    await act(async () => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    await waitFor(() => rawSpy.mock.calls.length > 0);

    expect(rawSpy).toHaveBeenCalledWith(
      { schema: "public", sql: "select 2 as two" },
      expect.any(Object),
    );

    harness.cleanup();
  });

  it("splits MySQL scripts with MySQL string escapes when running the statement at the cursor", async () => {
    const { adapter, rawSpy } = createAdapterMock({
      capabilities: {
        sqlDialect: "mysql",
      },
    });
    const studio = createStudioMock(adapter);
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton || !mockCodeMirrorOnChange) {
      throw new Error("SQL editor controls not rendered");
    }

    const sql = String.raw`select * from users where name = 'O\'Brien';
select 2 as two;`;

    act(() => {
      mockCodeMirrorOnChange?.(sql);
    });
    mockEditorCursorHead = sql.indexOf("users");

    await act(async () => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    await waitFor(() => rawSpy.mock.calls.length > 0);

    expect(rawSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: String.raw`select * from users where name = 'O\'Brien'`,
      }),
      expect.any(Object),
    );

    harness.cleanup();
  });

  it("persists SQL editor draft text in TanStack local-storage collection", async () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter);
    useStudioMock.mockReturnValue(studio);

    const firstRender = renderSqlView();
    const editorInFirstRender =
      firstRender.container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="SQL editor"]',
      );

    if (!editorInFirstRender || !mockCodeMirrorOnChange) {
      throw new Error("SQL editor not rendered");
    }

    expect(editorInFirstRender.value).toBe("");

    act(() => {
      mockCodeMirrorOnChange?.("select * from public.team_members;");
    });

    await waitFor(() => {
      return (
        studio.sqlEditorStateCollection.insert.mock.calls.length > 0 ||
        studio.sqlEditorStateCollection.update.mock.calls.length > 0
      );
    });

    firstRender.cleanup();

    const secondRender = renderSqlView();
    const editorInSecondRender =
      secondRender.container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="SQL editor"]',
      );

    if (!editorInSecondRender) {
      throw new Error("SQL editor not rendered on second mount");
    }

    expect(editorInSecondRender.value).toBe(
      "select * from public.team_members;",
    );

    secondRender.cleanup();
  });

  it("flushes pending SQL editor draft on unmount before debounce delay", () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter);
    useStudioMock.mockReturnValue(studio);

    const firstRender = renderSqlView();

    if (!mockCodeMirrorOnChange) {
      throw new Error("SQL editor not rendered");
    }

    act(() => {
      mockCodeMirrorOnChange?.("select * from public.organizations;");
    });

    firstRender.cleanup();

    const secondRender = renderSqlView();
    const editorInSecondRender =
      secondRender.container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="SQL editor"]',
      );

    if (!editorInSecondRender) {
      throw new Error("SQL editor not rendered on second mount");
    }

    expect(editorInSecondRender.value).toBe(
      "select * from public.organizations;",
    );
    expect(
      studio.sqlEditorStateCollection.insert.mock.calls.length +
        studio.sqlEditorStateCollection.update.mock.calls.length,
    ).toBeGreaterThan(0);

    secondRender.cleanup();
  });

  it("persists latest CodeMirror document text on unmount even before state sync", () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter);
    useStudioMock.mockReturnValue(studio);

    const firstRender = renderSqlView();
    mockEditorDocText = "select * from public.incidents;";
    mockEditorDocLength = mockEditorDocText.length;

    firstRender.cleanup();

    const secondRender = renderSqlView();
    const editorInSecondRender =
      secondRender.container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="SQL editor"]',
      );

    if (!editorInSecondRender) {
      throw new Error("SQL editor not rendered on second mount");
    }

    expect(editorInSecondRender.value).toBe("select * from public.incidents;");
    expect(
      studio.sqlEditorStateCollection.insert.mock.calls.length +
        studio.sqlEditorStateCollection.update.mock.calls.length,
    ).toBeGreaterThan(0);

    secondRender.cleanup();
  });

  it("does not persist the default SQL when the editor is untouched", () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter);
    useStudioMock.mockReturnValue(studio);

    const harness = renderSqlView();
    harness.cleanup();

    expect(studio.sqlEditorStateCollection.insert).not.toHaveBeenCalled();
    expect(studio.sqlEditorStateCollection.update).not.toHaveBeenCalled();
  });

  it("hydrates SQL editor draft from localStorage when collection row is not immediately available", () => {
    const { adapter } = createAdapterMock();
    const studio = createStudioMock(adapter);
    useStudioMock.mockReturnValue(studio);
    window.localStorage.setItem(
      "prisma-studio-sql-editor-state-v1",
      JSON.stringify({
        "s:sql-editor:draft": {
          data: {
            id: "sql-editor:draft",
            queryText: "select * from public.organizations limit 7;",
          },
          versionKey: "test-version",
        },
      }),
    );

    const harness = renderSqlView();
    const editor = harness.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="SQL editor"]',
    );

    if (!editor) {
      throw new Error("SQL editor not rendered");
    }

    expect(editor.value).toBe("select * from public.organizations limit 7;");

    harness.cleanup();
  });
}

describe.each([{ strictMode: false }, { strictMode: true }])(
  "SqlView (strictMode: $strictMode)",
  ({ strictMode }) => {
    sqlViewSuite({ strictMode });
  },
);

describe("SqlView under React.StrictMode", () => {
  it("completes SQL runs when rendered under React StrictMode", async () => {
    const { adapter, rawSpy } = createAdapterMock();
    useStudioMock.mockReturnValue(
      createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT }),
    );

    const harness = renderSqlView({ strictMode: true });

    const findButton = (label: string) =>
      [...harness.container.querySelectorAll("button")].find((button) =>
        button.textContent?.includes(label),
      );
    const runButton = findButton("Run SQL");

    if (!runButton) {
      throw new Error("SQL view controls not rendered");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => {
      return (
        harness.container.textContent?.includes("1 row(s) returned") ?? false
      );
    });

    expect(rawSpy).toHaveBeenCalledTimes(1);
    expect(rawSpy.mock.calls[0]?.[1]?.abortSignal.aborted).toBe(false);
    expect(findButton("Cancel")).toBeUndefined();
    expect(findButton("Run SQL")).toBeDefined();

    harness.cleanup();
  });

  it("cancels and re-runs SQL when rendered under React StrictMode", async () => {
    let callCount = 0;
    const raw: Adapter["raw"] = async (_details, options) => {
      callCount += 1;

      if (callCount === 1) {
        return await new Promise((resolve) => {
          options.abortSignal.addEventListener("abort", () => {
            const error = new Error("aborted") as AdapterError;
            error.name = "AbortError";
            resolve([error]);
          });
        });
      }

      return [
        null,
        {
          query: { parameters: [], sql: "select 1 as one" },
          rowCount: 1,
          rows: [{ one: 1 }],
        },
      ];
    };
    const { adapter } = createAdapterMock({ raw });
    useStudioMock.mockReturnValue(
      createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT }),
    );

    const harness = renderSqlView({ strictMode: true });
    const findButton = (label: string) =>
      [...harness.container.querySelectorAll("button")].find((button) =>
        button.textContent?.includes(label),
      );
    const clickButton = (label: string) => {
      const button = findButton(label);

      if (!button) {
        throw new Error(`Expected ${label} button`);
      }

      act(() => {
        button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
    };

    clickButton("Run SQL");
    await waitFor(() => Boolean(findButton("Cancel")) && callCount === 1);

    clickButton("Cancel");
    await waitFor(() => {
      return (
        harness.container.textContent?.includes("Query cancelled.") ?? false
      );
    });
    expect(findButton("Run SQL")).toBeDefined();

    clickButton("Run SQL");
    await waitFor(() => {
      return (
        harness.container.textContent?.includes("1 row(s) returned") ?? false
      );
    });
    expect(callCount).toBe(2);
    expect(findButton("Cancel")).toBeUndefined();
    expect(findButton("Run SQL")).toBeDefined();

    harness.cleanup();
  });

  it("aborts in-flight SQL execution on unmount under React StrictMode", async () => {
    let executionSignal: AbortSignal | undefined;
    const pendingExecution =
      createDeferred<Awaited<ReturnType<Adapter["raw"]>>>();
    const raw: Adapter["raw"] = (_details, options) => {
      executionSignal = options?.abortSignal;
      return pendingExecution.promise;
    };
    const { adapter } = createAdapterMock({ raw });
    useStudioMock.mockReturnValue(
      createStudioMock(adapter, { sqlDraft: SAVED_SQL_DRAFT }),
    );

    const harness = renderSqlView({ strictMode: true });
    const runButton = [...harness.container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Run SQL"),
    );

    if (!runButton) {
      throw new Error("Expected Run SQL button");
    }

    act(() => {
      runButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    await waitFor(() => executionSignal !== undefined);
    expect(executionSignal?.aborted).toBe(false);

    harness.cleanup();

    expect(executionSignal?.aborted).toBe(true);
  });
});
