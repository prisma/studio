import {
  type Collection,
  createCollection,
  localOnlyCollectionOptions,
  localStorageCollectionOptions,
  useLiveQuery,
} from "@tanstack/react-db";
import {
  hashKey,
  QueryClient,
  QueryClientProvider,
  type QueryKey,
} from "@tanstack/react-query";
// import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { hasWindow, isCI, process } from "std-env";

import type { Adapter, BigIntString, NumericString } from "@/data";
import { formatDatabaseLabel } from "@/data/database-label";
import {
  isStudioLlmResponse,
  type StudioLlm,
  StudioLlmError,
  type StudioLlmRequest,
} from "@/data/llm";

import { check } from "../../checkpoint";
import { Toaster } from "../components/ui/sonner";
import type { EditingFilterGroup } from "../hooks/filter-utils";
import { createUrl, NavigationContextProvider } from "../hooks/use-navigation";
import { CustomTheme, useTheme } from "../hooks/use-theme";
import shortUUID from "../lib/short-uuid";
import { NuqsHashAdapter } from "./NuqsHashAdapter";
import { StudioEvent, StudioEventBase, StudioOperationEvent } from "./Studio";
import { instrumentTanStackCollectionMutations } from "./tanstack-db-mutation-guard";

declare const VERSION_INJECTED_AT_BUILD_TIME: string;

const STUDIO_UI_STATE_ID = "studio-ui-state";
const STUDIO_UI_STORAGE_KEY = "prisma-studio-ui-state-v1";
const SQL_EDITOR_STATE_ID = "studio-sql-editor-state";
const SQL_EDITOR_STORAGE_KEY = "prisma-studio-sql-editor-state-v1";
const UI_PERSISTENT_STATE_STORAGE_KEY = "prisma-studio-persistent-ui-state-v1";
const DEFAULT_TABLE_PAGE_SIZE = 25;
export const DEFAULT_NAVIGATION_WIDTH = 192;
export const MIN_NAVIGATION_WIDTH = 192;
export const MAX_NAVIGATION_WIDTH = 520;
const SYSTEM_THEME_MEDIA_QUERY = "(prefers-color-scheme: dark)";
const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";

export type StudioThemeMode = "dark" | "light" | "system";

export const STUDIO_VIEWS = [
  "table",
  "schema",
  "queries",
  "console",
  "sql",
  "migrations",
  "stream",
  "temporal",
] as const;

export type StudioView = (typeof STUDIO_VIEWS)[number];

const STUDIO_VIEW_SET: ReadonlySet<string> = new Set(STUDIO_VIEWS);

export function isStudioView(value: unknown): value is StudioView {
  return typeof value === "string" && STUDIO_VIEW_SET.has(value);
}

export const DATABASE_STUDIO_VIEWS: ReadonlySet<StudioView> = new Set([
  "table",
  "schema",
  "queries",
  "console",
  "sql",
  "migrations",
]);

export interface StudioChromeOptions {
  /**
   * Show PK, FK, auto-increment, and computed badges in table column headers
   * (the required `*` indicator remains visible). Defaults to `true`.
   */
  columnBadges?: boolean;
  /**
   * Show inline database column type labels in table column headers and the
   * type/nullable header strip in cell editors. When `false`, truncated column
   * headers still show a name-only tooltip without a type line. Defaults to
   * `true`.
   */
  columnTypes?: boolean;
  /** Enable Studio's command palette and its ⌘K / Ctrl+K shortcut. Defaults to `true`. */
  commandPalette?: boolean;
  /** Frame the main pane as an inset card inside the shell. Set to `false` for flush embedding. Defaults to `true`. */
  inset?: boolean;
  /**
   * Show Studio's left navigation sidebar and its header toggle button. When
   * `false`, the host is responsible for displaying which database or service
   * is open. Defaults to `true`.
   */
  navigation?: boolean;
  /** Show the "Refresh schema" button in the table toolbar and its tooltip hint. Defaults to `true`. */
  refreshSchema?: boolean;
  /**
   * Show the active table name heading visibly in the table toolbar. When
   * `false`, the heading remains visually hidden (`sr-only`) for accessibility.
   * Defaults to `true`.
   */
  tableHeading?: boolean;
}

export type ResolvedStudioChromeOptions = Required<StudioChromeOptions>;

export const DEFAULT_STUDIO_CHROME: ResolvedStudioChromeOptions = {
  columnBadges: true,
  columnTypes: true,
  commandPalette: true,
  inset: true,
  navigation: true,
  refreshSchema: true,
  tableHeading: true,
};

export interface StudioLocation {
  /** Active database schema name, or `""` when `hasDatabase` is `false`. */
  schema: string;
  /** Active table name when `view === "table"` and a table is selected; otherwise `null`. */
  table: string | null;
  /** Active resolved Studio view, or `null` when unknown or when `allowedViews` leaves no runnable view. */
  view: StudioView | null;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (update: () => void | Promise<void>) => {
    finished: Promise<void>;
    ready: Promise<void>;
    skipTransition: () => void;
    updateCallbackDone: Promise<void>;
  };
};

function isCheckpointDisabled(): boolean {
  return process.env.CHECKPOINT_DISABLE?.trim() === "1";
}

function getDocumentDarkMode(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark")
  );
}

function getSystemThemeMediaQueryList(): MediaQueryList | null {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return null;
  }

  return window.matchMedia(SYSTEM_THEME_MEDIA_QUERY);
}

function getSystemDarkMode(): boolean {
  return getSystemThemeMediaQueryList()?.matches ?? getDocumentDarkMode();
}

function subscribeToSystemDarkMode(onChange: () => void): () => void {
  const mediaQueryList = getSystemThemeMediaQueryList();

  if (mediaQueryList) {
    if (typeof mediaQueryList.addEventListener === "function") {
      mediaQueryList.addEventListener("change", onChange);

      return () => mediaQueryList.removeEventListener("change", onChange);
    }

    mediaQueryList.addListener(onChange);

    return () => mediaQueryList.removeListener(onChange);
  }

  const observer = new MutationObserver(onChange);

  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });

  return () => observer.disconnect();
}

function prefersReducedMotion(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }

  return window.matchMedia(REDUCED_MOTION_MEDIA_QUERY).matches;
}

function getViewTransitionStarter():
  | DocumentWithViewTransition["startViewTransition"]
  | undefined {
  if (typeof document === "undefined" || prefersReducedMotion()) {
    return undefined;
  }

  const documentWithViewTransition = document as DocumentWithViewTransition;
  const startViewTransition = documentWithViewTransition.startViewTransition;

  if (typeof startViewTransition !== "function") {
    return undefined;
  }

  return startViewTransition.bind(documentWithViewTransition);
}

function normalizeThemeMode(
  themeMode: unknown,
  isDarkMode: unknown,
): StudioThemeMode {
  if (themeMode === "dark" || themeMode === "light" || themeMode === "system") {
    return themeMode;
  }

  if (typeof isDarkMode === "boolean") {
    return isDarkMode ? "dark" : "light";
  }

  return "system";
}

export interface StudioUiState {
  id: string;
  isNavigationOpen: boolean;
  themeMode: StudioThemeMode;
  navigationWidth: number;
  tablePageSize: number;
  isInfiniteScrollEnabled: boolean;
}

export interface TableUiState {
  id: string;
  editingFilter: EditingFilterGroup;
  rowSelectionState: Record<string, boolean>;
  stagedRows: Record<string, unknown>[];
  stagedUpdates?: Array<{
    changes: Record<string, unknown>;
    row: Record<string, unknown>;
    rowId: string;
  }>;
}

export interface TableQueryMetaState {
  id: string;
  filteredRowCount: number | bigint | NumericString | BigIntString;
}

export interface TableQueryExecutionState {
  activeController: AbortController | null;
  latestRequestId: number;
}

export interface StudioLocalUiState {
  id: string;
  value: unknown;
}

export interface SqlEditorState {
  aiPromptHistory?: string[];
  id: string;
  queryText?: string;
}

export interface NavigationTableNameState {
  id: string;
  schema: string;
  table: string;
  qualifiedName: string;
}

interface SupportsCleanup {
  cleanup?: () => Promise<void>;
}

function hasCleanup(value: unknown): value is SupportsCleanup {
  return typeof value === "object" && value !== null && "cleanup" in value;
}

function cleanupRowsCollection(collection: unknown): void {
  if (hasCleanup(collection) && typeof collection.cleanup === "function") {
    void collection.cleanup().catch((error) => {
      console.error("Failed to cleanup cached rows collection", error);
    });
  }
}

/**
 * Creates Studio's QueryClient and drops a cached rows collection once
 * TanStack Query garbage-collects its query (`gcTime` after the view that
 * used it unmounted). At that point `@tanstack/query-db-collection` deletes
 * the collection's rows and forgets the query, so reusing the collection
 * would show an empty table that never refetches. Dropping it makes the next
 * visit build a fresh collection that fetches again.
 *
 * The listener is added before any collection exists, so it runs before the
 * collection's own `removed` handler, and `cleanup()` unsubscribes that
 * handler before it runs.
 */
function createStudioQueryClient(
  rowsCollectionCache: Map<string, unknown>,
  rowsCollectionKeyByQueryHash: Map<string, string>,
): QueryClient {
  const queryClient = new QueryClient();

  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "removed") {
      return;
    }

    const key = rowsCollectionKeyByQueryHash.get(event.query.queryHash);

    // Garbage collection only removes queries nobody observes. A query that
    // still has observers was removed on purpose (for example by the old
    // adapter's collection cleanup) while an open view uses the same key.
    if (key === undefined || event.query.getObserversCount() > 0) {
      return;
    }

    rowsCollectionKeyByQueryHash.delete(event.query.queryHash);
    const collection = rowsCollectionCache.get(key);
    rowsCollectionCache.delete(key);
    cleanupRowsCollection(collection);
  });

  return queryClient;
}

function getDefaultStudioUiState(): StudioUiState {
  return {
    id: STUDIO_UI_STATE_ID,
    isNavigationOpen: true,
    themeMode: "system",
    navigationWidth: DEFAULT_NAVIGATION_WIDTH,
    tablePageSize: DEFAULT_TABLE_PAGE_SIZE,
    isInfiniteScrollEnabled: false,
  };
}

function normalizeNavigationWidth(width: unknown): number {
  if (
    typeof width === "number" &&
    Number.isFinite(width) &&
    Number.isSafeInteger(Math.round(width))
  ) {
    return Math.min(
      MAX_NAVIGATION_WIDTH,
      Math.max(MIN_NAVIGATION_WIDTH, Math.round(width)),
    );
  }

  return DEFAULT_NAVIGATION_WIDTH;
}

function normalizeTablePageSize(pageSize: unknown): number {
  if (
    typeof pageSize === "number" &&
    Number.isInteger(pageSize) &&
    Number.isSafeInteger(pageSize) &&
    pageSize > 0
  ) {
    return pageSize;
  }

  return DEFAULT_TABLE_PAGE_SIZE;
}

function normalizeStudioUiState(
  // Rows stored before `themeMode` existed only carry `isDarkMode`.
  state: (Partial<StudioUiState> & { isDarkMode?: unknown }) | undefined,
): StudioUiState {
  const defaults = getDefaultStudioUiState();
  const themeMode = normalizeThemeMode(state?.themeMode, state?.isDarkMode);

  return {
    ...defaults,
    ...state,
    themeMode,
    navigationWidth: normalizeNavigationWidth(state?.navigationWidth),
    tablePageSize: normalizeTablePageSize(state?.tablePageSize),
    isInfiniteScrollEnabled: state?.isInfiniteScrollEnabled ?? false,
  };
}

/**
 * Studio context value interface
 */
interface StudioContextValue {
  adapter: Adapter;
  allowedViews?: readonly StudioView[];
  chrome: ResolvedStudioChromeOptions;
  /** The embedder's database label, already stripped of credentials. */
  databaseLabel: string | null;
  documentTitle: boolean;
  hasDatabase: boolean;
  isViewAllowed: (view: StudioView) => boolean;
  llm?: StudioLlm;
  onLocationChange?: (location: StudioLocation) => void;
  queryInsights?: Adapter["queryInsights"];
  streamsUrl?: string;
  temporalUrl?: string;
  hasAiFilter: boolean;
  hasAiQueryRecommendations: boolean;
  hasAiSql: boolean;
  hasQueryInsights: boolean;
  requestLlm: (request: StudioLlmRequest) => Promise<string>;
  onEvent: (event: StudioEventBase) => void;
  operationEvents: StudioOperationEvent[];
  isNavigationOpen: boolean;
  toggleNavigation: () => void;
  isDarkMode: boolean;
  themeMode: StudioThemeMode;
  /** The host controls the theme mode and does not accept changes to it. */
  isThemeModeLocked: boolean;
  setThemeMode: (themeMode: StudioThemeMode) => void;
  navigationWidth: number;
  setNavigationWidth: (width: number) => void;
  tablePageSize: number;
  setTablePageSize: (pageSize: number) => void;
  isInfiniteScrollEnabled: boolean;
  setInfiniteScrollEnabled: (enabled: boolean) => void;
  hasCustomTheme: boolean;
  queryClient: QueryClient;
  tableUiStateCollection: Collection<TableUiState, string | number>;
  tableQueryMetaCollection: Collection<TableQueryMetaState, string | number>;
  uiLocalStateCollection: Collection<StudioLocalUiState, string | number>;
  uiPersistentStateCollection: Collection<StudioLocalUiState, string | number>;
  sqlEditorStateCollection: Collection<SqlEditorState, string | number>;
  navigationTableNamesCollection: Collection<
    NavigationTableNameState,
    string | number
  >;
  /**
   * Returns the cached rows collection for `key`, creating it on first use.
   * Pass the collection's query key so the cached collection is dropped once
   * TanStack Query garbage-collects that query.
   */
  getOrCreateRowsCollection<T>(
    key: string,
    factory: () => T,
    queryKey?: QueryKey,
  ): T;
  getOrCreateTableQueryExecutionState: (
    key: string,
  ) => TableQueryExecutionState;
}

/**
 * Context for sharing Studio state across components
 */
const StudioContext = createContext<StudioContextValue | undefined>(undefined);

export type StudioContextProviderProps = PropsWithChildren<{
  adapter: Adapter;
  allowedViews?: readonly StudioView[];
  chrome?: StudioChromeOptions;
  databaseLabel?: string;
  documentTitle?: boolean;
  hasDatabase?: boolean;
  llm?: StudioLlm;
  onEvent?: (event: StudioEvent) => void;
  onLocationChange?: (location: StudioLocation) => void;
  onThemeModeChange?: (themeMode: StudioThemeMode) => void;
  streamsUrl?: string;
  temporalUrl?: string;
  theme?: CustomTheme | string;
  themeMode?: StudioThemeMode;
}>;

export function StudioContextProvider(props: StudioContextProviderProps) {
  const {
    children,
    onEvent: emitEvent,
    onLocationChange,
    adapter,
    allowedViews: rawAllowedViews,
    chrome: rawChrome,
    databaseLabel: rawDatabaseLabel,
    documentTitle = false,
    hasDatabase = true,
    llm,
    onThemeModeChange,
    streamsUrl,
    temporalUrl,
    theme,
    themeMode: hostThemeMode,
  } = props;
  const chromeColumnBadges =
    rawChrome?.columnBadges ?? DEFAULT_STUDIO_CHROME.columnBadges;
  const chromeColumnTypes =
    rawChrome?.columnTypes ?? DEFAULT_STUDIO_CHROME.columnTypes;
  const chromeCommandPalette =
    rawChrome?.commandPalette ?? DEFAULT_STUDIO_CHROME.commandPalette;
  const chromeInset = rawChrome?.inset ?? DEFAULT_STUDIO_CHROME.inset;
  const chromeNavigation =
    rawChrome?.navigation ?? DEFAULT_STUDIO_CHROME.navigation;
  const chromeRefreshSchema =
    rawChrome?.refreshSchema ?? DEFAULT_STUDIO_CHROME.refreshSchema;
  const chromeTableHeading =
    rawChrome?.tableHeading ?? DEFAULT_STUDIO_CHROME.tableHeading;
  const chrome = useMemo<ResolvedStudioChromeOptions>(
    () => ({
      columnBadges: chromeColumnBadges,
      columnTypes: chromeColumnTypes,
      commandPalette: chromeCommandPalette,
      inset: chromeInset,
      navigation: chromeNavigation,
      refreshSchema: chromeRefreshSchema,
      tableHeading: chromeTableHeading,
    }),
    [
      chromeColumnBadges,
      chromeColumnTypes,
      chromeCommandPalette,
      chromeInset,
      chromeNavigation,
      chromeRefreshSchema,
      chromeTableHeading,
    ],
  );
  const allowedViewsKey =
    rawAllowedViews === undefined ? "__all__" : JSON.stringify(rawAllowedViews);
  const allowedViews = useMemo<readonly StudioView[] | undefined>(
    () => (rawAllowedViews === undefined ? undefined : [...rawAllowedViews]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allowedViewsKey],
  );
  const allowedViewSet = useMemo<ReadonlySet<StudioView> | null>(
    () => (allowedViews === undefined ? null : new Set(allowedViews)),
    [allowedViews],
  );
  const isViewAllowed = useCallback(
    (view: StudioView) =>
      allowedViewSet === null ? true : allowedViewSet.has(view),
    [allowedViewSet],
  );
  const isViewAllowedRef = useRef(isViewAllowed);
  isViewAllowedRef.current = isViewAllowed;
  // Strip credentials once, at the boundary, so no raw connection string is
  // ever held in Studio state or rendered.
  const databaseLabel = useMemo(
    () => formatDatabaseLabel(rawDatabaseLabel),
    [rawDatabaseLabel],
  );

  const previousDatabaseConfigRef = useRef({ adapter, hasDatabase });
  const signatureRef = useRef(shortUUID.generate());
  const rowsCollectionCacheRef = useRef(new Map<string, unknown>());
  const rowsCollectionKeyByQueryHashRef = useRef(new Map<string, string>());
  const queryClientRef = useRef<QueryClient | null>(null);
  queryClientRef.current ??= createStudioQueryClient(
    rowsCollectionCacheRef.current,
    rowsCollectionKeyByQueryHashRef.current,
  );
  const tableQueryExecutionStateCacheRef = useRef(
    new Map<string, TableQueryExecutionState>(),
  );
  const studioUiCollectionRef = useRef(
    instrumentTanStackCollectionMutations(
      createCollection(
        localStorageCollectionOptions<StudioUiState>({
          id: STUDIO_UI_STATE_ID,
          storageKey: STUDIO_UI_STORAGE_KEY,
          getKey(item) {
            return item.id;
          },
        }),
      ),
      { collectionName: "studio-ui-state" },
    ),
  );
  const operationEventsCollectionRef = useRef(
    instrumentTanStackCollectionMutations(
      createCollection(
        localOnlyCollectionOptions<StudioOperationEvent>({
          id: "studio-operation-events",
          getKey(item) {
            return item.eventId;
          },
          initialData: [],
        }),
      ),
      { collectionName: "studio-operation-events" },
    ),
  );
  const tableUiStateCollectionRef = useRef(
    instrumentTanStackCollectionMutations(
      createCollection(
        localOnlyCollectionOptions<TableUiState>({
          id: "studio-table-ui-state",
          getKey(item) {
            return item.id;
          },
          initialData: [],
        }),
      ),
      { collectionName: "studio-table-ui-state" },
    ),
  );
  const tableQueryMetaCollectionRef = useRef(
    instrumentTanStackCollectionMutations(
      createCollection(
        localOnlyCollectionOptions<TableQueryMetaState>({
          id: "studio-table-query-meta",
          getKey(item) {
            return item.id;
          },
          initialData: [],
        }),
      ),
      { collectionName: "studio-table-query-meta" },
    ),
  );
  const uiLocalStateCollectionRef = useRef(
    instrumentTanStackCollectionMutations(
      createCollection(
        localOnlyCollectionOptions<StudioLocalUiState>({
          id: "studio-local-ui-state",
          getKey(item) {
            return item.id;
          },
          initialData: [],
        }),
      ),
      { collectionName: "studio-local-ui-state" },
    ),
  );
  const uiPersistentStateCollectionRef = useRef(
    instrumentTanStackCollectionMutations(
      createCollection(
        localStorageCollectionOptions<StudioLocalUiState>({
          id: "studio-persistent-ui-state",
          storageKey: UI_PERSISTENT_STATE_STORAGE_KEY,
          getKey(item) {
            return item.id;
          },
        }),
      ),
      { collectionName: "studio-persistent-ui-state" },
    ),
  );
  const sqlEditorStateCollectionRef = useRef(
    instrumentTanStackCollectionMutations(
      createCollection(
        localStorageCollectionOptions<SqlEditorState>({
          id: SQL_EDITOR_STATE_ID,
          storageKey: SQL_EDITOR_STORAGE_KEY,
          getKey(item) {
            return item.id;
          },
        }),
      ),
      { collectionName: "studio-sql-editor-state" },
    ),
  );
  const navigationTableNamesCollectionRef = useRef(
    instrumentTanStackCollectionMutations(
      createCollection(
        localOnlyCollectionOptions<NavigationTableNameState>({
          id: "studio-navigation-table-names",
          getKey(item) {
            return item.id;
          },
          initialData: [],
        }),
      ),
      { collectionName: "studio-navigation-table-names" },
    ),
  );

  const queryClient = queryClientRef.current;
  const studioUiCollection = studioUiCollectionRef.current;
  const operationEventsCollection = operationEventsCollectionRef.current;
  const tableUiStateCollection = tableUiStateCollectionRef.current;
  const tableQueryMetaCollection = tableQueryMetaCollectionRef.current;
  const uiLocalStateCollection = uiLocalStateCollectionRef.current;
  const uiPersistentStateCollection = uiPersistentStateCollectionRef.current;
  const sqlEditorStateCollection = sqlEditorStateCollectionRef.current;
  const navigationTableNamesCollection =
    navigationTableNamesCollectionRef.current;

  const { data: studioUiRows = [] } = useLiveQuery(studioUiCollection);
  const { data: operationEventsRows = [] } = useLiveQuery(
    operationEventsCollection,
  );

  const studioUiState = normalizeStudioUiState(
    studioUiRows.find((item) => item.id === STUDIO_UI_STATE_ID),
  );

  const isSystemDarkMode = useSyncExternalStore(
    subscribeToSystemDarkMode,
    getSystemDarkMode,
    () => false,
  );
  const themeMode = hostThemeMode ?? studioUiState.themeMode;
  const isDarkMode =
    themeMode === "system" ? isSystemDarkMode : themeMode === "dark";
  const isThemeModeControlled = hostThemeMode !== undefined;
  // View transitions run theme changes later, so they read the current host.
  const hostThemeRef = useRef({ isThemeModeControlled, onThemeModeChange });

  useLayoutEffect(() => {
    hostThemeRef.current = { isThemeModeControlled, onThemeModeChange };
  }, [isThemeModeControlled, onThemeModeChange]);

  const operationEvents = useMemo(
    () =>
      [...operationEventsRows].sort(
        (left, right) =>
          new Date(left.timestamp).getTime() -
          new Date(right.timestamp).getTime(),
      ),
    [operationEventsRows],
  );

  const updateStudioUiState = useCallback(
    (updater: (draft: StudioUiState) => void) => {
      const existingState = studioUiCollection.get(STUDIO_UI_STATE_ID);

      if (!existingState) {
        const nextState = getDefaultStudioUiState();
        updater(nextState);
        studioUiCollection.insert(nextState);
        return;
      }

      studioUiCollection.update(STUDIO_UI_STATE_ID, updater);
    },
    [studioUiCollection],
  );

  const getOrCreateRowsCollection = useCallback(
    <T,>(key: string, factory: () => T, queryKey?: QueryKey): T => {
      const existingCollection = rowsCollectionCacheRef.current.get(key) as
        | T
        | undefined;

      if (existingCollection != null) {
        return existingCollection;
      }

      const newCollection = instrumentTanStackCollectionMutations(factory(), {
        collectionName: `rows:${key}`,
      });
      rowsCollectionCacheRef.current.set(key, newCollection);

      if (queryKey !== undefined) {
        rowsCollectionKeyByQueryHashRef.current.set(hashKey(queryKey), key);
      }

      return newCollection;
    },
    [],
  );

  const clearRowsCollections = useCallback(() => {
    rowsCollectionKeyByQueryHashRef.current.clear();

    for (const collection of rowsCollectionCacheRef.current.values()) {
      cleanupRowsCollection(collection);
    }

    rowsCollectionCacheRef.current.clear();
  }, []);

  const getOrCreateTableQueryExecutionState = useCallback((key: string) => {
    const existingState = tableQueryExecutionStateCacheRef.current.get(key);

    if (existingState != null) {
      return existingState;
    }

    const nextState: TableQueryExecutionState = {
      activeController: null,
      latestRequestId: 0,
    };

    tableQueryExecutionStateCacheRef.current.set(key, nextState);

    return nextState;
  }, []);

  // Ensure the persisted UI state row exists.
  useEffect(() => {
    if (studioUiCollection.has(STUDIO_UI_STATE_ID)) {
      return;
    }

    studioUiCollection.insert(getDefaultStudioUiState());
  }, [studioUiCollection]);

  useEffect(() => {
    const previousDatabaseConfig = previousDatabaseConfigRef.current;
    previousDatabaseConfigRef.current = { adapter, hasDatabase };

    if (
      previousDatabaseConfig.adapter === adapter &&
      previousDatabaseConfig.hasDatabase === hasDatabase
    ) {
      return;
    }

    // If the database configuration changed, then we need to reload.
    for (const state of tableQueryExecutionStateCacheRef.current.values()) {
      state.activeController?.abort();
    }

    tableQueryExecutionStateCacheRef.current.clear();
    clearRowsCollections();
    void queryClient.resetQueries({ exact: false, queryKey: [] });
  }, [adapter, clearRowsCollections, hasDatabase, queryClient]);

  // Use the theme hook to handle custom themes.
  const { hasCustomTheme } = useTheme(theme, isDarkMode);

  const onEvent = useCallback(
    (event: StudioEventBase) => {
      const { name, payload } = event;

      // Always forward the raw error to the user as a toast.
      if (name === "studio_operation_error") {
        // These can be emitted by our tanstack infra.
        if (payload.error.name === "AbortError") {
          return;
        }

        toast.error(`"${payload.operation}" operation failed`, {
          ...(isViewAllowedRef.current("console")
            ? {
                action: {
                  label: "Console",
                  onClick: () => {
                    window.location.hash = createUrl({ viewParam: "console" });
                  },
                },
              }
            : {}),
          description: payload.error.message,
        });
      }

      const eventId = shortUUID.generate();
      const timestamp = new Date().toISOString();

      const enrichedEvent = {
        ...event,
        eventId,
        timestamp,
      } as const satisfies StudioEvent;

      if (
        enrichedEvent.name === "studio_operation_success" ||
        enrichedEvent.name === "studio_operation_error"
      ) {
        operationEventsCollection.insert(enrichedEvent);

        const overflow = operationEventsCollection.size - 100;

        if (overflow > 0) {
          const staleEvents = [...operationEventsCollection.toArray]
            .sort(
              (left, right) =>
                new Date(left.timestamp).getTime() -
                new Date(right.timestamp).getTime(),
            )
            .slice(0, overflow)
            .map((event) => event.eventId);

          if (staleEvents.length > 0) {
            operationEventsCollection.delete(staleEvents);
          }
        }
      }

      emitEvent?.(enrichedEvent);

      // TODO: allow to opt-out in the future, on certain pricing plans.
      // TODO: unblock for all events in the future.
      if (
        name === "studio_launched" &&
        hasWindow &&
        !isCI &&
        !isCheckpointDisabled() &&
        !isPrismaVSCodeExtension() &&
        !isPrismaPlatform()
      ) {
        void check({
          additionalData: {
            eventPayload: payload,
            variant: "free",
          },
          command: name,
          eventId,
          product: "prisma-studio-embedded",
          signature: signatureRef.current,
          skipUpdateCheck: true,
          timestamp: new Date(timestamp),
          version: VERSION_INJECTED_AT_BUILD_TIME,
        }).catch((error) => {
          console.error(error);
        });
      }
    },
    [emitEvent, operationEventsCollection],
  );

  const toggleNavigation = useCallback(() => {
    updateStudioUiState((draft) => {
      draft.isNavigationOpen = !draft.isNavigationOpen;
    });
  }, [updateStudioUiState]);

  const setThemeMode = useCallback(
    (nextThemeMode: StudioThemeMode) => {
      const applyThemeMode = () => {
        flushSync(() => {
          const host = hostThemeRef.current;

          if (host.isThemeModeControlled) {
            host.onThemeModeChange?.(nextThemeMode);
            return;
          }

          updateStudioUiState((draft) => {
            draft.themeMode = nextThemeMode;
          });
        });
      };

      const startViewTransition = getViewTransitionStarter();

      if (typeof startViewTransition === "function") {
        startViewTransition(() => {
          applyThemeMode();
        });
        return;
      }

      applyThemeMode();
    },
    [updateStudioUiState],
  );

  const setTablePageSize = useCallback(
    (pageSize: number) => {
      const normalizedPageSize = normalizeTablePageSize(pageSize);

      updateStudioUiState((draft) => {
        draft.tablePageSize = normalizedPageSize;
      });
    },
    [updateStudioUiState],
  );

  const setNavigationWidth = useCallback(
    (width: number) => {
      const normalizedWidth = normalizeNavigationWidth(width);

      updateStudioUiState((draft) => {
        draft.navigationWidth = normalizedWidth;
      });
    },
    [updateStudioUiState],
  );

  const setInfiniteScrollEnabled = useCallback(
    (enabled: boolean) => {
      updateStudioUiState((draft) => {
        draft.isInfiniteScrollEnabled = enabled;
      });
    },
    [updateStudioUiState],
  );

  const requestLlm = useCallback(
    async (request: StudioLlmRequest): Promise<string> => {
      if (typeof llm === "function") {
        const response = await llm(request);

        if (!isStudioLlmResponse(response)) {
          throw new StudioLlmError({
            code: "request-failed",
            message: "Studio llm() returned an invalid response shape.",
          });
        }

        if (response.ok) {
          return response.text;
        }

        throw new StudioLlmError({
          code: response.code,
          message: response.message,
        });
      }

      throw new StudioLlmError({
        code: "not-configured",
        message: "Studio AI is not configured.",
      });
    },
    [llm],
  );

  const hasAiFilter = typeof llm === "function";
  const hasAiQueryRecommendations = typeof llm === "function";
  const hasAiSql = typeof llm === "function";
  const queryInsights = adapter.queryInsights;
  const hasQueryInsights = typeof queryInsights?.getSnapshot === "function";

  return (
    <QueryClientProvider client={queryClient}>
      <StudioContext.Provider
        value={{
          adapter,
          allowedViews,
          chrome,
          databaseLabel,
          documentTitle,
          hasDatabase,
          isViewAllowed,
          llm,
          onLocationChange,
          queryInsights,
          streamsUrl,
          temporalUrl,
          hasAiFilter,
          hasAiQueryRecommendations,
          hasAiSql,
          hasQueryInsights,
          requestLlm,
          onEvent,
          operationEvents,
          isNavigationOpen: studioUiState.isNavigationOpen,
          toggleNavigation,
          isDarkMode,
          themeMode,
          isThemeModeLocked: isThemeModeControlled && !onThemeModeChange,
          setThemeMode,
          navigationWidth: studioUiState.navigationWidth,
          setNavigationWidth,
          tablePageSize: studioUiState.tablePageSize,
          setTablePageSize,
          isInfiniteScrollEnabled: studioUiState.isInfiniteScrollEnabled,
          setInfiniteScrollEnabled,
          hasCustomTheme,
          queryClient,
          tableUiStateCollection,
          tableQueryMetaCollection,
          uiLocalStateCollection,
          uiPersistentStateCollection,
          sqlEditorStateCollection,
          navigationTableNamesCollection,
          getOrCreateRowsCollection,
          getOrCreateTableQueryExecutionState,
        }}
      >
        <NuqsHashAdapter>
          <NavigationContextProvider>{children}</NavigationContextProvider>
        </NuqsHashAdapter>
      </StudioContext.Provider>
      {/* After the content, so Studio's own root stays the first `.ps` element. */}
      <Toaster theme={isDarkMode ? "dark" : "light"} />
    </QueryClientProvider>
  );
}

export function useOptionalStudio(): StudioContextValue | undefined {
  return useContext(StudioContext);
}

/**
 * Hook to access Studio context
 * @throws Error if used outside of Studio.Provider
 */
export function useStudio(): StudioContextValue {
  const context = useOptionalStudio();

  if (!context) {
    throw new Error(
      "`useStudio` must be used within a `StudioContext.Provider`",
    );
  }

  return context;
}

function isPrismaVSCodeExtension(): boolean {
  return (
    isVSCodeExtension() && "__PVCE__" in window && window.__PVCE__ === true
  );
}

function isVSCodeExtension(): boolean {
  return (
    hasWindow &&
    "acquireVsCodeApi" in window &&
    typeof window.acquireVsCodeApi === "function"
  );
}

function isPrismaPlatform(): boolean {
  if (!hasWindow) {
    return false;
  }

  const { hostname } = window.location;

  return (
    ("__PDPCP__" in window && window.__PDPCP__ === true) ||
    hostname.includes("console.prisma.io") ||
    hostname.includes("datacdn.workers.dev")
  );
}
