/**
 * Real-browser checks for a filter with an empty value on a NOT NULL column
 * that is not text and has a default (PRS-1736). The filter UI accepts an
 * empty value on interval and bytea columns. `=` and `!=` with nothing typed
 * must run without error and find no row, instead of comparing the column
 * with `default`, which the database rejects.
 *
 * Starts its own demo unless STUDIO_E2E_URL is set (see `./demo`).
 */
import { randomUUID } from "node:crypto";

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";
import { ownTable } from "./own-table";

let browser: Browser;
let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let demo: RunningDemo | undefined;
let page: Page;

async function runSql(sql: string): Promise<Record<string, unknown>[]> {
  const response = await fetch(`${baseUrl}/api/query`, {
    body: JSON.stringify({
      procedure: "query",
      query: { parameters: [], sql },
    }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  const [error, rows] = (await response.json()) as [
    unknown,
    Record<string, unknown>[],
  ];

  if (error) {
    throw new Error(`SQL failed: ${JSON.stringify(error)}\n${sql}`);
  }

  return rows;
}

// A fresh table per run, so the test can run against a shared demo.
const table = ownTable(
  runSql,
  `empty_filter_default_e2e_${randomUUID().slice(0, 8)}`,
);

async function visibleLabels(): Promise<string[]> {
  const texts = await page
    .locator('td[data-grid-column-id="label"]')
    .allTextContents();

  return texts.map((text) => text.trim()).sort();
}

interface FilteredQuery {
  error: unknown;
}

/**
 * The page's queries that filter on `column`, with the error the database
 * returned for each (null when it ran).
 */
function collectFilteredQueries(target: Page, column: string): FilteredQuery[] {
  const queries: FilteredQuery[] = [];

  target.on("response", (response) => {
    if (!response.url().endsWith("/api/query")) {
      return;
    }

    const { query } = (response.request().postDataJSON() ?? {}) as {
      query?: { sql?: string };
    };

    // `where "iv" = …`, or `where cast("by" as text) = …` for a column
    // compared as text.
    if (!new RegExp(`where (cast\\()?"${column}"`).test(query?.sql ?? "")) {
      return;
    }

    void response
      .json()
      .then((result: unknown) => {
        queries.push({
          error: Array.isArray(result) ? (result[0] as unknown) : result,
        });
      })
      .catch(() => {});
  });

  return queries;
}

/** Adds `<column> <operator> ''` through the filter UI, typing nothing. */
async function filterEmpty(column: string, type: string, operator: RegExp) {
  await page.getByRole("button", { name: "Add filter" }).click();
  await page
    .getByRole("textbox", { name: "Select column to filter" })
    .fill(column);
  await page
    .getByRole("button", { exact: true, name: `${column} ${type}` })
    .click();
  await page.getByRole("button", { name: operator }).click();
  await page
    .getByRole("textbox", { name: `Filter value for ${column}` })
    .click();
  await page.keyboard.press("Enter");
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  await table.create(
    "id int primary key, iv interval not null default '1 day', by bytea not null default '\\x00', label text not null",
  );
  await runSql(`
    insert into public.${table.name} (id, label) values
      (1, 'first'),
      (2, 'second')
  `);
  browser = await chromium.launch();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  await table.drop();
  demo?.stop();
});

afterEach(async () => {
  await page?.context().close();
});

describe("filtering a NOT NULL column with a default by an empty value", () => {
  it.each([
    ["iv", "interval", "Equal", /^Equal\b/],
    ["iv", "interval", "Not equal", /^Not equal\b/],
    ["by", "bytea", "Equal", /^Equal\b/],
    ["by", "bytea", "Not equal", /^Not equal\b/],
  ] as const)(
    "%s (%s) %s with no value finds no row without a query error",
    async (column, type, _name, operator) => {
      page = await (await browser.newContext()).newPage();
      const filteredQueries = collectFilteredQueries(page, column);

      await page.goto(
        `${baseUrl}/#table=${table.name}&schema=public&view=table`,
      );
      await expect
        .poll(visibleLabels, { timeout: 10_000 })
        .toEqual(["first", "second"]);

      await filterEmpty(column, type, operator);

      await expect
        .poll(() => filteredQueries.length, { timeout: 10_000 })
        .toBeGreaterThan(0);
      expect(filteredQueries.map((query) => query.error)).toEqual(
        filteredQueries.map(() => null),
      );
      await expect.poll(visibleLabels, { timeout: 10_000 }).toEqual([]);
      await expect
        .poll(() => page.getByText("operation failed").count())
        .toBe(0);
    },
  );
});
