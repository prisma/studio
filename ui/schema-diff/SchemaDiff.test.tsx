import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import type { MigrationDiffNode } from "./diff-layout";
import { SchemaDiff } from "./SchemaDiff";

vi.mock("reactflow", () => ({
  default: ({
    children,
    nodes,
    nodeTypes,
  }: {
    children: React.ReactNode;
    nodes: MigrationDiffNode[];
    nodeTypes: Record<
      string,
      React.ComponentType<{ data: MigrationDiffNode["data"] }>
    >;
  }) => (
    <div>
      {nodes.map((node) => {
        const Node = nodeTypes[node.type ?? ""];
        return (
          <div
            key={node.id}
            data-testid="schema-model-status"
            data-status={
              "model" in node.data
                ? node.data.model.status
                : node.data.enumDiff.status
            }
          >
            {Node ? <Node data={node.data} /> : null}
          </div>
        );
      })}
      {children}
    </div>
  ),
  Background: () => null,
  Controls: () => null,
  Handle: () => null,
  Panel: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
  useReactFlow: () => ({ fitView() {}, zoomIn() {}, zoomOut() {} }),
  useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
  Position: { Left: "left", Right: "right" },
}));

vi.mock("./diff-layout", async () => ({
  ...(await vi.importActual<typeof import("./diff-layout")>("./diff-layout")),
  layoutMigrationDiffNodes: (nodes: unknown[]) => Promise.resolve(nodes),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("renders a branch comparison without Studio providers or SQL controls", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  let root = createRoot(container);
  const after = {
    domain: {
      namespaces: {
        public: {
          models: {
            User: {
              fields: {
                email: {
                  nullable: false,
                  type: { kind: "scalar", codecId: "pg/text@1" },
                },
              },
              relations: {},
              storage: {
                table: "users",
                namespaceId: "public",
                fields: { email: { column: "email" } },
              },
            },
          },
        },
      },
    },
    storage: { namespaces: {} },
  };
  try {
    await act(async () => {
      root.render(
        <SchemaDiff
          before={null}
          after={after}
          title="Database schema"
          fromLabel="main"
          toLabel="feat/users"
        />,
      );
      await Promise.resolve();
    });
    expect(container.textContent).toContain("feat/users");
    expect(container.textContent).toContain("+1 model");
    expect(container.querySelector('[data-status="added"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="migration-panel-sql"]'),
    ).toBeNull();
    act(() =>
      (
        container.querySelector(
          '[data-testid="migration-panel-schema"]',
        ) as HTMLButtonElement
      ).click(),
    );
    expect(container.textContent).toContain("model User");
    expect(container.textContent).toContain("email");
    await act(async () => {
      root.render(<SchemaDiff before={null} after={after} mode="schema" />);
      await Promise.resolve();
    });
    expect(container.textContent).toContain("model User");
    expect(container.textContent).not.toContain("No schema changes.");
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => {
      root.render(<SchemaDiff before={null} after={after} mode="schema" />);
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain("+1 model");
    expect(container.querySelector('[data-status="added"]')).toBeNull();
    expect(container.querySelector('[data-status="unchanged"]')).not.toBeNull();
    const schemaModel = container.querySelector(
      '[data-testid="migration-model-node-User"]',
    );
    expect(schemaModel).not.toBeNull();
    expect(schemaModel?.textContent).not.toContain("unchanged");
    await act(async () => {
      root.render(<SchemaDiff before={after} after={after} mode="diff" />);
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="migration-model-node-User"]')
        ?.textContent,
    ).toContain("unchanged");
    await act(async () => {
      root.render(<SchemaDiff before={after} after={after} mode="schema" />);
      await Promise.resolve();
    });
    const restoredSchemaModel = container.querySelector(
      '[data-testid="migration-model-node-User"]',
    );
    expect(restoredSchemaModel).not.toBeNull();
    expect(restoredSchemaModel?.textContent).not.toContain("unchanged");
    const schemaButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="migration-panel-schema"]',
    );
    expect(schemaButton).not.toBeNull();
    act(() => schemaButton?.click());
    expect(container.textContent).toContain("model User");
    act(() =>
      root.render(<SchemaDiff before={after} after={null} mode="schema" />),
    );
    expect(
      container.querySelector(
        '[data-testid="migration-contract-upgrade-notice"]',
      ),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="migration-panel-schema"]'),
    ).toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("closes an open Schema panel when the next comparison has no contracts, and keeps SQL", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const contract = {
    domain: { namespaces: { public: { models: {} } } },
    storage: { namespaces: {} },
  };
  const operations = [
    {
      id: "op",
      label: "Create table",
      operationClass: "additive",
      statements: ["CREATE TABLE t ()"],
    },
  ];
  try {
    await act(async () => {
      root.render(
        <SchemaDiff
          before={contract}
          after={contract}
          operations={operations}
        />,
      );
      await Promise.resolve();
    });
    act(() =>
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="migration-panel-schema"]',
        )
        ?.click(),
    );
    expect(
      container.querySelector('[data-testid="migration-schema-panel"]'),
    ).not.toBeNull();

    await act(async () => {
      root.render(
        <SchemaDiff before={null} after={null} operations={operations} />,
      );
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="migration-schema-panel"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="migration-details-panel"]'),
    ).toBeNull();

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="migration-panel-sql"]')
        ?.click(),
    );
    expect(
      container.querySelector('[data-testid="migration-sql-panel"]')
        ?.textContent,
    ).toContain("CREATE TABLE t ()");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
