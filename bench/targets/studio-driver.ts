/**
 * Drives Prisma Studio's own UI. Local Studio and Console Studio render the
 * same component, so both targets use this driver and only differ in how a
 * URL for a database is built (`urlFor`).
 */
import type { Page } from "playwright";

import type { AppDriver, BenchDatabase, TableRef } from "./types";

const SELECT_COLUMN_ID = "__ps_select";
const FIRST_ROW_SELECTOR = `td[data-grid-row-index="0"]:not([data-grid-column-id="${SELECT_COLUMN_ID}"])`;
const SIDEBAR_TABLE_SELECTOR =
  '[data-testid="studio-navigation"] a[href*="view=table"]';
const SCHEMA_NODE_SELECTOR = ".react-flow__node";

export interface StudioDriverOptions {
  /** Builds the page URL for `database` with Studio's hash state appended. */
  urlFor(database: BenchDatabase, hash: string): string;
}

export function buildStudioHash(params: Record<string, string>): string {
  return new URLSearchParams(params).toString();
}

export function createStudioDriver(options: StudioDriverOptions): AppDriver {
  const dataCells = (page: Page, rowIndex: number) =>
    page.locator(
      `td[data-grid-row-index="${rowIndex}"]:not([data-grid-column-id="${SELECT_COLUMN_ID}"])`,
    );

  return {
    async gotoTable(page, table) {
      await page.goto(
        options.urlFor(
          table.database,
          buildStudioHash({
            schema: table.schema,
            table: table.table,
            view: "table",
          }),
        ),
      );
    },

    async gotoSchema(page, database) {
      await page.goto(
        options.urlFor(database, buildStudioHash({ view: "schema" })),
      );
    },

    async gotoDatabase(page, database) {
      await page.goto(options.urlFor(database, ""));
    },

    async gotoSql(page, database) {
      await page.goto(
        options.urlFor(database, buildStudioHash({ view: "sql" })),
      );
    },

    cell(page, rowIndex, columnIndex) {
      return dataCells(page, rowIndex).nth(columnIndex);
    },

    rowSelector(page, rowIndex) {
      return page.locator(
        `td[data-grid-row-index="${rowIndex}"][data-grid-column-id="${SELECT_COLUMN_ID}"]`,
      );
    },

    gridScroller(page) {
      return page.locator('[data-grid-scroll-container="true"]');
    },

    async firstRowSignature(page) {
      return (await dataCells(page, 0).first().textContent()) ?? "";
    },

    async waitForRows(page) {
      await page.locator(FIRST_ROW_SELECTOR).first().waitFor();
    },

    firstRowOf(table) {
      return `td[data-grid-row-index="0"][data-grid-column-id="${cssString(table.markerColumn)}"]`;
    },

    async setRowsPerPage(page, rows) {
      const trigger = page.getByRole("button", { name: "Rows per page" });

      if ((await trigger.textContent())?.includes(`${rows} rows per page`)) {
        return;
      }

      await trigger.click();
      await page
        .getByRole("menuitemradio", { name: `${rows} rows per page` })
        .click();
      await page
        .getByRole("button", { name: "Rows per page" })
        .filter({ hasText: `${rows} rows per page` })
        .waitFor();
    },

    nextPageControl(page) {
      return page.getByRole("button", { name: "Go to next page" });
    },

    previousPageControl(page) {
      return page.getByRole("button", { name: "Go to previous page" });
    },

    async focusedCell(page) {
      return await page
        .locator('td[data-focused="true"]')
        .first()
        .evaluate(
          ({ dataset }) => ({
            columnId: dataset.gridColumnId!,
            rowIndex: Number(dataset.gridRowIndex),
          }),
          undefined,
          { timeout: 1_000 },
        )
        .catch(() => null);
    },

    async selectedRowIndexes(page) {
      return await page
        .locator(
          `tr[data-row-selected="true"] td[data-grid-column-id="${SELECT_COLUMN_ID}"]`,
        )
        .evaluateAll((cells) =>
          cells.map((cell) =>
            Number((cell as HTMLElement).dataset.gridRowIndex),
          ),
        );
    },

    cellEditor(page) {
      return page.locator(
        '[data-studio-cell-editor="true"] :is(input, textarea)',
      );
    },

    stagedCells(page) {
      return page.locator("td.ps-staged-cell");
    },

    searchControl(page) {
      return page.getByRole("button", { name: "Global search" });
    },

    searchInput(page) {
      return page.getByRole("textbox", { name: "Global search" });
    },

    sqlEditor(page) {
      return page.locator(".cm-content");
    },

    runSqlControl(page) {
      return page.getByRole("button", { name: "Run SQL" });
    },

    async sqlResultRowCount(page) {
      const summary = page.getByTestId("sql-result-summary");

      if ((await summary.count()) === 0) {
        return null;
      }

      // "1000 row(s) returned in 42ms"
      const match = /^(\d+) row/.exec((await summary.innerText()).trim());

      return match ? Number(match[1]) : null;
    },

    sidebarTables(page) {
      return page.locator(SIDEBAR_TABLE_SELECTOR);
    },

    sidebarTable(page, table: TableRef) {
      return page.locator(
        `${SIDEBAR_TABLE_SELECTOR}[title="${cssString(table.table)}"]`,
      );
    },

    schemaNodes(page) {
      return page.locator(SCHEMA_NODE_SELECTOR);
    },

    schemaLink(page) {
      return page
        .locator('[data-testid="studio-navigation"] a[href*="view=schema"]')
        .first();
    },

    probeSelectors: {
      firstRow: FIRST_ROW_SELECTOR,
      schemaNode: SCHEMA_NODE_SELECTOR,
      sidebarTable: SIDEBAR_TABLE_SELECTOR,
    },
  };
}

function cssString(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}
