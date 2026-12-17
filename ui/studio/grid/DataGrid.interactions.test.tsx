import type {
  AccessorKeyColumnDefBase,
  RowSelectionState,
} from "@tanstack/react-table";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TableHead } from "../../components/ui/table";
import { Cell, type CellProps } from "../cell/Cell";
import type { GridPasteChange } from "./cell-selection";
import { DataGrid } from "./DataGrid";
import {
  createReadOnlyColumns,
  createSelection,
  defaultRows as rows,
  dispatchCopyEvent,
  dispatchKeyboard,
  dispatchMouse,
  dispatchPasteEvent,
  type GridColumnDef,
  type GridRow,
} from "./test-utils";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Puts keyboard focus inside the grid, as clicking a cell does in a browser,
 * and gives elements an on-screen box so the focused cell counts as visible
 * (happy-dom has no layout): everything shares one 100px box, except that
 * the sticky header and pinned cells take no space, so they cover nothing.
 * `afterEach` restores the boxes.
 */
function focusGrid(container: HTMLElement) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const isOverlay =
        this.tagName === "TH" ||
        this.style.left !== "" ||
        this.style.right !== "";

      return DOMRect.fromRect(
        isOverlay
          ? { height: 0, width: 0, x: 0, y: 0 }
          : { height: 100, width: 100, x: 0, y: 0 },
      );
    },
  );
  act(() => {
    container
      .querySelector<HTMLElement>('[data-grid-scroll-container="true"]')
      ?.focus();
  });
}

function EditableCell(props: {
  cellProps: Omit<CellProps, "children" | "ref">;
  editorKey: string;
  value: string;
}) {
  const { cellProps, editorKey, value } = props;
  const [isEditorOpen, setIsEditorOpen] = useState(false);

  return (
    <Cell {...cellProps} onClick={() => setIsEditorOpen(true)}>
      {isEditorOpen ? (
        <span data-editor-open={editorKey}>editor-open</span>
      ) : (
        value
      )}
    </Cell>
  );
}

function createEditableColumns(): GridColumnDef[] {
  return [
    {
      id: "name",
      accessorKey: "name",
      header({ header }) {
        return (props: Omit<CellProps, "children" | "ref">) => (
          <TableHead {...props}>{header.id}</TableHead>
        );
      },
      cell({ cell }) {
        // Column render functions must not call hooks (they are called as
        // plain functions by GridCellRenderer), so editor state lives in a
        // named component.
        return (props: Omit<CellProps, "children" | "ref">) => (
          <EditableCell
            cellProps={props}
            editorKey={`editor-${cell.row.index}-${cell.column.id}`}
            value={String(cell.getValue() ?? "")}
          />
        );
      },
    },
  ];
}

/** Cleanups for grids from renderGrid, run after every test. */
const pendingGridCleanups: Array<() => void> = [];

function renderGrid(args?: {
  canWriteToCell?: (params: { columnId: string; row: GridRow }) => boolean;
  columnDefs?: GridColumnDef[];
  focusRowIndexOffset?: number;
  focusScrollContainerKey?: number;
  focusedCell?: {
    columnId: string;
    rowIndex: number;
  } | null;
  hasMoreInfiniteRows?: boolean;
  infiniteScrollEnabled?: boolean;
  manageFocusedCell?: boolean;
  onInfiniteScrollEnabledChange?: (enabled: boolean) => void;
  onFocusedCellChange?: (
    focusedCell: {
      columnId: string;
      rowIndex: number;
    } | null,
  ) => void;
  onLoadMoreRows?: () => void;
  onPasteSelection?: (changes: GridPasteChange[]) => void;
  pageCount?: number;
  pinnedColumnIds?: string[];
  rows?: GridRow[];
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);

  const root = createRoot(container);
  let setFocusedCell:
    | ((
        next: {
          columnId: string;
          rowIndex: number;
        } | null,
      ) => void)
    | undefined;

  function GridHarness() {
    const [rowSelectionState, setRowSelectionState] =
      useState<RowSelectionState>({});
    const [focusedCell, setFocusedCellState] = useState(
      args?.focusedCell ?? null,
    );
    const manageFocusedCell = args?.manageFocusedCell === true;

    setFocusedCell = setFocusedCellState;

    return (
      <div
        data-selected-row-count={
          Object.values(rowSelectionState).filter(Boolean).length
        }
      >
        <DataGrid
          columnDefs={
            (args?.columnDefs ??
              createReadOnlyColumns()) as AccessorKeyColumnDefBase<
              Record<string, unknown>
            >[]
          }
          canWriteToCell={args?.canWriteToCell}
          focusRowIndexOffset={args?.focusRowIndexOffset}
          focusScrollContainerKey={args?.focusScrollContainerKey}
          focusedCell={manageFocusedCell ? focusedCell : args?.focusedCell}
          isFetching={false}
          hasMoreInfiniteRows={args?.hasMoreInfiniteRows}
          infiniteScrollEnabled={args?.infiniteScrollEnabled}
          isProcessing={false}
          onFocusedCellChange={
            manageFocusedCell
              ? (nextFocusedCell) => {
                  setFocusedCellState(nextFocusedCell);
                  args?.onFocusedCellChange?.(nextFocusedCell);
                }
              : args?.onFocusedCellChange
          }
          onInfiniteScrollEnabledChange={args?.onInfiniteScrollEnabledChange}
          onLoadMoreRows={args?.onLoadMoreRows}
          onPaginationChange={vi.fn()}
          onPasteSelection={args?.onPasteSelection}
          onRowSelectionChange={(updater) => {
            setRowSelectionState((previous) => {
              return typeof updater === "function"
                ? updater(previous)
                : updater;
            });
          }}
          pageCount={args?.pageCount ?? 1}
          paginationState={{ pageIndex: 0, pageSize: 20 }}
          pinnedColumnIds={args?.pinnedColumnIds}
          rows={args?.rows ?? rows}
          rowSelectionState={rowSelectionState}
        />
      </div>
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

  function getSelectedRowCount(): number {
    const host = container.querySelector("[data-selected-row-count]");

    if (!(host instanceof HTMLElement)) {
      throw new Error("Could not locate row selection host");
    }

    return Number(host.dataset.selectedRowCount ?? "0");
  }

  let isUnmounted = false;

  function cleanup() {
    if (isUnmounted) {
      return;
    }

    isUnmounted = true;
    act(() => {
      root.unmount();
    });
    container.remove();
  }

  // A test that fails before its own cleanup() still unmounts here, so its
  // window paste and copy listeners can't leak into later tests.
  pendingGridCleanups.push(cleanup);

  return {
    cleanup,
    container,
    getCell,
    getSelectedRowCount,
    setFocusedCell: (
      nextFocusedCell: {
        columnId: string;
        rowIndex: number;
      } | null,
    ) => {
      act(() => {
        if (!setFocusedCell) {
          throw new Error("Could not update focused cell");
        }

        setFocusedCell(nextFocusedCell);
      });
    },
  };
}

function renderGridWithSelectionScope(args?: {
  columnDefs?: GridColumnDef[];
  rows?: GridRow[];
  scopeConfigs?: Record<
    string,
    {
      columnDefs?: GridColumnDef[];
      rows?: GridRow[];
    }
  >;
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let setSelectionScopeKey: ((nextKey: string) => void) | undefined;
  let replaceRowsAndClearSelection: ((nextRows: GridRow[]) => void) | undefined;

  function GridHarness() {
    const [rowSelectionState, setRowSelectionState] =
      useState<RowSelectionState>({});
    const [selectionScopeKey, setSelectionScopeKeyState] = useState("table_a");
    const [replacedRows, setReplacedRows] = useState<GridRow[] | null>(null);
    const scopeConfig = args?.scopeConfigs?.[selectionScopeKey];

    setSelectionScopeKey = setSelectionScopeKeyState;
    // Like SqlView when a new result arrives: new rows, same scope key, and
    // the row selection is cleared by the host.
    replaceRowsAndClearSelection = (nextRows) => {
      setReplacedRows(nextRows);
      setRowSelectionState({});
    };

    return (
      <div
        data-selected-row-count={
          Object.values(rowSelectionState).filter(Boolean).length
        }
      >
        <DataGrid
          columnDefs={
            (scopeConfig?.columnDefs ??
              args?.columnDefs ??
              createReadOnlyColumns()) as AccessorKeyColumnDefBase<
              Record<string, unknown>
            >[]
          }
          isFetching={false}
          isProcessing={false}
          onPaginationChange={vi.fn()}
          onRowSelectionChange={(updater) => {
            setRowSelectionState((previous) => {
              return typeof updater === "function"
                ? updater(previous)
                : updater;
            });
          }}
          pageCount={1}
          paginationState={{ pageIndex: 0, pageSize: 20 }}
          rows={replacedRows ?? scopeConfig?.rows ?? args?.rows ?? rows}
          rowSelectionState={rowSelectionState}
          selectionScopeKey={selectionScopeKey}
        />
      </div>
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

  function getSelectedRowCount(): number {
    const host = container.querySelector("[data-selected-row-count]");

    if (!(host instanceof HTMLElement)) {
      throw new Error("Could not locate row selection host");
    }

    return Number(host.dataset.selectedRowCount ?? "0");
  }

  function switchSelectionScope(nextKey: string) {
    act(() => {
      if (!setSelectionScopeKey) {
        throw new Error("Could not update selection scope key");
      }

      setSelectionScopeKey(nextKey);
    });
  }

  function cleanup() {
    act(() => {
      root.unmount();
    });
    container.remove();
  }

  function replaceRows(nextRows: GridRow[]) {
    act(() => {
      if (!replaceRowsAndClearSelection) {
        throw new Error("Could not replace rows");
      }

      replaceRowsAndClearSelection(nextRows);
    });
  }

  return {
    cleanup,
    container,
    getCell,
    getSelectedRowCount,
    replaceRows,
    switchSelectionScope,
  };
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => {
  for (const cleanup of pendingGridCleanups.splice(0)) {
    cleanup();
  }
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  delete document.body.dataset.studioSuppressCellOpenUntil;
});

describe("DataGrid interactions", () => {
  it("keeps native text selection when selecting within a single cell", () => {
    createSelection({ isCollapsed: false, text: "acm" });

    const { cleanup, getCell, container } = renderGrid();
    const cell = getCell(0, "id");

    dispatchMouse(cell, "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      0,
    );

    cleanup();
  });

  it("switches from text-selection mode to cell-selection mode when dragging into another cell", () => {
    const { removeAllRanges } = createSelection({
      isCollapsed: false,
      text: "org_acme",
    });

    const { cleanup, getCell, container } = renderGrid();
    const firstCell = getCell(0, "id");
    const secondCell = getCell(0, "name");

    dispatchMouse(firstCell, "mousedown", { button: 0 });
    dispatchMouse(secondCell, "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(removeAllRanges).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      2,
    );

    cleanup();
  });

  it("selects the block from the focused cell to a Shift+clicked cell and keeps focus on the start, like Excel", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container } = renderGrid({
      manageFocusedCell: true,
    });

    dispatchMouse(getCell(0, "id"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(getCell(0, "id").dataset.focused).toBe("true");
    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      0,
    );

    dispatchMouse(getCell(2, "name"), "mousedown", {
      button: 0,
      shiftKey: true,
    });
    dispatchMouse(window, "mouseup");

    // Rows 0–2 across id and name.
    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      6,
    );
    expect(getCell(0, "id").dataset.focused).toBe("true");
    expect(getCell(2, "name").dataset.focused).toBeUndefined();

    cleanup();
  });

  it("selects every cell with Cmd/Ctrl+A once the grid has focus, like Excel", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container } = renderGrid({
      manageFocusedCell: true,
    });
    const dataCells = () =>
      container.querySelectorAll(
        'tbody td[data-grid-column-id]:not([data-grid-column-id="__ps_select"])',
      );
    const selectedCells = () =>
      container.querySelectorAll('td[data-selected="true"]');

    // Without focus in the grid, Cmd+A is left to the browser.
    dispatchKeyboard("a", { metaKey: true });
    expect(selectedCells()).toHaveLength(0);

    dispatchMouse(getCell(1, "id"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    dispatchKeyboard("a", { metaKey: true });
    expect(dataCells().length).toBeGreaterThan(0);
    expect(selectedCells()).toHaveLength(dataCells().length);

    dispatchKeyboard("Escape");
    expect(selectedCells()).toHaveLength(0);

    dispatchKeyboard("a", { ctrlKey: true });
    expect(selectedCells()).toHaveLength(dataCells().length);

    cleanup();
  });

  it("selects the focused cell's row with Shift+Space and extends rows with Shift+Up/Down, like Excel", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
      manageFocusedCell: true,
    });
    const selectedRows = () =>
      [0, 1, 2].filter(
        (rowIndex) =>
          getCell(rowIndex, "__ps_select").closest("tr")?.dataset
            .rowSelected === "true",
      );

    dispatchMouse(getCell(1, "id"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(selectedRows()).toEqual([]);

    dispatchKeyboard(" ", { shiftKey: true });
    expect(selectedRows()).toEqual([1]);

    dispatchKeyboard("ArrowDown", { shiftKey: true });
    expect(selectedRows()).toEqual([1, 2]);

    // Going back past the start extends the other way, like Excel.
    dispatchKeyboard("ArrowUp", { shiftKey: true });
    dispatchKeyboard("ArrowUp", { shiftKey: true });
    expect(selectedRows()).toEqual([0, 1]);

    // Focus stays on the cell the selection started from.
    expect(getCell(1, "id").dataset.focused).toBe("true");

    cleanup();
  });

  it("does not bring back rows a drag dropped when Shift-clicking afterwards", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });
    const selectedRows = () =>
      [0, 1, 2].filter(
        (rowIndex) =>
          getCell(rowIndex, "__ps_select").closest("tr")?.dataset
            .rowSelected === "true",
      );

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(getCell(2, "__ps_select"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(selectedRows()).toEqual([0, 1, 2]);

    // A plain drag from ticked row 1 replaces the selection with rows 1–2.
    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(getCell(2, "__ps_select"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(selectedRows()).toEqual([1, 2]);

    // Shift-click ranges from the drag's start and must not restore row 0.
    dispatchMouse(getCell(2, "__ps_select"), "mousedown", {
      button: 0,
      shiftKey: true,
    });
    dispatchMouse(window, "mouseup");
    expect(selectedRows()).toEqual([1, 2]);

    cleanup();
  });

  it("extends a dragged row range from its far end with Shift+Down", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });
    const selectedRows = () =>
      [0, 1, 2].filter(
        (rowIndex) =>
          getCell(rowIndex, "__ps_select").closest("tr")?.dataset
            .rowSelected === "true",
      );

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(getCell(1, "__ps_select"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(selectedRows()).toEqual([0, 1]);

    dispatchKeyboard("ArrowDown", { shiftKey: true });
    expect(selectedRows()).toEqual([0, 1, 2]);

    cleanup();
  });

  it("leaves Shift+Space alone when no cell has focus", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
      manageFocusedCell: true,
    });

    dispatchKeyboard(" ", { shiftKey: true });
    expect(getSelectedRowCount()).toBe(0);

    cleanup();
  });

  it("extends a cell selection to the edge of the loaded rows and columns with Cmd/Ctrl+Shift+Arrow", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container } = renderGrid({
      manageFocusedCell: true,
    });
    const selectedCells = () =>
      [...container.querySelectorAll<HTMLElement>('td[data-selected="true"]')]
        .map(
          (cell) => `${cell.dataset.gridRowIndex}:${cell.dataset.gridColumnId}`,
        )
        .sort();

    dispatchMouse(getCell(0, "id"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    dispatchKeyboard("ArrowDown", { metaKey: true, shiftKey: true });
    expect(selectedCells()).toEqual(["0:id", "1:id", "2:id"]);

    dispatchKeyboard("ArrowRight", { ctrlKey: true, shiftKey: true });
    expect(selectedCells()).toEqual([
      "0:id",
      "0:name",
      "1:id",
      "1:name",
      "2:id",
      "2:name",
    ]);

    cleanup();
  });

  it("extends a row selection to the first or last loaded row with Cmd/Ctrl+Shift+Up/Down", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
      manageFocusedCell: true,
    });
    const selectedRows = () =>
      [0, 1, 2].filter(
        (rowIndex) =>
          getCell(rowIndex, "__ps_select").closest("tr")?.dataset
            .rowSelected === "true",
      );

    dispatchMouse(getCell(1, "id"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    dispatchKeyboard(" ", { shiftKey: true });
    expect(selectedRows()).toEqual([1]);

    dispatchKeyboard("ArrowDown", { metaKey: true, shiftKey: true });
    expect(selectedRows()).toEqual([1, 2]);

    dispatchKeyboard("ArrowUp", { metaKey: true, shiftKey: true });
    expect(selectedRows()).toEqual([0, 1]);

    cleanup();
  });

  it("keeps the new cell range when Cmd/Ctrl+A replaces a row selection", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
      manageFocusedCell: true,
    });
    const dataCells = () =>
      container.querySelectorAll(
        'tbody td[data-grid-column-id]:not([data-grid-column-id="__ps_select"])',
      );

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(getSelectedRowCount()).toBe(1);

    dispatchKeyboard("a", { metaKey: true });

    expect(getSelectedRowCount()).toBe(0);
    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      dataCells().length,
    );

    cleanup();
  });

  it("does not build cell ranges from a focused staged (insert) row", () => {
    createSelection({ isCollapsed: true });

    // Two staged rows sit above the grid rows, so visual row 0 is staged.
    const { cleanup, getCell, container } = renderGrid({
      focusRowIndexOffset: 2,
      focusedCell: { columnId: "id", rowIndex: 0 },
    });
    const selectedCells = () =>
      container.querySelectorAll('td[data-selected="true"]');

    dispatchKeyboard("ArrowRight", { metaKey: true, shiftKey: true });
    expect(selectedCells()).toHaveLength(0);

    // Shift-click from a staged focus acts like a plain click, not a range
    // anchored at a negative row.
    dispatchMouse(getCell(1, "name"), "mousedown", {
      button: 0,
      shiftKey: true,
    });
    dispatchMouse(window, "mouseup");
    expect(selectedCells()).toHaveLength(0);

    cleanup();
  });

  it("still opens editable cell content on click", async () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container } = renderGrid({
      columnDefs: createEditableColumns(),
      rows: [{ __ps_rowid: "row_1", name: "Acme Labs" }],
    });

    const cell = getCell(0, "name");

    dispatchMouse(cell, "mousedown", { button: 0 });
    dispatchMouse(cell, "mouseup", { button: 0 });
    dispatchMouse(cell, "click", { button: 0 });

    await flushMicrotasks();

    expect(
      container.querySelector('span[data-editor-open="editor-0-name"]'),
    ).not.toBeNull();

    cleanup();
  });

  it("keeps the active cell selection stable when opening the context menu", async () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container } = renderGrid();
    const firstCell = getCell(0, "id");
    const secondCell = getCell(0, "name");

    dispatchMouse(firstCell, "mousedown", { button: 0 });
    dispatchMouse(secondCell, "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      2,
    );

    dispatchMouse(firstCell, "contextmenu", { button: 2 });
    await flushMicrotasks();

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      2,
    );

    cleanup();
  });

  it("clears selected cells when clicking outside the selected range", async () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container } = renderGrid();
    const firstCell = getCell(0, "id");
    const secondCell = getCell(0, "name");

    dispatchMouse(firstCell, "mousedown", { button: 0 });
    dispatchMouse(secondCell, "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      2,
    );

    const outsideCell = getCell(1, "id");

    dispatchMouse(outsideCell, "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    dispatchMouse(outsideCell, "click", { button: 0 });
    await flushMicrotasks();

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      0,
    );

    cleanup();
  });

  it("expands and contracts cell selection with Shift+Arrow keys", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container } = renderGrid();
    const firstCell = getCell(0, "id");
    const secondCell = getCell(0, "name");

    dispatchMouse(firstCell, "mousedown", { button: 0 });
    dispatchMouse(secondCell, "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      2,
    );

    dispatchKeyboard("ArrowDown", { shiftKey: true });

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      4,
    );

    dispatchKeyboard("ArrowLeft", { shiftKey: true });

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      2,
    );

    cleanup();
  });

  it("moves the focused cell with Shift+Arrow selection expansion", () => {
    createSelection({ isCollapsed: true });
    const onFocusedCellChange = vi.fn();

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({
        columnIds: ["id", "created_at", "name"],
      }),
      focusedCell: {
        columnId: "created_at",
        rowIndex: 0,
      },
      onFocusedCellChange,
    });
    const firstCell = getCell(0, "id");
    const secondCell = getCell(0, "created_at");

    dispatchMouse(firstCell, "mousedown", { button: 0 });
    dispatchMouse(secondCell, "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    onFocusedCellChange.mockClear();
    dispatchKeyboard("ArrowRight", { shiftKey: true });

    expect(onFocusedCellChange).toHaveBeenLastCalledWith({
      columnId: "name",
      rowIndex: 0,
    });

    cleanup();
  });

  it("does not auto-scroll the focused cell back into view after a manual grid scroll", async () => {
    const requestAnimationFrameSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      });
    const cancelAnimationFrameSpy = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => undefined);
    const clientWidthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );

    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        return 120;
      },
    });

    let cleanupGrid: (() => void) | null = null;

    try {
      const { cleanup, container } = renderGrid({
        columnDefs: createReadOnlyColumns({
          columnIds: ["id", "name", "email"],
        }),
        focusedCell: {
          columnId: "id",
          rowIndex: 0,
        },
        rows: [
          {
            __ps_rowid: "row_1",
            email: "alice@example.com",
            id: "org_acme",
            name: "Acme Labs",
          },
        ],
      });
      cleanupGrid = cleanup;

      const scrollContainer = container.querySelector(
        '[data-grid-scroll-container="true"]',
      );

      if (!(scrollContainer instanceof HTMLDivElement)) {
        throw new Error("Could not find table scroll container");
      }

      await flushMicrotasks();

      act(() => {
        scrollContainer.scrollLeft = 200;
        scrollContainer.dispatchEvent(new Event("scroll"));
      });

      await flushMicrotasks();

      expect(scrollContainer.scrollLeft).toBe(200);
    } finally {
      cleanupGrid?.();
      requestAnimationFrameSpy.mockRestore();
      cancelAnimationFrameSpy.mockRestore();

      if (clientWidthDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientWidth",
          clientWidthDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
      }
    }
  });

  it("keeps leftward focused-cell scrolling aligned after the pinned selector gutter", async () => {
    const requestAnimationFrameSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      });
    const cancelAnimationFrameSpy = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => undefined);
    const clientWidthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );
    const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollIntoView",
    );

    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        return 320;
      },
    });

    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: function mockScrollIntoView(this: HTMLElement) {
        const scrollContainer = this.closest("table")?.parentElement;

        if (scrollContainer instanceof HTMLDivElement) {
          // Simulate the browser aligning the cell to the raw container edge.
          scrollContainer.scrollLeft = 0;
        }
      },
    });

    let cleanupGrid: (() => void) | null = null;

    try {
      const { cleanup, container, setFocusedCell } = renderGrid({
        columnDefs: createReadOnlyColumns({
          columnIds: ["id", "name", "email"],
          includeRowSelector: true,
        }),
        focusedCell: {
          columnId: "email",
          rowIndex: 0,
        },
        manageFocusedCell: true,
        rows: [
          {
            __ps_rowid: "row_1",
            email: "alice@example.com",
            id: "org_acme",
            name: "Acme Labs",
          },
        ],
      });
      cleanupGrid = cleanup;

      const scrollContainer = container.querySelector(
        '[data-grid-scroll-container="true"]',
      );

      if (!(scrollContainer instanceof HTMLDivElement)) {
        throw new Error("Could not find table scroll container");
      }

      await flushMicrotasks();

      act(() => {
        scrollContainer.scrollLeft = 235;
        scrollContainer.dispatchEvent(new Event("scroll"));
      });
      await flushMicrotasks();

      setFocusedCell({
        columnId: "id",
        rowIndex: 0,
      });
      await flushMicrotasks();

      expect(scrollContainer.scrollLeft).toBe(0);
    } finally {
      cleanupGrid?.();
      requestAnimationFrameSpy.mockRestore();
      cancelAnimationFrameSpy.mockRestore();

      if (clientWidthDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientWidth",
          clientWidthDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
      }

      if (scrollIntoViewDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollIntoView",
          scrollIntoViewDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      }
    }
  });

  it("auto-scrolls once and never fights user scrolling when the focused column is outside the virtualization window", async () => {
    const clientWidthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );

    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        return 400;
      },
    });

    let cleanupGrid: (() => void) | null = null;

    try {
      const columnIds = Array.from(
        { length: 20 },
        (_, index) => `col_${index}`,
      );
      const row: GridRow = { __ps_rowid: "row_1" };

      for (const columnId of columnIds) {
        row[columnId] = `${columnId} value`;
      }

      const { cleanup, container, setFocusedCell } = renderGrid({
        columnDefs: createReadOnlyColumns({ columnIds }),
        focusedCell: null,
        manageFocusedCell: true,
        rows: [row],
      });
      cleanupGrid = cleanup;

      const scrollContainer = container.querySelector(
        '[data-grid-scroll-container="true"]',
      );

      if (!(scrollContainer instanceof HTMLDivElement)) {
        throw new Error("Could not find table scroll container");
      }

      await flushMicrotasks();

      // The virtualization window at scrollLeft 0 with a 400px viewport only
      // renders the first few 200px columns, so col_10 has no cell element.
      expect(
        container.querySelector('td[data-grid-column-id="col_10"]'),
      ).toBeNull();

      // Focus a cell whose element never renders: the column sits outside
      // the virtualization window and the visual row index is not on the
      // current page.
      setFocusedCell({
        columnId: "col_10",
        rowIndex: 5,
      });
      await flushMicrotasks();

      // Focusing the off-window column auto-scrolls once to reveal it:
      // columnEnd (11 * 200) minus the 400px viewport.
      expect(scrollContainer.scrollLeft).toBe(1800);

      act(() => {
        scrollContainer.scrollLeft = 2600;
        scrollContainer.dispatchEvent(new Event("scroll"));
      });
      await flushMicrotasks();

      // Subsequent user scrolling must win even though the focused cell was
      // not rendered when the auto-scroll ran.
      expect(scrollContainer.scrollLeft).toBe(2600);

      act(() => {
        scrollContainer.scrollLeft = 3600;
        scrollContainer.dispatchEvent(new Event("scroll"));
      });
      await flushMicrotasks();

      expect(scrollContainer.scrollLeft).toBe(3600);
    } finally {
      cleanupGrid?.();

      if (clientWidthDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientWidth",
          clientWidthDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
      }
    }
  });

  it("runs the focused-cell auto-scroll once the grid becomes measurable after being hidden", async () => {
    const clientWidthDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );
    let mockedClientWidth = 0;

    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        return mockedClientWidth;
      },
    });

    let cleanupGrid: (() => void) | null = null;

    try {
      const columnIds = Array.from(
        { length: 20 },
        (_, index) => `col_${index}`,
      );
      const row: GridRow = { __ps_rowid: "row_1" };

      for (const columnId of columnIds) {
        row[columnId] = `${columnId} value`;
      }

      const { cleanup, container, setFocusedCell } = renderGrid({
        columnDefs: createReadOnlyColumns({ columnIds }),
        focusedCell: null,
        manageFocusedCell: true,
        rows: [row],
      });
      cleanupGrid = cleanup;

      const scrollContainer = container.querySelector(
        '[data-grid-scroll-container="true"]',
      );

      if (!(scrollContainer instanceof HTMLDivElement)) {
        throw new Error("Could not find table scroll container");
      }

      await flushMicrotasks();

      // Focus arrives while the grid is hidden (clientWidth 0), so the
      // auto-scroll cannot run yet and must stay pending.
      setFocusedCell({
        columnId: "col_10",
        rowIndex: 0,
      });
      await flushMicrotasks();

      expect(scrollContainer.scrollLeft).toBe(0);

      // The grid becomes visible and layout observers fire.
      mockedClientWidth = 400;
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      await flushMicrotasks();

      // The pending focused-cell auto-scroll now runs exactly once:
      // columnEnd (11 * 200) minus the 400px viewport.
      expect(scrollContainer.scrollLeft).toBe(1800);

      // Subsequent user scrolling still wins.
      act(() => {
        scrollContainer.scrollLeft = 2600;
        scrollContainer.dispatchEvent(new Event("scroll"));
      });
      await flushMicrotasks();

      expect(scrollContainer.scrollLeft).toBe(2600);
    } finally {
      cleanupGrid?.();

      if (clientWidthDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientWidth",
          clientWidthDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
      }
    }
  });

  it("loads more rows when infinite scroll reaches the bottom threshold", async () => {
    const onLoadMoreRows = vi.fn();
    const { cleanup, container } = renderGrid({
      hasMoreInfiniteRows: true,
      infiniteScrollEnabled: true,
      onLoadMoreRows,
      pageCount: 10,
    });

    const scrollContainer = container.querySelector(
      '[data-grid-scroll-container="true"]',
    );

    if (!(scrollContainer instanceof HTMLDivElement)) {
      throw new Error("Could not find table scroll container");
    }

    Object.defineProperty(scrollContainer, "clientHeight", {
      configurable: true,
      value: 320,
    });
    Object.defineProperty(scrollContainer, "scrollHeight", {
      configurable: true,
      value: 1000,
    });
    onLoadMoreRows.mockClear();

    act(() => {
      scrollContainer.scrollTop = 560;
      scrollContainer.dispatchEvent(new Event("scroll"));
    });

    await flushMicrotasks();

    expect(onLoadMoreRows).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it("loads more rows immediately when the first infinite-scroll page does not overflow", async () => {
    const onLoadMoreRows = vi.fn();
    const clientHeightDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );
    const scrollHeightDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollHeight",
    );

    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        if (
          this instanceof HTMLElement &&
          this.dataset.gridScrollContainer === "true"
        ) {
          return 1000;
        }

        const value: unknown = clientHeightDescriptor?.get?.call(this);

        return typeof value === "number" ? value : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        if (
          this instanceof HTMLElement &&
          this.dataset.gridScrollContainer === "true"
        ) {
          return 1000;
        }

        const value: unknown = scrollHeightDescriptor?.get?.call(this);

        return typeof value === "number" ? value : 0;
      },
    });

    try {
      const { cleanup } = renderGrid({
        hasMoreInfiniteRows: true,
        infiniteScrollEnabled: true,
        onLoadMoreRows,
        pageCount: 10,
      });

      await flushMicrotasks();

      expect(onLoadMoreRows).toHaveBeenCalledTimes(1);

      cleanup();
    } finally {
      if (clientHeightDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientHeight",
          clientHeightDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
      }

      if (scrollHeightDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollHeight",
          scrollHeightDescriptor,
        );
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
      }
    }
  });

  it("shows a selected cell range as a tint with no borders, like row selection", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container } = renderGrid();

    dispatchMouse(getCell(0, "id"), "mousedown", { button: 0 });
    dispatchMouse(getCell(1, "name"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    const selectedCells = [
      ...container.querySelectorAll<HTMLElement>('td[data-selected="true"]'),
    ];

    expect(selectedCells).toHaveLength(4);

    for (const cell of selectedCells) {
      expect(cell.className).not.toMatch(/\bring-/);
      expect(cell.style.boxShadow).toBe("");
    }

    cleanup();
  });

  it("clears selected cells with Escape when not editing", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container } = renderGrid();
    const firstCell = getCell(0, "id");
    const secondCell = getCell(0, "name");

    dispatchMouse(firstCell, "mousedown", { button: 0 });
    dispatchMouse(secondCell, "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      2,
    );

    dispatchKeyboard("Escape");

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      0,
    );

    cleanup();
  });

  it("deselects selected cells when switching into row-selection mode", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });
    const firstCell = getCell(0, "id");
    const secondCell = getCell(0, "name");

    dispatchMouse(firstCell, "mousedown", { button: 0 });
    dispatchMouse(secondCell, "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      2,
    );
    expect(getSelectedRowCount()).toBe(0);

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      0,
    );
    expect(getSelectedRowCount()).toBe(1);

    cleanup();
  });

  it("does not clear selected cells with Escape while an editor input is focused", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container } = renderGrid();
    const firstCell = getCell(0, "id");
    const secondCell = getCell(0, "name");

    dispatchMouse(firstCell, "mousedown", { button: 0 });
    dispatchMouse(secondCell, "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    const editorInput = document.createElement("input");
    document.body.appendChild(editorInput);
    editorInput.focus();

    dispatchKeyboard("Escape");

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      2,
    );

    editorInput.remove();
    cleanup();
  });

  it("selects full rows by dragging the first-column spacer cell", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    const firstRowSelector = getCell(0, "__ps_select");
    dispatchMouse(firstRowSelector, "mousedown", { button: 0 });
    dispatchMouse(getCell(2, "__ps_select"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(3);
    expect(
      container.querySelectorAll('tr[data-row-selected="true"]'),
    ).toHaveLength(3);
    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      0,
    );

    cleanup();
  });

  it("marks selected rows with a checked checkbox in the row-selector cell", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(
      getCell(1, "__ps_select")
        .querySelector('[role="checkbox"]')
        ?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      getCell(0, "__ps_select")
        .querySelector('[role="checkbox"]')
        ?.getAttribute("aria-checked"),
    ).toBe("false");

    cleanup();
  });

  it("unselects the row when clicking the selector of the only selected row again", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, container, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(getSelectedRowCount()).toBe(1);

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(0);
    expect(
      container.querySelectorAll('tr[data-row-selected="true"]'),
    ).toHaveLength(0);

    cleanup();
  });

  it("moves the selection to an unselected row on a plain click and unticks a selected row", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });
    const isSelected = (rowIndex: number) =>
      getCell(rowIndex, "__ps_select").closest("tr")?.dataset.rowSelected ===
      "true";

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(1);
    expect(isSelected(0)).toBe(false);
    expect(isSelected(1)).toBe(true);

    dispatchMouse(getCell(2, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(window, "mouseup");
    expect(getSelectedRowCount()).toBe(2);

    dispatchMouse(getCell(2, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(1);
    expect(isSelected(1)).toBe(true);
    expect(isSelected(2)).toBe(false);

    cleanup();
  });

  it("tells screen readers which rows are selected", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    const getSpokenState = (rowIndex: number) =>
      getCell(rowIndex, "__ps_select")
        .querySelector(".sr-only")
        ?.textContent?.trim();

    expect(getSpokenState(0)).toBe("Not selected");

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSpokenState(0)).toBe("Selected");
    expect(getSpokenState(1)).toBe("Not selected");
    expect(
      getCell(0, "__ps_select")
        .querySelector('[role="checkbox"]')
        ?.closest('[aria-hidden="true"]'),
    ).not.toBeNull();

    cleanup();
  });

  it("announces row selection changes in a polite live region", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, container, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    const getAnnouncement = () =>
      container
        .querySelector('[data-row-selection-status][aria-live="polite"]')
        ?.textContent?.trim();

    expect(getAnnouncement()).toBe("");

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(getAnnouncement()).toBe("1 row selected");

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(window, "mouseup");
    expect(getAnnouncement()).toBe("2 rows selected");

    dispatchKeyboard("Escape");
    expect(getAnnouncement()).toBe("No rows selected");

    cleanup();
  });

  it("updates cells in place instead of remounting them when row selection changes", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    const dataCellBefore = getCell(2, "name");
    const selectorCellBefore = getCell(2, "__ps_select");

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getCell(2, "name")).toBe(dataCellBefore);
    expect(getCell(2, "__ps_select")).toBe(selectorCellBefore);

    cleanup();
  });

  it("replaces the selection with the dragged range when a drag starts on an unselected row", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(getSelectedRowCount()).toBe(1);

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(getCell(2, "__ps_select"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(2);
    expect(
      getCell(0, "__ps_select").closest("tr")?.dataset.rowSelected,
    ).toBeUndefined();

    cleanup();
  });

  it("selects the dragged range, replacing the selection, when dragging from a selected row like Excel", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });
    const selectedRows = () =>
      [0, 1, 2].filter(
        (rowIndex) =>
          getCell(rowIndex, "__ps_select").closest("tr")?.dataset
            .rowSelected === "true",
      );

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(getCell(2, "__ps_select"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(selectedRows()).toEqual([0, 1, 2]);

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(getCell(2, "__ps_select"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(selectedRows()).toEqual([1, 2]);

    cleanup();
  });

  it("unticks a range with Cmd/Ctrl+drag from a selected row", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(getCell(2, "__ps_select"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(getSelectedRowCount()).toBe(3);

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(getCell(2, "__ps_select"), "mouseover", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(1);
    expect(getCell(0, "__ps_select").closest("tr")?.dataset.rowSelected).toBe(
      "true",
    );

    cleanup();
  });

  it("unticks a selected row on a plain click without dragging", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    dispatchMouse(getCell(1, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(window, "mouseup");
    expect(getSelectedRowCount()).toBe(2);

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(1);
    expect(
      getCell(1, "__ps_select").closest("tr")?.dataset.rowSelected,
    ).toBeUndefined();

    cleanup();
  });

  it("shows a partial header marker when some rows are selected and clears them all on click", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, container, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    const getHeader = () => {
      const header = container.querySelector('th[aria-label="Row selection"]');

      if (!(header instanceof HTMLElement)) {
        throw new Error("Could not find row selection spacer header");
      }

      return header;
    };
    const getHeaderState = () =>
      getHeader()
        .querySelector('[role="checkbox"]')
        ?.getAttribute("data-state");

    expect(getHeaderState()).toBe("unchecked");

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getHeaderState()).toBe("indeterminate");

    dispatchMouse(getHeader(), "mousedown", { button: 0 });

    expect(getSelectedRowCount()).toBe(0);
    expect(getHeaderState()).toBe("unchecked");

    dispatchMouse(getHeader(), "mousedown", { button: 0 });

    expect(getSelectedRowCount()).toBe(rows.length);
    expect(getHeaderState()).toBe("checked");

    cleanup();
  });

  it("selects all rows when clicking the top-left spacer header cell", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, container, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    const spacerHeader = container.querySelector(
      'th[aria-label="Row selection"]',
    );

    if (!(spacerHeader instanceof HTMLElement)) {
      throw new Error("Could not find row selection spacer header");
    }

    dispatchMouse(spacerHeader, "mousedown", { button: 0 });

    expect(getSelectedRowCount()).toBe(rows.length);
    expect(
      container.querySelectorAll('tr[data-row-selected="true"]'),
    ).toHaveLength(rows.length);

    cleanup();
  });

  it("toggles all-row selection off when clicking the top-left spacer header while all rows are selected", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, container, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    const spacerHeader = container.querySelector(
      'th[aria-label="Row selection"]',
    );

    if (!(spacerHeader instanceof HTMLElement)) {
      throw new Error("Could not find row selection spacer header");
    }

    dispatchMouse(spacerHeader, "mousedown", { button: 0 });
    expect(getSelectedRowCount()).toBe(rows.length);

    const rerenderedSpacerHeader = container.querySelector(
      'th[aria-label="Row selection"]',
    );

    if (!(rerenderedSpacerHeader instanceof HTMLElement)) {
      throw new Error(
        "Could not find row selection spacer header after select",
      );
    }

    dispatchMouse(rerenderedSpacerHeader, "mousedown", { button: 0 });
    expect(getSelectedRowCount()).toBe(0);
    expect(
      container.querySelectorAll('tr[data-row-selected="true"]'),
    ).toHaveLength(0);

    cleanup();
  });

  it("supports non-adjacent row selection via Cmd/Ctrl+click on first-column spacer cells", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    const firstRowSelector = getCell(0, "__ps_select");
    dispatchMouse(firstRowSelector, "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    dispatchMouse(getCell(2, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(window, "mouseup");

    const firstRowElement = getCell(0, "__ps_select").closest("tr");
    const secondRowElement = getCell(1, "__ps_select").closest("tr");
    const thirdRowElement = getCell(2, "__ps_select").closest("tr");

    expect(getSelectedRowCount()).toBe(2);
    expect(firstRowElement?.dataset.rowSelected).toBe("true");
    expect(secondRowElement?.dataset.rowSelected).toBeUndefined();
    expect(thirdRowElement?.dataset.rowSelected).toBe("true");

    cleanup();
  });

  it("adds a row with Ctrl+click as well as Cmd+click", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    dispatchMouse(getCell(2, "__ps_select"), "mousedown", {
      button: 0,
      ctrlKey: true,
    });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(2);

    cleanup();
  });

  it("selects the rows between the anchor and the clicked row with Shift+click, like Excel", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });
    const selectedRows = () =>
      [0, 1, 2].filter(
        (rowIndex) =>
          getCell(rowIndex, "__ps_select").closest("tr")?.dataset
            .rowSelected === "true",
      );

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    dispatchMouse(getCell(2, "__ps_select"), "mousedown", {
      button: 0,
      shiftKey: true,
    });
    dispatchMouse(window, "mouseup");
    expect(selectedRows()).toEqual([0, 1, 2]);

    // The anchor stays on the first clicked row, so a second Shift+click
    // replaces the range instead of adding to it.
    dispatchMouse(getCell(1, "__ps_select"), "mousedown", {
      button: 0,
      shiftKey: true,
    });
    dispatchMouse(window, "mouseup");
    expect(selectedRows()).toEqual([0, 1]);

    cleanup();
  });

  it("keeps Cmd/Ctrl-picked rows when Shift+click extends from a later anchor", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });
    const selectedRows = () =>
      [0, 1, 2].filter(
        (rowIndex) =>
          getCell(rowIndex, "__ps_select").closest("tr")?.dataset
            .rowSelected === "true",
      );

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    dispatchMouse(getCell(2, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(window, "mouseup");
    expect(selectedRows()).toEqual([0, 2]);

    // Cmd+click moved the anchor to row 2; Shift+click on row 1 adds 1–2 and
    // keeps row 0.
    dispatchMouse(getCell(1, "__ps_select"), "mousedown", {
      button: 0,
      shiftKey: true,
    });
    dispatchMouse(window, "mouseup");
    expect(selectedRows()).toEqual([0, 1, 2]);

    cleanup();
  });

  it("adds another block of rows with Cmd/Ctrl+drag, keeping the existing selection", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });
    const selectedRows = () =>
      [0, 1, 2].filter(
        (rowIndex) =>
          getCell(rowIndex, "__ps_select").closest("tr")?.dataset
            .rowSelected === "true",
      );

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(selectedRows()).toEqual([0]);

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(getCell(2, "__ps_select"), "mouseover", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(window, "mouseup");

    expect(selectedRows()).toEqual([0, 1, 2]);

    cleanup();
  });

  it("supports Cmd/Ctrl+click deselection of an already-selected row", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(1);

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(0);
    expect(getCell(0, "__ps_select").closest("tr")?.dataset.rowSelected).toBe(
      undefined,
    );

    cleanup();
  });

  it("exits row-selection mode and starts cell selection when dragging a data cell", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(1);

    dispatchMouse(getCell(0, "id"), "mousedown", { button: 0 });
    dispatchMouse(getCell(0, "name"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(0);
    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      2,
    );

    cleanup();
  });

  it("clears row selection with Escape in row-selection mode", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(1);
    expect(
      container.querySelectorAll('tr[data-row-selected="true"]'),
    ).toHaveLength(1);

    dispatchKeyboard("Escape");

    expect(getSelectedRowCount()).toBe(0);
    expect(
      container.querySelectorAll('tr[data-row-selected="true"]'),
    ).toHaveLength(0);

    cleanup();
  });

  it("selects the row immediately when right-clicking the first-column spacer cell", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 2 });

    const firstRowElement = getCell(0, "__ps_select").closest("tr");
    const secondRowElement = getCell(1, "__ps_select").closest("tr");

    expect(getSelectedRowCount()).toBe(1);
    expect(firstRowElement?.dataset.rowSelected).toBeUndefined();
    expect(secondRowElement?.dataset.rowSelected).toBe("true");

    cleanup();
  });

  it("keeps existing multi-row selection when right-clicking a selected first-column spacer cell", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    dispatchMouse(getCell(2, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(2);

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 2 });

    expect(getSelectedRowCount()).toBe(2);
    expect(getCell(0, "__ps_select").closest("tr")?.dataset.rowSelected).toBe(
      "true",
    );
    expect(getCell(2, "__ps_select").closest("tr")?.dataset.rowSelected).toBe(
      "true",
    );

    cleanup();
  });

  it("copies all selected rows on keyboard copy in row-selection mode", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    dispatchMouse(getCell(2, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(2);

    const { copyEvent, setData } = dispatchCopyEvent();

    expect(copyEvent.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalledWith(
      "text/plain",
      "org_acme\tAcme Labs\norg_globex\tGlobex Corp",
    );

    cleanup();
  });

  it("copies the focused cell on keyboard copy when no cells are selected", () => {
    createSelection({ isCollapsed: true });

    const { cleanup } = renderGrid({
      focusedCell: {
        columnId: "name",
        rowIndex: 1,
      },
    });

    const { copyEvent, setData } = dispatchCopyEvent();

    expect(copyEvent.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalledWith("text/plain", "Northwind Retail");

    cleanup();
  });

  it("pastes into the focused cell when no cells are selected", () => {
    createSelection({ isCollapsed: true });

    const onPasteSelection = vi.fn();
    const { cleanup, container } = renderGrid({
      focusedCell: { columnId: "name", rowIndex: 1 },
      onPasteSelection,
    });
    focusGrid(container);

    const pasteEvent = dispatchPasteEvent("PASTED");

    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(onPasteSelection).toHaveBeenCalledWith([
      { columnId: "name", rowIndex: 1, value: "PASTED" },
    ]);

    cleanup();
  });

  it("does not paste into the focused cell while keyboard focus is outside the grid", () => {
    createSelection({ isCollapsed: true });

    const onPasteSelection = vi.fn();
    const { cleanup } = renderGrid({
      focusedCell: { columnId: "name", rowIndex: 1 },
      onPasteSelection,
    });
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();

    const pasteEvent = dispatchPasteEvent("PASTED");

    expect(pasteEvent.defaultPrevented).toBe(false);
    expect(onPasteSelection).not.toHaveBeenCalled();

    outside.remove();
    cleanup();
  });

  it("does not paste into the focused cell when it is scrolled out of view", () => {
    createSelection({ isCollapsed: true });

    const onPasteSelection = vi.fn();
    const { cleanup, container, getCell } = renderGrid({
      focusedCell: { columnId: "name", rowIndex: 1 },
      onPasteSelection,
    });
    focusGrid(container);
    // Scrolled away: the focused cell's box sits far below the grid's box.
    // An own property, because spying on the cell would reuse the
    // prototype-wide spy from focusGrid and move the grid's box too.
    getCell(1, "name").getBoundingClientRect = () =>
      DOMRect.fromRect({ height: 20, width: 100, x: 0, y: 10_000 });

    const pasteEvent = dispatchPasteEvent("PASTED");

    expect(pasteEvent.defaultPrevented).toBe(false);
    expect(onPasteSelection).not.toHaveBeenCalled();

    cleanup();
  });

  it.each([
    ["several lines", "line one\nline two"],
    ["several columns", "left\tright"],
  ])(
    "does not spread a paste of %s from the focused cell into other cells",
    (_label, text) => {
      createSelection({ isCollapsed: true });

      const onPasteSelection = vi.fn();
      const { cleanup, container } = renderGrid({
        focusedCell: { columnId: "name", rowIndex: 1 },
        onPasteSelection,
      });
      focusGrid(container);

      const pasteEvent = dispatchPasteEvent(text);

      expect(pasteEvent.defaultPrevented).toBe(false);
      expect(onPasteSelection).not.toHaveBeenCalled();

      cleanup();
    },
  );

  it("does not paste into the focused cell while rows are selected", () => {
    createSelection({ isCollapsed: true });

    const onPasteSelection = vi.fn();
    const { cleanup, container, getCell, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
      focusedCell: { columnId: "name", rowIndex: 1 },
      onPasteSelection,
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(getSelectedRowCount()).toBe(1);
    focusGrid(container);

    const pasteEvent = dispatchPasteEvent("PASTED");

    expect(pasteEvent.defaultPrevented).toBe(false);
    expect(onPasteSelection).not.toHaveBeenCalled();

    cleanup();
  });

  it("does not paste into the focused cell when that cell is not writable", () => {
    createSelection({ isCollapsed: true });

    const onPasteSelection = vi.fn();
    const { cleanup, container } = renderGrid({
      canWriteToCell: (params) => params.columnId !== "id",
      focusedCell: { columnId: "id", rowIndex: 1 },
      onPasteSelection,
    });
    focusGrid(container);

    const pasteEvent = dispatchPasteEvent("PASTED");

    expect(pasteEvent.defaultPrevented).toBe(false);
    expect(onPasteSelection).not.toHaveBeenCalled();

    cleanup();
  });

  it("keeps the last row bottom border styling enabled", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, container } = renderGrid();
    const dataRows = container.querySelectorAll("tbody tr");
    const lastRow = dataRows[dataRows.length - 1];

    if (!(lastRow instanceof HTMLTableRowElement)) {
      throw new Error("Could not find last data row");
    }

    expect(lastRow.className).not.toContain("[&:last-of-type_td]:border-b-0");

    cleanup();
  });

  it("ignores row and cell pointer interactions during copy-action suppression window", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, container, getSelectedRowCount } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(1);

    document.body.dataset.studioSuppressCellOpenUntil = String(
      Date.now() + 5000,
    );

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(getCell(0, "id"), "mousedown", { button: 0 });
    dispatchMouse(getCell(0, "name"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(1);
    expect(
      container.querySelectorAll('tr[data-row-selected="true"]'),
    ).toHaveLength(1);
    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      0,
    );

    cleanup();
  });

  it("keeps row-selector cells opaque while horizontally scrolling", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, container, getCell } = renderGrid({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    const spacerHeader = container.querySelector(
      'th[aria-label="Row selection"]',
    );

    if (!(spacerHeader instanceof HTMLElement)) {
      throw new Error("Could not find row selection spacer header");
    }

    expect(spacerHeader.className).toContain("cursor-pointer");

    const rowSelectorCell = getCell(0, "__ps_select");
    const className = rowSelectorCell.className;

    expect(className).toContain("group-odd:bg-table-cell-odd");
    expect(className).toContain("group-even:bg-table-cell-even");
    expect(className).toContain("z-30");

    dispatchMouse(getCell(1, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getCell(1, "__ps_select").className).toContain(
      "group-even:!bg-table-row-selected-even",
    );
    expect(getCell(1, "id").className).toContain(
      "group-even:!bg-table-row-selected-even",
    );
    // The pinned selector cell's `!important` hover tint would beat the
    // selected tint while the pointer is over the row.
    expect(getCell(1, "__ps_select").className).not.toContain(
      "group-hover:!bg-table-row-hover",
    );
    expect(getCell(0, "__ps_select").className).toContain(
      "group-hover:!bg-table-row-hover",
    );

    cleanup();
  });

  it("cancels an in-progress row drag when the grid rows are replaced", () => {
    createSelection({ isCollapsed: true });

    const { cleanup, getCell, getSelectedRowCount, replaceRows } =
      renderGridWithSelectionScope({
        columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
      });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    dispatchMouse(getCell(2, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    dispatchMouse(window, "mouseup");
    // Start an unticking Cmd+drag on row 0. Its saved base still holds row 2.
    dispatchMouse(getCell(0, "__ps_select"), "mousedown", {
      button: 0,
      metaKey: true,
    });
    expect(getSelectedRowCount()).toBe(1);

    // A new result with fewer rows arrives mid-drag and the host clears the
    // selection; continuing the drag must not restore the removed row.
    replaceRows(rows.slice(0, 2));
    dispatchMouse(getCell(1, "__ps_select"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(0);

    cleanup();
  });

  it("resets row and cell selection state when selection scope key changes", () => {
    createSelection({ isCollapsed: true });

    const {
      cleanup,
      container,
      getCell,
      getSelectedRowCount,
      switchSelectionScope,
    } = renderGridWithSelectionScope({
      columnDefs: createReadOnlyColumns({ includeRowSelector: true }),
    });

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(getSelectedRowCount()).toBe(1);

    dispatchMouse(getCell(0, "id"), "mousedown", { button: 0 });
    dispatchMouse(getCell(0, "name"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      2,
    );

    switchSelectionScope("table_b");

    expect(getSelectedRowCount()).toBe(0);
    expect(
      container.querySelectorAll('tr[data-row-selected="true"]'),
    ).toHaveLength(0);
    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      0,
    );

    cleanup();
  });

  it("keeps selection and row-copy behavior working for FK-like columns after switching tables", () => {
    createSelection({ isCollapsed: true });

    const {
      cleanup,
      container,
      getCell,
      getSelectedRowCount,
      switchSelectionScope,
    } = renderGridWithSelectionScope({
      scopeConfigs: {
        table_a: {
          columnDefs: createReadOnlyColumns({
            includeRowSelector: true,
            columnIds: ["id", "name"],
          }),
          rows: [{ __ps_rowid: "row_a", id: "org_acme", name: "Acme Labs" }],
        },
        table_b: {
          columnDefs: createReadOnlyColumns({
            includeRowSelector: true,
            columnIds: [
              "id",
              "description",
              "organization_id",
              "owner_id",
              "status",
            ],
          }),
          rows: [
            {
              __ps_rowid: "incident_1",
              id: "inc_1",
              description: "Investigate outage",
              organization_id: "org_acme",
              owner_id: "usr_jane",
              status: "open",
            },
          ],
        },
      },
    });

    switchSelectionScope("table_b");

    dispatchMouse(getCell(0, "organization_id"), "mousedown", { button: 0 });
    dispatchMouse(getCell(0, "status"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(container.querySelectorAll('td[data-selected="true"]')).toHaveLength(
      3,
    );

    dispatchMouse(getCell(0, "__ps_select"), "mousedown", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedRowCount()).toBe(1);

    const { copyEvent, setData } = dispatchCopyEvent();

    expect(copyEvent.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalledWith(
      "text/plain",
      "inc_1\tInvestigate outage\torg_acme\tusr_jane\topen",
    );

    cleanup();
  });

  it("focuses the grid scroll container when a focus request is provided", () => {
    const { cleanup, container } = renderGrid({
      focusScrollContainerKey: 1,
    });
    const scrollContainer = container.querySelector(
      '[data-grid-scroll-container="true"]',
    );

    if (!(scrollContainer instanceof HTMLDivElement)) {
      throw new Error("Could not find grid scroll container");
    }

    expect(scrollContainer.getAttribute("tabindex")).toBe("0");
    expect(scrollContainer.getAttribute("aria-label")).toBe("Table grid");
    expect(document.activeElement).toBe(scrollContainer);

    cleanup();
  });
});

// The grid shows pinned columns first, so cell ranges, copy and paste must
// follow that displayed order rather than the column definition order.
describe("DataGrid cell ranges with a pinned column", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    // Unmount even when an assertion failed, so a grid's window listeners
    // never leak into the next test.
    cleanups.splice(0).forEach((cleanup) => cleanup());
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  const threeColumnRows: GridRow[] = [
    { __ps_rowid: "row_1", id: "org_acme", name: "Acme Labs", plan: "pro" },
    {
      __ps_rowid: "row_2",
      id: "org_northwind",
      name: "Northwind Retail",
      plan: "free",
    },
    {
      __ps_rowid: "row_3",
      id: "org_globex",
      name: "Globex Corp",
      plan: "team",
    },
  ];

  function renderPinnedGrid(args?: {
    onPasteSelection?: (changes: GridPasteChange[]) => void;
  }) {
    // Definition order is id, name, plan. Pinning plan shows plan, id, name.
    const grid = renderGrid({
      columnDefs: createReadOnlyColumns({ columnIds: ["id", "name", "plan"] }),
      manageFocusedCell: true,
      onPasteSelection: args?.onPasteSelection,
      pinnedColumnIds: ["plan"],
      rows: threeColumnRows,
    });
    let isCleanedUp = false;
    const cleanup = () => {
      if (!isCleanedUp) {
        isCleanedUp = true;
        grid.cleanup();
      }
    };

    cleanups.push(cleanup);

    return { ...grid, cleanup };
  }

  function getSelectedCells(container: HTMLElement): string[] {
    return [
      ...container.querySelectorAll<HTMLElement>('td[data-selected="true"]'),
    ]
      .map(
        (cell) => `${cell.dataset.gridRowIndex}:${cell.dataset.gridColumnId}`,
      )
      .sort();
  }

  function clickCell(cell: HTMLElement, init?: MouseEventInit) {
    dispatchMouse(cell, "mousedown", { button: 0, ...init });
    dispatchMouse(window, "mouseup");
  }

  it("shows the pinned column first", () => {
    createSelection({ isCollapsed: true });
    const { cleanup, container } = renderPinnedGrid();

    const firstRowColumnIds = [
      ...container.querySelectorAll<HTMLElement>(
        'td[data-grid-row-index="0"][data-grid-column-id]',
      ),
    ].map((cell) => cell.dataset.gridColumnId);

    expect(firstRowColumnIds).toEqual(["plan", "id", "name"]);

    cleanup();
  });

  it("extends Shift+Arrow from the pinned column into the next displayed column", () => {
    createSelection({ isCollapsed: true });
    const { cleanup, container, getCell } = renderPinnedGrid();

    dispatchMouse(getCell(0, "plan"), "mousedown", { button: 0 });
    dispatchMouse(getCell(1, "plan"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(getSelectedCells(container)).toEqual(["0:plan", "1:plan"]);

    dispatchKeyboard("ArrowRight", { shiftKey: true });

    expect(getSelectedCells(container)).toEqual([
      "0:id",
      "0:plan",
      "1:id",
      "1:plan",
    ]);

    cleanup();
  });

  it("extends Cmd/Ctrl+Shift+Arrow to the displayed edge of the row", () => {
    createSelection({ isCollapsed: true });
    const { cleanup, container, getCell } = renderPinnedGrid();

    clickCell(getCell(0, "plan"));
    dispatchKeyboard("ArrowRight", { metaKey: true, shiftKey: true });

    expect(getSelectedCells(container)).toEqual(["0:id", "0:name", "0:plan"]);
    expect(getCell(0, "name").dataset.focused).toBe("true");

    dispatchKeyboard("Escape");
    clickCell(getCell(1, "name"));
    dispatchKeyboard("ArrowLeft", { ctrlKey: true, shiftKey: true });

    expect(getSelectedCells(container)).toEqual(["1:id", "1:name", "1:plan"]);
    expect(getCell(1, "plan").dataset.focused).toBe("true");

    cleanup();
  });

  it("selects only the dragged-over columns when a drag starts in the pinned column", () => {
    createSelection({ isCollapsed: true });
    const { cleanup, container, getCell } = renderPinnedGrid();

    dispatchMouse(getCell(0, "plan"), "mousedown", { button: 0 });
    dispatchMouse(getCell(1, "id"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    expect(getSelectedCells(container)).toEqual([
      "0:id",
      "0:plan",
      "1:id",
      "1:plan",
    ]);

    cleanup();
  });

  it("selects the displayed block when Shift-clicking from the pinned column", () => {
    createSelection({ isCollapsed: true });
    const { cleanup, container, getCell } = renderPinnedGrid();

    clickCell(getCell(0, "plan"));
    clickCell(getCell(1, "id"), { shiftKey: true });

    expect(getSelectedCells(container)).toEqual([
      "0:id",
      "0:plan",
      "1:id",
      "1:plan",
    ]);

    cleanup();
  });

  it("copies a Cmd/Ctrl+A selection in displayed column order", () => {
    createSelection({ isCollapsed: true });
    const { cleanup, getCell } = renderPinnedGrid();

    clickCell(getCell(0, "id"));
    dispatchKeyboard("a", { metaKey: true });

    const { setData } = dispatchCopyEvent();

    expect(setData).toHaveBeenCalledWith(
      "text/plain",
      [
        "pro\torg_acme\tAcme Labs",
        "free\torg_northwind\tNorthwind Retail",
        "team\torg_globex\tGlobex Corp",
      ].join("\n"),
    );

    cleanup();
  });

  it("pastes into the displayed columns of the selection", () => {
    createSelection({ isCollapsed: true });
    const onPasteSelection = vi.fn();
    const { cleanup, getCell } = renderPinnedGrid({ onPasteSelection });

    dispatchMouse(getCell(0, "plan"), "mousedown", { button: 0 });
    dispatchMouse(getCell(0, "id"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    const pasteEvent = new Event("paste", {
      bubbles: true,
      cancelable: true,
    }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, "clipboardData", {
      configurable: true,
      value: { getData: () => "enterprise\torg_new" },
    });

    act(() => {
      window.dispatchEvent(pasteEvent);
    });

    expect(onPasteSelection).toHaveBeenCalledWith([
      { columnId: "plan", rowIndex: 0, value: "enterprise" },
      { columnId: "id", rowIndex: 0, value: "org_new" },
    ]);

    cleanup();
  });

  it("a plain click outside the range clears it even when the click event never fires", () => {
    createSelection({ isCollapsed: true });
    const { cleanup, container, getCell } = renderPinnedGrid();

    dispatchMouse(getCell(0, "plan"), "mousedown", { button: 0 });
    dispatchMouse(getCell(0, "id"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");
    expect(getSelectedCells(container)).toEqual(["0:id", "0:plan"]);

    // clickCell fires mousedown and mouseup but no click event, as a real
    // browser does when a drag swallows the click (PRS-1263). The range must
    // still go, and the clicked cell is only focused, not selected.
    clickCell(getCell(1, "name"));

    expect(getSelectedCells(container)).toEqual([]);
    expect(getCell(1, "name").dataset.focused).toBe("true");

    cleanup();
  });

  it("a paste after that lost click lands in the clicked cell, not the old range", () => {
    createSelection({ isCollapsed: true });
    const onPasteSelection = vi.fn();
    const { cleanup, container, getCell } = renderPinnedGrid({
      onPasteSelection,
    });

    dispatchMouse(getCell(0, "plan"), "mousedown", { button: 0 });
    dispatchMouse(getCell(0, "id"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    clickCell(getCell(1, "name"));
    focusGrid(container);
    dispatchPasteEvent("PASTED");

    expect(onPasteSelection).toHaveBeenCalledTimes(1);
    expect(onPasteSelection).toHaveBeenCalledWith([
      { columnId: "name", rowIndex: 1, value: "PASTED" },
    ]);

    cleanup();
  });

  it("a plain click inside the range keeps the range", () => {
    createSelection({ isCollapsed: true });
    const { cleanup, container, getCell } = renderPinnedGrid();

    dispatchMouse(getCell(0, "plan"), "mousedown", { button: 0 });
    dispatchMouse(getCell(0, "id"), "mouseover", { button: 0 });
    dispatchMouse(window, "mouseup");

    clickCell(getCell(0, "id"));

    expect(getSelectedCells(container)).toEqual(["0:id", "0:plan"]);

    cleanup();
  });
});
