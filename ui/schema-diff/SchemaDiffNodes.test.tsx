import type { ComponentType } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ReactFlowProvider } from "reactflow";
import { afterEach, describe, expect, it } from "vitest";

import { nodeTypes } from "./SchemaDiffNodes";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const STATUSES = ["added", "removed", "changed", "unchanged"] as const;

// Names whose hashes used to produce different tilts.
const NAMES = ["User", "Team", "Project", "ActivityLog", "Comment"];

function renderNode(type: "modelDiff" | "enumDiff", data: unknown) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const Node = nodeTypes[type] as ComponentType<{ data: unknown }>;

  act(() => {
    root.render(
      <ReactFlowProvider>
        <Node data={data} />
      </ReactFlowProvider>,
    );
  });

  const card = container.querySelector<HTMLElement>(
    '[data-testid^="migration-"]',
  );

  if (!card) {
    throw new Error("Expected schema card");
  }

  return {
    card,
    cleanup: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function getDecoration(card: HTMLElement) {
  return {
    hasRotation: /rotate/.test(card.outerHTML),
    hasTape: card.querySelector(".absolute") !== null,
    transform: card.style.transform,
  };
}

const UNDECORATED = { hasRotation: false, hasTape: false, transform: "" };

describe("schema canvas cards", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it.each(
    STATUSES.flatMap((status) => NAMES.map((name) => ({ name, status }))),
  )(
    "draws $status model $name straight and without tape",
    ({ name, status }) => {
      const { card, cleanup } = renderNode("modelDiff", {
        model: {
          addedIndexes: [],
          fields: [],
          name,
          relations: [],
          removedIndexes: [],
          status,
          table: name,
        },
      });

      expect(getDecoration(card)).toEqual(UNDECORATED);
      cleanup();
    },
  );

  it.each(
    STATUSES.flatMap((status) => NAMES.map((name) => ({ name, status }))),
  )(
    "draws $status enum $name straight and without tape",
    ({ name, status }) => {
      const { card, cleanup } = renderNode("enumDiff", {
        enumDiff: { members: [], name, status },
      });

      expect(getDecoration(card)).toEqual(UNDECORATED);
      cleanup();
    },
  );
});
