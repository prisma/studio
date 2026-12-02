import { useIsMutating } from "@tanstack/react-query";
import { type ColumnDef, type ColumnPinningState } from "@tanstack/react-table";
import {
  Check,
  ChevronDown,
  Columns3Cog,
  Copy,
  History,
  Plus,
  RefreshCw,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { isDeepEqual } from "remeda";
import { toast } from "sonner";

import type { Adapter, Column, FilterGroup } from "../../../../data/adapter";
import { createSqlEditorSchemaFromIntrospection } from "../../../../data/sql-editor-schema";
import type { BigIntString, NumericString } from "../../../../data/type-utils";
import { coerceToValue } from "../../../../lib/conversionUtils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../../components/ui/alert-dialog";
import { Button, type ButtonProps } from "../../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu";
import { TableHead } from "../../../components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../../components/ui/tooltip";
import { useActiveTableInsert } from "../../../hooks/use-active-table-insert";
import { useActiveTableQuery } from "../../../hooks/use-active-table-query";
import { useActiveTableUpdateMany } from "../../../hooks/use-active-table-update-many";
import { useColumnPinning } from "../../../hooks/use-column-pinning";
import { useFiltering } from "../../../hooks/use-filtering";
import { useIntrospection } from "../../../hooks/use-introspection";
import { useIsInserting } from "../../../hooks/use-is-inserting";
import { useNavigation } from "../../../hooks/use-navigation";
import { usePagination } from "../../../hooks/use-pagination";
import { useSelection } from "../../../hooks/use-selection";
import { useSorting } from "../../../hooks/use-sorting";
import { useStreams } from "../../../hooks/use-streams";
import { useTableReload } from "../../../hooks/use-table-reload";
import { useTableUiState } from "../../../hooks/use-table-ui-state";
import { useUiState } from "../../../hooks/use-ui-state";
import { getQueryPreview } from "../../../hooks/utils/get-query-preview";
import { randomUUID } from "../../../lib/random-uuid";
import { cn } from "../../../lib/utils";
import {
  Cell,
  type CellProps,
  focusedCellClassName,
  focusedStagedCellClassName,
  stagedCellClassName,
} from "../../cell/Cell";
import { getCell } from "../../cell/get-cell";
import { Link, RelationLink } from "../../cell/Link";
import { WriteableCell } from "../../cell/WriteableCell";
import { useRegisterCommandPaletteActions } from "../../CommandPalette";
import { type TableUiState, useStudio } from "../../context";
import type {
  GridCellCoordinate,
  GridPasteChange,
} from "../../grid/cell-selection";
import { DataGrid } from "../../grid/DataGrid";
import { DataGridDraggableHeaderCell } from "../../grid/DataGridDraggableHeaderCell";
import { DataGridHeader } from "../../grid/DataGridHeader";
import {
  clampFocusedCell,
  focusedCellsAreEqual,
  type GridFocusedCell,
  moveFocusedCell,
} from "../../grid/focused-cell";
import {
  getCellSelectionAnchor,
  getCellSelectionRange,
  GRID_SELECTION_MACHINE_INITIAL_STATE,
  type GridSelectionMachineState,
  transitionGridSelectionMachine,
} from "../../grid/selection-state-machine";
import { ExpandableSearchControl } from "../../input/ExpandableSearchControl";
import {
  type CellEditNavigationDirection,
  getInput,
} from "../../input/get-input";
import { IntrospectionStatusNotice } from "../../IntrospectionStatusNotice";
import {
  TABLE_GRID_FOCUS_REQUEST_UI_STATE_KEY,
  type TableGridFocusRequestUiState,
} from "../../navigation-ui-state";
import { StudioHeader } from "../../StudioHeader";
import { ViewProps } from "../View";
import { createActiveTableCommandPaletteActions } from "./active-table-command-actions";
import {
  type BackRelationColumnMeta,
  getBackRelationColumns,
} from "./back-relation-columns";
import { bindPasteChanges, type BoundPasteChange } from "./bind-paste-changes";
import {
  getNextInfinitePageRowTarget,
  INFINITE_SCROLL_BATCH_SIZE,
  resolveVisibleTableWindow,
} from "./infinite-scroll";
import {
  InlineTableFilterAddButton,
  InlineTableFiltersHeaderRow,
} from "./InlineTableFilters";
import {
  buildCellSelectionExportTable,
  buildRowSelectionExportTable,
  buildSelectionExportFilename,
  downloadSelectionExport,
  type SelectionExportFormat,
  serializeSelectionExport,
} from "./selection-export";
import { StagedRows } from "./StagedRows";
import { applyAiTableFilterRequest } from "./table-ai-filter";
import { useActiveTableRowSearch } from "./use-active-table-row-search";
import { usePasteConfirmation } from "./use-paste-confirmation";

const FOCUSED_CELL_REPEAT_DELAY_MS = 50;

export function ActiveTableView(_props: ViewProps) {
  const isMutating = Boolean(useIsMutating());
  const { adapter, hasAiFilter, requestLlm } = useStudio();
  const {
    metadata: { activeTable },
    createUrl,
    searchParam,
    setPageIndexParam,
    setSearchParam,
  } = useNavigation();
  const supportsFullTableSearch =
    adapter.capabilities?.fullTableSearch === true;
  const selectionScopeKey = activeTable
    ? `${activeTable.schema}.${activeTable.name}`
    : undefined;
  const { pinnedColumnIds, setPinnedColumnIds } = useColumnPinning();
  const searchTerm = searchParam ?? "";
  const activeRowSearchTerm = supportsFullTableSearch ? searchTerm : "";
  const { sortingState, setSortingState } = useSorting();
  const {
    isInfiniteScrollEnabled,
    paginationState,
    setInfiniteScrollEnabled,
    setPaginationState,
  } = usePagination();
  const [loadedInfinitePageCount, setLoadedInfinitePageCount] = useState(1);
  const {
    appliedFilter,
    editingFilter,
    setEditingFilter,
    applyEditingFilter,
    totalEditingFilters,
  } = useFiltering(activeTable?.columns);
  const infiniteScrollResetKey = useMemo(
    () =>
      getInfiniteScrollResetKey({
        activeRowSearchTerm,
        filter: appliedFilter,
        pageSize: isInfiniteScrollEnabled
          ? INFINITE_SCROLL_BATCH_SIZE
          : paginationState.pageSize,
        selectionScopeKey,
        sortingState,
      }),
    [
      activeRowSearchTerm,
      appliedFilter,
      isInfiniteScrollEnabled,
      paginationState.pageSize,
      selectionScopeKey,
      sortingState,
    ],
  );

  const {
    data: introspection,
    isRefetching: isIntrospectionRefetching,
    refreshSchema,
    refetch: refetchIntrospection,
  } = useIntrospection();
  const sqlEditorSchema = useMemo(() => {
    return createSqlEditorSchemaFromIntrospection({
      defaultSchema: adapter.defaultSchema,
      dialect: adapter.capabilities?.sqlDialect ?? "postgresql",
      introspection,
    });
  }, [adapter.capabilities?.sqlDialect, adapter.defaultSchema, introspection]);
  const sqlFilterLint = useMemo(() => {
    if (
      !adapter.capabilities?.sqlEditorLint ||
      !adapterSupportsSqlLint(adapter)
    ) {
      return null;
    }

    return {
      dialect: sqlEditorSchema.dialect,
      lintSql: (
        details: Parameters<typeof adapter.sqlLint>[0],
        options: Parameters<typeof adapter.sqlLint>[1],
      ) => adapter.sqlLint(details, options),
      schemaVersion: sqlEditorSchema.version,
    };
  }, [adapter, sqlEditorSchema.dialect, sqlEditorSchema.version]);
  // Single source of truth for the active table query scope — with infinite
  // scroll enabled that is the grown `pageIndex: 0` window, not the paginated
  // page. The row mutation hooks (update/insert/delete) receive the visible
  // window's query props derived from this below, so they always target the
  // rows collection the grid displays.
  const activeTableQueryProps = useMemo(
    () => ({
      pageIndex: isInfiniteScrollEnabled ? 0 : paginationState.pageIndex,
      pageSize: isInfiniteScrollEnabled
        ? INFINITE_SCROLL_BATCH_SIZE * loadedInfinitePageCount
        : paginationState.pageSize,
      sortOrder: sortingState,
      filter: appliedFilter,
      searchScope: supportsFullTableSearch
        ? ("row" as const)
        : ("table" as const),
      searchTerm: activeRowSearchTerm,
    }),
    [
      activeRowSearchTerm,
      appliedFilter,
      isInfiniteScrollEnabled,
      loadedInfinitePageCount,
      paginationState.pageIndex,
      paginationState.pageSize,
      sortingState,
      supportsFullTableSearch,
    ],
  );
  const {
    data,
    isFetching,
    queryScopeKey,
    refetch: refetchActiveTable,
  } = useActiveTableQuery(activeTableQueryProps);
  const [stableInfiniteData, setStableInfiniteData] = useState<{
    data: NonNullable<typeof data>;
    key: string;
    queryProps: typeof activeTableQueryProps;
  } | null>(null);
  // The visible window pairs the displayed rows with the query props of the
  // scope they were loaded from. While a grown infinite-scroll window is
  // fetching, both stay pinned to the previous settled window and swap over
  // atomically once the grown query finishes, so saving or deleting during
  // the transition still targets the collection holding the visible rows.
  const visibleWindow = useMemo(
    () =>
      resolveVisibleTableWindow({
        activeData: data,
        activeQueryProps: activeTableQueryProps,
        isFetching,
        isInfiniteScrollEnabled,
        resetKey: infiniteScrollResetKey,
        stableWindow: stableInfiniteData,
      }),
    [
      activeTableQueryProps,
      data,
      infiniteScrollResetKey,
      isFetching,
      isInfiniteScrollEnabled,
      stableInfiniteData,
    ],
  );
  const visibleData = visibleWindow.data;
  const mutationQueryProps = visibleWindow.queryProps;

  useEffect(() => {
    if (!isInfiniteScrollEnabled || !data) {
      if (stableInfiniteData != null) {
        setStableInfiniteData(null);
      }
      return;
    }

    if (isFetching && data.rows.length === 0) {
      return;
    }

    setStableInfiniteData((previous) => {
      if (
        previous?.key === infiniteScrollResetKey &&
        previous.data.filteredRowCount === data.filteredRowCount &&
        previous.data.rows === data.rows
      ) {
        return previous;
      }

      return {
        data,
        key: infiniteScrollResetKey,
        queryProps: activeTableQueryProps,
      };
    });
  }, [
    activeTableQueryProps,
    data,
    infiniteScrollResetKey,
    isFetching,
    isInfiniteScrollEnabled,
    stableInfiniteData,
  ]);

  const {
    deleteSelection,
    isSelecting,
    rowSelectionState,
    setRowSelectionState,
  } = useSelection(visibleData, mutationQueryProps);
  const { streams } = useStreams();
  const { tableUiState, updateTableUiState } = useTableUiState({
    editingFilter,
  });
  const [tableGridFocusRequest] = useUiState<TableGridFocusRequestUiState>(
    TABLE_GRID_FOCUS_REQUEST_UI_STATE_KEY,
    {
      requestId: 0,
      tableId: null,
    },
  );
  const [gridSelectionState, setGridSelectionState] =
    useUiState<GridSelectionMachineState>(
      selectionScopeKey
        ? `datagrid:${selectionScopeKey}:selection-state`
        : undefined,
      GRID_SELECTION_MACHINE_INITIAL_STATE,
    );
  const [gridFocusedCell, setGridFocusedCell] =
    useUiState<GridFocusedCell | null>(
      selectionScopeKey
        ? `datagrid:${selectionScopeKey}:focused-cell`
        : undefined,
      null,
    );
  const [gridColumnOrder] = useUiState<string[]>(
    selectionScopeKey
      ? `datagrid:${selectionScopeKey}:column-order`
      : undefined,
    [],
  );
  const [gridColumnPinning] = useUiState<ColumnPinningState>(
    selectionScopeKey
      ? `datagrid:${selectionScopeKey}:column-pinning`
      : undefined,
    {
      left: ["__ps_select"],
      right: [],
    },
  );
  const rowSearch = useActiveTableRowSearch({
    scopeKey: selectionScopeKey ?? "",
    searchTerm,
    setPageIndexParam,
    setSearchParam,
    supportsFullTableSearch,
  });
  const rows = useMemo(() => visibleData?.rows ?? [], [visibleData?.rows]);
  const stagedRows = useMemo(
    () => tableUiState?.stagedRows ?? [],
    [tableUiState?.stagedRows],
  );
  const stagedUpdates = useMemo(
    () => tableUiState?.stagedUpdates ?? [],
    [tableUiState?.stagedUpdates],
  );
  const [activeEditorCellKey, setActiveEditorCellKey] = useState<string | null>(
    null,
  );
  // The character typed to start editing a focused cell, for that cell only.
  const [editorDraft, setEditorDraft] = useState<{
    cellKey: string;
    text: string;
  } | null>(null);
  const [aiFocusRequestKey, setAiFocusRequestKey] = useState(0);
  const [gridFocusRequestId, setGridFocusRequestId] = useState(0);
  const [isSelectionExportOpen, setSelectionExportOpen] = useState(false);
  const [includeSelectionExportHeader, setIncludeSelectionExportHeader] =
    useState(true);
  const [discardWiggleCount, setDiscardWiggleCount] = useState(0);
  const [isSaveDialogOpen, setSaveDialogOpen] = useState(false);
  const [isDiscardDialogOpen, setDiscardDialogOpen] = useState(false);
  // Large pastes (e.g. after Cmd/Ctrl+A) ask before staging anything.
  const pasteConfirmation = usePasteConfirmation(applyPasteSelection);
  const [isDeleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const selectedRowCount =
    Object.values(rowSelectionState).filter(Boolean).length;
  const hasPrismaWalStream = useMemo(
    () => streams.some((stream) => stream.name === "prisma-wal"),
    [streams],
  );
  const selectedRowHistoryClause = useMemo(
    () =>
      resolveWalHistoryKeyClause({
        columns: activeTable?.columns,
        rows,
        rowSelectionState,
      }),
    [activeTable?.columns, rowSelectionState, rows],
  );
  const tableHistoryUrl = useMemo(() => {
    if (!activeTable || !hasPrismaWalStream) {
      return null;
    }

    const tableClause = `table:${JSON.stringify(
      `${activeTable.schema}.${activeTable.name}`,
    )}`;
    const searchParam = selectedRowHistoryClause
      ? `${tableClause} AND ${selectedRowHistoryClause}`
      : tableClause;

    return createUrl({
      searchParam,
      streamParam: "prisma-wal",
      viewParam: "stream",
    });
  }, [activeTable, createUrl, hasPrismaWalStream, selectedRowHistoryClause]);
  const tableHistoryAriaLabel = useMemo(() => {
    if (!activeTable || !hasPrismaWalStream) {
      return null;
    }

    return selectedRowHistoryClause
      ? `Open history for selected ${activeTable.schema}.${activeTable.name} row`
      : `Open history for ${activeTable.schema}.${activeTable.name}`;
  }, [activeTable, hasPrismaWalStream, selectedRowHistoryClause]);
  const cellSelectionRange = getCellSelectionRange(gridSelectionState);
  const hasSelectionExport = cellSelectionRange != null || selectedRowCount > 0;
  const deleteSelectionLabel = getDeleteSelectionLabel(selectedRowCount);
  const deleteConfirmationPrompt =
    getDeleteConfirmationPrompt(selectedRowCount);
  const discardConfirmationPrompt = getDiscardConfirmationPrompt(
    getStagedCellCount({
      stagedRows,
      stagedUpdates,
    }),
  );
  const pendingInfinitePageRowTargetRef = useRef<number | null>(null);
  const observedInfiniteFetchRef = useRef(false);
  const previousInfiniteScrollResetKeyRef = useRef(infiniteScrollResetKey);
  const setStagedRows = useCallback<
    Dispatch<SetStateAction<Record<string, unknown>[]>>
  >(
    (updater) => {
      updateTableUiState((draft) => {
        const previous = draft.stagedRows ?? [];
        draft.stagedRows =
          typeof updater === "function" ? updater(previous) : updater;
      });
    },
    [updateTableUiState],
  );
  const setStagedUpdates = useCallback<
    Dispatch<SetStateAction<NonNullable<typeof stagedUpdates>>>
  >(
    (updater) => {
      updateTableUiState((draft) => {
        const previous = draft.stagedUpdates ?? [];
        draft.stagedUpdates =
          typeof updater === "function" ? updater(previous) : updater;
      });
    },
    [updateTableUiState],
  );
  const stagedUpdateMap = useMemo(
    () =>
      new Map(
        stagedUpdates.map((stagedUpdate) => [stagedUpdate.rowId, stagedUpdate]),
      ),
    [stagedUpdates],
  );
  const displayRows = useMemo(
    () =>
      rows.map((row) => {
        const rowId = String(row.__ps_rowid ?? "");
        const stagedUpdate = stagedUpdateMap.get(rowId);

        if (!stagedUpdate) {
          return row;
        }

        return {
          ...row,
          ...stagedUpdate.changes,
        };
      }),
    [rows, stagedUpdateMap],
  );
  const hasStagedChanges = stagedRows.length > 0 || stagedUpdates.length > 0;
  const stagedExistingRowCount = stagedUpdates.length;
  const totalStagedRowCount = stagedRows.length + stagedExistingRowCount;
  const saveConfirmationPrompt = getSaveConfirmationPrompt(totalStagedRowCount);
  const discardWiggleAnimationClassName =
    discardWiggleCount === 0
      ? null
      : discardWiggleCount % 2 === 0
        ? "motion-safe:animate-[ps-discard-wiggle-b_420ms_ease-in-out]"
        : "motion-safe:animate-[ps-discard-wiggle-a_420ms_ease-in-out]";
  const discardWiggleAnimationKey =
    discardWiggleCount === 0
      ? null
      : discardWiggleCount % 2 === 0
        ? "ps-discard-wiggle-b"
        : "ps-discard-wiggle-a";

  const cancelPendingPaste = pasteConfirmation.cancel;

  useEffect(() => {
    setActiveEditorCellKey(null);
    // A paste waiting for confirmation belongs to the rows it was made on;
    // never apply it to another table or page.
    cancelPendingPaste();
  }, [
    activeTable?.name,
    activeTable?.schema,
    cancelPendingPaste,
    paginationState.pageIndex,
    paginationState.pageSize,
  ]);

  useEffect(() => {
    if (previousInfiniteScrollResetKeyRef.current === infiniteScrollResetKey) {
      return;
    }

    previousInfiniteScrollResetKeyRef.current = infiniteScrollResetKey;
    pendingInfinitePageRowTargetRef.current = null;
    observedInfiniteFetchRef.current = false;
    setLoadedInfinitePageCount(1);
  }, [infiniteScrollResetKey]);

  useEffect(() => {
    if (isInfiniteScrollEnabled) {
      return;
    }

    pendingInfinitePageRowTargetRef.current = null;
    observedInfiniteFetchRef.current = false;
    setLoadedInfinitePageCount(1);
  }, [isInfiniteScrollEnabled]);

  useEffect(() => {
    if (selectedRowCount === 0 && isDeleteDialogOpen) {
      setDeleteDialogOpen(false);
    }
  }, [isDeleteDialogOpen, selectedRowCount]);

  useEffect(() => {
    if (hasStagedChanges) {
      return;
    }

    if (isSaveDialogOpen) {
      setSaveDialogOpen(false);
    }

    if (isDiscardDialogOpen) {
      setDiscardDialogOpen(false);
    }

    if (discardWiggleCount !== 0) {
      setDiscardWiggleCount(0);
    }
  }, [
    discardWiggleCount,
    hasStagedChanges,
    isDiscardDialogOpen,
    isSaveDialogOpen,
  ]);

  useEffect(() => {
    if (!hasSelectionExport && isSelectionExportOpen) {
      setSelectionExportOpen(false);
    }
  }, [hasSelectionExport, isSelectionExportOpen]);

  const readonly = !Object.values(activeTable?.columns ?? {}).some(
    (column) => column.pkPosition != null,
  );
  const isInserting = useIsInserting();
  const insert = useActiveTableInsert(mutationQueryProps);
  const updateMany = useActiveTableUpdateMany(mutationQueryProps);
  const pageCount = getPageCount(
    visibleData?.filteredRowCount ?? Infinity,
    paginationState.pageSize,
  );
  const hasMoreInfiniteRows =
    isInfiniteScrollEnabled &&
    hasMoreRowsToLoad(visibleData?.filteredRowCount ?? Infinity, rows.length);
  const canGoToPreviousPage = paginationState.pageIndex > 0;
  const canGoToNextPage =
    pageCount != null && paginationState.pageIndex < pageCount - 1;
  useLayoutEffect(() => {
    const pendingRowTarget = pendingInfinitePageRowTargetRef.current;

    if (pendingRowTarget == null) {
      observedInfiniteFetchRef.current = false;
      return;
    }

    if (isFetching) {
      observedInfiniteFetchRef.current = true;
      return;
    }

    if (
      rows.length >= pendingRowTarget ||
      !hasMoreInfiniteRows ||
      observedInfiniteFetchRef.current
    ) {
      pendingInfinitePageRowTargetRef.current = null;
      observedInfiniteFetchRef.current = false;
    }
  }, [hasMoreInfiniteRows, isFetching, rows.length]);
  const activeTableId = activeTable
    ? `${activeTable.schema}.${activeTable.name}`
    : null;
  const backRelationColumns = useMemo(
    () =>
      getBackRelationColumns({
        introspection,
        table: activeTable,
      }),
    [activeTable, introspection],
  );
  const defaultColumnIds = useMemo(
    () =>
      getDefaultTableColumnIds({
        backRelationColumns,
        columns: activeTable?.columns,
      }),
    [activeTable?.columns, backRelationColumns],
  );
  const fallbackSelectionExportColumnIds = useMemo(
    () => defaultColumnIds,
    [defaultColumnIds],
  );
  const selectionExportColumnIds = useMemo(
    () =>
      getSelectionExportColumnIds({
        columnOrder: gridColumnOrder,
        columnPinning: gridColumnPinning,
        defaultColumnIds: fallbackSelectionExportColumnIds,
      }),
    [fallbackSelectionExportColumnIds, gridColumnOrder, gridColumnPinning],
  );
  const selectionExportTable = useMemo(() => {
    const exportRows = displayRows;

    if (cellSelectionRange) {
      return buildCellSelectionExportTable({
        columnIds: selectionExportColumnIds,
        range: cellSelectionRange,
        rows: exportRows,
      });
    }

    if (selectedRowCount > 0) {
      return buildRowSelectionExportTable({
        columnIds: selectionExportColumnIds,
        rowSelectionState,
        rows: exportRows,
      });
    }

    return null;
  }, [
    cellSelectionRange,
    displayRows,
    rowSelectionState,
    selectedRowCount,
    selectionExportColumnIds,
  ]);
  const editableColumnIds = useMemo(
    () => getEditableColumnIds(activeTable?.columns, readonly),
    [activeTable?.columns, readonly],
  );
  const focusedColumnIds = useMemo(
    () =>
      getSelectionExportColumnIds({
        columnOrder: gridColumnOrder,
        columnPinning: gridColumnPinning,
        defaultColumnIds: fallbackSelectionExportColumnIds,
      }),
    [fallbackSelectionExportColumnIds, gridColumnOrder, gridColumnPinning],
  );
  const editorRows = useMemo(
    () =>
      buildEditorRows({
        displayRows,
        persistedRows: rows,
        stagedRows,
      }),
    [displayRows, rows, stagedRows],
  );
  const resolvedFocusedCell = useMemo(
    () =>
      clampFocusedCell({
        columnIds: focusedColumnIds,
        focusedCell: gridFocusedCell,
        rowCount: editorRows.length,
      }),
    [editorRows.length, focusedColumnIds, gridFocusedCell],
  );
  const triggerDiscardButtonWiggle = useCallback(() => {
    if (!hasStagedChanges) {
      return;
    }

    setDiscardWiggleCount((current) => current + 1);
  }, [hasStagedChanges]);
  const handleInfiniteScrollEnabledChange = useCallback(
    (enabled: boolean) => {
      if (hasStagedChanges) {
        triggerDiscardButtonWiggle();
        return;
      }

      previousInfiniteScrollResetKeyRef.current = getInfiniteScrollResetKey({
        activeRowSearchTerm,
        filter: appliedFilter,
        pageSize: enabled
          ? INFINITE_SCROLL_BATCH_SIZE
          : paginationState.pageSize,
        selectionScopeKey,
        sortingState,
      });
      pendingInfinitePageRowTargetRef.current = null;
      observedInfiniteFetchRef.current = false;
      setLoadedInfinitePageCount(1);
      setInfiniteScrollEnabled(enabled);

      if (enabled && paginationState.pageIndex !== 0) {
        void setPageIndexParam("0");
      }
    },
    [
      activeRowSearchTerm,
      appliedFilter,
      hasStagedChanges,
      paginationState.pageIndex,
      paginationState.pageSize,
      selectionScopeKey,
      setInfiniteScrollEnabled,
      setPageIndexParam,
      sortingState,
      triggerDiscardButtonWiggle,
    ],
  );
  const handleLoadMoreRows = useCallback(() => {
    const nextRowTarget = getNextInfinitePageRowTarget({
      hasMoreInfiniteRows,
      isInfiniteScrollEnabled,
      loadedInfinitePageCount,
      loadedRowCount: rows.length,
      pendingRowTarget: pendingInfinitePageRowTargetRef.current,
    });

    if (nextRowTarget == null) {
      return;
    }

    pendingInfinitePageRowTargetRef.current = null;
    observedInfiniteFetchRef.current = false;
    pendingInfinitePageRowTargetRef.current = nextRowTarget;
    setLoadedInfinitePageCount((current) => current + 1);
  }, [
    hasMoreInfiniteRows,
    isInfiniteScrollEnabled,
    loadedInfinitePageCount,
    rows.length,
  ]);
  const handleFocusedCellChange = useCallback(
    (focusedCell: GridFocusedCell | null) => {
      if (!isGridFocusedCell(focusedCell)) {
        return;
      }

      if (focusedCellsAreEqual(gridFocusedCell, focusedCell)) {
        return;
      }

      setGridFocusedCell(focusedCell);
    },
    [gridFocusedCell, setGridFocusedCell],
  );

  useEffect(() => {
    if (focusedCellsAreEqual(gridFocusedCell, resolvedFocusedCell)) {
      return;
    }

    setGridFocusedCell(resolvedFocusedCell);
  }, [gridFocusedCell, resolvedFocusedCell, setGridFocusedCell]);

  const requestAiFilter = useCallback(
    async (prompt: string) => {
      return await requestLlm({
        prompt,
        task: "table-filter",
      });
    },
    [requestLlm],
  );

  const handleAiPaletteFilter = useCallback(
    async (request: string) => {
      if (!hasAiFilter || !activeTable) {
        return;
      }

      try {
        await applyAiTableFilterRequest({
          aiFilter: requestAiFilter,
          applyEditingFilter,
          filterOperators: introspection.filterOperators,
          request,
          setEditingFilter,
          table: activeTable,
        });
      } catch (error) {
        toast.error("AI filtering failed.", {
          description: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [
      activeTable,
      applyEditingFilter,
      hasAiFilter,
      introspection.filterOperators,
      requestAiFilter,
      setEditingFilter,
    ],
  );
  const focusAiPaletteFilter = useCallback(() => {
    setAiFocusRequestKey((current) => current + 1);
  }, []);

  function saveStagedRows() {
    if (!hasStagedChanges) {
      return;
    }

    const finishSuccess = () => {
      setActiveEditorCellKey(null);
      toast.success(getSaveStagedRowsSuccessMessage(totalStagedRowCount));
    };

    const persistStagedUpdates = () => {
      if (stagedUpdates.length === 0) {
        finishSuccess();
        return;
      }

      updateMany.mutate(
        {
          updates: stagedUpdates.map(({ changes, row }) => ({
            changes,
            row,
          })),
        },
        {
          onSuccess() {
            setStagedUpdates([]);
            finishSuccess();
          },
        },
      );
    };

    if (stagedRows.length === 0) {
      persistStagedUpdates();
      return;
    }

    insert.mutate(stripDraftMetadataFromStagedRows(stagedRows), {
      onSuccess() {
        setStagedRows([]);
        persistStagedUpdates();
      },
    });
  }

  const { reload, reloadError } = useTableReload({
    refetchActiveTable,
    refetchIntrospection,
    resetKey: queryScopeKey,
  });
  // A table refresh re-introspects the schema before refetching rows, so the
  // busy state must cover both awaits — not just the rows collection fetch.
  const isRefreshingTable = isFetching || isIntrospectionRefetching;

  const newStagedRow = useCallback(() => {
    // TODO: the new object should have some things set to null if they're nullable or have a default value?
    setStagedRows((old) => [...old, createEmptyStagedRowDraft()]);
    handleFocusedCellChange(
      focusedColumnIds[0]
        ? {
            columnId: focusedColumnIds[0],
            rowIndex: 0,
          }
        : null,
    );
  }, [focusedColumnIds, handleFocusedCellChange, setStagedRows]);

  function dropStagedRows() {
    setActiveEditorCellKey(null);
    setStagedRows([]);
    setStagedUpdates([]);
  }

  function confirmDiscardStagedChanges() {
    dropStagedRows();
    setDiscardDialogOpen(false);
  }

  function confirmDeleteSelection() {
    deleteSelection();
    setDeleteDialogOpen(false);
  }

  function buildSerializedSelectionExport(
    format: SelectionExportFormat,
  ): string {
    if (!selectionExportTable) {
      return "";
    }

    return serializeSelectionExport({
      table: selectionExportTable,
      format,
      includeColumnHeader: includeSelectionExportHeader,
    });
  }

  function handleCopySelectionExport(format: SelectionExportFormat) {
    const content = buildSerializedSelectionExport(format);

    setSelectionExportOpen(false);

    if (!content || typeof navigator.clipboard?.writeText !== "function") {
      return;
    }

    void navigator.clipboard.writeText(content).catch((error) => {
      console.error("Failed to copy selection export:", error);
    });
  }

  function handleSaveSelectionExport(format: SelectionExportFormat) {
    if (!activeTable) {
      return;
    }

    const content = buildSerializedSelectionExport(format);

    setSelectionExportOpen(false);

    if (!content) {
      return;
    }

    downloadSelectionExport({
      content,
      filename: buildSelectionExportFilename({
        format,
        schema: activeTable.schema,
        table: activeTable.name,
      }),
      format,
    });
  }

  const commandPaletteActions = useMemo(
    () =>
      createActiveTableCommandPaletteActions({
        canGoToNextPage,
        canGoToPreviousPage,
        hasAiFilter,
        hasStagedChanges,
        isInsertingDisabled: isInserting > 0,
        onDiscardStagedChanges: () => setDiscardDialogOpen(true),
        onFocusFilterWithAi: focusAiPaletteFilter,
        onFocusSearch: rowSearch.openRowSearch,
        onGoToNextPage() {
          if (hasStagedChanges) {
            triggerDiscardButtonWiggle();
            return;
          }

          if (!canGoToNextPage) {
            return;
          }

          setPaginationState((previous) => ({
            ...previous,
            pageIndex: previous.pageIndex + 1,
          }));
        },
        onGoToPreviousPage() {
          if (hasStagedChanges) {
            triggerDiscardButtonWiggle();
            return;
          }

          if (!canGoToPreviousPage) {
            return;
          }

          setPaginationState((previous) => ({
            ...previous,
            pageIndex: previous.pageIndex - 1,
          }));
        },
        onInsertRow: newStagedRow,
        onRefresh: () => void reload(),
        onRunFilterWithAi: handleAiPaletteFilter,
        onRunSearch: rowSearch.runRowSearch,
        onSaveStagedChanges: () => setSaveDialogOpen(true),
        saveStagedChangesLabel: getSaveStagedRowsLabel(totalStagedRowCount),
      }),
    [
      canGoToNextPage,
      canGoToPreviousPage,
      focusAiPaletteFilter,
      handleAiPaletteFilter,
      hasAiFilter,
      hasStagedChanges,
      isInserting,
      newStagedRow,
      reload,
      rowSearch.openRowSearch,
      rowSearch.runRowSearch,
      totalStagedRowCount,
      setPaginationState,
      triggerDiscardButtonWiggle,
    ],
  );

  useRegisterCommandPaletteActions(commandPaletteActions);

  function handleCellInputSubmit(
    value: unknown,
    column: Column,
    row: Record<string, unknown>,
  ): void {
    const rowId = String(row.__ps_rowid ?? "");

    if (!rowId) {
      return;
    }

    setStagedUpdates((previous) =>
      upsertStagedCellUpdate(previous, {
        columnName: column.name,
        row,
        rowId,
        value,
      }),
    );
  }

  function handleEditorNavigate(params: {
    columnId: string;
    direction: CellEditNavigationDirection;
    rowKey: string;
    rowKind: EditableRowKind;
  }) {
    const nextTarget = getAdjacentEditorTarget({
      columnId: params.columnId,
      direction: params.direction,
      editableColumnIds,
      rowKey: params.rowKey,
      rowKind: params.rowKind,
      rows: editorRows,
    });

    setActiveEditorCellKey(
      nextTarget
        ? createEditorCellKey({
            columnId: nextTarget.columnId,
            rowKey: nextTarget.rowKey,
            rowKind: nextTarget.rowKind,
          })
        : null,
    );
  }

  // The editor that is open as of the last render. Closing an editor hands
  // focus back to the grid in a layout effect, which the closing popover
  // reads as a dismissal and reports as a second close request.
  const activeEditorCellKeyRef = useRef(activeEditorCellKey);
  activeEditorCellKeyRef.current = activeEditorCellKey;

  const closePersistedEditor = useCallback(
    (params: { columnId: string; editorCellKey: string; rowIndex: number }) => {
      // Already closed: nothing to flush, and flushSync must not run from
      // inside the layout effect that the repeated request arrives in.
      if (activeEditorCellKeyRef.current !== params.editorCellKey) {
        return;
      }

      flushSync(() => {
        handleFocusedCellChange({
          columnId: params.columnId,
          rowIndex: params.rowIndex,
        });
        setActiveEditorCellKey((current) =>
          current === params.editorCellKey ? null : current,
        );
      });
    },
    [handleFocusedCellChange],
  );

  const openFocusedCellEditor = useCallback(
    (focusedCell: GridFocusedCell | null, initialDraft?: string) => {
      if (!focusedCell || !editableColumnIds.includes(focusedCell.columnId)) {
        return;
      }

      const targetRow = editorRows[focusedCell.rowIndex];

      if (!targetRow) {
        return;
      }

      const cellKey = createEditorCellKey({
        columnId: focusedCell.columnId,
        rowKey: targetRow.rowKey,
        rowKind: targetRow.rowKind,
      });

      setEditorDraft(
        initialDraft === undefined ? null : { cellKey, text: initialDraft },
      );
      setActiveEditorCellKey(cellKey);
    },
    [editableColumnIds, editorRows],
  );

  const previousActiveEditorCellKeyRef = useRef<string | null>(null);
  const lastFocusedCellNavigationAtRef = useRef(0);
  // When focus last arrived in the grid from somewhere else (another control,
  // another tab). Typing right after that is probably meant for elsewhere.
  const gridFocusGainedAtRef = useRef(0);
  // Set when Studio itself moves focus into the grid on purpose (Insert row),
  // so typing straight away isn't treated as a stray keystroke.
  const skipNextGridFocusGraceRef = useRef(false);

  useEffect(() => {
    const isInGrid = (target: EventTarget | null) =>
      target instanceof Element &&
      target.closest('[data-grid-scroll-container="true"]') != null;
    const handleFocusIn = (event: FocusEvent) => {
      if (isInGrid(event.target) && !isInGrid(event.relatedTarget)) {
        if (skipNextGridFocusGraceRef.current) {
          // Studio moved focus here on purpose (Insert row): allow typing now,
          // even if another focus arrival (e.g. the window) just started the
          // grace period.
          skipNextGridFocusGraceRef.current = false;
          gridFocusGainedAtRef.current = 0;
          return;
        }

        gridFocusGainedAtRef.current = Date.now();
      }
    };
    const handleWindowFocus = () => {
      gridFocusGainedAtRef.current = Date.now();
    };

    document.addEventListener("focusin", handleFocusIn);
    window.addEventListener("focus", handleWindowFocus);

    return () => {
      document.removeEventListener("focusin", handleFocusIn);
      window.removeEventListener("focus", handleWindowFocus);
    };
  }, []);
  const lastAppliedNavigationGridFocusRequestRef = useRef<string | null>(null);

  useEffect(() => {
    if (!activeTableId || tableGridFocusRequest.tableId !== activeTableId) {
      return;
    }

    const requestToken = `${activeTableId}:${tableGridFocusRequest.requestId}`;

    if (lastAppliedNavigationGridFocusRequestRef.current === requestToken) {
      return;
    }

    lastAppliedNavigationGridFocusRequestRef.current = requestToken;
    setGridFocusRequestId((previous) => previous + 1);
  }, [
    activeTableId,
    tableGridFocusRequest.requestId,
    tableGridFocusRequest.tableId,
  ]);

  useLayoutEffect(() => {
    if (!activeEditorCellKey) {
      setEditorDraft(null);
    }

    if (previousActiveEditorCellKeyRef.current && !activeEditorCellKey) {
      document
        .querySelector<HTMLElement>('[data-grid-scroll-container="true"]')
        ?.focus({
          preventScroll: true,
        });
      setGridFocusRequestId((previous) => previous + 1);
    }

    previousActiveEditorCellKeyRef.current = activeEditorCellKey;
  }, [activeEditorCellKey]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // A key another control already handled (e.g. Enter confirming a dialog
      // that has closed by now) must not also act on the grid.
      if (event.defaultPrevented || activeEditorCellKey) {
        return;
      }

      if (isKeyboardEditableElement(document.activeElement)) {
        return;
      }

      // Enter on a focused button or link (e.g. the sidebar's schema switcher)
      // must activate it, not open the grid's focused cell.
      if (isInteractiveControl(document.activeElement)) {
        return;
      }

      if (
        document.querySelector(
          '[role="dialog"]:not([data-studio-cell-editor="true"]), [role="alertdialog"]',
        )
      ) {
        return;
      }

      if (event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }

      if (!resolvedFocusedCell) {
        return;
      }

      if (event.key === "Enter" || event.key === "F2") {
        event.preventDefault();
        openFocusedCellEditor(resolvedFocusedCell);
        return;
      }

      // Like a spreadsheet: typing on a focused cell starts editing it with
      // what was typed. Space stays free for row selection shortcuts. To keep
      // stray keystrokes out of cells, only while keyboard focus is in the
      // grid, the focused cell is on screen, and focus didn't just arrive.
      // Backspace and Delete start the same edit with an empty draft, so
      // the cell is only cleared once the user saves that edit.
      const isClearKey = event.key === "Backspace" || event.key === "Delete";

      if (
        (isClearKey || (event.key.length === 1 && event.key !== " ")) &&
        !event.isComposing
      ) {
        if (
          !isKeyboardFocusInGrid() ||
          Date.now() - gridFocusGainedAtRef.current <
            TYPE_TO_EDIT_FOCUS_GRACE_MS ||
          !isFocusedCellInView(resolvedFocusedCell)
        ) {
          return;
        }

        event.preventDefault();
        openFocusedCellEditor(resolvedFocusedCell, isClearKey ? "" : event.key);
        return;
      }

      const direction = getFocusedCellDirection(event.key);

      if (!direction) {
        return;
      }

      const now = Date.now();

      if (
        event.repeat &&
        now - lastFocusedCellNavigationAtRef.current <
          FOCUSED_CELL_REPEAT_DELAY_MS
      ) {
        event.preventDefault();
        return;
      }

      const nextFocusedCell = moveFocusedCell({
        columnIds: focusedColumnIds,
        direction,
        focusedCell: resolvedFocusedCell,
        rowCount: editorRows.length,
      });

      if (!nextFocusedCell) {
        return;
      }

      event.preventDefault();
      lastFocusedCellNavigationAtRef.current = now;

      if (event.shiftKey) {
        const selectionStart =
          getCellSelectionAnchor(gridSelectionState) ??
          toPersistedSelectionCoordinate({
            columnIds: focusedColumnIds,
            focusedCell: resolvedFocusedCell,
            stagedRowCount: stagedRows.length,
          });
        const selectionEnd = toPersistedSelectionCoordinate({
          columnIds: focusedColumnIds,
          focusedCell: nextFocusedCell,
          stagedRowCount: stagedRows.length,
        });

        if (selectionStart && selectionEnd) {
          setRowSelectionState({});
          setGridSelectionState((previous) =>
            transitionGridSelectionMachine(previous, {
              type: "cell.select",
              end: selectionEnd,
              start: selectionStart,
            }),
          );
        }

        handleFocusedCellChange(nextFocusedCell);
        return;
      }

      setRowSelectionState({});
      setGridSelectionState((previous) =>
        transitionGridSelectionMachine(previous, {
          type: "reset",
        }),
      );
      handleFocusedCellChange(nextFocusedCell);
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    activeEditorCellKey,
    editorRows.length,
    focusedColumnIds,
    gridSelectionState,
    handleFocusedCellChange,
    openFocusedCellEditor,
    resolvedFocusedCell,
    setGridSelectionState,
    setRowSelectionState,
    stagedRows.length,
  ]);

  function canWriteToCell(params: {
    columnId: string;
    row: Record<string, unknown>;
  }): boolean {
    if (!activeTable) {
      return false;
    }

    const { columnId } = params;
    const column = activeTable.columns[columnId];

    if (!column) {
      return false;
    }

    return isWritableColumn(column, readonly);
  }

  function handlePasteSelection(changes: GridPasteChange[]) {
    // Bind to the row objects now: a large paste waits for confirmation, and
    // the rows on screen may change before it is applied.
    pasteConfirmation.request(bindPasteChanges(changes, rows));
  }

  function applyPasteSelection(
    changes: BoundPasteChange<Record<string, unknown>>[],
  ) {
    if (!activeTable || changes.length === 0) {
      return;
    }

    const rowChangesById = new Map<
      string,
      { row: Record<string, unknown>; changes: Record<string, unknown> }
    >();

    for (const change of changes) {
      const { row } = change;
      const column = activeTable.columns[change.columnId];

      if (!column || !canWriteToCell({ columnId: column.name, row })) {
        continue;
      }

      const rowId = String(row.__ps_rowid);
      const existing = rowChangesById.get(rowId);
      const coerced = coerceToValue(column, "=", change.value);

      if (!existing) {
        rowChangesById.set(rowId, {
          row,
          changes: { [column.name]: coerced },
        });
        continue;
      }

      existing.changes[column.name] = coerced;
    }

    if (rowChangesById.size === 0) {
      return;
    }

    setStagedUpdates((previous) =>
      upsertStagedRowUpdates(previous, [...rowChangesById.values()]),
    );

    toast.success(
      `Bulk paste staged for ${rowChangesById.size} row${rowChangesById.size === 1 ? "" : "s"}`,
    );
  }

  // real column definitions that correspond to database columns
  const concreteColumnDefs = Object.values(activeTable?.columns ?? {})
    .sort(compareColumnsForEditing)
    .map((column) => {
      return {
        id: column.name,
        accessorKey: column.name,
        meta: column,
        header({ table, header }) {
          return (props: Omit<CellProps, "children" | "ref">) => {
            return (
              <DataGridDraggableHeaderCell
                table={table}
                header={header}
                {...props}
              >
                <DataGridHeader
                  header={header}
                  column={column}
                  isSortDisabled={hasStagedChanges}
                  onBlockedSortInteraction={triggerDiscardButtonWiggle}
                />
              </DataGridDraggableHeaderCell>
            );
          };
        },
        cell({ cell }) {
          return (props: Omit<CellProps, "children" | "ref">) => {
            const baseRow = rows[cell.row.index] ?? cell.row.original;
            const rowId = String(baseRow.__ps_rowid ?? "");
            const visualRowIndex = stagedRows.length + cell.row.index;
            const editorCellKey = createEditorCellKey({
              columnId: column.name,
              rowKey: rowId,
              rowKind: "persisted",
            });
            const isEditorOpen = activeEditorCellKey === editorCellKey;
            const stagedUpdate = stagedUpdateMap.get(rowId);
            const isCellStaged = Boolean(
              stagedUpdate &&
              Object.prototype.hasOwnProperty.call(
                stagedUpdate.changes,
                column.name,
              ),
            );
            const isFocused =
              resolvedFocusedCell?.rowIndex === visualRowIndex &&
              resolvedFocusedCell.columnId === column.name;

            if (column.isAutoincrement || column.isComputed) {
              return (
                <Cell
                  {...props}
                  className={cn(
                    props.className,
                    isFocused && focusedCellClassName,
                  )}
                  data-focused={isFocused || undefined}
                  data-grid-visual-row-index={visualRowIndex}
                  withContextMenu={false}
                >
                  {getCell({ cell, column, searchTerm: activeRowSearchTerm })}
                </Cell>
              );
            }

            return (
              <WriteableCell
                cellComponent={getCell({
                  cell,
                  column,
                  searchTerm: activeRowSearchTerm,
                })}
                containerProps={{
                  ...props,
                  "data-focused": isFocused || undefined,
                  "data-grid-visual-row-index": visualRowIndex,
                  className: cn(
                    props.className,
                    isFocused && isCellStaged
                      ? focusedStagedCellClassName
                      : isFocused
                        ? focusedCellClassName
                        : isCellStaged
                          ? stagedCellClassName
                          : undefined,
                  ),
                }}
                inputComponent={
                  isEditorOpen
                    ? getInput({
                        cell,
                        column,
                        context: "edit",
                        onNavigate(direction) {
                          handleEditorNavigate({
                            columnId: column.name,
                            direction,
                            rowKey: rowId,
                            rowKind: "persisted",
                          });
                        },
                        onSubmit(value) {
                          handleCellInputSubmit(value, column, baseRow);
                          closePersistedEditor({
                            columnId: column.name,
                            editorCellKey,
                            rowIndex: visualRowIndex,
                          });
                        },
                        readonly,
                        showSaveAction: false,
                        initialDraft:
                          editorDraft?.cellKey === editorCellKey
                            ? editorDraft.text
                            : undefined,
                      })
                    : null
                }
                isEditorOpen={isEditorOpen}
                linkComponent={Link({
                  cell,
                  column,
                  createUrl,
                  introspection,
                })}
                onRequestClose={() =>
                  closePersistedEditor({
                    columnId: column.name,
                    editorCellKey,
                    rowIndex: visualRowIndex,
                  })
                }
                onRequestOpen={() => {
                  handleFocusedCellChange({
                    columnId: column.name,
                    rowIndex: visualRowIndex,
                  });
                  setActiveEditorCellKey(editorCellKey);
                }}
              />
            );
          };
        },
      } satisfies ColumnDef<Record<string, unknown>>;
    });

  const backRelationColumnDefs = backRelationColumns.map((column) => {
    return {
      accessorFn: () => null,
      enableSorting: false,
      id: column.name,
      meta: column,
      header({ table, header }) {
        return (props: Omit<CellProps, "children" | "ref">) => {
          return (
            <DataGridDraggableHeaderCell
              table={table}
              header={header}
              {...props}
            >
              <BackRelationHeaderCell name={column.name} />
            </DataGridDraggableHeaderCell>
          );
        };
      },
      cell({ cell }) {
        return (props: Omit<CellProps, "children" | "ref">) => {
          const baseRow = rows[cell.row.index] ?? cell.row.original;
          const visualRowIndex = stagedRows.length + cell.row.index;
          const isFocused =
            resolvedFocusedCell?.rowIndex === visualRowIndex &&
            resolvedFocusedCell.columnId === column.name;

          return (
            <Cell
              {...props}
              className={cn(props.className, isFocused && focusedCellClassName)}
              data-focused={isFocused || undefined}
              data-grid-visual-row-index={visualRowIndex}
              withContextMenu={false}
            >
              <div className="flex h-full w-full items-center justify-end">
                <RelationLink
                  createUrl={createUrl}
                  filterColumn={column.sourceColumn}
                  filterValue={baseRow[column.currentColumnName]}
                  introspection={introspection}
                  targetSchema={column.sourceSchema}
                  targetTable={column.sourceTable}
                />
              </div>
            </Cell>
          );
        };
      },
    } satisfies ColumnDef<Record<string, unknown>>;
  });

  // these are columns that exist virtually and are not db columns
  const virtualColumnDefs = [
    {
      id: "__ps_select",
      accessorKey: "__ps_select",
      enablePinning: true,
      enableResizing: false,
      enableSorting: false,
      size: 35,
      minSize: 35,
      header({ table }) {
        void table;
        return (props: Omit<CellProps, "children" | "ref">) => {
          return <TableHead {...props} aria-label="Row selection" />;
        };
      },
      cell({ row }) {
        void row;
        return (props: Omit<CellProps, "children" | "ref">) => {
          return <Cell data-select="true" {...props} />;
        };
      },
    },
  ] satisfies (ColumnDef<Record<string, unknown>> & {
    disableDragging?: boolean;
  })[];

  const columnDefs: (ColumnDef<Record<string, unknown>> & {
    disableDragging?: boolean;
  })[] = [
    ...concreteColumnDefs,
    ...virtualColumnDefs,
    ...backRelationColumnDefs,
  ];

  if (!activeTable) {
    return null;
  }

  return (
    <>
      <StudioHeader
        title={activeTable.name}
        className={
          editingFilter.filters.length > 0 ? "border-b-0 pb-2" : undefined
        }
        endContent={
          <>
            {/* Ghost icon actions, each named on hover; schema and rows read differently. */}
            <TooltipProvider delayDuration={200}>
              {tableHistoryUrl ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      aria-label={tableHistoryAriaLabel ?? "Open table history"}
                      variant="ghost"
                      size="icon"
                      className="size-8 text-muted-foreground hover:text-foreground"
                      asChild
                    >
                      <a href={tableHistoryUrl}>
                        <History data-icon="inline-start" />
                      </a>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" align="end">
                    Table history
                  </TooltipContent>
                </Tooltip>
              ) : null}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label="Refresh schema"
                    variant="ghost"
                    size="icon"
                    className="size-8 text-muted-foreground hover:text-foreground"
                    onClick={() => void refreshSchema()}
                    disabled={isIntrospectionRefetching}
                  >
                    <Columns3Cog
                      data-icon="inline-start"
                      className={cn(
                        isIntrospectionRefetching && "animate-pulse",
                      )}
                    />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" align="end">
                  Refresh schema
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label="Refresh table"
                    variant="ghost"
                    size="icon"
                    className="size-8 text-muted-foreground hover:text-foreground"
                    onClick={() => void reload()}
                    disabled={isRefreshingTable}
                  >
                    <RefreshCw
                      data-icon="inline-start"
                      className={cn(isRefreshingTable && "animate-spin")}
                    />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" align="end">
                  Refresh rows
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </>
        }
      >
        <div className="flex min-w-0 items-center gap-2">
          <ExpandableSearchControl
            disabled={hasStagedChanges}
            onBlockedInteraction={triggerDiscardButtonWiggle}
            rowSearch={rowSearch}
            supportsSearch={supportsFullTableSearch}
          />
        </div>
        <InlineTableFilterAddButton
          aiFilter={hasAiFilter ? requestAiFilter : undefined}
          aiFocusRequestKey={aiFocusRequestKey}
          applyEditingFilter={applyEditingFilter}
          disabled={hasStagedChanges}
          editingFilter={editingFilter}
          filterOperators={introspection.filterOperators}
          onBlockedInteraction={triggerDiscardButtonWiggle}
          setEditingFilter={setEditingFilter}
          table={activeTable}
          totalEditingFilters={totalEditingFilters}
        />
        <Button
          variant="ghost"
          className="h-8 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground"
          onClick={(event) => {
            // Hand keyboard focus to the grid, where the new row's first cell
            // is focused, so typing starts editing it straight away.
            event.currentTarget.blur();
            newStagedRow();
            skipNextGridFocusGraceRef.current = true;
            setGridFocusRequestId((previous) => previous + 1);
          }}
          disabled={isInserting > 0}
        >
          <Plus data-icon="inline-start" />
          Insert row
        </Button>
        {/* Selection actions sit in their own group. */}
        {(hasSelectionExport || (isSelecting && selectedRowCount > 0)) && (
          <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />
        )}
        {hasSelectionExport && (
          <DropdownMenu
            open={isSelectionExportOpen}
            onOpenChange={(open) => {
              setSelectionExportOpen(open);

              if (open) {
                setIncludeSelectionExportHeader(true);
              }
            }}
          >
            <DropdownMenuTrigger asChild>
              <Button
                aria-expanded={isSelectionExportOpen}
                aria-label="Copy selection as"
                variant="ghost"
                className={cn(
                  "h-8 shrink-0 gap-1.5 px-2.5 font-sans text-muted-foreground hover:text-foreground",
                  isSelectionExportOpen && "bg-secondary text-foreground",
                )}
              >
                <Copy data-icon="inline-start" />
                <span>Copy as</span>
                <ChevronDown className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              side="bottom"
              className="w-[220px] max-w-[calc(100vw-2rem)] overflow-hidden p-1 font-sans"
            >
              <DropdownMenuCheckboxItem
                checked={includeSelectionExportHeader}
                className="rounded-lg font-sans text-sm font-medium"
                onCheckedChange={(checked) =>
                  setIncludeSelectionExportHeader(checked === true)
                }
                onSelect={(event) => {
                  event.preventDefault();
                }}
              >
                include column header
              </DropdownMenuCheckboxItem>
              <DropdownMenuSeparator />
              <div className="p-0.5">
                {[
                  {
                    action: () => handleCopySelectionExport("markdown"),
                    label: "copy markdown",
                  },
                  {
                    action: () => handleCopySelectionExport("csv"),
                    label: "copy csv",
                  },
                  {
                    action: () => handleCopySelectionExport("json"),
                    label: "copy json",
                  },
                  {
                    action: () => handleSaveSelectionExport("markdown"),
                    label: "save markdown",
                  },
                  {
                    action: () => handleSaveSelectionExport("csv"),
                    label: "save csv",
                  },
                  {
                    action: () => handleSaveSelectionExport("json"),
                    label: "save json",
                  },
                ].map((item) => (
                  <DropdownMenuItem
                    key={item.label}
                    className="rounded-lg font-sans text-sm font-medium"
                    onSelect={item.action}
                  >
                    {item.label}
                  </DropdownMenuItem>
                ))}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {isSelecting && selectedRowCount > 0 && (
          <Button
            variant="ghost"
            className="h-8 gap-1.5 px-2.5 font-sans text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => setDeleteDialogOpen(true)}
          >
            <Trash2 data-icon="inline-start" />
            {deleteSelectionLabel}
          </Button>
        )}
        {hasStagedChanges && (
          <>
            {/* Unsaved edits: Discard, then Save as the one primary action. */}
            <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />
            <Button
              data-wiggle-animation={
                discardWiggleAnimationKey
                  ? `${discardWiggleAnimationKey}-${discardWiggleCount}`
                  : undefined
              }
              variant="ghost"
              className={cn(
                "h-8 gap-1.5 px-2.5 font-sans text-muted-foreground hover:text-foreground motion-safe:origin-center motion-safe:will-change-transform",
                discardWiggleAnimationClassName,
              )}
              onClick={() => setDiscardDialogOpen(true)}
            >
              <Undo2 data-icon="inline-start" />
              Discard edits
            </Button>
            {/* The one outlined action among ghosts: clearly "commit", not a black block. */}
            <Button
              variant="outline"
              className="h-8 gap-1.5 px-3 font-sans"
              onClick={() => setSaveDialogOpen(true)}
            >
              <Check data-icon="inline-start" />
              {getSaveStagedRowsLabel(totalStagedRowCount)}
            </Button>
          </>
        )}
      </StudioHeader>
      <InlineTableFiltersHeaderRow
        applyEditingFilter={applyEditingFilter}
        disabled={hasStagedChanges}
        editingFilter={editingFilter}
        filterOperators={introspection.filterOperators}
        onBlockedInteraction={triggerDiscardButtonWiggle}
        setEditingFilter={setEditingFilter}
        sqlFilterLint={sqlFilterLint}
        table={activeTable}
      />
      {reloadError ? (
        <IntrospectionStatusNotice
          className="mb-2"
          compact
          description="Showing the last successfully loaded rows."
          isRetrying={isRefreshingTable}
          message={reloadError.message}
          onRetry={() => void reload()}
          queryPreview={getQueryPreview(reloadError.query)}
          source={
            reloadError.adapterSource ?? adapter.defaultSchema ?? "unknown"
          }
          title="Table refresh failed"
        />
      ) : null}
      <DataGrid
        areRowsInViewActionsLocked={hasStagedChanges}
        canWriteToCell={canWriteToCell}
        columnDefs={columnDefs}
        focusScrollContainerKey={gridFocusRequestId || undefined}
        focusRowIndexOffset={stagedRows.length}
        focusedCell={resolvedFocusedCell}
        getBeforeRows={(table) => (
          <StagedRows
            activeEditorCellKey={activeEditorCellKey}
            editorDraft={editorDraft}
            focusedCell={resolvedFocusedCell}
            onEditorNavigate={handleEditorNavigate}
            onFocusedCellChange={handleFocusedCellChange}
            setActiveEditorCellKey={setActiveEditorCellKey}
            setStagedRows={setStagedRows}
            stagedRows={stagedRows}
            table={table}
          />
        )}
        hasMoreInfiniteRows={hasMoreInfiniteRows}
        infiniteScrollEnabled={isInfiniteScrollEnabled}
        isFetching={isFetching}
        isProcessing={isMutating}
        onFocusedCellChange={handleFocusedCellChange}
        onBlockedRowsInViewAction={triggerDiscardButtonWiggle}
        onInfiniteScrollEnabledChange={handleInfiniteScrollEnabledChange}
        onLoadMoreRows={handleLoadMoreRows}
        onPinnedColumnIdsChange={setPinnedColumnIds}
        onPaginationChange={setPaginationState}
        onPasteSelection={handlePasteSelection}
        onRowSelectionChange={setRowSelectionState}
        onSortingChange={setSortingState}
        pageCount={pageCount}
        paginationState={paginationState}
        pinnedColumnIds={pinnedColumnIds}
        rows={displayRows}
        rowSelectionState={rowSelectionState}
        selectionScopeKey={selectionScopeKey}
        sortingState={sortingState}
        totalRowCount={visibleData?.filteredRowCount}
      />
      <BinaryAlertDialog
        onOpenChange={setDeleteDialogOpen}
        onPrimaryAction={confirmDeleteSelection}
        open={isDeleteDialogOpen}
        primaryLabel="delete"
        primaryVariant="destructive"
        prompt={deleteConfirmationPrompt}
        secondaryLabel="keep"
        title="Confirm row deletion"
      />
      <BinaryAlertDialog
        onOpenChange={setSaveDialogOpen}
        onPrimaryAction={() => {
          setSaveDialogOpen(false);
          saveStagedRows();
        }}
        open={isSaveDialogOpen}
        primaryLabel="yes, write to db"
        prompt={saveConfirmationPrompt}
        secondaryLabel="no, keep editing"
        title="Confirm staged row save"
      />
      <BinaryAlertDialog
        onOpenChange={setDiscardDialogOpen}
        onPrimaryAction={confirmDiscardStagedChanges}
        open={isDiscardDialogOpen}
        primaryLabel="yes, discard"
        primaryVariant="destructive"
        prompt={discardConfirmationPrompt}
        secondaryLabel="no, keep editing"
        title="Confirm staged edit discard"
      />
      <BinaryAlertDialog
        onOpenChange={(open) => {
          if (!open) {
            pasteConfirmation.cancel();
          }
        }}
        onPrimaryAction={pasteConfirmation.confirm}
        open={pasteConfirmation.isOpen}
        primaryLabel="yes, paste"
        prompt={pasteConfirmation.prompt}
        secondaryLabel="no, cancel"
        title="Confirm large paste"
      />
    </>
  );
}

/** Typing only edits a cell while keyboard focus is inside the grid. */
function isKeyboardFocusInGrid(): boolean {
  return (
    document.activeElement?.closest('[data-grid-scroll-container="true"]') !=
    null
  );
}

/** Typing within this long after focus enters the grid does not edit a cell. */
const TYPE_TO_EDIT_FOCUS_GRACE_MS = 300;

function isFocusedCellInView(focusedCell: GridFocusedCell): boolean {
  const cell = document.querySelector<HTMLElement>(
    `td[data-grid-visual-row-index="${focusedCell.rowIndex}"][data-grid-column-id="${CSS.escape(focusedCell.columnId)}"]`,
  );
  const scrollContainer = cell?.closest<HTMLElement>(
    '[data-grid-scroll-container="true"]',
  );

  if (!cell) {
    return false;
  }

  const cellRect = cell.getBoundingClientRect();
  // The grid's own scroll area, or the window when there is none.
  const viewRect = scrollContainer?.getBoundingClientRect() ?? {
    bottom: window.innerHeight,
    left: 0,
    right: window.innerWidth,
    top: 0,
  };

  return (
    cellRect.bottom > viewRect.top &&
    cellRect.top < viewRect.bottom &&
    cellRect.right > viewRect.left &&
    cellRect.left < viewRect.right
  );
}

function getDeleteSelectionLabel(selectedRowCount: number) {
  return `Delete ${selectedRowCount} ${selectedRowCount === 1 ? "row" : "rows"}`;
}

function getDeleteConfirmationPrompt(selectedRowCount: number) {
  return `Do you want to delete ${selectedRowCount} ${selectedRowCount === 1 ? "row" : "rows"}?`;
}

function getSelectionExportColumnIds(args: {
  defaultColumnIds: string[];
  columnOrder: string[];
  columnPinning: ColumnPinningState;
}) {
  const { columnOrder, columnPinning, defaultColumnIds } = args;
  const validColumnIds = new Set(defaultColumnIds);
  const orderedColumnIds = [
    ...columnOrder.filter((columnId) => validColumnIds.has(columnId)),
    ...defaultColumnIds.filter((columnId) => !columnOrder.includes(columnId)),
  ];
  const pinnedColumnIds = (columnPinning.left ?? []).filter(
    (columnId) => columnId !== "__ps_select" && validColumnIds.has(columnId),
  );
  const seen = new Set<string>();

  return [...pinnedColumnIds, ...orderedColumnIds].filter((columnId) => {
    if (seen.has(columnId)) {
      return false;
    }

    seen.add(columnId);
    return true;
  });
}

type EditableRowKind = "insert" | "persisted";

interface EditableGridRow {
  row: Record<string, unknown>;
  rowKey: string;
  rowKind: EditableRowKind;
}

const STAGED_ROW_DRAFT_ID_KEY = "__ps_draft_id";

function createEditorCellKey(args: {
  columnId: string;
  rowKey: string;
  rowKind: EditableRowKind;
}) {
  return `${args.rowKind}:${args.rowKey}:${args.columnId}`;
}

function createEmptyStagedRowDraft(): Record<string, unknown> {
  return {
    [STAGED_ROW_DRAFT_ID_KEY]: randomUUID(),
  };
}

function getStagedRowDraftId(row: Record<string, unknown>, rowIndex: number) {
  const draftId = row[STAGED_ROW_DRAFT_ID_KEY];

  return typeof draftId === "string" && draftId.length > 0
    ? draftId
    : `draft-${rowIndex}`;
}

function stripDraftMetadataFromStagedRows(rows: Record<string, unknown>[]) {
  return rows.map((row) => {
    const { [STAGED_ROW_DRAFT_ID_KEY]: _draftId, ...persistableRow } = row;

    return persistableRow;
  });
}

function getEditableColumnIds(
  columns: Record<string, Column> | undefined,
  readonly: boolean,
) {
  return Object.values(columns ?? {})
    .filter((column) => isWritableColumn(column, readonly))
    .sort(compareColumnsForEditing)
    .map((column) => column.name);
}

function buildEditorRows(args: {
  displayRows: Record<string, unknown>[];
  persistedRows: Record<string, unknown>[];
  stagedRows: Record<string, unknown>[];
}): EditableGridRow[] {
  const { displayRows, persistedRows, stagedRows } = args;

  return [
    ...stagedRows.map((row, rowIndex) => ({
      row,
      rowKey: getStagedRowDraftId(row, rowIndex),
      rowKind: "insert" as const,
    })),
    ...displayRows.map((row, rowIndex) => ({
      row,
      rowKey: String(
        persistedRows[rowIndex]?.__ps_rowid ?? row.__ps_rowid ?? "",
      ),
      rowKind: "persisted" as const,
    })),
  ];
}

function getAdjacentEditorTarget(args: {
  columnId: string;
  direction: CellEditNavigationDirection;
  editableColumnIds: string[];
  rowKey: string;
  rowKind: EditableRowKind;
  rows: EditableGridRow[];
}) {
  const { columnId, direction, editableColumnIds, rowKey, rowKind, rows } =
    args;
  const rowIndex = rows.findIndex(
    (row) => row.rowKey === rowKey && row.rowKind === rowKind,
  );
  const columnIndex = editableColumnIds.indexOf(columnId);

  if (rowIndex === -1 || columnIndex === -1) {
    return null;
  }

  if (direction === "tab") {
    const nextColumnIndex = columnIndex + 1;

    if (nextColumnIndex < editableColumnIds.length) {
      return {
        columnId: editableColumnIds[nextColumnIndex]!,
        rowKey,
        rowKind,
      };
    }

    const nextRow = rows[rowIndex + 1];

    if (!nextRow) {
      return null;
    }

    return {
      columnId: editableColumnIds[0]!,
      rowKey: nextRow.rowKey,
      rowKind: nextRow.rowKind,
    };
  }

  if (direction === "left" || direction === "right") {
    const delta = direction === "left" ? -1 : 1;
    const targetColumnId = editableColumnIds[columnIndex + delta];

    if (!targetColumnId) {
      return null;
    }

    return {
      columnId: targetColumnId,
      rowKey,
      rowKind,
    };
  }

  const targetRow = rows[rowIndex + (direction === "up" ? -1 : 1)];

  if (!targetRow) {
    return null;
  }

  return {
    columnId,
    rowKey: targetRow.rowKey,
    rowKind: targetRow.rowKind,
  };
}

function isWritableColumn(column: Column, readonly: boolean) {
  return !readonly && !column.isAutoincrement && !column.isComputed;
}

function compareColumnsForEditing(left: Column, right: Column) {
  const leftPk = left.pkPosition || Infinity;
  const rightPk = right.pkPosition || Infinity;
  const delta = leftPk - rightPk;

  if (Number.isFinite(delta)) {
    return delta || left.name.localeCompare(right.name);
  }

  if (Number.isNaN(delta)) {
    return left.name.localeCompare(right.name);
  }

  return delta;
}

function getDefaultTableColumnIds(args: {
  backRelationColumns: BackRelationColumnMeta[];
  columns: Record<string, Column> | undefined;
}) {
  const { backRelationColumns, columns } = args;

  return [
    ...Object.values(columns ?? {})
      .sort(compareColumnsForEditing)
      .map((column) => column.name),
    ...backRelationColumns.map((column) => column.name),
  ];
}

function resolveWalHistoryKeyClause(args: {
  columns: Record<string, Column> | undefined;
  rows: Record<string, unknown>[];
  rowSelectionState: Record<string, boolean>;
}): string | null {
  const { columns, rows, rowSelectionState } = args;
  const selectedRowIds = Object.entries(rowSelectionState)
    .filter(([, isSelected]) => isSelected)
    .map(([rowId]) => rowId);

  if (selectedRowIds.length !== 1) {
    return null;
  }

  const primaryKeyColumns = Object.values(columns ?? {})
    .filter((column) => column.pkPosition != null)
    .sort((left, right) => (left.pkPosition ?? 0) - (right.pkPosition ?? 0));

  if (primaryKeyColumns.length !== 1) {
    return null;
  }

  const selectedRow = rows.find(
    (row) => String(row.__ps_rowid ?? "") === selectedRowIds[0],
  );

  if (!selectedRow) {
    return null;
  }

  const primaryKeyValue = selectedRow[primaryKeyColumns[0]!.name];

  if (primaryKeyValue == null) {
    return null;
  }

  return `key:${JSON.stringify(String(primaryKeyValue))}`;
}

function BackRelationHeaderCell(props: { name: string }) {
  const { name } = props;

  return (
    <div className="flex h-full min-w-0 items-center px-2">
      <span className="min-w-0 truncate font-mono text-xs text-foreground/90">
        {name}
      </span>
    </div>
  );
}

function upsertStagedCellUpdate(
  stagedUpdates: NonNullable<TableUiState["stagedUpdates"]>,
  args: {
    columnName: string;
    row: Record<string, unknown>;
    rowId: string;
    value: unknown;
  },
) {
  const { columnName, row, rowId, value } = args;
  const nextStagedUpdates = [...stagedUpdates];
  const existingIndex = nextStagedUpdates.findIndex(
    (stagedUpdate) => stagedUpdate.rowId === rowId,
  );
  const existing = nextStagedUpdates[existingIndex];
  const baseRow = existing?.row ?? row;
  const nextChanges = { ...(existing?.changes ?? {}) };

  if (isDeepEqual(baseRow[columnName], value)) {
    delete nextChanges[columnName];
  } else {
    nextChanges[columnName] = value;
  }

  if (Object.keys(nextChanges).length === 0) {
    if (existingIndex !== -1) {
      nextStagedUpdates.splice(existingIndex, 1);
    }

    return nextStagedUpdates;
  }

  const nextStagedUpdate = {
    changes: nextChanges,
    row: baseRow,
    rowId,
  };

  if (existingIndex === -1) {
    nextStagedUpdates.push(nextStagedUpdate);
    return nextStagedUpdates;
  }

  nextStagedUpdates[existingIndex] = nextStagedUpdate;
  return nextStagedUpdates;
}

function upsertStagedRowUpdates(
  stagedUpdates: NonNullable<TableUiState["stagedUpdates"]>,
  updates: Array<{
    changes: Record<string, unknown>;
    row: Record<string, unknown>;
  }>,
) {
  let nextStagedUpdates = stagedUpdates;

  for (const update of updates) {
    const rowId = String(update.row.__ps_rowid ?? "");

    if (!rowId) {
      continue;
    }

    for (const [columnName, value] of Object.entries(update.changes)) {
      nextStagedUpdates = upsertStagedCellUpdate(nextStagedUpdates, {
        columnName,
        row: update.row,
        rowId,
        value,
      });
    }
  }

  return nextStagedUpdates;
}

function getSaveStagedRowsLabel(rowCount: number) {
  return `Save ${rowCount} ${rowCount === 1 ? "row" : "rows"}`;
}

function getDiscardConfirmationPrompt(cellCount: number) {
  return `Discard edits to ${cellCount} ${cellCount === 1 ? "cell" : "cells"}?`;
}

function getSaveConfirmationPrompt(rowCount: number) {
  return `Commit ${rowCount} updated ${rowCount === 1 ? "row" : "rows"} to the database?`;
}

function getSaveStagedRowsSuccessMessage(rowCount: number) {
  return `${rowCount === 1 ? "Row" : "Rows"} saved successfully`;
}

function getStagedCellCount(args: {
  stagedRows: Record<string, unknown>[];
  stagedUpdates: Array<{ changes: Record<string, unknown> }>;
}) {
  const { stagedRows, stagedUpdates } = args;
  const stagedRowCellCount = stagedRows.reduce((count, row) => {
    const draftCellCount = Object.keys(row).filter(
      (key) => key !== STAGED_ROW_DRAFT_ID_KEY,
    ).length;

    return count + Math.max(draftCellCount, 1);
  }, 0);
  const stagedUpdateCellCount = stagedUpdates.reduce(
    (count, stagedUpdate) => count + Object.keys(stagedUpdate.changes).length,
    0,
  );

  return stagedRowCellCount + stagedUpdateCellCount;
}

function getFocusedCellDirection(key: string) {
  switch (key) {
    case "ArrowUp":
      return "up" as const;
    case "ArrowDown":
      return "down" as const;
    case "ArrowLeft":
      return "left" as const;
    case "ArrowRight":
      return "right" as const;
    default:
      return null;
  }
}

function isKeyboardEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  if (!target.isConnected) {
    return false;
  }

  const tagName = target.tagName.toLowerCase();

  if (tagName === "input" || tagName === "textarea" || tagName === "select") {
    return true;
  }

  return target.isContentEditable;
}

const INTERACTIVE_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "menuitem",
  "option",
  "radio",
  "switch",
  "tab",
]);

/**
 * Buttons, links and other controls that handle Enter and arrow keys
 * themselves. The grid's own focus target is a plain container, so this never
 * matches while the grid has focus.
 */
function isInteractiveControl(target: Element | null): boolean {
  if (!(target instanceof HTMLElement) || !target.isConnected) {
    return false;
  }

  const tagName = target.tagName.toLowerCase();

  if (
    tagName === "button" ||
    tagName === "summary" ||
    (tagName === "a" && target.hasAttribute("href"))
  ) {
    return true;
  }

  return INTERACTIVE_ROLES.has(target.getAttribute("role") ?? "");
}

function toPersistedSelectionCoordinate(args: {
  columnIds: string[];
  focusedCell: GridFocusedCell | null;
  stagedRowCount: number;
}): GridCellCoordinate | null {
  const { columnIds, focusedCell, stagedRowCount } = args;

  if (!focusedCell || focusedCell.rowIndex < stagedRowCount) {
    return null;
  }

  const columnIndex = columnIds.indexOf(focusedCell.columnId);

  if (columnIndex === -1) {
    return null;
  }

  return {
    columnId: focusedCell.columnId,
    columnIndex,
    rowIndex: focusedCell.rowIndex - stagedRowCount,
  };
}

function isGridFocusedCell(value: unknown): value is GridFocusedCell | null {
  if (value == null) {
    return true;
  }

  if (typeof value !== "object") {
    return false;
  }

  return (
    "columnId" in value &&
    typeof value.columnId === "string" &&
    "rowIndex" in value &&
    Number.isInteger(value.rowIndex)
  );
}

function handleBinaryDialogKeyDown(args: {
  event: ReactKeyboardEvent<HTMLDivElement>;
  onPrimaryAction: () => void;
  onSecondaryAction: () => void;
  primaryRef: { current: HTMLButtonElement | null };
  secondaryRef: { current: HTMLButtonElement | null };
}) {
  const {
    event,
    onPrimaryAction,
    onSecondaryAction,
    primaryRef,
    secondaryRef,
  } = args;

  if (
    event.key !== "ArrowLeft" &&
    event.key !== "ArrowRight" &&
    event.key !== "ArrowUp" &&
    event.key !== "ArrowDown" &&
    event.key !== "Enter"
  ) {
    return;
  }

  const activeElement = document.activeElement;
  const activeAction =
    activeElement === secondaryRef.current ? "secondary" : "primary";

  if (event.key === "Enter") {
    event.preventDefault();

    if (activeAction === "primary") {
      onPrimaryAction();
      return;
    }

    onSecondaryAction();
    return;
  }

  event.preventDefault();

  if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
    primaryRef.current?.focus();
    return;
  }

  secondaryRef.current?.focus();
}

type BinaryAlertDialogProps = {
  onOpenChange: (open: boolean) => void;
  onPrimaryAction: () => void;
  open: boolean;
  primaryClassName?: string;
  primaryLabel: string;
  primaryVariant?: ButtonProps["variant"];
  prompt: string;
  secondaryLabel: string;
  title: string;
};

function BinaryAlertDialog(props: BinaryAlertDialogProps) {
  const {
    onOpenChange,
    onPrimaryAction,
    open,
    primaryClassName,
    primaryLabel,
    primaryVariant = "default",
    prompt,
    secondaryLabel,
    title,
  } = props;
  const primaryButtonRef = useRef<HTMLButtonElement | null>(null);
  const secondaryButtonRef = useRef<HTMLButtonElement | null>(null);

  const handleSecondaryAction = useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        className="max-w-[280px] gap-4 rounded-lg p-4 font-sans"
        onKeyDown={(event) =>
          handleBinaryDialogKeyDown({
            event,
            onPrimaryAction,
            onSecondaryAction: handleSecondaryAction,
            primaryRef: primaryButtonRef,
            secondaryRef: secondaryButtonRef,
          })
        }
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          primaryButtonRef.current?.focus();
        }}
      >
        <AlertDialogHeader className="gap-0 text-left">
          <AlertDialogTitle className="sr-only">{title}</AlertDialogTitle>
          <AlertDialogDescription className="font-sans text-sm leading-5 font-medium text-foreground">
            {prompt}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-row justify-end gap-2">
          <AlertDialogAction
            ref={primaryButtonRef}
            size="sm"
            variant={primaryVariant}
            className={primaryClassName}
            onClick={onPrimaryAction}
          >
            {primaryLabel}
          </AlertDialogAction>
          <AlertDialogCancel
            ref={secondaryButtonRef}
            size="sm"
            variant="outline"
            onClick={handleSecondaryAction}
          >
            {secondaryLabel}
          </AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function adapterSupportsSqlLint(adapter: Adapter): adapter is Adapter & {
  sqlLint: NonNullable<Adapter["sqlLint"]>;
} {
  return typeof adapter.sqlLint === "function";
}

function getPageCount(
  rowCount: number | bigint | NumericString | BigIntString,
  pageSize: number,
): number | undefined {
  if (rowCount === Infinity) {
    return;
  }

  const pageCount = Number(
    (BigInt(rowCount) + BigInt(pageSize) - BigInt(1)) / BigInt(pageSize),
  );

  return Number.isSafeInteger(pageCount) ? pageCount : Number.MAX_SAFE_INTEGER;
}

function getInfiniteScrollResetKey(args: {
  activeRowSearchTerm: string;
  filter: FilterGroup;
  pageSize: number;
  selectionScopeKey: string | undefined;
  sortingState: ReturnType<typeof useSorting>["sortingState"];
}): string {
  const {
    activeRowSearchTerm,
    filter,
    pageSize,
    selectionScopeKey,
    sortingState,
  } = args;

  return JSON.stringify({
    activeRowSearchTerm,
    filter,
    pageSize,
    sortingState,
    table: selectionScopeKey ?? "",
  });
}

function hasMoreRowsToLoad(
  rowCount: number | bigint | NumericString | BigIntString,
  loadedRowCount: number,
): boolean {
  if (rowCount === Infinity) {
    return true;
  }

  return BigInt(rowCount) > BigInt(loadedRowCount);
}
