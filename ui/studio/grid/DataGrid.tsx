import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  MouseSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  horizontalListSortingStrategy,
  SortableContext,
} from "@dnd-kit/sortable";
import type {
  Cell as ReactTableCellModel,
  ColumnDef,
  Header as ReactTableHeaderModel,
  Row as ReactTableRowModel,
  RowSelectionState,
} from "@tanstack/react-table";
import {
  type ColumnPinningState,
  type ColumnSizingState,
  getCoreRowModel,
  type OnChangeFn,
  type PaginationState,
  type SortingState,
  type Table as ReactTable,
  useReactTable,
} from "@tanstack/react-table";
import { AnimatePresence, motion } from "motion/react";
import {
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { SortOrderItem } from "../../../data/adapter";
import type { BigIntString, NumericString } from "../../../data/type-utils";
import { Checkbox } from "../../components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../../components/ui/context-menu";
import { Skeleton } from "../../components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { useUiState } from "../../hooks/use-ui-state";
import {
  type BytesDataTypeLike,
  hasColumnDatatype,
} from "../../lib/format-bytes";
import { isGridInteractionSuppressionActive } from "../../lib/grid-interaction-suppression";
import { setGridInteractionSuppressionWindow } from "../../lib/grid-interaction-suppression";
import { cn } from "../../lib/utils";
import type { CellProps } from "../cell/Cell";
import {
  buildClipboardText,
  buildPasteChanges,
  getRangeCellCount,
  type GridCellCoordinate,
  type GridPasteChange,
  type GridSelectionRange,
  isCellInRange,
  parseClipboardMatrix,
} from "./cell-selection";
import {
  clampColumnSizingState,
  DEFAULT_GRID_COLUMN_MAX_SIZE,
  DEFAULT_GRID_COLUMN_MIN_SIZE,
  DEFAULT_GRID_COLUMN_SIZE,
  resolveColumnSizingStateUpdate,
} from "./column-sizing";
import {
  type ColumnVirtualizationWindow,
  columnVirtualizationWindowsAreEqual,
  computeColumnVirtualizationWindow,
  DISABLED_COLUMN_VIRTUALIZATION_WINDOW,
} from "./column-virtualization";
import {
  COPY_FEEDBACK_DURATION_MS,
  DataGridCopyFeedback,
  getCopyFeedbackLabel,
  type GridCopyFeedback,
} from "./DataGridCopyFeedback";
import { DataGridLoadingBar } from "./DataGridLoadingBar";
import { DataGridPagination } from "./DataGridPagination";
import { getColumnPinningStyles } from "./features/column-pinning";
import {
  focusedCellsAreEqual,
  getFocusedCellScrollLeft,
  type GridFocusedCell,
  isFocusedCellInView,
  isKeyboardFocusInGrid,
} from "./focused-cell";
import {
  isEscapeClosingHeaderTooltip,
  watchHeaderTooltipEscapes,
} from "./header-tooltip-trigger";
import {
  getCellSelectionAnchor,
  getCellSelectionFocus,
  getCellSelectionRange,
  GRID_SELECTION_MACHINE_INITIAL_STATE,
  type GridSelectionMachineState,
  hasAnySelection,
  rowSelectionStateToIds,
  transitionGridSelectionMachine,
} from "./selection-state-machine";

const ROW_SELECTOR_COLUMN_ID = "__ps_select";
const COLUMN_VIRTUALIZATION_MIN_COLUMN_COUNT = 16;
const COLUMN_VIRTUALIZATION_OVERSCAN_PX = 320;
const DEFAULT_COLUMN_ORDER: string[] = [];
const DEFAULT_COLUMN_PINNING: ColumnPinningState = {
  left: [ROW_SELECTOR_COLUMN_ID],
  right: [],
};
const DEFAULT_COLUMN_SIZING: ColumnSizingState = {};
const GRID_LAYOUT_ANIMATION_DURATION_MS = 1000;
const FOCUSED_CELL_SCROLL_OPTIONS = {
  block: "nearest",
  inline: "nearest",
} as const;
const INFINITE_SCROLL_MIN_THRESHOLD_PX = 120;
const INFINITE_SCROLL_MAX_THRESHOLD_PX = 360;

type GridLayoutAnimationSnapshot = Map<string, { left: number; top: number }>;
type GridLayoutAnimationDeltas = Record<string, { x: number; y: number }>;

interface GridLayoutAnimationState {
  deltas: GridLayoutAnimationDeltas;
  phase: "from" | "true";
}

function getGridPinningAnimationKey(element: HTMLElement): string | null {
  const headerColumnId = element.dataset.gridHeaderColumnId;

  if (headerColumnId) {
    return `header:${headerColumnId}`;
  }

  const rowIndex = element.dataset.gridRowIndex;
  const columnId = element.dataset.gridColumnId;

  if (rowIndex != null && columnId) {
    return `cell:${rowIndex}:${columnId}`;
  }

  return null;
}

function getInfiniteScrollThresholdPx(clientHeight: number): number {
  if (!Number.isFinite(clientHeight) || clientHeight <= 0) {
    return INFINITE_SCROLL_MIN_THRESHOLD_PX;
  }

  return Math.max(
    INFINITE_SCROLL_MIN_THRESHOLD_PX,
    Math.min(INFINITE_SCROLL_MAX_THRESHOLD_PX, Math.round(clientHeight * 0.25)),
  );
}

function captureGridLayoutAnimationSnapshot(
  tableElement: HTMLTableElement,
): GridLayoutAnimationSnapshot {
  const snapshot: GridLayoutAnimationSnapshot = new Map();
  const elements = tableElement.querySelectorAll<HTMLElement>(
    "th[data-grid-header-column-id], td[data-grid-row-index][data-grid-column-id]",
  );

  elements.forEach((element) => {
    const key = getGridPinningAnimationKey(element);

    if (!key) {
      return;
    }

    const rect = element.getBoundingClientRect();
    snapshot.set(key, {
      left: rect.left,
      top: rect.top,
    });
  });

  return snapshot;
}

interface GridContextMenuTarget {
  columnId: string;
  rowIndex: number;
}

interface ActiveColumnDragState {
  columnId: string;
  width: number;
}

interface ActiveColumnDragMetrics {
  centerY: number;
  top: number;
  bottom: number;
}

export interface DataGridProps {
  areRowsInViewActionsLocked?: boolean;
  hasMoreInfiniteRows?: boolean;
  infiniteScrollEnabled?: boolean;
  pinnedColumnIds?: string[];
  focusScrollContainerKey?: number;
  focusRowIndexOffset?: number;
  focusedCell?: GridFocusedCell | null;
  selectionScopeKey?: string;
  columnDefs: ColumnDef<Record<string, unknown>, unknown>[];
  getBeforeHeaderRows?(
    this: void,
    table: ReactTable<Record<string, unknown>>,
  ): ReactNode;
  getBeforeRows?(
    this: void,
    table: ReactTable<Record<string, unknown>>,
  ): ReactNode;
  isFetching: boolean;
  isProcessing: boolean;
  onFocusedCellChange?: (focusedCell: GridFocusedCell | null) => void;
  onBlockedRowsInViewAction?: () => void;
  onPinnedColumnIdsChange?: (columnIds: string[]) => void;
  onInfiniteScrollEnabledChange?: (enabled: boolean) => void;
  onLoadMoreRows?: () => void;
  onPaginationChange: OnChangeFn<PaginationState>;
  onPasteSelection?: (changes: GridPasteChange[]) => Promise<void> | void;
  onRowSelectionChange: OnChangeFn<RowSelectionState>;
  onSortingChange?: OnChangeFn<SortOrderItem[]>;
  pageCount: number | undefined;
  paginationState: PaginationState;
  rows: Record<string, unknown>[];
  rowSelectionState: RowSelectionState;
  sortingState?: SortOrderItem[];
  totalRowCount?: number | bigint | NumericString | BigIntString;
  canWriteToCell?: (params: {
    columnId: string;
    row: Record<string, unknown>;
  }) => boolean;
}

export function getColumnDefinitionIdentityKey(
  columnDefs: ColumnDef<Record<string, unknown>, unknown>[],
): string {
  return getColumnOrderFromDefs(columnDefs).join("|");
}

function getColumnOrderFromDefs(
  columnDefs: ColumnDef<Record<string, unknown>, unknown>[],
): string[] {
  return columnDefs
    .map((columnDef) => {
      if (typeof columnDef.id === "string" && columnDef.id.length > 0) {
        return columnDef.id;
      }

      if (
        "accessorKey" in columnDef &&
        typeof columnDef.accessorKey === "string" &&
        columnDef.accessorKey.length > 0
      ) {
        return columnDef.accessorKey;
      }

      return "";
    })
    .filter((columnId) => columnId.length > 0);
}

function normalizePinnedColumnIds(
  columnIds: string[],
  validDataColumnIds: string[],
): string[] {
  const validColumnIdSet = new Set(validDataColumnIds);
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const columnId of columnIds) {
    if (
      columnId === ROW_SELECTOR_COLUMN_ID ||
      !validColumnIdSet.has(columnId) ||
      seen.has(columnId)
    ) {
      continue;
    }

    seen.add(columnId);
    normalized.push(columnId);
  }

  return normalized;
}

function buildColumnPinningState(dataPinnedColumnIds: string[]) {
  return {
    left: [ROW_SELECTOR_COLUMN_ID, ...dataPinnedColumnIds],
    right: [],
  } satisfies ColumnPinningState;
}

function getDataPinnedColumnIds(pinning: ColumnPinningState): string[] {
  return (pinning.left ?? []).filter(
    (columnId) => columnId !== ROW_SELECTOR_COLUMN_ID,
  );
}

function arraysAreEqual(left: string[], right: string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }

  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) {
      return false;
    }
  }

  return true;
}

function pinningStatesAreEqual(
  left: ColumnPinningState,
  right: ColumnPinningState,
): boolean {
  return (
    arraysAreEqual(left.left ?? [], right.left ?? []) &&
    arraysAreEqual(left.right ?? [], right.right ?? [])
  );
}

type ColumnPinningZone = "left" | "center" | "right";

interface ResolveColumnDragReorderArgs {
  activeId: string;
  columnOrder: string[];
  columnPinning: ColumnPinningState;
  overId: string;
}

interface ResolveColumnDragReorderResult {
  didReorder: boolean;
  nextColumnOrder: string[];
  nextColumnPinning: ColumnPinningState;
}

interface ResolveColumnDragDropTargetArgs {
  activeId: string;
  columnPinning: ColumnPinningState;
  lastCompatibleOverId: string | null;
  overId: string | null;
}

interface ResolveColumnDragDropTargetResult {
  compatibleOverId: string | null;
  nextLastCompatibleOverId: string | null;
  resolvedDropTargetId: string | null;
}

interface ResolveDirectionalColumnDragTargetArgs {
  activeId: string;
  columnOrder: string[];
  columnPinning: ColumnPinningState;
  deltaX: number;
}

function reorderPinnedSubsetByColumnOrder(args: {
  columnOrder: string[];
  pinnedColumnIds: string[];
}): string[] {
  const { columnOrder, pinnedColumnIds } = args;
  const missingPinnedIds = new Set(pinnedColumnIds);
  const reorderedPinnedIds = columnOrder.filter((columnId) => {
    if (!missingPinnedIds.has(columnId)) {
      return false;
    }

    missingPinnedIds.delete(columnId);
    return true;
  });

  // Keep stale ids (if any) to avoid accidental state loss when column
  // metadata updates race with URL/UI synchronization.
  return [...reorderedPinnedIds, ...Array.from(missingPinnedIds)];
}

export function getColumnPinningZone(
  columnId: string,
  columnPinning: ColumnPinningState,
): ColumnPinningZone {
  if ((columnPinning.left ?? []).includes(columnId)) {
    return "left";
  }

  if ((columnPinning.right ?? []).includes(columnId)) {
    return "right";
  }

  return "center";
}

export function resolveColumnDragReorder(
  args: ResolveColumnDragReorderArgs,
): ResolveColumnDragReorderResult {
  const { activeId, columnOrder, columnPinning, overId } = args;

  if (activeId === overId) {
    return {
      didReorder: false,
      nextColumnOrder: columnOrder,
      nextColumnPinning: columnPinning,
    };
  }

  const activeIndex = columnOrder.indexOf(activeId);
  const overIndex = columnOrder.indexOf(overId);

  if (activeIndex < 0 || overIndex < 0 || activeIndex === overIndex) {
    return {
      didReorder: false,
      nextColumnOrder: columnOrder,
      nextColumnPinning: columnPinning,
    };
  }

  const activeZone = getColumnPinningZone(activeId, columnPinning);
  const overZone = getColumnPinningZone(overId, columnPinning);

  if (activeZone !== overZone) {
    return {
      didReorder: false,
      nextColumnOrder: columnOrder,
      nextColumnPinning: columnPinning,
    };
  }

  const nextColumnOrder = arrayMove(columnOrder, activeIndex, overIndex);

  if (activeZone === "left") {
    const leftDataPinnedColumnIds = getDataPinnedColumnIds(columnPinning);
    const activePinnedIndex = leftDataPinnedColumnIds.indexOf(activeId);
    const overPinnedIndex = leftDataPinnedColumnIds.indexOf(overId);

    if (activePinnedIndex < 0 || overPinnedIndex < 0) {
      return {
        didReorder: false,
        nextColumnOrder: columnOrder,
        nextColumnPinning: columnPinning,
      };
    }

    const reorderedLeftDataPinnedColumnIds = arrayMove(
      leftDataPinnedColumnIds,
      activePinnedIndex,
      overPinnedIndex,
    );

    return {
      didReorder: !arraysAreEqual(
        reorderedLeftDataPinnedColumnIds,
        leftDataPinnedColumnIds,
      ),
      nextColumnOrder,
      nextColumnPinning: {
        left: [ROW_SELECTOR_COLUMN_ID, ...reorderedLeftDataPinnedColumnIds],
        right: columnPinning.right ?? [],
      },
    };
  }

  if (activeZone === "right") {
    const rightPinnedColumnIds = columnPinning.right ?? [];
    const activePinnedIndex = rightPinnedColumnIds.indexOf(activeId);
    const overPinnedIndex = rightPinnedColumnIds.indexOf(overId);

    if (activePinnedIndex < 0 || overPinnedIndex < 0) {
      return {
        didReorder: false,
        nextColumnOrder: columnOrder,
        nextColumnPinning: columnPinning,
      };
    }

    const reorderedRightPinnedColumnIds = arrayMove(
      rightPinnedColumnIds,
      activePinnedIndex,
      overPinnedIndex,
    );

    return {
      didReorder: !arraysAreEqual(
        reorderedRightPinnedColumnIds,
        rightPinnedColumnIds,
      ),
      nextColumnOrder,
      nextColumnPinning: {
        left: columnPinning.left ?? [],
        right: reorderedRightPinnedColumnIds,
      },
    };
  }

  return {
    didReorder: true,
    nextColumnOrder,
    nextColumnPinning: columnPinning,
  };
}

function resolveCompatibleColumnDragOverId(args: {
  activeId: string;
  columnPinning: ColumnPinningState;
  overId: string | null;
}): string | null {
  const { activeId, columnPinning, overId } = args;

  if (!overId) {
    return null;
  }

  const activeZone = getColumnPinningZone(activeId, columnPinning);
  const overZone = getColumnPinningZone(overId, columnPinning);
  return activeZone === overZone ? overId : null;
}

export function resolveColumnDragDropTarget(
  args: ResolveColumnDragDropTargetArgs,
): ResolveColumnDragDropTargetResult {
  const { activeId, columnPinning, lastCompatibleOverId, overId } = args;
  const compatibleOverId = resolveCompatibleColumnDragOverId({
    activeId,
    columnPinning,
    overId,
  });

  if (compatibleOverId) {
    return {
      compatibleOverId,
      nextLastCompatibleOverId: compatibleOverId,
      resolvedDropTargetId: compatibleOverId,
    };
  }

  if (overId) {
    return {
      compatibleOverId: null,
      nextLastCompatibleOverId: null,
      resolvedDropTargetId: null,
    };
  }

  return {
    compatibleOverId: null,
    nextLastCompatibleOverId: lastCompatibleOverId,
    resolvedDropTargetId: lastCompatibleOverId,
  };
}

export function resolveDirectionalColumnDragTarget(
  args: ResolveDirectionalColumnDragTargetArgs,
): string | null {
  const { activeId, columnOrder, columnPinning, deltaX } = args;

  if (Math.abs(deltaX) < 8) {
    return null;
  }

  const activeZone = getColumnPinningZone(activeId, columnPinning);
  let zoneColumnIds: string[] = [];

  if (activeZone === "left") {
    zoneColumnIds = reorderPinnedSubsetByColumnOrder({
      columnOrder,
      pinnedColumnIds: getDataPinnedColumnIds(columnPinning),
    });
  } else if (activeZone === "right") {
    zoneColumnIds = reorderPinnedSubsetByColumnOrder({
      columnOrder,
      pinnedColumnIds: columnPinning.right ?? [],
    });
  } else {
    zoneColumnIds = columnOrder.filter(
      (columnId) => getColumnPinningZone(columnId, columnPinning) === "center",
    );
  }

  const activeIndex = zoneColumnIds.indexOf(activeId);
  if (activeIndex < 0 || zoneColumnIds.length < 2) {
    return null;
  }

  const nextIndex =
    deltaX > 0
      ? Math.min(zoneColumnIds.length - 1, activeIndex + 1)
      : Math.max(0, activeIndex - 1);

  if (nextIndex === activeIndex) {
    return null;
  }

  return zoneColumnIds[nextIndex] ?? null;
}

function normalizeColumnPinningState(
  pinning: ColumnPinningState,
  validDataColumnIds: string[],
): ColumnPinningState {
  return buildColumnPinningState(
    normalizePinnedColumnIds(
      getDataPinnedColumnIds(pinning),
      validDataColumnIds,
    ),
  );
}

export function DataGrid(props: DataGridProps) {
  const {
    pinnedColumnIds,
    focusScrollContainerKey,
    focusRowIndexOffset = 0,
    focusedCell,
    selectionScopeKey,
    columnDefs,
    getBeforeHeaderRows,
    getBeforeRows,
    isFetching,
    isProcessing,
    onFocusedCellChange,
    areRowsInViewActionsLocked = false,
    hasMoreInfiniteRows = false,
    infiniteScrollEnabled = false,
    onBlockedRowsInViewAction,
    onInfiniteScrollEnabledChange,
    onLoadMoreRows,
    onPinnedColumnIdsChange,
    onPaginationChange,
    onPasteSelection,
    onRowSelectionChange,
    onSortingChange,
    pageCount,
    paginationState,
    rows,
    rowSelectionState,
    sortingState,
    totalRowCount,
    canWriteToCell,
  } = props;

  const gridScope = selectionScopeKey ?? "__default__";
  const [columnOrder, setColumnOrder] = useUiState<string[]>(
    `datagrid:${gridScope}:column-order`,
    DEFAULT_COLUMN_ORDER,
  );
  const [columnPinning, setColumnPinning] = useUiState<ColumnPinningState>(
    `datagrid:${gridScope}:column-pinning`,
    DEFAULT_COLUMN_PINNING,
  );
  const [columnSizing, setColumnSizing] = useUiState<ColumnSizingState>(
    `datagrid:${gridScope}:column-sizing`,
    DEFAULT_COLUMN_SIZING,
  );
  const normalizedColumnSizing = useMemo(
    () => clampColumnSizingState(columnSizing),
    [columnSizing],
  );
  const [selectionState, setSelectionState] =
    useUiState<GridSelectionMachineState>(
      `datagrid:${gridScope}:selection-state`,
      GRID_SELECTION_MACHINE_INITIAL_STATE,
    );
  const selectionStart = getCellSelectionAnchor(selectionState);
  const selectionEnd = getCellSelectionFocus(selectionState);
  const selectionRange = getCellSelectionRange(selectionState);
  const selectedRowIds = useMemo(
    () => rowSelectionStateToIds(rowSelectionState),
    [rowSelectionState],
  );
  const selectedRowIdsKey = selectedRowIds.join("|");
  const selectionStartRef = useRef<GridCellCoordinate | null>(null);
  const gridContentRef = useRef<HTMLDivElement | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<GridCopyFeedback | null>(
    null,
  );
  const copyFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const showCopyFeedback = useCallback(
    (cellSelector: string | null, label: string, ok: boolean) => {
      if (copyFeedbackTimerRef.current) {
        clearTimeout(copyFeedbackTimerRef.current);
      }

      setCopyFeedback({ cellSelector, key: Date.now(), label, ok });
      copyFeedbackTimerRef.current = setTimeout(() => {
        setCopyFeedback(null);
        copyFeedbackTimerRef.current = null;
      }, COPY_FEEDBACK_DURATION_MS);
    },
    [],
  );

  useEffect(
    () => () => {
      if (copyFeedbackTimerRef.current) {
        clearTimeout(copyFeedbackTimerRef.current);
      }
    },
    [],
  );
  const pointerSelectionRef = useRef<{
    anchor: GridCellCoordinate;
    base: GridCellCoordinate;
    cellSelectionMode: boolean;
  } | null>(null);
  const rowSelectionAnchorRef = useRef<number | null>(null);
  // Where Shift+click ranges start, like Excel's active cell. Unlike the drag
  // anchor it survives mouseup. `base` is the selection to keep beside the
  // range, so a second Shift+click replaces the range instead of growing it.
  const rowRangeAnchorRef = useRef<{
    base: RowSelectionState;
    rowIndex: number;
  } | null>(null);
  // The far end of the current Shift range, so Shift+Up/Down can move it.
  const rowRangeEndRef = useRef<number | null>(null);
  const rowSelectionDragRef = useRef(false);
  // Rows selected before the current drag began. A drag repeats what its first
  // click did: it adds its range to these rows, or removes its range from them.
  const rowSelectionDragBaseRef = useRef<RowSelectionState>({});
  const rowSelectionDragModeRef = useRef<"add" | "remove">("add");
  const previousSelectionScopeKeyRef = useRef<string | undefined>(
    selectionScopeKey,
  );
  const sorting = useMemo(() => toSortingState(sortingState), [sortingState]);
  const columnDefinitionIdentityKey = useMemo(
    () => getColumnDefinitionIdentityKey(columnDefs),
    [columnDefs],
  );
  const initialColumnOrderRef = useRef<string[]>([]);
  const previousColumnDefinitionIdentityKeyRef = useRef("");

  if (
    previousColumnDefinitionIdentityKeyRef.current !==
    columnDefinitionIdentityKey
  ) {
    previousColumnDefinitionIdentityKeyRef.current =
      columnDefinitionIdentityKey;
    initialColumnOrderRef.current = getColumnOrderFromDefs(columnDefs);
  }

  const initialColumnOrder = initialColumnOrderRef.current;
  const validDataColumnIds = useMemo(
    () =>
      initialColumnOrder.filter(
        (columnId) => columnId !== ROW_SELECTOR_COLUMN_ID,
      ),
    [initialColumnOrder],
  );
  const normalizedPropPinnedColumnIds = useMemo(
    () => normalizePinnedColumnIds(pinnedColumnIds ?? [], validDataColumnIds),
    [pinnedColumnIds, validDataColumnIds],
  );
  const normalizedPropPinnedColumnIdsKey =
    normalizedPropPinnedColumnIds.join("|");
  const defaultColumnPinning = useMemo(
    () =>
      pinnedColumnIds == null
        ? DEFAULT_COLUMN_PINNING
        : buildColumnPinningState(normalizedPropPinnedColumnIds),
    [normalizedPropPinnedColumnIds, pinnedColumnIds],
  );
  const displayLoader = isFetching || isProcessing;

  // Reset column order/pinning/sizing only when column identities change.
  // This avoids expensive state churn when parent components re-render with
  // new columnDef object references but equivalent column ids.
  //
  // The dependency list includes `defaultColumnPinning`, whose identity also
  // changes when the pinned-column props change (e.g. after pinning or
  // unpinning a column). Without the identity-key guard below, any pinning
  // update would wipe user column widths and ordering (issue #1371).
  const lastResetColumnIdentityKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (lastResetColumnIdentityKeyRef.current === columnDefinitionIdentityKey) {
      return;
    }

    lastResetColumnIdentityKeyRef.current = columnDefinitionIdentityKey;
    setColumnOrder(initialColumnOrder);
    setColumnPinning(defaultColumnPinning);
    setColumnSizing(DEFAULT_COLUMN_SIZING);
  }, [
    columnDefinitionIdentityKey,
    defaultColumnPinning,
    initialColumnOrder,
    setColumnOrder,
    setColumnPinning,
    setColumnSizing,
  ]);

  useEffect(() => {
    if (pinnedColumnIds == null) {
      return;
    }

    const nextPinningState = buildColumnPinningState(
      normalizedPropPinnedColumnIds,
    );
    if (!pinningStatesAreEqual(columnPinning, nextPinningState)) {
      setColumnPinning(nextPinningState);
    }

    if (
      onPinnedColumnIdsChange &&
      !arraysAreEqual(pinnedColumnIds, normalizedPropPinnedColumnIds)
    ) {
      onPinnedColumnIdsChange(normalizedPropPinnedColumnIds);
    }
  }, [
    columnPinning,
    onPinnedColumnIdsChange,
    normalizedPropPinnedColumnIds,
    normalizedPropPinnedColumnIdsKey,
    pinnedColumnIds,
    setColumnPinning,
  ]);

  useEffect(() => {
    if (normalizedColumnSizing === columnSizing) {
      return;
    }

    setColumnSizing(normalizedColumnSizing);
  }, [columnSizing, normalizedColumnSizing, setColumnSizing]);

  const tableRef = useRef<HTMLTableElement | null>(null);
  const pendingLayoutAnimationSnapshotRef =
    useRef<GridLayoutAnimationSnapshot | null>(null);
  const layoutAnimationFrameRef = useRef<number | null>(null);
  const layoutAnimationCleanupTimeoutRef = useRef<number | null>(null);
  const [layoutAnimationState, setLayoutAnimationState] =
    useState<GridLayoutAnimationState | null>(null);

  const clearGridLayoutAnimation = useCallback(() => {
    if (layoutAnimationFrameRef.current != null) {
      window.cancelAnimationFrame(layoutAnimationFrameRef.current);
      layoutAnimationFrameRef.current = null;
    }

    if (layoutAnimationCleanupTimeoutRef.current != null) {
      window.clearTimeout(layoutAnimationCleanupTimeoutRef.current);
      layoutAnimationCleanupTimeoutRef.current = null;
    }
    setLayoutAnimationState(null);
  }, []);

  const queueGridLayoutAnimation = useCallback(() => {
    const tableElement = tableRef.current;

    if (!tableElement) {
      return;
    }

    clearGridLayoutAnimation();
    pendingLayoutAnimationSnapshotRef.current =
      captureGridLayoutAnimationSnapshot(tableElement);
  }, [clearGridLayoutAnimation]);

  const handleColumnPinningChange = useCallback<OnChangeFn<ColumnPinningState>>(
    (updaterOrValue) => {
      setColumnPinning((current) => {
        const nextPinningState =
          typeof updaterOrValue === "function"
            ? updaterOrValue(current)
            : updaterOrValue;
        const normalizedNextPinningState = normalizeColumnPinningState(
          nextPinningState,
          validDataColumnIds,
        );

        if (
          onPinnedColumnIdsChange &&
          !arraysAreEqual(
            getDataPinnedColumnIds(current),
            getDataPinnedColumnIds(normalizedNextPinningState),
          )
        ) {
          onPinnedColumnIdsChange(
            getDataPinnedColumnIds(normalizedNextPinningState),
          );
        }

        if (!pinningStatesAreEqual(current, normalizedNextPinningState)) {
          queueGridLayoutAnimation();
        }

        return pinningStatesAreEqual(current, normalizedNextPinningState)
          ? current
          : normalizedNextPinningState;
      });
    },
    [
      onPinnedColumnIdsChange,
      queueGridLayoutAnimation,
      setColumnPinning,
      validDataColumnIds,
    ],
  );

  const getHeaderCellMetrics = useCallback(
    (
      headerId: string,
    ): { metrics: ActiveColumnDragMetrics | null; width: number } => {
      const tableElement = tableRef.current;

      if (!tableElement) {
        return { metrics: null, width: DEFAULT_GRID_COLUMN_SIZE };
      }

      const headerElements = tableElement.querySelectorAll<HTMLElement>(
        "th[data-grid-header-id]",
      );
      const matchedHeaderElement = Array.from(headerElements).find(
        (headerElement) => headerElement.dataset.gridHeaderId === headerId,
      );

      if (!matchedHeaderElement) {
        return { metrics: null, width: DEFAULT_GRID_COLUMN_SIZE };
      }

      const rect = matchedHeaderElement.getBoundingClientRect();
      return {
        metrics: {
          bottom: rect.bottom,
          centerY: rect.top + rect.height / 2,
          top: rect.top,
        },
        width: rect.width,
      };
    },
    [],
  );

  const handleDragStart = useCallback(
    ({ active }: DragStartEvent) => {
      const activeId = String(active.id);
      lastCompatibleColumnDragOverIdRef.current = null;
      activeColumnDragDeltaRef.current = { x: 0, y: 0 };
      const headerMetrics = getHeaderCellMetrics(activeId);
      activeColumnDragMetricsRef.current = headerMetrics.metrics;
      setActiveColumnDragState({
        columnId: activeId,
        width: headerMetrics.width,
      });
      setIsColumnReorderPreviewEnabled(false);
    },
    [getHeaderCellMetrics],
  );

  const handleDragMove = useCallback(({ delta }: DragMoveEvent) => {
    activeColumnDragDeltaRef.current = delta;
  }, []);

  const isPointerOutsideHeaderBand = useCallback(() => {
    const dragMetrics = activeColumnDragMetricsRef.current;

    if (!dragMetrics) {
      return false;
    }

    const currentPointerY =
      dragMetrics.centerY + activeColumnDragDeltaRef.current.y;
    return (
      currentPointerY < dragMetrics.top - 4 ||
      currentPointerY > dragMetrics.bottom + 4
    );
  }, []);

  const handleDragOver = useCallback(
    ({ active, over }: DragOverEvent) => {
      const activeId = String(active.id);
      const dragDropTarget = resolveColumnDragDropTarget({
        activeId,
        columnPinning,
        lastCompatibleOverId: lastCompatibleColumnDragOverIdRef.current,
        overId: over ? String(over.id) : null,
      });
      const shouldEnablePreview = Boolean(
        dragDropTarget.compatibleOverId &&
        dragDropTarget.compatibleOverId !== activeId,
      );
      setIsColumnReorderPreviewEnabled((current) =>
        current === shouldEnablePreview ? current : shouldEnablePreview,
      );

      if (
        dragDropTarget.compatibleOverId &&
        dragDropTarget.compatibleOverId !== activeId
      ) {
        lastCompatibleColumnDragOverIdRef.current =
          dragDropTarget.compatibleOverId;
        return;
      }

      if (over && !dragDropTarget.compatibleOverId) {
        if (isPointerOutsideHeaderBand()) {
          return;
        }

        lastCompatibleColumnDragOverIdRef.current = null;
      }
    },
    [columnPinning, isPointerOutsideHeaderBand],
  );

  // Handles drag reorder and keeps pinned-column URL state in sync.
  const handleDragEnd = useCallback(
    ({ active, over, delta }: DragEndEvent) => {
      const activeId = String(active.id);
      const dragDropTarget = resolveColumnDragDropTarget({
        activeId,
        columnPinning,
        lastCompatibleOverId: lastCompatibleColumnDragOverIdRef.current,
        overId: over ? String(over.id) : null,
      });
      let overId = dragDropTarget.resolvedDropTargetId;
      const hasExplicitIncompatibleOver = Boolean(
        over && !dragDropTarget.compatibleOverId,
      );

      if ((!overId || overId === activeId) && !hasExplicitIncompatibleOver) {
        overId = resolveDirectionalColumnDragTarget({
          activeId,
          columnOrder,
          columnPinning,
          deltaX: delta.x,
        });
      }

      lastCompatibleColumnDragOverIdRef.current = null;
      activeColumnDragMetricsRef.current = null;
      activeColumnDragDeltaRef.current = { x: 0, y: 0 };
      setActiveColumnDragState(null);
      setIsColumnReorderPreviewEnabled(true);

      if (!overId) {
        return;
      }

      const result = resolveColumnDragReorder({
        activeId,
        columnOrder,
        columnPinning,
        overId,
      });

      if (!result.didReorder) {
        return;
      }

      queueGridLayoutAnimation();
      setColumnOrder(result.nextColumnOrder);

      const normalizedNextPinningState = normalizeColumnPinningState(
        result.nextColumnPinning,
        validDataColumnIds,
      );
      const currentPinnedColumnIds = getDataPinnedColumnIds(columnPinning);
      const nextPinnedColumnIds = getDataPinnedColumnIds(
        normalizedNextPinningState,
      );

      if (
        onPinnedColumnIdsChange &&
        !arraysAreEqual(currentPinnedColumnIds, nextPinnedColumnIds)
      ) {
        onPinnedColumnIdsChange(nextPinnedColumnIds);
      }

      if (!pinningStatesAreEqual(columnPinning, normalizedNextPinningState)) {
        setColumnPinning(normalizedNextPinningState);
      }
    },
    [
      columnOrder,
      columnPinning,
      onPinnedColumnIdsChange,
      queueGridLayoutAnimation,
      setColumnOrder,
      setColumnPinning,
      validDataColumnIds,
    ],
  );

  const handleDragCancel = useCallback(() => {
    lastCompatibleColumnDragOverIdRef.current = null;
    activeColumnDragMetricsRef.current = null;
    activeColumnDragDeltaRef.current = { x: 0, y: 0 };
    setActiveColumnDragState(null);
    setIsColumnReorderPreviewEnabled(true);
  }, []);

  // Configure the mouse sensor for drag and drop
  const mouseSensor = useSensor(MouseSensor, {
    // Require the mouse to move by 10 pixels before activating
    activationConstraint: {
      distance: 10,
    },
  });
  const sensors = useSensors(mouseSensor);
  const [centerColumnWindow, setCenterColumnWindow] =
    useState<ColumnVirtualizationWindow>(DISABLED_COLUMN_VIRTUALIZATION_WINDOW);
  const centerVirtualizationInputsRef = useRef<{
    columnWidths: number[];
    leftPinnedWidth: number;
    rightPinnedWidth: number;
  }>({
    columnWidths: [],
    leftPinnedWidth: 0,
    rightPinnedWidth: 0,
  });
  const viewportMeasurableRef = useRef(false);
  const [viewportReadyTick, setViewportReadyTick] = useState(0);
  const [contextMenuTarget, setContextMenuTarget] =
    useState<GridContextMenuTarget | null>(null);
  const [activeColumnDragState, setActiveColumnDragState] =
    useState<ActiveColumnDragState | null>(null);
  const [isColumnReorderPreviewEnabled, setIsColumnReorderPreviewEnabled] =
    useState(true);
  const lastCompatibleColumnDragOverIdRef = useRef<string | null>(null);
  const activeColumnDragMetricsRef = useRef<ActiveColumnDragMetrics | null>(
    null,
  );
  const activeColumnDragDeltaRef = useRef({ x: 0, y: 0 });
  const autoScrolledFocusedCellRef = useRef<GridFocusedCell | null>(null);

  useLayoutEffect(() => {
    const snapshot = pendingLayoutAnimationSnapshotRef.current;
    const tableElement = tableRef.current;

    if (!snapshot || !tableElement) {
      return;
    }

    pendingLayoutAnimationSnapshotRef.current = null;
    const nextSnapshot = captureGridLayoutAnimationSnapshot(tableElement);
    const deltas: GridLayoutAnimationDeltas = {};

    tableElement
      .querySelectorAll<HTMLElement>(
        "th[data-grid-header-column-id], td[data-grid-row-index][data-grid-column-id]",
      )
      .forEach((element) => {
        const key = getGridPinningAnimationKey(element);

        if (!key) {
          return;
        }

        const previousRect = snapshot.get(key);
        const nextRect = nextSnapshot.get(key);

        if (!previousRect || !nextRect) {
          return;
        }

        const deltaX = previousRect.left - nextRect.left;
        const deltaY = previousRect.top - nextRect.top;

        if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) {
          return;
        }

        deltas[key] = {
          x: deltaX,
          y: deltaY,
        };
      });

    if (Object.keys(deltas).length === 0) {
      return;
    }

    setLayoutAnimationState({
      deltas,
      phase: "from",
    });
    layoutAnimationFrameRef.current = window.requestAnimationFrame(() => {
      layoutAnimationFrameRef.current = window.requestAnimationFrame(() => {
        setLayoutAnimationState((current) =>
          current
            ? {
                ...current,
                phase: "true",
              }
            : current,
        );
        layoutAnimationFrameRef.current = null;
      });
    });

    layoutAnimationCleanupTimeoutRef.current = window.setTimeout(() => {
      clearGridLayoutAnimation();
    }, GRID_LAYOUT_ANIMATION_DURATION_MS + 40);

    return () => {
      clearGridLayoutAnimation();
    };
  }, [clearGridLayoutAnimation, columnOrder, columnPinning]);

  const table = useReactTable({
    columnResizeMode: "onChange",
    columns: columnDefs,
    data: rows,
    defaultColumn: {
      size: DEFAULT_GRID_COLUMN_SIZE,
      minSize: DEFAULT_GRID_COLUMN_MIN_SIZE,
      maxSize: DEFAULT_GRID_COLUMN_MAX_SIZE,
    },
    enableColumnPinning: true,
    enableColumnResizing: true,
    enableRowSelection: true,
    enableSorting: Boolean(onSortingChange && sortingState),
    getCoreRowModel: getCoreRowModel(),
    getRowId: ({ __ps_rowid }) => __ps_rowid as string,
    manualPagination: true,
    manualSorting: true,
    meta: {
      isColumnReorderPreviewEnabled,
    },
    onColumnOrderChange: setColumnOrder,
    onColumnPinningChange: handleColumnPinningChange,
    onColumnSizingChange: (updaterOrValue) =>
      setColumnSizing((previous) =>
        resolveColumnSizingStateUpdate(previous, updaterOrValue),
      ),
    onPaginationChange,
    onRowSelectionChange,
    onSortingChange: (updaterOrValue) =>
      onSortingChange?.((old) => {
        if (typeof updaterOrValue === "function") {
          updaterOrValue = updaterOrValue(toSortingState(old));
        }

        return toSortOrderItems(updaterOrValue);
      }),
    pageCount,
    state: {
      columnOrder,
      columnPinning,
      columnSizing: normalizedColumnSizing,
      pagination: paginationState,
      rowSelection: rowSelectionState,
      sorting,
    },
  });

  const centerVisibleLeafColumns = table.getCenterVisibleLeafColumns();
  const gridTableWidth = `${table.getTotalSize()}px`;
  const leftPinnedWidth = table
    .getLeftVisibleLeafColumns()
    .reduce((total, column) => total + column.getSize(), 0);
  const rightPinnedWidth = table
    .getRightVisibleLeafColumns()
    .reduce((total, column) => total + column.getSize(), 0);
  const centerVirtualizationInputsKey = JSON.stringify([
    centerVisibleLeafColumns.map((column) => [column.id, column.getSize()]),
    leftPinnedWidth,
    rightPinnedWidth,
  ]);

  // Recomputes the center-column virtualization window from the live scroll
  // position. State only changes when the window itself changes, so plain
  // scrolling inside the overscan area never re-renders the grid.
  const recomputeCenterColumnWindow = useCallback(() => {
    const scrollContainer = tableRef.current?.parentElement;

    if (!scrollContainer) {
      return;
    }

    // Track when the grid gains a measurable viewport (e.g. a hidden tab
    // becomes visible). Scrolling never changes this, so the tick only
    // re-triggers effects on layout-readiness transitions.
    const isViewportMeasurable = scrollContainer.clientWidth > 0;

    if (isViewportMeasurable !== viewportMeasurableRef.current) {
      viewportMeasurableRef.current = isViewportMeasurable;

      if (isViewportMeasurable) {
        setViewportReadyTick((current) => current + 1);
      }
    }

    const inputs = centerVirtualizationInputsRef.current;
    // The virtualization window is computed in center-column coordinates.
    // Left-pinned columns occupy the start of the scrollable row and overlay
    // the same amount of viewport width (they are sticky), so the container
    // scrollLeft maps 1:1 onto the center-column offset space.
    const nextWindow = computeColumnVirtualizationWindow({
      columnWidths: inputs.columnWidths,
      minColumnCount: COLUMN_VIRTUALIZATION_MIN_COLUMN_COUNT,
      overscanPx: COLUMN_VIRTUALIZATION_OVERSCAN_PX,
      scrollLeft: Math.max(0, scrollContainer.scrollLeft),
      viewportWidth: Math.max(
        0,
        scrollContainer.clientWidth -
          inputs.leftPinnedWidth -
          inputs.rightPinnedWidth,
      ),
    });

    setCenterColumnWindow((current) =>
      columnVirtualizationWindowsAreEqual(current, nextWindow)
        ? current
        : nextWindow,
    );
  }, []);

  useLayoutEffect(() => {
    centerVirtualizationInputsRef.current = {
      columnWidths: table
        .getCenterVisibleLeafColumns()
        .map((column) => column.getSize()),
      leftPinnedWidth: table
        .getLeftVisibleLeafColumns()
        .reduce((total, column) => total + column.getSize(), 0),
      rightPinnedWidth: table
        .getRightVisibleLeafColumns()
        .reduce((total, column) => total + column.getSize(), 0),
    };
    recomputeCenterColumnWindow();
  }, [centerVirtualizationInputsKey, recomputeCenterColumnWindow, table]);

  // Cell-range coordinates follow the order the grid displays: left-pinned,
  // center, then right-pinned columns. `getVisibleLeafColumns()` ignores
  // pinning, so a pinned column would sit in the wrong place in ranges,
  // copy, paste and keyboard navigation.
  const leftVisibleLeafColumns = table.getLeftVisibleLeafColumns();
  const rightVisibleLeafColumns = table.getRightVisibleLeafColumns();
  const selectableColumnIds = useMemo(() => {
    return [
      ...leftVisibleLeafColumns,
      ...centerVisibleLeafColumns,
      ...rightVisibleLeafColumns,
    ]
      .map((column) => column.id)
      .filter((columnId) => columnId !== ROW_SELECTOR_COLUMN_ID);
  }, [
    centerVisibleLeafColumns,
    leftVisibleLeafColumns,
    rightVisibleLeafColumns,
  ]);
  // Column datatypes from `meta`, so copy can format values (e.g. bytes as hex) like the cells do.
  const columnDatatypesById = useMemo(() => {
    // A null prototype keeps a column named "__proto__" as an own entry.
    const datatypes = Object.create(null) as Record<
      string,
      { datatype: BytesDataTypeLike }
    >;

    for (const column of [
      ...leftVisibleLeafColumns,
      ...centerVisibleLeafColumns,
      ...rightVisibleLeafColumns,
    ]) {
      const { meta } = column.columnDef;

      if (hasColumnDatatype(meta)) {
        datatypes[column.id] = meta;
      }
    }

    return datatypes;
  }, [
    centerVisibleLeafColumns,
    leftVisibleLeafColumns,
    rightVisibleLeafColumns,
  ]);

  const columnIndexById = useMemo(
    () =>
      new Map(
        selectableColumnIds.map((columnId, columnIndex) => [
          columnId,
          columnIndex,
        ]),
      ),
    [selectableColumnIds],
  );
  const selectableColumnsKey = selectableColumnIds.join("|");

  const hasRowSelection = selectedRowIds.length > 0;
  // Spoken summary of row selection for screen readers. Stays silent until the
  // first selection, then reports every change including clearing it.
  const hasAnnouncedRowSelectionRef = useRef(false);
  if (hasRowSelection) {
    hasAnnouncedRowSelectionRef.current = true;
  }
  const rowSelectionAnnouncement = hasRowSelection
    ? `${selectedRowIds.length} ${selectedRowIds.length === 1 ? "row" : "rows"} selected`
    : hasAnnouncedRowSelectionRef.current
      ? "No rows selected"
      : "";
  const visibleGridRows = table.getRowModel().rows;
  const headerSelectionState: boolean | "indeterminate" = !hasRowSelection
    ? false
    : visibleGridRows.length > 0 &&
        visibleGridRows.every((row) => rowSelectionState[row.id] === true)
      ? true
      : "indeterminate";
  const lastSelectableColumnIndex = selectableColumnIds.length - 1;

  function getVirtualizedCenterSlice<T>(items: T[]): T[] {
    if (!centerColumnWindow.enabled) {
      return items;
    }

    return items.slice(
      centerColumnWindow.startIndex,
      centerColumnWindow.endIndex + 1,
    );
  }

  const getSingleCellClipboardText = useCallback(
    (rowIndex: number, columnIndex: number): string => {
      return buildClipboardText({
        columnIds: selectableColumnIds,
        columns: columnDatatypesById,
        range: {
          rowStart: rowIndex,
          rowEnd: rowIndex,
          columnStart: columnIndex,
          columnEnd: columnIndex,
        },
        rows,
      });
    },
    [columnDatatypesById, rows, selectableColumnIds],
  );

  // The clipboard text getters return `null` when there is nothing to copy and
  // a string otherwise. An empty or NULL cell is an empty string: copying it
  // must still replace the clipboard, or the next paste uses a stale value.
  const getSelectedClipboardText = useCallback((): string | null => {
    if (!selectionRange || rows.length === 0) {
      return null;
    }

    // A range kept from an earlier, longer result can cover no rows at all.
    // There is nothing to copy then, so leave the clipboard alone.
    if (
      getRangeCellCount({
        columnCount: selectableColumnIds.length,
        range: selectionRange,
        rowCount: rows.length,
      }) === 0
    ) {
      return null;
    }

    return buildClipboardText({
      columnIds: selectableColumnIds,
      columns: columnDatatypesById,
      range: selectionRange,
      rows,
    });
  }, [columnDatatypesById, rows, selectableColumnIds, selectionRange]);

  const getRowClipboardText = useCallback(
    (rowIndex: number): string | null => {
      if (
        rows.length === 0 ||
        selectableColumnIds.length === 0 ||
        lastSelectableColumnIndex < 0
      ) {
        return null;
      }

      return buildClipboardText({
        columnIds: selectableColumnIds,
        columns: columnDatatypesById,
        range: {
          rowStart: rowIndex,
          rowEnd: rowIndex,
          columnStart: 0,
          columnEnd: lastSelectableColumnIndex,
        },
        rows,
      });
    },
    [columnDatatypesById, lastSelectableColumnIndex, rows, selectableColumnIds],
  );

  const getSelectedRowClipboardText = useCallback((): string | null => {
    if (
      !hasRowSelection ||
      rows.length === 0 ||
      selectableColumnIds.length === 0 ||
      lastSelectableColumnIndex < 0
    ) {
      return null;
    }

    const selectedRows = table
      .getRowModel()
      .rows.filter((row) => row.getIsSelected());

    if (selectedRows.length === 0) {
      return null;
    }

    // A row whose cells are all empty is still a line, so every value lands
    // on its own row when pasted.
    return selectedRows
      .map((row) => getRowClipboardText(row.index) ?? "")
      .join("\n");
  }, [
    getRowClipboardText,
    hasRowSelection,
    lastSelectableColumnIndex,
    rows.length,
    selectableColumnIds.length,
    table,
  ]);

  const getSelectedRowCellCount = useCallback(
    () =>
      table.getRowModel().rows.filter((row) => row.getIsSelected()).length *
      selectableColumnIds.length,
    [selectableColumnIds.length, table],
  );

  const focusedCellCopyTarget = useMemo(() => {
    if (!focusedCell) {
      return null;
    }

    const rowIndex = focusedCell.rowIndex - focusRowIndexOffset;
    const columnIndex = columnIndexById.get(focusedCell.columnId);

    if (rowIndex < 0 || rowIndex >= rows.length || columnIndex == null) {
      return null;
    }

    return {
      columnIndex,
      rowIndex,
    };
  }, [columnIndexById, focusRowIndexOffset, focusedCell, rows.length]);

  const getFocusedCellClipboardText = useCallback((): string | null => {
    if (!focusedCellCopyTarget) {
      return null;
    }

    return getSingleCellClipboardText(
      focusedCellCopyTarget.rowIndex,
      focusedCellCopyTarget.columnIndex,
    );
  }, [focusedCellCopyTarget, getSingleCellClipboardText]);

  const setCellSelection = useCallback(
    (start: GridCellCoordinate, end: GridCellCoordinate) => {
      setSelectionState((previous) =>
        transitionGridSelectionMachine(previous, {
          type: "cell.select",
          start,
          end,
        }),
      );
    },
    [setSelectionState],
  );

  const clearCellSelectionState = useCallback(() => {
    setSelectionState((previous) =>
      transitionGridSelectionMachine(previous, {
        type: "cell.clear",
      }),
    );
    pointerSelectionRef.current = null;
  }, [setSelectionState]);

  useEffect(() => {
    selectionStartRef.current = selectionStart;
  }, [selectionStart]);

  useEffect(() => {
    setSelectionState((previous) =>
      transitionGridSelectionMachine(
        previous,
        // An empty row map only ends row mode, so a cell range set in the same
        // step (e.g. Cmd/Ctrl+A replacing a row selection) survives.
        selectedRowIds.length === 0
          ? { type: "row.clear" }
          : { type: "row.select", rowIds: selectedRowIds },
      ),
    );
  }, [selectedRowIds, selectedRowIdsKey, setSelectionState]);

  useEffect(() => {
    const handleMouseUp = (event: MouseEvent) => {
      rowSelectionDragRef.current = false;
      rowSelectionAnchorRef.current = null;
      rowSelectionDragBaseRef.current = {};

      const pointerSelection = pointerSelectionRef.current;

      pointerSelectionRef.current = null;

      if (!pointerSelection) {
        return;
      }

      if (pointerSelection.cellSelectionMode) {
        return;
      }

      const endTarget = document.elementFromPoint(event.clientX, event.clientY);
      const endCell =
        endTarget instanceof Element
          ? endTarget.closest<HTMLElement>(
              "td[data-grid-row-index][data-grid-column-id]",
            )
          : null;

      const endRowIndex = Number(endCell?.dataset.gridRowIndex);
      const endColumnId = endCell?.dataset.gridColumnId;
      const endColumnIndex =
        endColumnId != null ? columnIndexById.get(endColumnId) : undefined;
      const endCoordinate =
        Number.isInteger(endRowIndex) &&
        endColumnId != null &&
        endColumnIndex != null
          ? {
              rowIndex: endRowIndex,
              columnId: endColumnId,
              columnIndex: endColumnIndex,
            }
          : null;

      if (
        endCoordinate &&
        !isSameCoordinate(pointerSelection.anchor, endCoordinate)
      ) {
        clearNativeTextSelection();
        setCellSelection(pointerSelection.base, endCoordinate);
        return;
      }

      if (hasNativeTextSelection()) {
        return;
      }
    };

    window.addEventListener("mouseup", handleMouseUp);

    return () => {
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [columnIndexById, setCellSelection]);

  useEffect(() => {
    const hasCellSelection = selectionRange !== null && rows.length > 0;
    const hasRowSelectionForCopy = hasRowSelection;
    const hasFocusedCellForCopy = focusedCellCopyTarget !== null;

    if (
      !hasCellSelection &&
      !hasRowSelectionForCopy &&
      !hasFocusedCellForCopy
    ) {
      return;
    }

    const handleCopy = (event: ClipboardEvent) => {
      if (
        isEditableElement(document.activeElement) ||
        isEditableElement(event.target) ||
        hasNativeTextSelection()
      ) {
        return;
      }

      // The focused cell is only an implicit target: copy it while keyboard
      // focus is in the grid or on nothing in particular, never while it is
      // on another control such as a toolbar button or the sidebar.
      const text = hasRowSelection
        ? getSelectedRowClipboardText()
        : hasCellSelection
          ? getSelectedClipboardText()
          : isKeyboardFocusInGridOrNowhere()
            ? getFocusedCellClipboardText()
            : null;

      // `hasNativeTextSelection()` ignores whitespace-only selections. When
      // the grid has only an empty value to offer, let a whitespace selection
      // on the page win instead of replacing it with "".
      if (text == null || (text === "" && hasAnyNativeTextSelection())) {
        return;
      }

      event.preventDefault();
      event.clipboardData?.setData("text/plain", text);
      showCopyFeedback(
        focusedCell
          ? `td[data-grid-visual-row-index="${focusedCell.rowIndex}"][data-grid-column-id="${CSS.escape(focusedCell.columnId)}"]`
          : null,
        getCopyFeedbackLabel(
          hasRowSelection
            ? getSelectedRowCellCount()
            : hasCellSelection && selectionRange
              ? getRangeCellCount({
                  columnCount: selectableColumnIds.length,
                  range: selectionRange,
                  rowCount: rows.length,
                })
              : 1,
        ),
        true,
      );
    };

    const getWritableFocusedCellRange = (): GridSelectionRange | null => {
      if (!focusedCellCopyTarget) {
        return null;
      }

      const row = rows[focusedCellCopyTarget.rowIndex];
      const columnId = selectableColumnIds[focusedCellCopyTarget.columnIndex];

      if (!row || !columnId || canWriteToCell?.({ columnId, row }) === false) {
        return null;
      }

      return {
        columnEnd: focusedCellCopyTarget.columnIndex,
        columnStart: focusedCellCopyTarget.columnIndex,
        rowEnd: focusedCellCopyTarget.rowIndex,
        rowStart: focusedCellCopyTarget.rowIndex,
      };
    };

    const handlePaste = (event: ClipboardEvent) => {
      if (!onPasteSelection) {
        return;
      }

      // With no cell range, the focused cell is the paste target, the same
      // way copy falls back to it. Like typing to edit, that needs keyboard
      // focus in the grid and the focused cell on screen, and the cell must
      // be writable, so a paste from elsewhere on the page, into a cell the
      // user can't see, or into a read-only cell does nothing.
      const isFocusedCellFallback = selectionRange == null;
      const range =
        selectionRange ??
        (hasRowSelection ||
        !focusedCell ||
        !isKeyboardFocusInGrid() ||
        !isFocusedCellInView(focusedCell)
          ? null
          : getWritableFocusedCellRange());

      if (!range) {
        return;
      }

      if (
        isEditableElement(document.activeElement) ||
        isEditableElement(event.target) ||
        hasNativeTextSelection()
      ) {
        return;
      }

      const plainText = event.clipboardData?.getData("text/plain");

      if (!plainText) {
        return;
      }

      const matrix = parseClipboardMatrix(plainText);

      // The focused-cell fallback writes one value into one cell. A clipboard
      // with several rows or columns (a copied range, or text with line
      // breaks or tabs) would spread into cells the user never selected, so
      // that still needs a selected range.
      if (
        isFocusedCellFallback &&
        (matrix.length !== 1 || matrix[0]?.length !== 1)
      ) {
        return;
      }

      const changes = buildPasteChanges({
        canWrite: ({ columnId, rowIndex }) => {
          const row = rows[rowIndex];

          if (!row) {
            return false;
          }

          if (!canWriteToCell) {
            return true;
          }

          return canWriteToCell({ columnId, row });
        },
        columnIds: selectableColumnIds,
        matrix,
        range,
        rowCount: rows.length,
      });

      if (changes.length === 0) {
        return;
      }

      event.preventDefault();
      void Promise.resolve(onPasteSelection(changes)).catch((error) => {
        console.error("Failed to paste selection:", error);
      });
    };

    window.addEventListener("copy", handleCopy);
    window.addEventListener("paste", handlePaste);

    return () => {
      window.removeEventListener("copy", handleCopy);
      window.removeEventListener("paste", handlePaste);
    };
  }, [
    canWriteToCell,
    focusedCell,
    focusedCellCopyTarget,
    getFocusedCellClipboardText,
    getSelectedClipboardText,
    getSelectedRowCellCount,
    getSelectedRowClipboardText,
    hasRowSelection,
    onPasteSelection,
    rows,
    selectableColumnIds,
    selectionRange,
    showCopyFeedback,
  ]);

  const setRowSelection = useCallback(
    (
      updater:
        | RowSelectionState
        | ((previous: RowSelectionState) => RowSelectionState),
    ) => {
      const nextSelection =
        typeof updater === "function" ? updater(rowSelectionState) : updater;

      onRowSelectionChange(nextSelection);
      setSelectionState((previous) =>
        transitionGridSelectionMachine(previous, {
          type: "row.select",
          rowIds: rowSelectionStateToIds(nextSelection),
        }),
      );
    },
    [onRowSelectionChange, rowSelectionState, setSelectionState],
  );

  const resetRowSelectionInteractionState = useCallback(() => {
    rowSelectionAnchorRef.current = null;
    rowRangeAnchorRef.current = null;
    rowRangeEndRef.current = null;
    rowSelectionDragRef.current = false;
    rowSelectionDragBaseRef.current = {};
  }, []);

  // When the grid's rows are replaced (a new SQL result, a refetch with other
  // rows), cancel any row drag in progress: its saved base and anchor refer to
  // the old rows, so continuing it could re-select rows that no longer exist.
  // Extending a drag over the same rows is unaffected.
  const gridRowIdsKey = visibleGridRows.map((row) => row.id).join("|");
  const previousGridRowIdsKeyRef = useRef(gridRowIdsKey);

  useEffect(() => {
    if (previousGridRowIdsKeyRef.current === gridRowIdsKey) {
      return;
    }

    previousGridRowIdsKeyRef.current = gridRowIdsKey;
    resetRowSelectionInteractionState();
  }, [gridRowIdsKey, resetRowSelectionInteractionState]);

  const resetSelectionInteractionState = useCallback(() => {
    setSelectionState((previous) =>
      transitionGridSelectionMachine(previous, {
        type: "reset",
      }),
    );
    pointerSelectionRef.current = null;
    resetRowSelectionInteractionState();
  }, [resetRowSelectionInteractionState, setSelectionState]);

  const clearRowSelectionMode = useCallback(() => {
    setRowSelection({});
    resetRowSelectionInteractionState();
  }, [resetRowSelectionInteractionState, setRowSelection]);

  const clearAllSelections = useCallback(() => {
    setSelectionState((previous) =>
      transitionGridSelectionMachine(previous, {
        type: "escape",
      }),
    );
    pointerSelectionRef.current = null;
    resetRowSelectionInteractionState();

    if (hasRowSelection) {
      onRowSelectionChange({});
    }
  }, [
    hasRowSelection,
    onRowSelectionChange,
    resetRowSelectionInteractionState,
    setSelectionState,
  ]);

  const selectSingleRowMode = useCallback(
    (args: { rowId: string; rowIndex: number; drag: boolean }) => {
      const { drag, rowId, rowIndex } = args;
      clearNativeTextSelection();
      clearCellSelectionState();
      rowSelectionDragRef.current = drag;
      rowSelectionAnchorRef.current = rowIndex;
      rowRangeAnchorRef.current = { base: {}, rowIndex };
      rowRangeEndRef.current = rowIndex;
      rowSelectionDragBaseRef.current = {};
      rowSelectionDragModeRef.current = "add";
      setRowSelection({ [rowId]: true });
    },
    [clearCellSelectionState, setRowSelection],
  );

  useEffect(() => {
    if (previousSelectionScopeKeyRef.current === selectionScopeKey) {
      return;
    }

    previousSelectionScopeKeyRef.current = selectionScopeKey;
    resetSelectionInteractionState();

    if (hasRowSelection) {
      setRowSelection({});
    }
  }, [
    hasRowSelection,
    resetSelectionInteractionState,
    selectionScopeKey,
    setRowSelection,
  ]);

  useEffect(() => watchHeaderTooltipEscapes(), []);

  useEffect(() => {
    if (!hasAnySelection(selectionState) && !hasRowSelection) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableElement(document.activeElement)) {
        return;
      }

      if (event.key === "Escape") {
        // Escape that closes an open header tooltip (focused or hovered) only
        // closes the tooltip; the next one clears the selection as usual.
        if (isEscapeClosingHeaderTooltip(event)) {
          return;
        }

        clearAllSelections();
        event.preventDefault();
        return;
      }

      if (!event.shiftKey) {
        return;
      }

      if (!selectionStart || !selectionEnd) {
        return;
      }

      const { columnDelta, rowDelta } = getArrowSelectionDelta(event.key);

      if (columnDelta === 0 && rowDelta === 0) {
        return;
      }

      event.preventDefault();

      const nextRowIndex = clamp(
        selectionEnd.rowIndex + rowDelta,
        0,
        Math.max(0, rows.length - 1),
      );
      const nextColumnIndex = clamp(
        selectionEnd.columnIndex + columnDelta,
        0,
        Math.max(0, selectableColumnIds.length - 1),
      );
      const nextColumnId = selectableColumnIds[nextColumnIndex];

      if (!nextColumnId) {
        return;
      }

      onFocusedCellChange?.({
        columnId: nextColumnId,
        rowIndex: nextRowIndex + focusRowIndexOffset,
      });
      setCellSelection(selectionStart, {
        rowIndex: nextRowIndex,
        columnId: nextColumnId,
        columnIndex: nextColumnIndex,
      });
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    clearAllSelections,
    focusRowIndexOffset,
    hasRowSelection,
    onFocusedCellChange,
    selectionState,
    rows.length,
    selectableColumnIds,
    selectionEnd,
    selectionRange,
    selectionStart,
    setCellSelection,
  ]);

  useEffect(() => {
    resetSelectionInteractionState();
  }, [
    paginationState.pageIndex,
    paginationState.pageSize,
    resetSelectionInteractionState,
    selectableColumnsKey,
  ]);

  useEffect(() => {
    if (focusScrollContainerKey == null) {
      return;
    }

    const scrollContainer = tableRef.current?.parentElement;

    if (!(scrollContainer instanceof HTMLDivElement)) {
      return;
    }

    scrollContainer.focus({
      preventScroll: true,
    });
  }, [focusScrollContainerKey]);

  useEffect(() => {
    if (!focusedCell) {
      autoScrolledFocusedCellRef.current = null;
      return;
    }

    if (focusedCellsAreEqual(autoScrolledFocusedCellRef.current, focusedCell)) {
      return;
    }

    const tableElement = tableRef.current;
    const scrollContainer = tableElement?.parentElement;

    // Leave the focused cell unhandled while its prerequisites are missing
    // (no scroll container, unknown column, or a hidden/unmeasured grid), so
    // the auto-scroll still runs once column and layout readiness re-trigger
    // this effect.
    if (!(scrollContainer instanceof HTMLDivElement)) {
      return;
    }

    const focusedColumn = table.getColumn(focusedCell.columnId);

    if (!focusedColumn) {
      return;
    }

    if (scrollContainer.clientWidth <= 0) {
      return;
    }

    // Mark the focused cell as handled before scrolling so the auto-scroll
    // runs at most once per focused-cell change. Retrying while the focused
    // column is outside the virtualization window (its cell element is not
    // rendered) would re-apply the computed scrollLeft on every scroll update
    // and fight user-initiated scrolling.
    autoScrolledFocusedCellRef.current = focusedCell;

    const currentLeftPinnedWidth = table
      .getLeftVisibleLeafColumns()
      .reduce((total, column) => total + column.getSize(), 0);
    const currentRightPinnedWidth = table
      .getRightVisibleLeafColumns()
      .reduce((total, column) => total + column.getSize(), 0);
    const currentCenterViewportWidth = Math.max(
      0,
      scrollContainer.clientWidth -
        currentLeftPinnedWidth -
        currentRightPinnedWidth,
    );
    let nextScrollLeft: number | null = null;

    if (
      focusedColumn.getIsPinned() === false &&
      currentCenterViewportWidth > 0
    ) {
      const centerColumns = table.getCenterVisibleLeafColumns();
      const currentCenterScrollLeft = Math.max(0, scrollContainer.scrollLeft);
      const nextCenterScrollLeft = getFocusedCellScrollLeft({
        columnIds: centerColumns.map((column) => column.id),
        columnWidths: centerColumns.map((column) => column.getSize()),
        currentScrollLeft: currentCenterScrollLeft,
        focusedColumnId: focusedCell.columnId,
        viewportWidth: currentCenterViewportWidth,
      });
      nextScrollLeft = Math.max(0, nextCenterScrollLeft);

      if (Math.abs(nextScrollLeft - scrollContainer.scrollLeft) >= 1) {
        scrollContainer.scrollLeft = nextScrollLeft;
        scrollContainer.dispatchEvent(new Event("scroll"));
      }
    }

    // The focused column may be outside the rendered virtualization window.
    // Rows are never virtualized, so fall back to any rendered cell in the
    // focused row to keep the vertical scroll-into-view behavior.
    const focusedRowCells = Array.from(
      scrollContainer.querySelectorAll<HTMLElement>(
        `td[data-grid-visual-row-index="${focusedCell.rowIndex}"][data-grid-column-id]`,
      ),
    );
    const focusedCellElement =
      focusedRowCells.find(
        (cellElement) =>
          cellElement.dataset.gridColumnId === focusedCell.columnId,
      ) ?? focusedRowCells[0];

    if (!focusedCellElement) {
      return;
    }

    focusedCellElement.scrollIntoView(FOCUSED_CELL_SCROLL_OPTIONS);

    // Rows scroll underneath the sticky header, which scrollIntoView counts
    // as visible. Moving up (ArrowUp, or Shift+Tab wrapping to the row above)
    // can leave the cell under it, so lift it back below the header.
    const headerBottom = scrollContainer
      .querySelector("thead tr:last-child th")
      ?.getBoundingClientRect().bottom;

    if (headerBottom != null) {
      const coveredHeight =
        headerBottom - focusedCellElement.getBoundingClientRect().top;

      if (coveredHeight > 0) {
        scrollContainer.scrollTop -= coveredHeight;
      }
    }

    if (
      nextScrollLeft != null &&
      Math.abs(nextScrollLeft - scrollContainer.scrollLeft) >= 1
    ) {
      scrollContainer.scrollLeft = nextScrollLeft;
      scrollContainer.dispatchEvent(new Event("scroll"));
    }
    // centerVirtualizationInputsKey and viewportReadyTick re-trigger this
    // effect when columns or the grid layout become ready; neither changes on
    // plain scrolling, so user scrolling can never re-run the auto-scroll.
  }, [centerVirtualizationInputsKey, focusedCell, table, viewportReadyTick]);

  useEffect(() => {
    const tableElement = tableRef.current;
    const scrollContainer = tableElement?.parentElement;

    if (!scrollContainer) {
      return;
    }

    // Recompute synchronously on scroll. Scroll events already fire at most
    // once per frame, and deferring the window update behind an animation
    // frame plus a state update lets fast scrolling outrun the overscan area,
    // which shows up as blank columns and jumpy repaints.
    const handleViewportChange = () => {
      recomputeCenterColumnWindow();
    };

    handleViewportChange();
    scrollContainer.addEventListener("scroll", handleViewportChange, {
      passive: true,
    });
    window.addEventListener("resize", handleViewportChange);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(handleViewportChange);
      resizeObserver.observe(scrollContainer);
    }

    return () => {
      scrollContainer.removeEventListener("scroll", handleViewportChange);
      window.removeEventListener("resize", handleViewportChange);
      resizeObserver?.disconnect();
    };
  }, [columnDefinitionIdentityKey, recomputeCenterColumnWindow]);

  useEffect(() => {
    const tableElement = tableRef.current;
    const scrollContainer = tableElement?.parentElement;

    if (!scrollContainer || !infiniteScrollEnabled || !hasMoreInfiniteRows) {
      return;
    }

    const handleInfiniteScroll = () => {
      if (isFetching || isProcessing) {
        return;
      }

      const thresholdPx = getInfiniteScrollThresholdPx(
        scrollContainer.clientHeight,
      );
      const distanceFromBottom =
        scrollContainer.scrollHeight -
        (scrollContainer.scrollTop + scrollContainer.clientHeight);

      if (distanceFromBottom > thresholdPx) {
        return;
      }

      onLoadMoreRows?.();
    };

    scrollContainer.addEventListener("scroll", handleInfiniteScroll, {
      passive: true,
    });
    handleInfiniteScroll();

    return () => {
      scrollContainer.removeEventListener("scroll", handleInfiniteScroll);
    };
  }, [
    hasMoreInfiniteRows,
    infiniteScrollEnabled,
    isFetching,
    isProcessing,
    onLoadMoreRows,
  ]);

  const toCellCoordinate = useCallback(
    (rowIndex: number, columnId: string): GridCellCoordinate | null => {
      const columnIndex = columnIndexById.get(columnId);

      if (columnIndex == null) {
        return null;
      }

      return { columnId, columnIndex, rowIndex };
    },
    [columnIndexById],
  );

  // Like Excel: Cmd/Ctrl+A selects every cell once the grid is in use (a cell
  // has focus or something is selected). Otherwise the browser keeps it.
  useEffect(() => {
    const handleSelectAllKeyDown = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "a" ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }

      if (
        isEditableElement(document.activeElement) ||
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      ) {
        return;
      }

      if (
        !focusedCell &&
        !hasAnySelection(selectionState) &&
        !hasRowSelection
      ) {
        return;
      }

      const firstColumnId = selectableColumnIds[0];
      const lastColumnId = selectableColumnIds[selectableColumnIds.length - 1];

      if (rows.length === 0 || !firstColumnId || !lastColumnId) {
        return;
      }

      const start = toCellCoordinate(0, firstColumnId);
      const end = toCellCoordinate(rows.length - 1, lastColumnId);

      if (!start || !end) {
        return;
      }

      event.preventDefault();
      clearNativeTextSelection();

      if (hasRowSelection) {
        clearRowSelectionMode();
      }

      setCellSelection(start, end);
    };

    window.addEventListener("keydown", handleSelectAllKeyDown);

    return () => {
      window.removeEventListener("keydown", handleSelectAllKeyDown);
    };
  }, [
    clearRowSelectionMode,
    focusedCell,
    hasRowSelection,
    rows.length,
    selectableColumnIds,
    selectionState,
    setCellSelection,
    toCellCoordinate,
  ]);

  const selectRowsInRange = useCallback(
    (fromRowIndex: number, toRowIndex: number) => {
      const start = Math.min(fromRowIndex, toRowIndex);
      const end = Math.max(fromRowIndex, toRowIndex);
      const nextSelection: RowSelectionState = {
        ...rowSelectionDragBaseRef.current,
      };
      const rowModel = table.getRowModel().rows;
      const isRemoving = rowSelectionDragModeRef.current === "remove";

      for (let index = start; index <= end; index++) {
        const row = rowModel[index];

        if (!row) {
          continue;
        }

        if (isRemoving) {
          delete nextSelection[row.id];
        } else {
          nextSelection[row.id] = true;
        }
      }

      setRowSelection(nextSelection);
      // A drag also sets the Shift range: Shift+click and Shift+Up/Down carry
      // on from the drag's start and far end, keeping only the drag's base
      // (so rows a plain drag dropped stay dropped).
      rowRangeAnchorRef.current = {
        base: rowSelectionDragBaseRef.current,
        rowIndex: fromRowIndex,
      };
      rowRangeEndRef.current = toRowIndex;
    },
    [setRowSelection, table],
  );

  const selectAllRows = useCallback(() => {
    const nextSelection: RowSelectionState = {};

    for (const row of table.getRowModel().rows) {
      nextSelection[row.id] = true;
    }

    clearNativeTextSelection();
    resetSelectionInteractionState();
    setRowSelection(nextSelection);
  }, [resetSelectionInteractionState, setRowSelection, table]);

  const handleSelectAllRowsMouseDown = useCallback(
    (event: ReactMouseEvent<unknown>): void => {
      if (event.button !== 0) {
        return;
      }

      if (isGridInteractionSuppressionActive()) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      // Some or all rows selected: one click clears them. None: select all.
      if (selectedRowIds.length > 0) {
        clearRowSelectionMode();
        return;
      }

      selectAllRows();
    },
    [clearRowSelectionMode, selectAllRows, selectedRowIds.length],
  );

  // Like Excel: Shift+Space selects the focused cell's row, then Shift+Up and
  // Shift+Down move the far end of the row range (focus stays where the range
  // started). Adding Cmd/Ctrl jumps to the edge of the loaded data, for rows
  // and for cell ranges. Runs in the capture phase so the table view's own
  // Shift+Arrow cell selection doesn't also handle these keys.
  useEffect(() => {
    const handleKeyboardSelection = (event: KeyboardEvent) => {
      if (
        !event.shiftKey ||
        event.altKey ||
        isEditableElement(document.activeElement) ||
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      ) {
        return;
      }

      const toEdge = event.metaKey || event.ctrlKey;
      const rowModel = table.getRowModel().rows;

      if (event.key === " ") {
        if (toEdge || !focusedCell) {
          return;
        }

        const rowIndex = focusedCell.rowIndex - focusRowIndexOffset;
        const row = rowModel[rowIndex];

        if (!row) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();
        selectSingleRowMode({ rowId: row.id, rowIndex, drag: false });
        return;
      }

      const delta = getArrowSelectionDelta(event.key);

      if (delta.rowDelta === 0 && delta.columnDelta === 0) {
        return;
      }

      const rowAnchor = rowRangeAnchorRef.current;

      if (hasRowSelection) {
        if (!rowAnchor || delta.rowDelta === 0 || rowModel.length === 0) {
          return;
        }

        const currentEnd = rowRangeEndRef.current ?? rowAnchor.rowIndex;
        const nextEnd = toEdge
          ? delta.rowDelta > 0
            ? rowModel.length - 1
            : 0
          : clamp(currentEnd + delta.rowDelta, 0, rowModel.length - 1);
        const nextSelection: RowSelectionState = { ...rowAnchor.base };
        const start = Math.min(rowAnchor.rowIndex, nextEnd);
        const end = Math.max(rowAnchor.rowIndex, nextEnd);

        for (let index = start; index <= end; index++) {
          const row = rowModel[index];

          if (row) {
            nextSelection[row.id] = true;
          }
        }

        event.preventDefault();
        event.stopPropagation();
        rowRangeEndRef.current = nextEnd;
        setRowSelection(nextSelection);
        return;
      }

      // Plain Shift+Arrow on cells is handled elsewhere; only the jump here.
      if (!toEdge) {
        return;
      }

      const cellAnchor =
        selectionStart ??
        (focusedCell
          ? toCellCoordinate(
              focusedCell.rowIndex - focusRowIndexOffset,
              focusedCell.columnId,
            )
          : null);

      if (!cellAnchor || cellAnchor.rowIndex < 0 || rows.length === 0) {
        return;
      }

      const current = selectionEnd ?? cellAnchor;
      const nextRowIndex =
        delta.rowDelta === 0
          ? current.rowIndex
          : delta.rowDelta > 0
            ? rows.length - 1
            : 0;
      const nextColumnIndex =
        delta.columnDelta === 0
          ? current.columnIndex
          : delta.columnDelta > 0
            ? selectableColumnIds.length - 1
            : 0;
      const nextColumnId = selectableColumnIds[nextColumnIndex];

      if (!nextColumnId) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      clearNativeTextSelection();
      setCellSelection(cellAnchor, {
        columnId: nextColumnId,
        columnIndex: nextColumnIndex,
        rowIndex: nextRowIndex,
      });
      // Keep the moved-to edge in view, like plain Shift+Arrow does.
      onFocusedCellChange?.({
        columnId: nextColumnId,
        rowIndex: nextRowIndex + focusRowIndexOffset,
      });
    };

    window.addEventListener("keydown", handleKeyboardSelection, true);

    return () => {
      window.removeEventListener("keydown", handleKeyboardSelection, true);
    };
  }, [
    focusRowIndexOffset,
    focusedCell,
    hasRowSelection,
    onFocusedCellChange,
    rows.length,
    selectableColumnIds,
    selectionEnd,
    selectionStart,
    selectSingleRowMode,
    setCellSelection,
    setRowSelection,
    table,
    toCellCoordinate,
  ]);

  const handleRowSelectionMouseDown = useCallback(
    (
      event: ReactMouseEvent<unknown>,
      rowIndex: number,
      rowId: string,
    ): void => {
      const isPrimaryButton = event.button === 0;
      const isSecondaryButton = event.button === 2;

      if (!isPrimaryButton && !isSecondaryButton) {
        return;
      }

      if (isGridInteractionSuppressionActive()) {
        return;
      }

      if (isSecondaryButton) {
        event.stopPropagation();
        clearCellSelectionState();

        if (rowSelectionState[rowId] === true) {
          rowSelectionDragRef.current = false;
          rowSelectionAnchorRef.current = rowIndex;
          return;
        }

        selectSingleRowMode({ rowId, rowIndex, drag: false });
        return;
      }

      if (isPrimaryButton) {
        event.preventDefault();
      }
      event.stopPropagation();

      // Like Excel: Shift+click selects every row from the anchor to this
      // one. It replaces the previous Shift range but keeps rows picked
      // before the anchor was set.
      if (event.shiftKey) {
        clearNativeTextSelection();
        clearCellSelectionState();
        const anchor = rowRangeAnchorRef.current ?? { base: {}, rowIndex };
        const nextSelection: RowSelectionState = { ...anchor.base };
        const rowModel = table.getRowModel().rows;
        const start = Math.min(anchor.rowIndex, rowIndex);
        const end = Math.max(anchor.rowIndex, rowIndex);

        for (let index = start; index <= end; index++) {
          const row = rowModel[index];

          if (row) {
            nextSelection[row.id] = true;
          }
        }

        rowRangeAnchorRef.current = anchor;
        rowRangeEndRef.current = rowIndex;
        rowSelectionDragRef.current = false;
        rowSelectionDragBaseRef.current = {};
        setRowSelection(nextSelection);
        return;
      }

      // Cmd/Ctrl+click adds or removes just that row, like Excel, and a plain
      // click on a ticked row unticks it. A plain click on an unticked row
      // falls through to select only that row. A plain drag from any row
      // replaces the selection with the dragged range, like Excel.
      if (event.metaKey || event.ctrlKey || rowSelectionState[rowId] === true) {
        clearNativeTextSelection();
        clearCellSelectionState();
        const nextSelection = { ...rowSelectionState };

        const isAdding = nextSelection[rowId] !== true;

        if (isAdding) {
          nextSelection[rowId] = true;
        } else {
          delete nextSelection[rowId];
        }

        setRowSelection(nextSelection);
        rowSelectionAnchorRef.current = rowIndex;
        rowRangeAnchorRef.current = { base: nextSelection, rowIndex };
        rowRangeEndRef.current = rowIndex;
        const startsDrag = isPrimaryButton;
        rowSelectionDragRef.current = startsDrag;

        if (!event.metaKey && !event.ctrlKey) {
          // Plain press on a ticked row: releasing in place unticks it, but
          // dragging onto another row selects the dragged range instead and
          // replaces the selection, like Excel.
          rowSelectionDragModeRef.current = "add";
          rowSelectionDragBaseRef.current = {};
          return;
        }

        // Cmd/Ctrl+drag repeats the click over a range: a click that ticks a
        // row adds the range, a click that unticks one removes it.
        rowSelectionDragModeRef.current = isAdding ? "add" : "remove";
        rowSelectionDragBaseRef.current = startsDrag ? nextSelection : {};
        return;
      }

      selectSingleRowMode({ rowId, rowIndex, drag: isPrimaryButton });
    },
    [
      clearCellSelectionState,
      rowSelectionState,
      selectSingleRowMode,
      setRowSelection,
      table,
    ],
  );

  const handleRowSelectionMouseEnter = useCallback(
    (rowIndex: number): void => {
      if (!rowSelectionDragRef.current) {
        return;
      }

      const anchorRowIndex = rowSelectionAnchorRef.current;

      if (anchorRowIndex == null) {
        return;
      }

      selectRowsInRange(anchorRowIndex, rowIndex);
    },
    [selectRowsInRange],
  );

  const handleRowSelectionContextMenu = useCallback(
    (
      event: ReactMouseEvent<unknown>,
      rowIndex: number,
      rowId: string,
    ): void => {
      event.stopPropagation();
      clearCellSelectionState();

      if (rowSelectionState[rowId] === true) {
        rowSelectionDragRef.current = false;
        rowSelectionAnchorRef.current = rowIndex;
        return;
      }

      selectSingleRowMode({ rowId, rowIndex, drag: false });
    },
    [clearCellSelectionState, rowSelectionState, selectSingleRowMode],
  );

  function getCellShiftAnchor(): GridCellCoordinate | null {
    if (selectionStartRef.current) {
      return selectionStartRef.current;
    }

    if (!focusedCell) {
      return null;
    }

    const rowIndex = focusedCell.rowIndex - focusRowIndexOffset;

    // Staged (insert) rows sit above the grid rows; ranges only cover grid rows.
    return rowIndex < 0
      ? null
      : toCellCoordinate(rowIndex, focusedCell.columnId);
  }

  function handleCellMouseDown(
    event: ReactMouseEvent<unknown>,
    rowIndex: number,
    columnId: string,
  ) {
    if (event.button !== 0) {
      return;
    }

    if (isGridInteractionSuppressionActive()) {
      return;
    }

    if (hasRowSelection) {
      clearRowSelectionMode();
    }

    const coordinate = toCellCoordinate(rowIndex, columnId);

    if (!coordinate) {
      return;
    }

    // Like Excel: Shift+click selects the block from the active cell (the
    // start of the current selection, or else the focused cell) to here.
    const shiftAnchor = event.shiftKey ? getCellShiftAnchor() : null;

    if (shiftAnchor) {
      clearNativeTextSelection();
      setCellSelection(shiftAnchor, coordinate);
      pointerSelectionRef.current = {
        anchor: coordinate,
        base: shiftAnchor,
        cellSelectionMode: true,
      };
      return;
    }

    // A plain click outside the current range clears the range, so the
    // clicked cell is only focused again. Clearing here, not in the cell's
    // click handler, keeps the old range from surviving when the browser never
    // fires that click (PRS-1263), which made a paste land in cells the user
    // had already clicked away from. A click inside the range keeps it.
    if (
      selectionRange != null &&
      !isCellInRange({
        columnIndex: coordinate.columnIndex,
        range: selectionRange,
        rowIndex,
      })
    ) {
      clearCellSelectionState();
    }

    pointerSelectionRef.current = {
      anchor: coordinate,
      base: coordinate,
      cellSelectionMode: false,
    };
  }

  const updateSelectionFromPointer = useCallback(
    (rowIndex: number, columnId: string) => {
      const pointerSelection = pointerSelectionRef.current;

      if (!pointerSelection) {
        return;
      }

      const coordinate = toCellCoordinate(rowIndex, columnId);

      if (!coordinate) {
        return;
      }

      if (!pointerSelection.cellSelectionMode) {
        if (isSameCoordinate(pointerSelection.anchor, coordinate)) {
          return;
        }

        pointerSelection.cellSelectionMode = true;
        clearNativeTextSelection();
        setCellSelection(pointerSelection.base, coordinate);
        return;
      }

      setCellSelection(pointerSelection.base, coordinate);
    },
    [setCellSelection, toCellCoordinate],
  );

  const toCellCoordinateFromTarget = useCallback(
    (target: Element | null): GridCellCoordinate | null => {
      if (!(target instanceof Element)) {
        return null;
      }

      const cell = target.closest<HTMLElement>(
        "td[data-grid-row-index][data-grid-column-id]",
      );

      if (!cell) {
        return null;
      }

      const rowIndex = Number(cell.dataset.gridRowIndex);
      const columnId = cell.dataset.gridColumnId;

      if (!Number.isInteger(rowIndex) || !columnId) {
        return null;
      }

      return toCellCoordinate(rowIndex, columnId);
    },
    [toCellCoordinate],
  );

  function handleCellMouseEnter(rowIndex: number, columnId: string) {
    updateSelectionFromPointer(rowIndex, columnId);
  }

  useEffect(() => {
    const handleMouseMove = (event: MouseEvent) => {
      if ((event.buttons & 1) !== 1) {
        return;
      }

      if (!pointerSelectionRef.current && !rowSelectionDragRef.current) {
        return;
      }

      const target = document.elementFromPoint(event.clientX, event.clientY);
      const coordinate = toCellCoordinateFromTarget(target);

      if (!coordinate) {
        return;
      }

      if (rowSelectionDragRef.current) {
        handleRowSelectionMouseEnter(coordinate.rowIndex);
      }

      if (!pointerSelectionRef.current) {
        return;
      }

      updateSelectionFromPointer(coordinate.rowIndex, coordinate.columnId);
    };

    window.addEventListener("mousemove", handleMouseMove);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
    };
  }, [
    handleRowSelectionMouseEnter,
    toCellCoordinateFromTarget,
    updateSelectionFromPointer,
  ]);

  function renderHeaderCell(
    header: ReactTableHeaderModel<Record<string, unknown>, unknown>,
  ): ReactNode {
    if (typeof header.column.columnDef.header !== "function") {
      return null;
    }

    const headerPinningStyles = getColumnPinningStyles(header.column, "header");
    const headerAnimation =
      layoutAnimationState?.deltas[`header:${header.column.id}`];
    const headerStyle = {
      ...headerPinningStyles.style,
      ...(headerAnimation
        ? {
            "--ps-pinning-translate-x":
              layoutAnimationState.phase === "from"
                ? `${headerAnimation.x}px`
                : "0px",
            "--ps-pinning-translate-y":
              layoutAnimationState.phase === "from"
                ? `${headerAnimation.y}px`
                : "0px",
          }
        : null),
    } as CSSProperties;
    const isRowSelectorHeader = header.column.id === ROW_SELECTOR_COLUMN_ID;
    const renderHeader = header.column.columnDef.header(
      header.getContext(),
    ) as GridCellRender;

    return (
      <GridCellRenderer
        key={header.id}
        render={renderHeader}
        {...headerPinningStyles}
        className={cn(
          headerPinningStyles.className,
          header.column.id === ROW_SELECTOR_COLUMN_ID && "cursor-pointer",
        )}
        data-pinning-animating={
          headerAnimation ? layoutAnimationState.phase : undefined
        }
        data-grid-header-id={header.id}
        data-grid-header-column-id={header.column.id}
        style={headerStyle}
        onMouseDown={(event) => {
          if (header.column.id !== ROW_SELECTOR_COLUMN_ID) {
            return;
          }

          handleSelectAllRowsMouseDown(event);
        }}
      >
        {isRowSelectorHeader ? (
          <RowSelectionMarker checked={headerSelectionState} />
        ) : undefined}
      </GridCellRenderer>
    );
  }

  function renderGridCell(args: {
    cell: ReactTableCellModel<Record<string, unknown>, unknown>;
    row: ReactTableRowModel<Record<string, unknown>>;
    rowIndex: number;
  }): ReactNode {
    const { cell, row, rowIndex } = args;

    if (typeof cell.column.columnDef.cell !== "function") {
      return null;
    }

    const renderCell = cell.column.columnDef.cell(
      cell.getContext(),
    ) as GridCellRender;
    const pinningStyles = getColumnPinningStyles(cell.column, "cell");
    const cellAnimation =
      layoutAnimationState?.deltas[`cell:${rowIndex}:${cell.column.id}`];
    const cellStyle = {
      ...pinningStyles.style,
      ...(cellAnimation
        ? {
            "--ps-pinning-translate-x":
              layoutAnimationState.phase === "from"
                ? `${cellAnimation.x}px`
                : "0px",
            "--ps-pinning-translate-y":
              layoutAnimationState.phase === "from"
                ? `${cellAnimation.y}px`
                : "0px",
          }
        : null),
    } as CSSProperties;
    const isRowSelectorCell = cell.column.id === ROW_SELECTOR_COLUMN_ID;
    const isRowSelected = row.getIsSelected();
    const columnIndex = columnIndexById.get(cell.column.id);
    const visualRowIndex = rowIndex + focusRowIndexOffset;
    const isSelected =
      selectionRange != null &&
      columnIndex != null &&
      isCellInRange({
        columnIndex,
        range: selectionRange,
        rowIndex,
      });
    const isFocused =
      focusedCell?.rowIndex === visualRowIndex &&
      focusedCell.columnId === cell.column.id;

    return (
      <GridCellRenderer
        key={cell.id}
        render={renderCell}
        {...pinningStyles}
        className={cn(
          pinningStyles.className,
          isRowSelectorCell &&
            "group-odd:bg-table-cell-odd group-even:bg-table-cell-even",
          isRowSelected &&
            "group-odd:!bg-table-row-selected-odd group-even:!bg-table-row-selected-even",
          // Like row selection: a tint only, no borders.
          isSelected && "!bg-primary/15",
          isFocused &&
            "relative z-0 before:pointer-events-none before:absolute before:inset-0 before:border before:border-sky-300 before:content-['']",
        )}
        data-grid-column-id={cell.column.id}
        data-grid-row-index={rowIndex}
        data-grid-visual-row-index={visualRowIndex}
        data-grid-cell-context-target="true"
        data-pinning-animating={
          cellAnimation ? layoutAnimationState.phase : undefined
        }
        data-focused={isFocused || undefined}
        data-row-select-cell={isRowSelectorCell || undefined}
        data-selected={isSelected || undefined}
        style={cellStyle}
        withContextMenu={false}
        onMouseDown={(event) => {
          // Shift+click extends the selection and, like Excel, keeps focus on
          // the cell it started from.
          const extendsSelection =
            event.shiftKey &&
            event.button === 0 &&
            getCellShiftAnchor() != null;

          if (!isRowSelectorCell && !extendsSelection) {
            onFocusedCellChange?.({
              columnId: cell.column.id,
              rowIndex: visualRowIndex,
            });
          }

          return isRowSelectorCell
            ? handleRowSelectionMouseDown(event, rowIndex, row.id)
            : handleCellMouseDown(event, rowIndex, cell.column.id);
        }}
        onMouseEnter={() =>
          isRowSelectorCell
            ? handleRowSelectionMouseEnter(rowIndex)
            : handleCellMouseEnter(rowIndex, cell.column.id)
        }
        onContextMenu={(event) => {
          if (!isRowSelectorCell) {
            return;
          }

          handleRowSelectionContextMenu(event, rowIndex, row.id);
        }}
        onClick={(event) => {
          if (isRowSelectorCell || event.shiftKey) {
            return;
          }

          if (isSelected) {
            return;
          }

          clearCellSelectionState();
        }}
      >
        {isRowSelectorCell ? (
          <RowSelectionMarker
            checked={isRowSelected}
            spokenLabel={isRowSelected ? "Selected" : "Not selected"}
          />
        ) : undefined}
      </GridCellRenderer>
    );
  }

  const getContextMenuCopy = useCallback((): {
    cellCount: number;
    text: string | null;
  } => {
    const nothing = { cellCount: 0, text: null };

    if (!contextMenuTarget) {
      return nothing;
    }

    const { columnId, rowIndex } = contextMenuTarget;
    const row = table.getRowModel().rows[rowIndex];

    if (!row) {
      return nothing;
    }

    const isRowSelectorCell = columnId === ROW_SELECTOR_COLUMN_ID;
    const isRowSelected = row.getIsSelected();
    const columnIndex = columnIndexById.get(columnId);
    const isSelected =
      selectionRange != null &&
      columnIndex != null &&
      isCellInRange({
        columnIndex,
        range: selectionRange,
        rowIndex,
      });

    if (hasRowSelection && isRowSelected) {
      return {
        cellCount: getSelectedRowCellCount(),
        text: getSelectedRowClipboardText(),
      };
    }

    if (isRowSelectorCell) {
      return {
        cellCount: selectableColumnIds.length,
        text: getRowClipboardText(rowIndex),
      };
    }

    if (isSelected) {
      const selectedText = getSelectedClipboardText();
      if (selectedText != null) {
        return {
          cellCount: getRangeCellCount({
            columnCount: selectableColumnIds.length,
            range: selectionRange,
            rowCount: rows.length,
          }),
          text: selectedText,
        };
      }
    }

    if (columnIndex == null) {
      return nothing;
    }

    return {
      cellCount: 1,
      text: getSingleCellClipboardText(rowIndex, columnIndex),
    };
  }, [
    columnIndexById,
    contextMenuTarget,
    getRowClipboardText,
    getSelectedClipboardText,
    getSelectedRowCellCount,
    getSelectedRowClipboardText,
    getSingleCellClipboardText,
    hasRowSelection,
    rows.length,
    selectableColumnIds.length,
    selectionRange,
    table,
  ]);

  const handleGridContextMenuCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target instanceof Element ? event.target : null;
      const cell = target?.closest<HTMLElement>(
        "td[data-grid-row-index][data-grid-column-id][data-grid-cell-context-target='true']",
      );

      if (!cell) {
        setContextMenuTarget(null);
        return;
      }

      const rowIndex = Number(cell.dataset.gridRowIndex);
      const columnId = cell.dataset.gridColumnId;

      if (!Number.isInteger(rowIndex) || !columnId) {
        setContextMenuTarget(null);
        return;
      }

      setContextMenuTarget({ columnId, rowIndex });
    },
    [],
  );

  const handleContextMenuCopyAction = useCallback(() => {
    setGridInteractionSuppressionWindow();
    const { cellCount, text: copyText } = getContextMenuCopy();

    if (copyText == null) {
      return;
    }

    const cellSelector = contextMenuTarget
      ? `td[data-grid-row-index="${contextMenuTarget.rowIndex}"][data-grid-column-id="${CSS.escape(contextMenuTarget.columnId)}"]`
      : null;

    void navigator.clipboard
      .writeText(copyText)
      .then(() => {
        showCopyFeedback(cellSelector, getCopyFeedbackLabel(cellCount), true);
      })
      .catch((error) => {
        console.error("Failed to copy to clipboard:", error);
        showCopyFeedback(cellSelector, "Couldn't copy", false);
      });
  }, [contextMenuTarget, getContextMenuCopy, showCopyFeedback]);

  return (
    <>
      <div
        data-studio="content"
        ref={gridContentRef}
        className="flex-1 w-0 h-0 min-h-0 min-w-full flex flex-col relative bg-background/50"
      >
        <DataGridCopyFeedback
          containerRef={gridContentRef}
          feedback={copyFeedback}
        />
        <span
          aria-live="polite"
          className="sr-only"
          data-row-selection-status
          role="status"
        >
          {rowSelectionAnnouncement}
        </span>
        <div>
          {displayLoader && (
            <DataGridLoadingBar className="absolute -top-px left-0 right-0" />
          )}
        </div>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              className="flex min-h-0 flex-1 flex-col"
              onContextMenuCapture={handleGridContextMenuCapture}
            >
              <DndContext
                collisionDetection={closestCenter}
                sensors={sensors}
                onDragCancel={handleDragCancel}
                onDragEnd={handleDragEnd}
                onDragMove={handleDragMove}
                onDragOver={handleDragOver}
                onDragStart={handleDragStart}
              >
                <Table
                  containerProps={{
                    "aria-label": "Table grid",
                    className:
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25",
                    "data-grid-scroll-container": "true",
                    style: {
                      containerType: "inline-size",
                    },
                    tabIndex: 0,
                  }}
                  ref={tableRef}
                  className="table-fixed border-separate border-spacing-0 box-border bg-background/50"
                  style={{
                    minWidth: "100%",
                    width: gridTableWidth,
                  }}
                >
                  <TableHeader>
                    {getBeforeHeaderRows?.(table)}
                    {table.getHeaderGroups().map((headerGroup) => {
                      const leftHeaders = headerGroup.headers.filter(
                        (header) => header.column.getIsPinned() === "left",
                      );
                      const centerHeaders = headerGroup.headers.filter(
                        (header) => header.column.getIsPinned() === false,
                      );
                      const rightHeaders = headerGroup.headers.filter(
                        (header) => header.column.getIsPinned() === "right",
                      );
                      const visibleCenterHeaders =
                        getVirtualizedCenterSlice(centerHeaders);
                      const sortableLeftHeaderIds = leftHeaders
                        .filter(
                          (header) =>
                            header.column.id !== ROW_SELECTOR_COLUMN_ID,
                        )
                        .map((header) => header.id);
                      const sortableCenterHeaderIds = visibleCenterHeaders.map(
                        (header) => header.id,
                      );
                      const sortableRightHeaderIds = rightHeaders.map(
                        (header) => header.id,
                      );

                      return (
                        <TableRow key={headerGroup.id}>
                          <SortableContext
                            items={sortableLeftHeaderIds}
                            strategy={horizontalListSortingStrategy}
                          >
                            {leftHeaders.map(renderHeaderCell)}
                          </SortableContext>
                          {centerColumnWindow.hiddenStartWidth > 0 &&
                            centerHeaders.length > 0 && (
                              <TableHead
                                key={`${headerGroup.id}-virtual-start`}
                                aria-hidden="true"
                                className="p-0 border-r border-b border-table-border bg-table-head pointer-events-none"
                                style={{
                                  minWidth: `${centerColumnWindow.hiddenStartWidth}px`,
                                  width: `${centerColumnWindow.hiddenStartWidth}px`,
                                }}
                              />
                            )}
                          <SortableContext
                            items={sortableCenterHeaderIds}
                            strategy={horizontalListSortingStrategy}
                          >
                            {visibleCenterHeaders.map(renderHeaderCell)}
                          </SortableContext>
                          {centerColumnWindow.hiddenEndWidth > 0 &&
                            centerHeaders.length > 0 && (
                              <TableHead
                                key={`${headerGroup.id}-virtual-end`}
                                aria-hidden="true"
                                className="p-0 border-r border-b border-table-border bg-table-head pointer-events-none"
                                style={{
                                  minWidth: `${centerColumnWindow.hiddenEndWidth}px`,
                                  width: `${centerColumnWindow.hiddenEndWidth}px`,
                                }}
                              />
                            )}
                          <SortableContext
                            items={sortableRightHeaderIds}
                            strategy={horizontalListSortingStrategy}
                          >
                            {rightHeaders.map(renderHeaderCell)}
                          </SortableContext>
                        </TableRow>
                      );
                    })}
                  </TableHeader>
                  <TableBody>
                    {getBeforeRows?.(table)}
                    {table.getRowModel().rows?.length ? (
                      table.getRowModel().rows.map((row, rowIndex) => {
                        const leftCells = row.getLeftVisibleCells();
                        const centerCells = row.getCenterVisibleCells();
                        const rightCells = row.getRightVisibleCells();
                        const visibleCenterCells =
                          getVirtualizedCenterSlice(centerCells);

                        return (
                          <TableRow
                            key={row.id}
                            data-row-selected={row.getIsSelected() || undefined}
                            className={cn(
                              "bg-table-row group",
                              "odd:bg-table-cell-odd even:bg-table-cell-even/50",
                            )}
                          >
                            {leftCells.map((cell) =>
                              renderGridCell({ cell, row, rowIndex }),
                            )}
                            {centerColumnWindow.hiddenStartWidth > 0 &&
                              centerCells.length > 0 && (
                                <TableCell
                                  key={`${row.id}-virtual-start`}
                                  aria-hidden="true"
                                  className="relative z-0 p-0 border-r border-b border-table-border pointer-events-none group-odd:!bg-table-cell-odd group-even:!bg-table-cell-even"
                                  style={{
                                    minWidth: `${centerColumnWindow.hiddenStartWidth}px`,
                                    width: `${centerColumnWindow.hiddenStartWidth}px`,
                                  }}
                                />
                              )}
                            {visibleCenterCells.map((cell) =>
                              renderGridCell({ cell, row, rowIndex }),
                            )}
                            {centerColumnWindow.hiddenEndWidth > 0 &&
                              centerCells.length > 0 && (
                                <TableCell
                                  key={`${row.id}-virtual-end`}
                                  aria-hidden="true"
                                  className="relative z-0 p-0 border-r border-b border-table-border pointer-events-none group-odd:!bg-table-cell-odd group-even:!bg-table-cell-even"
                                  style={{
                                    minWidth: `${centerColumnWindow.hiddenEndWidth}px`,
                                    width: `${centerColumnWindow.hiddenEndWidth}px`,
                                  }}
                                />
                              )}
                            {rightCells.map((cell) =>
                              renderGridCell({ cell, row, rowIndex }),
                            )}
                          </TableRow>
                        );
                      })
                    ) : (
                      <TableRow>
                        <TableCell
                          colSpan={columnDefs.length}
                          className="h-24 text-left p-(--studio-cell-spacing)"
                        >
                          {isFetching && (
                            <div className="flex flex-col gap-2">
                              <Skeleton className="h-4 w-full" />
                              <Skeleton className="h-4 w-4/5" />
                              <Skeleton className="h-4 w-2/3" />
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
                <DragOverlay dropAnimation={null}>
                  {activeColumnDragState ? (
                    <div
                      className="pointer-events-none flex h-10 items-center border border-table-border bg-background px-2 font-mono text-xs text-foreground/90 shadow-md"
                      style={{
                        minWidth: `${activeColumnDragState.width}px`,
                        width: `${activeColumnDragState.width}px`,
                      }}
                    >
                      <span className="truncate">
                        {activeColumnDragState.columnId}
                      </span>
                    </div>
                  ) : null}
                </DragOverlay>
              </DndContext>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem
              disabled={contextMenuTarget === null}
              onPointerDown={() => setGridInteractionSuppressionWindow()}
              onSelect={(event) => {
                if (contextMenuTarget === null) {
                  event.preventDefault();
                  return;
                }

                handleContextMenuCopyAction();
              }}
            >
              Copy
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        {pageCount == null ? null : (
          <DataGridPagination
            controlsDisabled={areRowsInViewActionsLocked}
            infiniteScrollEnabled={infiniteScrollEnabled}
            onBlockedInteraction={onBlockedRowsInViewAction}
            onInfiniteScrollEnabledChange={onInfiniteScrollEnabledChange}
            table={table}
            totalRowCount={totalRowCount}
            variant="numeric"
          />
        )}

        <AnimatePresence mode="wait">
          {table.getRowModel().rows?.length === 0 &&
            !isFetching &&
            !isProcessing && (
              <motion.div
                className="flex items-center justify-center absolute -inset-0 pointer-events-none"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              >
                <div className="flex flex-col gap-1 text-center">
                  <div className="text-sm text-muted-foreground">
                    No results found
                  </div>
                  <div className="text-xs text-muted-foreground">
                    It doesn&apos;t look like you have any data in this table.
                  </div>
                </div>
              </motion.div>
            )}
        </AnimatePresence>
      </div>
    </>
  );
}

function toSortingState(from: SortOrderItem[] | undefined): SortingState {
  return (
    from?.map((item) => ({
      id: item.column,
      desc: item.direction === "desc",
    })) || []
  );
}

function toSortOrderItems(from: SortingState): SortOrderItem[] {
  return from.map((item) => ({
    column: item.id,
    direction: item.desc ? "desc" : "asc",
  }));
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  const tagName = target.tagName.toLowerCase();

  if (tagName === "input" || tagName === "textarea" || tagName === "select") {
    return true;
  }

  return target.isContentEditable;
}

/**
 * Keyboard focus is in the grid, or on no control at all (the page itself).
 */
function isKeyboardFocusInGridOrNowhere(): boolean {
  const activeElement = document.activeElement;

  return (
    activeElement == null ||
    activeElement === document.body ||
    isKeyboardFocusInGrid()
  );
}

function hasNativeTextSelection(): boolean {
  const selection = window.getSelection();

  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return false;
  }

  return selection.toString().trim().length > 0;
}

/**
 * Like `hasNativeTextSelection()`, but counts whitespace-only selections too.
 */
function hasAnyNativeTextSelection(): boolean {
  const selection = window.getSelection();

  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return false;
  }

  return selection.toString().length > 0;
}

function clearNativeTextSelection(): void {
  const selection = window.getSelection();

  if (!selection || selection.rangeCount === 0) {
    return;
  }

  selection.removeAllRanges();
}

function isSameCoordinate(
  left: GridCellCoordinate,
  right: GridCellCoordinate,
): boolean {
  return (
    left.rowIndex === right.rowIndex && left.columnIndex === right.columnIndex
  );
}

function getArrowSelectionDelta(key: string): {
  rowDelta: number;
  columnDelta: number;
} {
  switch (key) {
    case "ArrowUp":
      return { rowDelta: -1, columnDelta: 0 };
    case "ArrowDown":
      return { rowDelta: 1, columnDelta: 0 };
    case "ArrowLeft":
      return { rowDelta: 0, columnDelta: -1 };
    case "ArrowRight":
      return { rowDelta: 0, columnDelta: 1 };
    default:
      return { rowDelta: 0, columnDelta: 0 };
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Non-colour marker for row selection (#1488). It is decorative: the selector
 * cell owns the pointer interaction, so the checkbox never takes focus or clicks.
 * Unselected rows show an empty box only while the selector cell is hovered.
 */
function RowSelectionMarker(props: {
  checked: boolean | "indeterminate";
  /** Text screen readers read for this cell, e.g. "Selected". */
  spokenLabel?: string;
}) {
  const { checked, spokenLabel } = props;
  const isMarked = checked !== false;

  return (
    <span className="pointer-events-none flex h-full w-full items-center justify-center">
      {spokenLabel ? <span className="sr-only">{spokenLabel}</span> : null}
      <Checkbox
        aria-hidden="true"
        checked={checked}
        className={cn(
          // Quiet marker: a faint outline as the hover hint, and a bare muted tick
          // (no fill, no outline) once the row is selected.
          "border-muted-foreground/40 shadow-none data-[state=checked]:border-transparent data-[state=checked]:bg-transparent data-[state=checked]:text-muted-foreground data-[state=indeterminate]:border-transparent data-[state=indeterminate]:bg-transparent data-[state=indeterminate]:text-muted-foreground",
          !isMarked && "opacity-0 group-hover:opacity-60",
        )}
        tabIndex={-1}
      />
    </span>
  );
}

type GridCellRender = (props: Omit<CellProps, "ref">) => ReactNode;

/**
 * Column defs return a fresh render function on every grid render. Mounting
 * that function as a component would give React a new component type each
 * time and remount every cell (and its context menu) on each selection or
 * focus change. This stable wrapper calls it as a plain render function, so
 * React reconciles the returned `Cell` / `TableHead` in place instead.
 * Column render functions must therefore not call hooks.
 */
function GridCellRenderer(
  props: Omit<CellProps, "ref"> & { render: GridCellRender },
) {
  const { render, ...cellProps } = props;

  return render(cellProps);
}
