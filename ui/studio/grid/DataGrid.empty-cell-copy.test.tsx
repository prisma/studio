/**
 * Copying an empty-string or NULL cell must replace the clipboard with an
 * empty value, like a spreadsheet does. Before PRS-1265 the copy was skipped,
 * so the clipboard kept its previous content and the next paste used a stale
 * value.
 */
import type {
  AccessorKeyColumnDefBase,
  RowSelectionState,
} from "@tanstack/react-table";
import type { MouseEvent, ReactNode } from "react";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children: ReactNode }) => (
    <div data-mock-context-menu>{children}</div>
  ),
  ContextMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ContextMenuItem: ({
    children,
    onClick,
    onSelect,
    ...props
  }: {
    children: ReactNode;
    onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
    onSelect?: (event: Event) => void;
  }) => (
    <button
      {...props}
      onClick={(event) => {
        onClick?.(event);
        onSelect?.(new Event("select"));
      }}
      type="button"
    >
      {children}
    </button>
  ),
  ContextMenuTrigger: ({
    asChild: _asChild,
    children,
    ...props
  }: {
    asChild?: boolean;
    children: ReactNode;
  }) => <div {...props}>{children}</div>,
}));

import { DataGrid } from "./DataGrid";
import {
  createReadOnlyColumns,
  createSelection,
  dispatchCopyEvent,
  dispatchMouse,
  type GridRow,
  mockClipboardWriteText,
} from "./test-utils";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Unmounted in afterEach, so a failing test cannot leave its copy listener on
// `window` and change the outcome of the next test.
const mountedRoots: Root[] = [];

const ROWS: GridRow[] = [
  { __ps_rowid: "row_1", id: "inc_1", note: null, owner: "usr_ava" },
  { __ps_rowid: "row_2", id: "inc_2", note: "", owner: null },
  { __ps_rowid: "row_3", id: "inc_3", note: "paged", owner: "usr_maya" },
];

function renderGrid(args?: {
  columnIds?: string[];
  focusedCell?: { columnId: string; rowIndex: number };
  rows?: GridRow[];
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const columnDefs = createReadOnlyColumns({
    columnIds: args?.columnIds ?? ["id", "note", "owner"],
    includeRowSelector: true,
  }) as AccessorKeyColumnDefBase<Record<string, unknown>>[];
  const root = createRoot(container);
  mountedRoots.push(root);

  function GridHarness() {
    const [rowSelectionState, setRowSelectionState] =
      useState<RowSelectionState>({});

    return (
      <DataGrid
        columnDefs={columnDefs}
        focusedCell={args?.focusedCell}
        isFetching={false}
        isProcessing={false}
        onPaginationChange={vi.fn()}
        onRowSelectionChange={(updater) => {
          setRowSelectionState((previous) =>
            typeof updater === "function" ? updater(previous) : updater,
          );
        }}
        pageCount={1}
        paginationState={{ pageIndex: 0, pageSize: 20 }}
        rows={args?.rows ?? ROWS}
        rowSelectionState={rowSelectionState}
      />
    );
  }

  act(() => {
    root.render(<GridHarness />);
  });

  function getCell(rowIndex: number, columnId: string): HTMLTableCellElement {
    const selector = `td[data-grid-row-index="${rowIndex}"][data-grid-column-id="${columnId}"]`;
    const cell = container.querySelector(selector);

    if (!(cell instanceof HTMLTableCellElement)) {
      throw new Error(`Could not find cell: ${selector}`);
    }

    return cell;
  }

  function clickContextMenuCopy(rowIndex: number, columnId: string) {
    dispatchMouse(getCell(rowIndex, columnId), "contextmenu", { button: 2 });

    const copyButton = [...document.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Copy",
    );

    if (!(copyButton instanceof HTMLButtonElement)) {
      throw new Error("Could not find the context menu Copy button");
    }

    act(() => {
      copyButton.click();
    });
  }

  return { clickContextMenuCopy, getCell };
}

afterEach(() => {
  act(() => {
    for (const root of mountedRoots.splice(0)) {
      root.unmount();
    }
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  delete document.body.dataset.studioSuppressCellOpenUntil;
});

describe("DataGrid keyboard copy of empty and NULL cells", () => {
  it("replaces the clipboard with an empty value when the focused cell is NULL", () => {
    createSelection({ isCollapsed: true });
    renderGrid({
      focusedCell: { columnId: "note", rowIndex: 0 },
    });

    const { copyEvent, setData } = dispatchCopyEvent();

    expect(copyEvent.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalledWith("text/plain", "");
  });

  it("replaces the clipboard with an empty value when the focused cell is an empty string", () => {
    createSelection({ isCollapsed: true });
    renderGrid({
      focusedCell: { columnId: "note", rowIndex: 1 },
    });

    const { copyEvent, setData } = dispatchCopyEvent();

    expect(copyEvent.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalledWith("text/plain", "");
  });

  it("copies empty and NULL cells of a range as empty fields so columns stay aligned", () => {
    createSelection({ isCollapsed: true });
    const { getCell } = renderGrid();

    dispatchMouse(getCell(0, "id"), "mousedown", { button: 0 });
    dispatchMouse(getCell(2, "owner"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    const { copyEvent, setData } = dispatchCopyEvent();

    expect(copyEvent.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalledWith(
      "text/plain",
      "inc_1\t\tusr_ava\ninc_2\t\t\ninc_3\tpaged\tusr_maya",
    );
  });

  it("keeps a line for every selected row whose only column is empty", () => {
    createSelection({ isCollapsed: true });
    const { getCell } = renderGrid({ columnIds: ["note"] });

    for (const rowIndex of [0, 1, 2]) {
      dispatchMouse(getCell(rowIndex, "__ps_select"), "mousedown", {
        button: 0,
        metaKey: rowIndex > 0,
      });
      dispatchMouse(window, "mouseup");
    }

    const { copyEvent, setData } = dispatchCopyEvent();

    expect(copyEvent.defaultPrevented).toBe(true);
    // NULL, empty string, "paged": three lines, so a paste lands each value
    // on its own row instead of shifting "paged" up to the first row.
    expect(setData).toHaveBeenCalledWith("text/plain", "\n\npaged");
  });

  it("leaves the clipboard alone when no cell or row is selected", () => {
    createSelection({ isCollapsed: true });
    renderGrid();

    const { copyEvent, setData } = dispatchCopyEvent();

    expect(copyEvent.defaultPrevented).toBe(false);
    expect(setData).not.toHaveBeenCalled();
  });

  it("lets the browser copy a whitespace-only text selection instead of the empty focused cell", () => {
    createSelection({ isCollapsed: false, text: " " });
    renderGrid({ focusedCell: { columnId: "note", rowIndex: 0 } });

    const { copyEvent, setData } = dispatchCopyEvent();

    expect(copyEvent.defaultPrevented).toBe(false);
    expect(setData).not.toHaveBeenCalled();
  });

  it("leaves the clipboard alone when keyboard focus is on a control outside the grid", () => {
    createSelection({ isCollapsed: true });
    renderGrid({ focusedCell: { columnId: "note", rowIndex: 0 } });
    const toolbarButton = document.createElement("button");
    toolbarButton.textContent = "Add filter";
    document.body.appendChild(toolbarButton);
    toolbarButton.focus();

    const { copyEvent, setData } = dispatchCopyEvent();

    expect(copyEvent.defaultPrevented).toBe(false);
    expect(setData).not.toHaveBeenCalled();
  });
});

describe("DataGrid context menu copy of empty and NULL cells", () => {
  it("writes an empty value for a NULL cell", () => {
    createSelection({ isCollapsed: true });
    const writeText = mockClipboardWriteText();
    const { clickContextMenuCopy } = renderGrid();

    clickContextMenuCopy(1, "owner");

    expect(writeText).toHaveBeenCalledWith("");
  });

  it("writes an empty value for an empty-string cell", () => {
    createSelection({ isCollapsed: true });
    const writeText = mockClipboardWriteText();
    const { clickContextMenuCopy } = renderGrid();

    clickContextMenuCopy(1, "note");

    expect(writeText).toHaveBeenCalledWith("");
  });
});
