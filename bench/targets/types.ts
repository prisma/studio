/**
 * The target layer of the UI benchmark.
 *
 * A target is one place a Studio-like table editor runs: local Studio from a
 * production build, Console Studio on a Prisma Postgres database, or (later)
 * another product's table editor. Scenarios in `bench/ui` only talk to the
 * interfaces below, so adding a target never changes a scenario.
 *
 * - `BenchTarget` starts the target and says which scenarios it can run.
 * - `TargetSession` opens browser contexts and builds URLs for one run.
 * - `AppDriver` performs product actions (open a table, next page, click a
 *   row). Studio-based targets share `createStudioDriver`; a different product
 *   brings its own driver.
 *
 * Credentials come only from environment variables (named `STUDIO_BENCH_*`).
 * A target must never put them in `label`, `diagnostics()`, a log line, the
 * page or a results file.
 */
import type { Browser, BrowserContext, Locator, Page } from "playwright";

export type TargetKind = "console" | "local" | "supabase";

/**
 * A logical database the scenarios use. A target maps each one to a real
 * database (a connection string for local, a Console database for Console).
 */
export type BenchDatabase = "main" | "manyTables";

export interface TableRef {
  database: BenchDatabase;
  schema: string;
  table: string;
  /** A column only this table has, to tell when the grid shows it. */
  markerColumn: string;
}

/**
 * What a scenario needs from a target beyond a page with a table editor.
 * `bundle` means the target can report the size of the files it serves
 * (only a target that builds Studio itself can).
 */
export type TargetCapability = "bundle";

export interface BundleFile {
  /** Path the browser requests, for example `/app.js`. */
  path: string;
  /** Bytes on disk, before compression. */
  bytes: number;
  gzipBytes: number;
  brotliBytes: number;
  kind: "css" | "js";
  /** Loaded by the HTML page itself, not lazily. */
  initial: boolean;
}

export interface BundleInfo {
  files: BundleFile[];
  /** Size of the published `dist/ui/index.js`, as a host installs it. */
  packageUiBytes: number;
}

export interface TargetDescription {
  kind: TargetKind;
  /** Free of credentials and hosts; safe to print and store. */
  label: string;
}

export interface BenchTarget extends TargetDescription {
  capabilities: ReadonlySet<TargetCapability>;
  start(options: TargetStartOptions): Promise<TargetSession>;
}

export interface TargetStartOptions {
  log: (line: string) => void;
}

/** Every target renders at this size, so DOM counts and layouts compare. */
export const BENCH_VIEWPORT = { height: 900, width: 1440 };

export interface TargetSession {
  driver: AppDriver;
  bundle?: BundleInfo;
  /** A fresh browser context at `BENCH_VIEWPORT`, signed in if needed. */
  newContext(browser: Browser): Promise<BrowserContext>;
  /** Counters the target can report about itself, for the log. */
  diagnostics?(): Record<string, number>;
  stop(): Promise<void>;
}

/** A data cell. `columnId` is the column's name in the database. */
export interface CellPosition {
  columnId: string;
  rowIndex: number;
}

export interface AppDriver {
  /** Navigates to the table editor showing `table`, as a cold start. */
  gotoTable(page: Page, table: TableRef): Promise<void>;
  /** Navigates to the schema view of `database`. */
  gotoSchema(page: Page, database: BenchDatabase): Promise<void>;
  /** Navigates to `database` without choosing a table. */
  gotoDatabase(page: Page, database: BenchDatabase): Promise<void>;
  /** Navigates to the SQL editor of `database`. */
  gotoSql(page: Page, database: BenchDatabase): Promise<void>;

  /** A data cell, by row index on the current page and column position. */
  cell(page: Page, rowIndex: number, columnIndex: number): Locator;
  /** The control a person clicks to select row `rowIndex`. */
  rowSelector(page: Page, rowIndex: number): Locator;
  /** The element that scrolls the grid. */
  gridScroller(page: Page): Locator;
  /** Text that identifies which rows are on screen, to detect a new page. */
  firstRowSignature(page: Page): Promise<string>;
  /** Resolves once the first data row is in the DOM. */
  waitForRows(page: Page): Promise<void>;
  /** CSS selector of the first row's cell in `table`'s marker column. */
  firstRowOf(table: TableRef): string;

  setRowsPerPage(page: Page, rows: number): Promise<void>;
  nextPageControl(page: Page): Locator;
  previousPageControl(page: Page): Locator;
  /** The cell that has keyboard focus, or null. */
  focusedCell(page: Page): Promise<CellPosition | null>;
  /** Row indexes on the current page that are selected. */
  selectedRowIndexes(page: Page): Promise<number[]>;
  /** The text field of the editor open on a grid cell. */
  cellEditor(page: Page): Locator;
  /** Grid cells with an edit that is staged but not saved. */
  stagedCells(page: Page): Locator;
  /** The control that opens the table's search box. */
  searchControl(page: Page): Locator;
  /** The table's search box. */
  searchInput(page: Page): Locator;

  /** The SQL editor's text, which takes the keyboard when focused. */
  sqlEditor(page: Page): Locator;
  /** The control that runs the SQL in the editor. */
  runSqlControl(page: Page): Locator;
  /** Rows the last SQL run returned, or null while there is no result. */
  sqlResultRowCount(page: Page): Promise<number | null>;

  /** Table links in the sidebar. */
  sidebarTables(page: Page): Locator;
  /** The sidebar link that opens `table`. */
  sidebarTable(page: Page, table: TableRef): Locator;
  /** Nodes of the schema visualizer. */
  schemaNodes(page: Page): Locator;
  /** The link that opens the schema visualizer. */
  schemaLink(page: Page): Locator;

  /**
   * CSS selectors the in-page probe watches to timestamp the first render,
   * because `performance.now()` read by Playwright after a wait is late.
   */
  probeSelectors: {
    firstRow: string;
    schemaNode: string;
    sidebarTable: string;
  };
}
