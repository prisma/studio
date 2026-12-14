import { AnimatePresence, motion } from "motion/react";
import { JSX } from "react";

import type { Adapter, AdapterError, Query } from "../../data";
import type { StudioLlm } from "../../data/llm";
import { useDatabaseDocumentTitle } from "../hooks/use-database-identity";
import type { IntrospectionErrorState } from "../hooks/use-introspection";
import { useIntrospection } from "../hooks/use-introspection";
import { useNavigation } from "../hooks/use-navigation";
import { CustomTheme } from "../hooks/use-theme";
import { cn } from "../lib/utils";
import { StudioCommandPaletteProvider } from "./CommandPalette";
import {
  type StudioChromeOptions,
  StudioContextProvider,
  type StudioLocation,
  type StudioThemeMode,
  type StudioView,
  useStudio,
} from "./context";
import { IntrospectionStatusNotice } from "./IntrospectionStatusNotice";
import { Navigation } from "./Navigation";
import { StudioHeader } from "./StudioHeader";
import { ConsoleView } from "./views/console/ConsoleView";
import { MigrationsView } from "./views/migrations/MigrationsView";
import { QueriesView } from "./views/queries/QueriesView";
import { SchemaView } from "./views/schema/SchemaView";
import { SqlView } from "./views/sql/SqlView";
import { StreamView } from "./views/stream/StreamView";
import { ActiveTableView } from "./views/table/ActiveTableView";
import { TemporalView } from "./views/temporal/TemporalView";
import { BasicView, ViewProps } from "./views/View";

export type StudioLaunchedEventBase = {
  name: "studio_launched";
  payload: {
    embeddingType?: string;
    vendorId?: string;
    tableCount: number;
  };
};

export type StudioOperationErrorEventBase = {
  name: "studio_operation_error";
  payload: {
    operation: string;
    query: Query<unknown> | undefined;
    error: AdapterError;
  };
};

export type StudioOperationSuccessEventBase = {
  name: "studio_operation_success";
  payload: {
    operation: string;
    query: Query<unknown>;
    error: undefined;
  };
};

export type StudioOperationEventBase =
  | StudioOperationSuccessEventBase
  | StudioOperationErrorEventBase;
export type StudioOperationEvent = StudioOperationEventBase & {
  eventId: string;
  timestamp: string;
};

export type StudioEventBase =
  | StudioLaunchedEventBase
  | StudioOperationEventBase;
export type StudioEvent = StudioEventBase & {
  eventId: string;
  timestamp: string;
};

export interface StudioProps {
  adapter: Adapter;
  /**
   * Restricts Studio to the listed views. Disallowed views are hidden from
   * navigation, the command palette, cross-view links, and toast jump actions,
   * and hash URLs targeting them fall back to the first runnable allowed view
   * (rewriting the hash in place). Passing an empty array (`[]`) or only views
   * unsupported by the active session disables all views (fails closed). Omit
   * to allow all views.
   */
  allowedViews?: readonly StudioView[];
  /**
   * Controls optional host-facing Studio chrome elements (sidebar navigation,
   * inset card framing, command palette, table heading, column type/badge
   * metadata, and schema refresh). Every option defaults to `true`.
   */
  chrome?: StudioChromeOptions;
  /**
   * Names the database this Studio is connected to, e.g. `Acme / production`
   * or a connection URL. Shown in the sidebar instead of the name the
   * database reports. Credentials and query parameters are always stripped;
   * still, prefer passing `formatDatabaseLabel(url)` from the server so the
   * raw URL never reaches the browser.
   */
  databaseLabel?: string;
  /**
   * Put the database label in the browser tab title. Off by default because
   * many embedders own `document.title`.
   */
  documentTitle?: boolean;
  hasDatabase?: boolean;
  llm?: StudioLlm;
  onEvent?: (error: StudioEvent) => void;
  /**
   * Called whenever Studio's resolved location (`view`, `schema`, `table`)
   * changes after introspection settles.
   */
  onLocationChange?: (location: StudioLocation) => void;
  /**
   * Called when the user picks a theme mode inside Studio while `themeMode` is
   * set. Without it, Studio hides its appearance controls.
   */
  onThemeModeChange?: (themeMode: StudioThemeMode) => void;
  streamsUrl?: string;
  temporalUrl?: string;
  /**
   * Custom theme configuration or CSS string from shadcn
   * Supports both parsed theme object and raw CSS string
   */
  theme?: CustomTheme | string;
  /**
   * Theme mode selected in the host. It takes precedence over the preference
   * stored in Studio; `system` follows the operating system.
   */
  themeMode?: StudioThemeMode;
}

/**
 * Main Studio component that provides database visualization and management
 */
export function Studio(props: StudioProps) {
  const {
    adapter,
    allowedViews,
    chrome,
    databaseLabel,
    documentTitle,
    hasDatabase = true,
    llm,
    onEvent,
    onLocationChange,
    onThemeModeChange,
    streamsUrl,
    temporalUrl,
    theme,
    themeMode,
  } = props;

  if (!adapter) {
    console.error("No adapter provided to Studio component");
    return <div>Error: No adapter provided</div>;
  }

  return (
    <StudioContextProvider
      adapter={adapter}
      allowedViews={allowedViews}
      chrome={chrome}
      databaseLabel={databaseLabel}
      documentTitle={documentTitle}
      hasDatabase={hasDatabase}
      llm={llm}
      onEvent={onEvent}
      onLocationChange={onLocationChange}
      onThemeModeChange={onThemeModeChange}
      streamsUrl={streamsUrl}
      temporalUrl={temporalUrl}
      theme={theme}
      themeMode={themeMode}
    >
      <StudioContent />
    </StudioContextProvider>
  );
}

const views: Record<
  StudioView | "default",
  (props: ViewProps) => JSX.Element | null
> = {
  schema: SchemaView,
  table: ActiveTableView,
  queries: QueriesView,
  stream: StreamView,
  temporal: TemporalView,
  console: ConsoleView,
  sql: SqlView,
  migrations: MigrationsView,
  default: BasicView,
};

function StudioContent() {
  const {
    allowedViews,
    chrome,
    hasDatabase,
    isNavigationOpen,
    isViewAllowed,
    streamsUrl,
    temporalUrl,
  } = useStudio();
  const showNavigation = chrome?.navigation ?? true;
  const isInset = chrome?.inset ?? true;
  const canView = (view: StudioView) =>
    isViewAllowed ? isViewAllowed(view) : true;
  const {
    metadata: { activeTable },
    viewParam,
  } = useNavigation();
  const { errorState, hasResolvedIntrospection, isRefetching, refetch } =
    useIntrospection();
  useDatabaseDocumentTitle();

  const containerClasses = cn(
    "flex min-w-0 max-w-full flex-col w-full h-full min-h-0 overflow-hidden font-sans",
  );

  const View =
    (viewParam && viewParam in views
      ? views[viewParam as StudioView]
      : undefined) ?? BasicView;
  const hasNoAllowedView = allowedViews !== undefined && viewParam == null;
  const isNonDatabaseView = viewParam === "stream" || viewParam === "temporal";
  const hasSidebarIntrospectionNotice =
    showNavigation && isNavigationOpen && canView("table");
  const shouldShowStartupIntrospectionRecovery =
    !hasNoAllowedView &&
    hasDatabase &&
    (viewParam === "table" ||
      (!hasSidebarIntrospectionNotice && !isNonDatabaseView)) &&
    activeTable == null &&
    errorState != null &&
    !hasResolvedIntrospection;
  const shouldShowDatabaseUnavailableView =
    !hasNoAllowedView && !hasDatabase && !isNonDatabaseView;
  const hasRecoverableIntrospectionWarning =
    !hasNoAllowedView &&
    !hasSidebarIntrospectionNotice &&
    hasDatabase &&
    !isNonDatabaseView &&
    errorState != null &&
    hasResolvedIntrospection;

  return (
    <div
      className="ps min-h-0 min-w-0 max-w-full overflow-hidden"
      data-testid="studio-root"
      style={{ width: "100%", height: "100%" }}
    >
      <StudioCommandPaletteProvider>
        <div className={containerClasses}>
          <div
            className={cn(
              "relative flex h-full min-h-0 w-full min-w-0 gap-0 overflow-hidden",
              isInset ? "rounded-lg bg-sidebar" : "bg-background",
            )}
            data-testid="studio-shell"
          >
            {showNavigation ? (
              <AnimatePresence mode="wait">
                {isNavigationOpen && (
                  <motion.div
                    // Clip while animating so the sidebar never slides under the page.
                    className={cn(
                      "shrink-0 overflow-hidden",
                      !isInset && "border-r border-border bg-sidebar",
                    )}
                    initial={{ width: 0, opacity: 0 }}
                    animate={{ width: "auto", opacity: 1 }}
                    exit={{ width: 0, opacity: 0 }}
                    transition={{ duration: 0.14 }}
                  >
                    <Navigation />
                  </motion.div>
                )}
              </AnimatePresence>
            ) : null}

            <motion.div
              // Desk and sheet: the page is a white card on the frame, inset so it
              // never butts against the sidebar unless the embedder asks for a flush pane.
              className={cn(
                "flex min-h-0 min-w-0 flex-1 flex-col self-stretch overflow-hidden bg-background",
                isInset && "m-1.5 rounded-lg border border-border shadow-xs",
              )}
              data-testid="studio-main-pane"
              transition={{ duration: 0.14 }}
            >
              {hasRecoverableIntrospectionWarning && errorState ? (
                <div className="shrink-0 border-b border-border bg-card px-3 py-2">
                  <IntrospectionStatusNotice
                    compact
                    description="Studio is showing the last successful schema snapshot."
                    isRetrying={isRefetching}
                    message={errorState.message}
                    onRetry={() => void refetch()}
                    queryPreview={errorState.queryPreview}
                    source={errorState.adapterSource}
                    title="Schema refresh failed"
                    variant="warning"
                  />
                </div>
              ) : null}
              {hasNoAllowedView ? (
                <NoAllowedViewsView />
              ) : shouldShowStartupIntrospectionRecovery ? (
                <StartupIntrospectionRecoveryView
                  errorState={errorState}
                  isRetrying={isRefetching}
                  onRetry={() => void refetch()}
                />
              ) : shouldShowDatabaseUnavailableView ? (
                <DatabaseUnavailableView
                  hasStreamsServer={
                    typeof streamsUrl === "string" && canView("stream")
                  }
                  hasTemporalServer={
                    typeof temporalUrl === "string" &&
                    temporalUrl.length > 0 &&
                    canView("temporal")
                  }
                  showNavigation={showNavigation}
                />
              ) : (
                <View />
              )}
            </motion.div>
          </div>
        </div>
      </StudioCommandPaletteProvider>
    </div>
  );
}

function NoAllowedViewsView() {
  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-testid="studio-no-allowed-views"
    >
      <StudioHeader />
      <div className="flex flex-1 items-center justify-center px-6 py-10 text-sm text-muted-foreground">
        No Studio views are enabled for this session.
      </div>
    </div>
  );
}

function DatabaseUnavailableView(props: {
  hasStreamsServer: boolean;
  hasTemporalServer: boolean;
  showNavigation: boolean;
}) {
  const description = !props.showNavigation
    ? "This Studio session was started without a database URL."
    : props.hasStreamsServer && props.hasTemporalServer
      ? "This Studio session was started without a database URL. Select a stream or Temporal workflow view from the sidebar."
      : props.hasStreamsServer
        ? "This Studio session was started without a database URL. Select a stream from the sidebar to browse stream data."
        : props.hasTemporalServer
          ? "This Studio session was started without a database URL. Select Workflows from the sidebar to inspect workflow executions."
          : "This Studio session was started without a database URL.";

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <StudioHeader />
      <div className="flex flex-1 items-center justify-center px-6 py-10 text-sm text-muted-foreground">
        {description}
      </div>
    </div>
  );
}

function StartupIntrospectionRecoveryView(props: {
  errorState: IntrospectionErrorState;
  isRetrying: boolean;
  onRetry: () => void;
}) {
  const { errorState, isRetrying, onRetry } = props;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <StudioHeader />
      <div className="flex flex-1 items-center justify-center p-6">
        <IntrospectionStatusNotice
          className="w-full max-w-2xl"
          description="Studio could not load schema and table metadata. Retry after checking database permissions or connectivity."
          isRetrying={isRetrying}
          message={errorState.message}
          onRetry={onRetry}
          queryPreview={errorState.queryPreview}
          source={errorState.adapterSource}
          title="Could not load schema metadata"
        />
      </div>
    </div>
  );
}
