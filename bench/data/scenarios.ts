import type {
  Adapter,
  AdapterQueryDetails,
  FilterGroup,
  SortOrderItem,
  Table,
} from "../../data/adapter";
import type { DatasetName } from "../datasets/plan";

/** Studio's default rows per page (`DEFAULT_TABLE_PAGE_SIZE` in ui/studio/context.tsx). */
export const STUDIO_PAGE_SIZE = 25;

export interface QueryScenario {
  /** Stable metric id, `data.<scenario>.<dataset>`. */
  id: string;
  scenario: string;
  dataset: DatasetName;
  /** Which database the scenario's adapter is connected to. */
  database: "main" | "manyTables";
  description: string;
  /** What Studio asked the adapter for, recorded in the results. */
  request: Record<string, unknown>;
  /** Makes the same adapter call Studio makes. Returns an error message on failure. */
  run(adapter: Adapter): Promise<string | null>;
}

interface TableScenarioConfig {
  dataset: DatasetName;
  table: Table;
  rows: number;
  unindexedSort: SortOrderItem;
  filter: { column: string; value: string };
  searchTerm: string;
}

/**
 * The query scenarios, built from the tables Studio's own introspection
 * returned. Each one is what the table view sends for a user action.
 */
export function buildScenarios(args: {
  lineitem: { table: Table; rows: number };
  rows5m: { table: Table; rows: number };
  wide71: { table: Table };
  largeValues: { table: Table };
}): QueryScenario[] {
  const { largeValues, lineitem, rows5m, wide71 } = args;

  return [
    ...tableScenarios({
      dataset: "tpch-lineitem",
      table: lineitem.table,
      rows: lineitem.rows,
      unindexedSort: { column: "l_shipdate", direction: "desc" },
      filter: { column: "l_shipmode", value: "AIR" },
      searchTerm: "furiously",
    }),
    ...tableScenarios({
      dataset: "rows5m",
      table: rows5m.table,
      rows: rows5m.rows,
      unindexedSort: { column: "created_at", direction: "desc" },
      filter: { column: "status", value: "pending" },
      // One existing row, near the end of the table.
      searchTerm: `user${Math.round(rows5m.rows * 0.8484848)}@example.com`,
    }),
    firstPageScenario("wide71", wide71.table),
    firstPageScenario("largevalues", largeValues.table),
    {
      id: "data.introspect.tables1500",
      scenario: "introspect",
      dataset: "tables1500",
      database: "manyTables",
      description:
        "Load the schema of a database with 1,500 tables (sidebar, every Studio start)",
      request: { method: "introspect" },
      run: async (adapter) => {
        const [error] = await adapter.introspect({
          abortSignal: new AbortController().signal,
        });
        return error ? error.message : null;
      },
    },
  ];
}

function tableScenarios(config: TableScenarioConfig): QueryScenario[] {
  const { dataset, filter, rows, searchTerm, table, unindexedSort } = config;
  const primaryKeyOrder = getPrimaryKeyDefaultSorting(table);
  const lastPageIndex = Math.max(0, Math.ceil(rows / STUDIO_PAGE_SIZE) - 1);
  const filterGroup: FilterGroup = {
    kind: "FilterGroup",
    id: "bench-filter",
    after: "and",
    filters: [
      {
        kind: "ColumnFilter",
        id: "bench-filter-1",
        column: filter.column,
        operator: "=",
        value: filter.value,
        after: "and",
      },
    ],
  };

  return [
    queryScenario(
      dataset,
      "page.first",
      "Open the table: first page, default primary-key order",
      {
        table,
        pageIndex: 0,
        sortOrder: primaryKeyOrder,
      },
    ),
    queryScenario(dataset, "page.deep", "Jump to the last page", {
      table,
      pageIndex: lastPageIndex,
      sortOrder: primaryKeyOrder,
    }),
    queryScenario(dataset, "sort.pk", "Sort by the primary key, descending", {
      table,
      pageIndex: 0,
      sortOrder: primaryKeyOrder.map((item) => ({
        ...item,
        direction: "desc" as const,
      })),
    }),
    queryScenario(
      dataset,
      "sort.unindexed",
      `Sort by ${unindexedSort.column} ${unindexedSort.direction}, which has no index`,
      { table, pageIndex: 0, sortOrder: [unindexedSort] },
    ),
    queryScenario(
      dataset,
      "filter",
      `Filter ${filter.column} = '${filter.value}' (no index)`,
      { table, pageIndex: 0, sortOrder: primaryKeyOrder, filter: filterGroup },
    ),
    queryScenario(dataset, "search", `Search the table for "${searchTerm}"`, {
      table,
      pageIndex: 0,
      sortOrder: primaryKeyOrder,
      fullTableSearchTerm: searchTerm,
    }),
  ];
}

function firstPageScenario(dataset: DatasetName, table: Table): QueryScenario {
  return queryScenario(
    dataset,
    "page.first",
    "Open the table: first page, default primary-key order",
    { table, pageIndex: 0, sortOrder: getPrimaryKeyDefaultSorting(table) },
  );
}

function queryScenario(
  dataset: DatasetName,
  scenario: string,
  description: string,
  details: Omit<AdapterQueryDetails, "pageSize">,
): QueryScenario {
  const queryDetails: AdapterQueryDetails = {
    ...details,
    pageSize: STUDIO_PAGE_SIZE,
  };
  const { table, ...request } = queryDetails;

  return {
    id: `data.${scenario}.${dataset}`,
    scenario,
    dataset,
    database: "main",
    description,
    request: {
      method: "query",
      table: `${table.schema}.${table.name}`,
      ...request,
    },
    run: async (adapter) => {
      // The table view passes an abort signal with every query.
      const [error] = await adapter.query(queryDetails, {
        abortSignal: new AbortController().signal,
      });
      return error ? error.message : null;
    },
  };
}

/**
 * The order Studio uses when the URL has no sort: every primary-key column,
 * ascending. Mirrors `getPrimaryKeyDefaultSorting` in ui/hooks/use-sorting.ts.
 */
export function getPrimaryKeyDefaultSorting(table: Table): SortOrderItem[] {
  return Object.values(table.columns)
    .filter((column) => column.pkPosition != null)
    .sort((a, b) => (a.pkPosition ?? 0) - (b.pkPosition ?? 0))
    .map((column) => ({ column: column.name, direction: "asc" as const }));
}
