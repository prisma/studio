import type { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";

import type { Adapter, Table } from "../../data/adapter";
import { StudioContextProvider, useStudio } from "../studio/context";
import { useActiveTableRowsCollection } from "./use-active-table-rows-collection";

// Uses the real StudioContextProvider (and its rows-collection cache) so the
// test covers what happens when TanStack Query garbage-collects a row query
// while the table view is unmounted.

const navigationState = vi.hoisted(() => ({
  activeTable: undefined as unknown,
}));

vi.mock("./use-navigation", () => ({
  NavigationContextProvider: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  createUrl: () => "#",
  useNavigation: () => ({
    metadata: { activeTable: navigationState.activeTable },
  }),
}));

vi.mock("./use-theme", () => ({
  useTheme: () => ({ hasCustomTheme: false }),
}));

vi.mock("../studio/NuqsHashAdapter", () => ({
  NuqsHashAdapter: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("sonner", () => ({
  Toaster: () => null,
  toast: { error: vi.fn() },
}));

vi.mock("../../checkpoint", () => ({
  check: vi.fn(() => Promise.resolve()),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const SHORT_GC_TIME_MS = 20;

// Row ids come from the primary key, the only column detail the hook reads.
function createActiveTable(): Table {
  return {
    columns: {
      id: { name: "id", pkPosition: 1 },
      name: { name: "name", pkPosition: null },
    } as unknown as Table["columns"],
    name: "users",
    schema: "public",
  };
}

function createAdapter() {
  const query = vi.fn(() =>
    Promise.resolve([
      null,
      {
        filteredRowCount: 2,
        query: { parameters: [], sql: "select" },
        rows: [
          { id: "u1", name: "Alice" },
          { id: "u2", name: "Bob" },
        ],
      },
    ]),
  );
  const adapter = {
    capabilities: {},
    defaultSchema: "public",
    delete: vi.fn(),
    insert: vi.fn(),
    introspect: vi.fn(),
    query,
    raw: vi.fn(),
    update: vi.fn(),
  } as unknown as Adapter;

  return { adapter, query };
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(
  assertion: () => boolean,
  description: string,
): Promise<void> {
  const start = Date.now();

  while (Date.now() - start < 2000) {
    if (assertion()) {
      return;
    }

    await flush();
  }

  throw new Error(`Timed out waiting for ${description}`);
}

let latestRows: ReturnType<typeof useActiveTableRowsCollection> | undefined;
let latestQueryClient: QueryClient | undefined;

function TableRows() {
  latestRows = useActiveTableRowsCollection({
    filter: { after: "and", filters: [], id: "root", kind: "FilterGroup" },
    pageIndex: 0,
    pageSize: 25,
    sortOrder: [],
  });

  return null;
}

function QueryClientProbe() {
  latestQueryClient = useStudio().queryClient;

  return null;
}

function renderStudio(initialAdapter: Adapter) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  let adapter = initialAdapter;

  const render = (isTableViewMounted: boolean) => {
    act(() => {
      root.render(
        <StudioContextProvider adapter={adapter}>
          <QueryClientProbe />
          {isTableViewMounted ? <TableRows /> : null}
        </StudioContextProvider>,
      );
    });
  };

  return {
    mountTableView: () => render(true),
    switchAdapter: (nextAdapter: Adapter) => {
      adapter = nextAdapter;
      render(true);
    },
    unmountTableView: () => {
      render(false);
      latestRows = undefined;
    },
    cleanup: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

let harness: ReturnType<typeof renderStudio> | undefined;
let warnSpy: MockInstance<typeof console.warn>;

beforeEach(() => {
  navigationState.activeTable = createActiveTable();
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      addEventListener: vi.fn(),
      addListener: vi.fn(),
      dispatchEvent: vi.fn(),
      matches: false,
      media: query,
      onchange: null,
      removeEventListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
  window.localStorage.clear();
  warnSpy = vi.spyOn(console, "warn");
});

afterEach(() => {
  harness?.cleanup();
  harness = undefined;
  latestRows = undefined;
  latestQueryClient = undefined;
  warnSpy.mockRestore();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("table rows after the row query is garbage-collected", () => {
  it("refetches and shows the rows when the table view comes back", async () => {
    const { adapter, query } = createAdapter();
    harness = renderStudio(adapter);

    // Studio keeps TanStack Query's default 5-minute gcTime; shorten it so
    // the test can wait past it with real timers.
    harness.unmountTableView();
    latestQueryClient!.setDefaultOptions({
      queries: { gcTime: SHORT_GC_TIME_MS },
    });

    harness.mountTableView();
    await waitFor(() => latestRows?.rows.length === 2, "the first fetch");
    expect(query).toHaveBeenCalledTimes(1);

    // Leave the table: the row query has no observers and is collected.
    harness.unmountTableView();
    await waitFor(
      () => latestQueryClient!.getQueryCache().getAll().length === 0,
      "the row query to be garbage-collected",
    );

    // Come back to the table.
    harness.mountTableView();
    await waitFor(
      () => latestRows?.rows.length === 2,
      "the rows to come back after returning to the table",
    );

    expect(query).toHaveBeenCalledTimes(2);
    expect(latestRows?.rows.map((row) => row.id)).toEqual(["u1", "u2"]);
    expect(latestRows?.filteredRowCount).toBe(2);
    expect(
      warnSpy.mock.calls.filter((call) =>
        String(call[0]).includes("cleanupQueryIfIdle"),
      ),
    ).toEqual([]);
  });

  it("keeps serving a cached page without refetching while its query is still cached", async () => {
    const { adapter, query } = createAdapter();
    harness = renderStudio(adapter);

    harness.mountTableView();
    await waitFor(() => latestRows?.rows.length === 2, "the first fetch");

    harness.unmountTableView();
    await flush();
    harness.mountTableView();
    await waitFor(() => latestRows?.rows.length === 2, "the cached rows");

    expect(query).toHaveBeenCalledTimes(1);
  });

  it("queries a new adapter once when it replaces the old one under an open table", async () => {
    const first = createAdapter();
    const second = createAdapter();
    harness = renderStudio(first.adapter);

    harness.mountTableView();
    await waitFor(() => latestRows?.rows.length === 2, "the first fetch");

    // Cleaning up the old adapter's collection removes the same query key
    // the open table's new collection observes; that must not evict it.
    harness.switchAdapter(second.adapter);
    await waitFor(
      () => latestRows?.rows.length === 2,
      "the new adapter's rows",
    );

    for (let i = 0; i < 10; i += 1) {
      await flush();
    }

    expect(second.query).toHaveBeenCalledTimes(1);
    expect(latestRows?.rows.map((row) => row.id)).toEqual(["u1", "u2"]);
  });
});
