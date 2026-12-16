import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  parseLedgerRows,
  type StudioMigration,
} from "../../../../data/migrations";
import { MigrationsView } from "./MigrationsView";

const { useMigrationsMock, useNavigationMock, setMigrationParamMock } =
  vi.hoisted(() => ({
    useMigrationsMock: vi.fn(),
    useNavigationMock: vi.fn(),
    setMigrationParamMock: vi.fn(() => Promise.resolve(new URLSearchParams())),
  }));

vi.mock("../../../hooks/use-migrations", () => ({
  useMigrations: useMigrationsMock,
}));

vi.mock("../../../hooks/use-navigation", () => ({
  useNavigation: useNavigationMock,
}));

vi.mock("../../StudioHeader", () => ({
  StudioHeader: ({ children }: { children?: ReactNode }) => (
    <div data-testid="studio-header">{children}</div>
  ),
}));

vi.mock("reactflow", () => ({
  __esModule: true,
  default: ({ children }: { children?: ReactNode }) => (
    <div data-testid="diff-canvas">{children}</div>
  ),
  Background: () => null,
  Controls: () => null,
  Handle: () => null,
  Panel: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  useReactFlow: () => ({ fitView() {}, zoomIn() {}, zoomOut() {} }),
  useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
  Position: { Left: "left", Right: "right", Top: "top", Bottom: "bottom" },
}));

vi.mock("../../../schema-diff/diff-layout", async () => {
  const actual = await vi.importActual<
    typeof import("../../../schema-diff/diff-layout")
  >("../../../schema-diff/diff-layout");

  return {
    ...actual,
    layoutMigrationDiffNodes: (nodes: unknown[]) => Promise.resolve(nodes),
  };
});

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function contract(models: Record<string, Record<string, unknown>>): unknown {
  const domainModels: Record<string, unknown> = {};

  for (const [name, fields] of Object.entries(models)) {
    domainModels[name] = {
      fields: Object.fromEntries(
        Object.entries(fields).map(([fieldName]) => [
          fieldName,
          { nullable: false, type: { kind: "scalar", codecId: "pg/text@1" } },
        ]),
      ),
      relations: {},
      storage: {
        fields: Object.fromEntries(
          Object.entries(fields).map(([fieldName]) => [
            fieldName,
            { column: fieldName },
          ]),
        ),
        namespaceId: "public",
        table: name.toLowerCase(),
      },
    };
  }

  return {
    domain: { namespaces: { public: { models: domainModels } } },
    storage: { namespaces: {} },
  };
}

function migration(overrides: Partial<StudioMigration>): StudioMigration {
  return {
    id: 1,
    space: "app",
    name: "20260702T2236_init_users",
    displayName: "init users",
    hash: "sha256:mig1",
    fromHash: null,
    toHash: "sha256:c1",
    appliedAt: new Date("2026-07-02T22:36:00Z"),
    operations: [
      {
        id: "op.create",
        label: 'Create table "user"',
        operationClass: "additive",
        statements: ['CREATE TABLE "user" ()'],
      },
    ],
    contractBefore: null,
    contractAfter: contract({ User: { id: {}, email: {} } }),
    isDestructive: false,
    ...overrides,
  };
}

const mountedViews = new Set<() => void>();

function renderView() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(<MigrationsView />);
  });

  const cleanup = () => {
    if (!mountedViews.delete(cleanup)) {
      return;
    }
    act(() => {
      root.unmount();
    });
    container.remove();
  };
  mountedViews.add(cleanup);

  return { container, cleanup };
}

const CONTRACT_UNAVAILABLE =
  "This migration's contract is not available, so its schema change cannot be shown.";

function ledgerRow(
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return {
    id: 1,
    space: "app",
    migration_name: "20260702T2236_init_users",
    migration_hash: "sha256:mig",
    origin_core_hash: "sha256:c1",
    destination_core_hash: "sha256:c2",
    operations: [
      {
        id: "op.create",
        label: 'Create table "user"',
        operationClass: "additive",
        execute: [{ sql: 'CREATE TABLE "user" ()' }],
      },
    ],
    created_at: "2026-07-02T22:36:00Z",
    contract_json_before: null,
    contract_json_after: null,
    ...overrides,
  };
}

function showLedger(rows: Record<string, unknown>[]) {
  useMigrationsMock.mockReturnValue({
    hasMigrationLedger: true,
    isLoading: false,
    isError: false,
    migrations: parseLedgerRows(rows).reverse(),
  });
}

function chipsOf(container: HTMLElement, id: number): string | undefined {
  return (
    container.querySelector(`[data-testid="migration-list-item-${id}"]`)
      ?.textContent ?? undefined
  );
}

describe("MigrationsView", () => {
  beforeEach(() => {
    useNavigationMock.mockReturnValue({
      migrationParam: null,
      setMigrationParam: setMigrationParamMock,
    });
    useMigrationsMock.mockReturnValue({
      hasMigrationLedger: true,
      isLoading: false,
      isError: false,
      migrations: [
        migration({
          id: 2,
          name: "20260702T2237_add_projects",
          displayName: "add projects",
          fromHash: "sha256:c1",
          toHash: "sha256:c2",
          contractBefore: contract({ User: { id: {}, email: {} } }),
          contractAfter: contract({
            User: { id: {}, email: {} },
            Project: { id: {}, name: {} },
          }),
        }),
        migration({ id: 1 }),
      ],
    });
  });

  afterEach(() => {
    for (const cleanup of [...mountedViews]) {
      cleanup();
    }
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("lists every migration newest first with the latest selected", () => {
    const { container, cleanup } = renderView();

    const items = Array.from(
      container.querySelectorAll('[data-testid^="migration-list-item-"]'),
    );

    expect(items).toHaveLength(2);
    expect(items[0]?.getAttribute("data-testid")).toBe("migration-list-item-2");
    expect(
      container.querySelector('[data-testid="migration-title"]')?.textContent,
    ).toBe("add projects");

    cleanup();
  });

  it("selects a migration through the URL state", () => {
    const { container, cleanup } = renderView();

    const olderItem = container.querySelector(
      '[data-testid="migration-list-item-1"]',
    );

    act(() => {
      olderItem?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });

    expect(setMigrationParamMock).toHaveBeenCalledWith("1");

    cleanup();
  });

  it("renders the diff for the migration selected via URL state", () => {
    useNavigationMock.mockReturnValue({
      migrationParam: "1",
      setMigrationParam: setMigrationParamMock,
    });

    const { container, cleanup } = renderView();

    expect(
      container.querySelector('[data-testid="migration-title"]')?.textContent,
    ).toBe("init users");

    cleanup();
  });

  it("toggles the SQL panel with per-operation statements", () => {
    const { container, cleanup } = renderView();

    expect(
      container.querySelector('[data-testid="migration-sql-panel"]'),
    ).toBeNull();

    const sqlButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("SQL"),
    );

    act(() => {
      sqlButton?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });

    const panel = container.querySelector(
      '[data-testid="migration-sql-panel"]',
    );

    expect(panel).not.toBeNull();
    expect(panel?.textContent).toContain('CREATE TABLE "user" ()');

    cleanup();
  });

  it("toggles the Schema panel with a rendered schema diff", () => {
    const { container, cleanup } = renderView();

    const schemaButton = container.querySelector(
      '[data-testid="migration-panel-schema"]',
    );

    act(() => {
      schemaButton?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });

    const panel = container.querySelector(
      '[data-testid="migration-schema-panel"]',
    );

    expect(panel).not.toBeNull();
    expect(panel?.textContent).toContain("model Project {");

    cleanup();
  });

  it("expands a collapsed unchanged run in the schema diff on click", () => {
    const wideUser = Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [`field${index}`, {}]),
    );

    useMigrationsMock.mockReturnValue({
      hasMigrationLedger: true,
      isLoading: false,
      isError: false,
      migrations: [
        migration({
          id: 2,
          fromHash: "sha256:c1",
          toHash: "sha256:c2",
          contractBefore: contract({ User: wideUser }),
          contractAfter: contract({
            User: wideUser,
            Project: { id: {}, name: {} },
          }),
        }),
      ],
    });

    const { container, cleanup } = renderView();

    act(() => {
      container
        .querySelector('[data-testid="migration-panel-schema"]')
        ?.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
    });

    const panel = container.querySelector(
      '[data-testid="migration-schema-panel"]',
    );
    const fold = container.querySelector('[data-testid="schema-diff-expand"]');

    expect(fold?.textContent).toContain("unchanged line");
    expect(fold?.textContent).toContain("expand");
    // The folded run hides the User model's trailing fields.
    expect(panel?.textContent).not.toContain("field5 String");

    act(() => {
      fold?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });

    expect(
      container.querySelector('[data-testid="schema-diff-expand"]'),
    ).toBeNull();
    expect(panel?.textContent).toContain("field5 String");

    cleanup();
  });

  describe("a migration whose schema change cannot be shown", () => {
    const users = contract({ User: { id: {}, email: {} } });
    const usersAndProjects = contract({
      User: { id: {}, email: {} },
      Project: { id: {}, name: {} },
    });

    it.each([
      {
        case: "its destination contract is missing",
        before: users,
        after: null,
      },
      {
        case: "its origin contract is missing",
        before: null,
        after: usersAndProjects,
      },
      { case: "both contracts are missing", before: null, after: null },
      {
        case: "its destination contract is unreadable",
        before: users,
        after: { meta: {}, models: { User: {} } },
      },
      {
        case: "its destination contract is not valid JSON",
        before: users,
        after: "{not json",
      },
    ])("shows the neutral line and no diff when $case", ({ before, after }) => {
      showLedger([
        ledgerRow({
          contract_json_before: before,
          contract_json_after: after,
        }),
      ]);

      const { container } = renderView();

      expect(
        container.querySelector(
          '[data-testid="migration-contract-upgrade-notice"]',
        )?.textContent,
      ).toBe(CONTRACT_UNAVAILABLE);
      expect(container.querySelector('[data-testid="diff-canvas"]')).toBeNull();
      expect(chipsOf(container, 1)).not.toMatch(/[+−~]\d/);
      expect(
        container.querySelector('[data-testid="migration-show-all-models"]'),
      ).toBeNull();
      expect(
        container.querySelector('[data-testid="migration-panel-schema"]'),
      ).toBeNull();
      expect(
        container.querySelector('[data-testid="migration-panel-sql"]'),
      ).not.toBeNull();
    });

    it("decides per migration, so a neighbour with both contracts still shows its diff", () => {
      showLedger([
        ledgerRow({
          id: 1,
          origin_core_hash: "",
          destination_core_hash: "sha256:c1",
          contract_json_after: users,
        }),
        ledgerRow({
          id: 2,
          origin_core_hash: "sha256:c1",
          destination_core_hash: "sha256:c2",
          contract_json_before: users,
          contract_json_after: null,
        }),
      ]);
      useNavigationMock.mockReturnValue({
        migrationParam: "1",
        setMigrationParam: setMigrationParamMock,
      });

      const { container } = renderView();

      expect(
        container.querySelector('[data-testid="diff-canvas"]'),
      ).not.toBeNull();
      expect(chipsOf(container, 1)).toContain("+1 model");
      expect(chipsOf(container, 2)).not.toMatch(/[+−~]\d/);
    });
  });

  it.each([null, "", "empty", "sha256:empty"])(
    "shows a baseline whose origin is recorded as %j as an all-added diff",
    (origin) => {
      showLedger([
        ledgerRow({
          origin_core_hash: origin,
          contract_json_after: contract({ User: { id: {} } }),
        }),
      ]);

      const { container } = renderView();

      expect(
        container.querySelector('[data-testid="diff-canvas"]'),
      ).not.toBeNull();
      expect(
        container.querySelector(
          '[data-testid="migration-contract-upgrade-notice"]',
        ),
      ).toBeNull();
      expect(chipsOf(container, 1)).toContain("+1 model");
      expect(container.textContent).toContain("∅");
    },
  );

  it("shows the diff of a readable contract with no models", () => {
    showLedger([
      ledgerRow({
        contract_json_before: contract({ User: { id: {} } }),
        contract_json_after: contract({}),
      }),
    ]);

    const { container } = renderView();

    expect(
      container.querySelector('[data-testid="diff-canvas"]'),
    ).not.toBeNull();
    expect(chipsOf(container, 1)).toContain("−1 model");
  });

  it("renders an all-models toggle for the diff canvas", () => {
    const { container, cleanup } = renderView();

    expect(
      container.querySelector('[data-testid="migration-show-all-models"]'),
    ).not.toBeNull();

    cleanup();
  });

  it("resizes the details panel from its drag handle via keyboard", () => {
    const { container, cleanup } = renderView();

    const sqlButton = container.querySelector(
      '[data-testid="migration-panel-sql"]',
    );

    act(() => {
      sqlButton?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });

    const panel = container.querySelector<HTMLElement>(
      '[data-testid="migration-details-panel"]',
    );
    const handle = container.querySelector(
      '[data-testid="migration-panel-resize-handle"]',
    );

    expect(panel).not.toBeNull();
    expect(handle).not.toBeNull();
    expect(panel?.style.height).toBe("256px");

    act(() => {
      handle?.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "ArrowUp",
        }),
      );
    });

    expect(
      container.querySelector<HTMLElement>(
        '[data-testid="migration-details-panel"]',
      )?.style.height,
    ).toBe("272px");

    act(() => {
      handle?.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "ArrowDown",
        }),
      );
    });

    expect(
      container.querySelector<HTMLElement>(
        '[data-testid="migration-details-panel"]',
      )?.style.height,
    ).toBe("256px");

    cleanup();
  });

  it("says the migration ledger is empty without naming Prisma Next", () => {
    useMigrationsMock.mockReturnValue({
      hasMigrationLedger: true,
      isLoading: false,
      isError: false,
      migrations: [],
    });

    const { container } = renderView();

    expect(container.textContent).toContain(
      "The migration ledger is empty. Apply a migration with Prisma to see it here.",
    );
    expect(container.textContent).not.toMatch(/prisma[ -]next/i);
  });

  it("shows an empty state when no ledger is detected", () => {
    useMigrationsMock.mockReturnValue({
      hasMigrationLedger: false,
      isLoading: false,
      isError: false,
      migrations: [],
    });

    const { container, cleanup } = renderView();

    expect(container.textContent).toContain(
      "No migration ledger was found in this database.",
    );
    expect(container.textContent).not.toMatch(/prisma[ -]next/i);

    cleanup();
  });
});
