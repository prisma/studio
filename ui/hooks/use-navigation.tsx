import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";

import { Adapter, AdapterIntrospectResult } from "@/data";

import {
  DATABASE_STUDIO_VIEWS,
  isStudioView,
  type StudioLocation,
  type StudioView,
  useStudio,
} from "../studio/context";
import {
  getStudioServiceForView,
  recordStudioServiceLocation,
  SERVICE_LOCATIONS_UI_STATE_KEY,
  type StudioServiceLocations,
} from "../studio/navigation-ui-state";
import { useStoredRawHash } from "../studio/NuqsHashAdapter";
import { defaultFilter } from "./filter-utils";
import { useQueryState } from "./nuqs";
import { useIntrospection } from "./use-introspection";
import { detectMigrationTables } from "./use-migrations";
import { useUiState } from "./use-ui-state";
export type * from "./nuqs";

// this type is necessary because nuqs causes issues with our type bundling
type NuqsSetNullableValue<T> = (
  value: T | null | ((prev: T | null) => T | null),
  /** `push` adds a browser history entry, so Back returns to the URL before the change. */
  options?: { history?: "push" | "replace" },
) => Promise<URLSearchParams>;

type ParamName = Exclude<
  Extract<keyof ReturnType<typeof useNavigationInternal>, `${string}Param`>,
  `set${string}`
>;
type UrlValues = Partial<Record<ParamName, string>>;

function getUrlParamName(name: string) {
  if (name === "streamAggregations") {
    return "aggregations";
  }

  return name;
}

export function createUrl(values: UrlValues) {
  const params = Object.entries(values)
    .map(([key, value]) => {
      const name = getUrlParamName(
        key.endsWith("Param") ? key.slice(0, -5) : key,
      );

      if (name === "aggregations" && value.length === 0) {
        return encodeURIComponent(name);
      }

      return `${encodeURIComponent(name)}=${encodeURIComponent(value)}`;
    })
    .join("&");
  return `#${params}`;
}

interface ViewCapabilities {
  hasDatabase: boolean;
  hasMigrations: boolean;
  hasQueryInsights: boolean;
  hasStreamsServer: boolean;
  hasTemporalServer: boolean;
}

function isViewRunnable(view: StudioView, caps: ViewCapabilities): boolean {
  if (DATABASE_STUDIO_VIEWS.has(view)) {
    if (!caps.hasDatabase) {
      return false;
    }

    if (view === "queries") {
      return caps.hasQueryInsights;
    }

    if (view === "migrations") {
      return caps.hasMigrations;
    }

    return true;
  }

  if (view === "stream") {
    return caps.hasStreamsServer;
  }

  if (view === "temporal") {
    return caps.hasTemporalServer;
  }

  return false;
}

function getDefaultParams(args: {
  adapter: Adapter;
  allowedViews?: readonly StudioView[];
  hasDatabase: boolean;
  hasMigrations: boolean;
  hasQueryInsights: boolean;
  hasStreamsServer: boolean;
  hasTemporalServer: boolean;
  introspection: AdapterIntrospectResult;
}) {
  const {
    adapter,
    allowedViews,
    hasDatabase,
    hasMigrations,
    hasQueryInsights,
    hasStreamsServer,
    hasTemporalServer,
    introspection,
  } = args;
  const { schemas } = introspection;
  const { defaultSchema } = adapter;

  const schema = defaultSchema ?? Object.keys(schemas)[0] ?? "public";
  const table = Object.keys(schemas[schema]?.tables ?? {})[0] ?? "";
  const filter = JSON.stringify(defaultFilter);
  const pageIndex = "0";
  const pageSize = "25";
  const search = "";
  const searchScope = "table";
  const caps: ViewCapabilities = {
    hasDatabase,
    hasMigrations,
    hasQueryInsights,
    hasStreamsServer,
    hasTemporalServer,
  };
  const preferredView: StudioView = !hasDatabase
    ? hasStreamsServer
      ? "stream"
      : hasTemporalServer
        ? "temporal"
        : "table"
    : "table";
  const view: StudioView | null =
    allowedViews === undefined
      ? preferredView
      : (allowedViews.find(
          (candidate) =>
            isStudioView(candidate) && isViewRunnable(candidate, caps),
        ) ?? null);

  return {
    schema,
    table,
    filter,
    pageIndex,
    pageSize,
    search,
    searchScope,
    view,
  };
}

const NO_SERVICE_LOCATIONS: StudioServiceLocations = {};

function buildNavigationTableNames(introspection: AdapterIntrospectResult) {
  const rows: Array<{
    id: string;
    schema: string;
    table: string;
    qualifiedName: string;
  }> = [];

  for (const [schemaName, schema] of Object.entries(introspection.schemas)) {
    for (const tableName of Object.keys(schema.tables)) {
      rows.push({
        id: `${schemaName}.${tableName}`,
        schema: schemaName,
        table: tableName,
        qualifiedName: `${schemaName}.${tableName}`,
      });
    }
  }

  return rows;
}

/**
 * Deals with managing the URLS in *their raw form*, and does not deal with
 * sezialization.  This is emant to be a centralized hook for the url
 * management, if there are extra needs beyond simple read an writes, then
 * implement a specialized hook instead.
 */
function useNavigationInternal() {
  const {
    adapter,
    allowedViews,
    hasDatabase,
    hasQueryInsights,
    isViewAllowed,
    navigationTableNamesCollection,
    onLocationChange,
    streamsUrl,
    temporalUrl,
  } = useStudio();
  const {
    data: introspection,
    hasResolvedIntrospection,
    isFetching,
  } = useIntrospection();

  const { schemas } = introspection;
  const hasStreamsServer = typeof streamsUrl === "string";
  const hasTemporalServer =
    typeof temporalUrl === "string" && temporalUrl.length > 0;
  const hasMigrations =
    !hasResolvedIntrospection ||
    detectMigrationTables(introspection.schemas).schema !== null;
  const viewCapabilities = useMemo<ViewCapabilities>(
    () => ({
      hasDatabase,
      hasMigrations,
      hasQueryInsights,
      hasStreamsServer,
      hasTemporalServer,
    }),
    [
      hasDatabase,
      hasMigrations,
      hasQueryInsights,
      hasStreamsServer,
      hasTemporalServer,
    ],
  );
  const defaults = useMemo(
    () =>
      getDefaultParams({
        adapter,
        allowedViews,
        hasDatabase,
        hasMigrations,
        hasQueryInsights,
        hasStreamsServer,
        hasTemporalServer,
        introspection,
      }),
    [
      adapter,
      allowedViews,
      hasDatabase,
      hasMigrations,
      hasQueryInsights,
      hasStreamsServer,
      hasTemporalServer,
      introspection,
    ],
  );

  useEffect(() => {
    const nextRows = buildNavigationTableNames(introspection);
    const nextRowsById = new Map(nextRows.map((row) => [row.id, row]));
    const existingRows = Array.from(navigationTableNamesCollection.toArray);
    const staleIds = existingRows
      .map((row) => row.id)
      .filter((id) => !nextRowsById.has(id));

    if (staleIds.length > 0) {
      navigationTableNamesCollection.delete(staleIds);
    }

    for (const row of nextRows) {
      const existing = navigationTableNamesCollection.get(row.id);

      if (!existing) {
        navigationTableNamesCollection.insert(row);
        continue;
      }

      if (
        existing.schema === row.schema &&
        existing.table === row.table &&
        existing.qualifiedName === row.qualifiedName
      ) {
        continue;
      }

      navigationTableNamesCollection.update(row.id, (draft) => {
        draft.schema = row.schema;
        draft.table = row.table;
        draft.qualifiedName = row.qualifiedName;
      });
    }
  }, [introspection, navigationTableNamesCollection]);

  const [filterParam, setFilterParam] = useQueryState("filter", {
    defaultValue: defaults.filter,
  });
  const [migrationParam, setMigrationParam] = useQueryState("migration");
  const [pageIndexParam, setPageIndexParam] = useQueryState("pageIndex", {
    defaultValue: defaults.pageIndex,
  });
  const [pageSizeParam, setPageSizeParam] = useQueryState("pageSize", {
    defaultValue: defaults.pageSize,
  });
  const [pinParam, setPinParam] = useQueryState("pin");
  const [schemaParam, setSchemaParam] = useQueryState("schema", {
    defaultValue: defaults.schema,
  });
  const [searchParam, setSearchParam] = useQueryState("search", {
    defaultValue: defaults.search,
  });
  const [searchScopeParam, setSearchScopeParam] = useQueryState("searchScope", {
    defaultValue: defaults.searchScope,
  });
  const [sortParam, setSortParam] = useQueryState("sort");
  const [streamAggregationRangeParam, setStreamAggregationRangeParam] =
    useQueryState("streamAggregationRange");
  const [streamAggregationsParam, setStreamAggregationsParam] =
    useQueryState("aggregations");
  const [streamFollowParam, setStreamFollowParam] =
    useQueryState("streamFollow");
  const [streamObserveParam, setStreamObserveParam] =
    useQueryState("streamObserve");
  const [streamRoutingKeyParam, setStreamRoutingKeyParam] =
    useQueryState("streamRoutingKey");
  const [streamParam, setStreamParam] = useQueryState("stream");
  const [tableParam, setTableParam] = useQueryState("table", {
    defaultValue: defaults.table,
  });
  const [temporalEventParam, setTemporalEventParam] =
    useQueryState("temporalEvent");
  const [temporalFollowParam, setTemporalFollowParam] =
    useQueryState("temporalFollow");
  const [temporalNsParam, setTemporalNsParam] = useQueryState("temporalNs");
  const [temporalRunParam, setTemporalRunParam] = useQueryState("temporalRun");
  const [temporalScheduleParam, setTemporalScheduleParam] =
    useQueryState("temporalSchedule");
  const [temporalSectionParam, setTemporalSectionParam] =
    useQueryState("temporalSection");
  const [temporalStatusParam, setTemporalStatusParam] =
    useQueryState("temporalStatus");
  const [temporalTypeParam, setTemporalTypeParam] =
    useQueryState("temporalType");
  const [temporalWfParam, setTemporalWfParam] = useQueryState("temporalWf");
  const [viewParam, setViewParam] = useQueryState("view", {
    defaultValue: defaults.view ?? "",
  });

  // If URL params are stale from a previous database, fall back to current defaults.
  const resolvedSchemaParam =
    hasDatabase && schemaParam && schemas[schemaParam]
      ? schemaParam
      : defaults.schema;
  const activeSchema = resolvedSchemaParam
    ? schemas[resolvedSchemaParam]
    : undefined;
  const activeTables = activeSchema ? activeSchema.tables : undefined;
  const resolvedTableParam =
    tableParam && activeTables?.[tableParam]
      ? tableParam
      : Object.keys(activeTables ?? {})[0];
  const activeTable =
    activeTables && resolvedTableParam
      ? activeTables[resolvedTableParam]
      : undefined;
  const candidateViewParam: string | null =
    !hasDatabase && viewParam === "temporal" && hasTemporalServer
      ? "temporal"
      : !hasDatabase && hasStreamsServer
        ? "stream"
        : !hasDatabase && hasTemporalServer
          ? "temporal"
          : viewParam === "queries" && !hasQueryInsights
            ? defaults.view
            : viewParam === "temporal" && !hasTemporalServer
              ? defaults.view
              : viewParam || null;
  const resolvedViewParam: string | null =
    allowedViews === undefined
      ? candidateViewParam
      : isStudioView(candidateViewParam) &&
          isViewAllowed(candidateViewParam) &&
          isViewRunnable(candidateViewParam, viewCapabilities)
        ? candidateViewParam
        : defaults.view;

  // When a host restricts views and the URL hash targets a disallowed view,
  // rewrite the hash in place so the URL matches the active fallback view.
  useEffect(() => {
    if (
      allowedViews === undefined ||
      resolvedViewParam == null ||
      !viewParam ||
      viewParam === resolvedViewParam
    ) {
      return;
    }

    const isExplicitlyDisallowed =
      !isStudioView(viewParam) || !isViewAllowed(viewParam);

    if (!isExplicitlyDisallowed && hasDatabase && !hasResolvedIntrospection) {
      return;
    }

    void setViewParam(resolvedViewParam, { history: "replace" });
  }, [
    allowedViews,
    hasDatabase,
    hasResolvedIntrospection,
    isViewAllowed,
    resolvedViewParam,
    setViewParam,
    viewParam,
  ]);

  const hasLocationChange = typeof onLocationChange === "function";
  const lastReportedLocationRef = useRef<StudioLocation | null>(null);
  const onLocationChangeRef = useRef(onLocationChange);
  onLocationChangeRef.current = onLocationChange;

  useEffect(() => {
    if (!hasLocationChange) {
      lastReportedLocationRef.current = null;
      return;
    }
    if (hasDatabase && !hasResolvedIntrospection) {
      return;
    }

    const nextView: StudioView | null = isStudioView(resolvedViewParam)
      ? resolvedViewParam
      : null;
    const nextSchema = hasDatabase ? (resolvedSchemaParam ?? "") : "";
    const nextTable =
      hasDatabase && nextView === "table" ? (resolvedTableParam ?? null) : null;
    const prev = lastReportedLocationRef.current;

    if (
      prev !== null &&
      prev.view === nextView &&
      prev.schema === nextSchema &&
      prev.table === nextTable
    ) {
      return;
    }

    const nextLocation: StudioLocation = {
      schema: nextSchema,
      table: nextTable,
      view: nextView,
    };

    lastReportedLocationRef.current = nextLocation;
    onLocationChangeRef.current?.(nextLocation);
  }, [
    hasDatabase,
    hasLocationChange,
    hasResolvedIntrospection,
    resolvedSchemaParam,
    resolvedTableParam,
    resolvedViewParam,
  ]);

  const { storedRawHash } = useStoredRawHash();
  const [serviceLocations, setServiceLocations] =
    useUiState<StudioServiceLocations>(
      SERVICE_LOCATIONS_UI_STATE_KEY,
      NO_SERVICE_LOCATIONS,
    );
  const activeService = getStudioServiceForView(resolvedViewParam);
  const hashService = getStudioServiceForView(
    new URLSearchParams(storedRawHash).get("view") ?? defaults.view,
  );

  useEffect(() => {
    const nextServiceLocations = recordStudioServiceLocation(serviceLocations, {
      activeService,
      hashService,
      rawHash: storedRawHash,
    });

    if (nextServiceLocations !== serviceLocations) {
      setServiceLocations(nextServiceLocations);
    }
  }, [
    activeService,
    hashService,
    serviceLocations,
    setServiceLocations,
    storedRawHash,
  ]);

  const metadata = useMemo(
    () => ({
      activeSchema,
      activeTables,
      activeTable,
      isFetching,
    }),
    [activeSchema, activeTables, activeTable, isFetching],
  );

  return {
    metadata,
    createUrl,
    filterParam,
    migrationParam,
    pageIndexParam,
    pageSizeParam,
    pinParam,
    schemaParam,
    searchParam,
    searchScopeParam,
    sortParam,
    streamAggregationRangeParam,
    streamAggregationsParam,
    streamFollowParam,
    streamObserveParam,
    streamRoutingKeyParam,
    streamParam,
    tableParam,
    temporalEventParam,
    temporalFollowParam,
    temporalNsParam,
    temporalRunParam,
    temporalScheduleParam,
    temporalSectionParam,
    temporalStatusParam,
    temporalTypeParam,
    temporalWfParam,
    viewParam: resolvedViewParam,
    setFilterParam: setFilterParam as NuqsSetNullableValue<string>,
    setMigrationParam: setMigrationParam as NuqsSetNullableValue<string>,
    setPageIndexParam: setPageIndexParam as NuqsSetNullableValue<string>,
    setPageSizeParam: setPageSizeParam as NuqsSetNullableValue<string>,
    setPinParam: setPinParam as NuqsSetNullableValue<string>,
    setSchemaParam: setSchemaParam as NuqsSetNullableValue<string>,
    setSearchParam: setSearchParam as NuqsSetNullableValue<string>,
    setSearchScopeParam: setSearchScopeParam as NuqsSetNullableValue<string>,
    setSortParam: setSortParam as NuqsSetNullableValue<string>,
    setStreamAggregationRangeParam:
      setStreamAggregationRangeParam as NuqsSetNullableValue<string>,
    setStreamAggregationsParam:
      setStreamAggregationsParam as NuqsSetNullableValue<string>,
    setStreamFollowParam: setStreamFollowParam as NuqsSetNullableValue<string>,
    setStreamObserveParam:
      setStreamObserveParam as NuqsSetNullableValue<string>,
    setStreamRoutingKeyParam:
      setStreamRoutingKeyParam as NuqsSetNullableValue<string>,
    setStreamParam: setStreamParam as NuqsSetNullableValue<string>,
    setTableParam: setTableParam as NuqsSetNullableValue<string>,
    setTemporalEventParam:
      setTemporalEventParam as NuqsSetNullableValue<string>,
    setTemporalFollowParam:
      setTemporalFollowParam as NuqsSetNullableValue<string>,
    setTemporalNsParam: setTemporalNsParam as NuqsSetNullableValue<string>,
    setTemporalRunParam: setTemporalRunParam as NuqsSetNullableValue<string>,
    setTemporalScheduleParam:
      setTemporalScheduleParam as NuqsSetNullableValue<string>,
    setTemporalSectionParam:
      setTemporalSectionParam as NuqsSetNullableValue<string>,
    setTemporalStatusParam:
      setTemporalStatusParam as NuqsSetNullableValue<string>,
    setTemporalTypeParam: setTemporalTypeParam as NuqsSetNullableValue<string>,
    setTemporalWfParam: setTemporalWfParam as NuqsSetNullableValue<string>,
    setViewParam: setViewParam as NuqsSetNullableValue<string>,
  };
}

const NavigationContext = createContext<
  ReturnType<typeof useNavigationInternal> | undefined
>(undefined);

/**
 * useNavigationInternal is placed into a single context to minimize re-renders.
 */
export function NavigationContextProvider({
  children,
}: {
  children: ReactNode;
}) {
  const navigation = useNavigationInternal();

  return (
    <NavigationContext.Provider value={navigation}>
      {children}
    </NavigationContext.Provider>
  );
}

export function useNavigation() {
  const context = useContext(NavigationContext);
  if (context === undefined) {
    throw new Error(
      "useNavigationContext must be used within a NavigationContextProvider",
    );
  }
  return context;
}
