/**
 * Real-browser checks for a text filter with an empty value (PRS-1270).
 * `=` with nothing typed must find the row whose text is empty, and `!=` the
 * row with non-empty text, also after a reload, instead of comparing the
 * column against NULL and finding nothing.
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
  `empty_text_filter_e2e_${randomUUID().slice(0, 8)}`,
);

async function visibleLabels(): Promise<string[]> {
  const texts = await page
    .locator('td[data-grid-column-id="label"]')
    .allTextContents();

  return texts.map((text) => text.trim()).sort();
}

async function expectLabels(expected: string[]) {
  await expect
    .poll(visibleLabels, { timeout: 10_000 })
    .toEqual([...expected].sort());
}

/** Adds `t <operator> ''` through the filter UI, typing nothing as the value. */
async function filterTextEmpty(operator: RegExp) {
  await page.getByRole("button", { name: "Add filter" }).click();
  await page
    .getByRole("textbox", { name: "Select column to filter" })
    .fill("t");
  await page.getByRole("button", { exact: true, name: "t text" }).click();
  await page.getByRole("button", { name: operator }).click();
  await page.getByRole("textbox", { name: "Filter value for t" }).click();
  await page.keyboard.press("Enter");
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  await table.create("id int primary key, t text, label text not null");
  await runSql(`
    insert into public.${table.name} (id, t, label) values
      (1, 'a', 'has-text'),
      (2, '', 'empty'),
      (3, null, 'null')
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

describe("filtering a text column by an empty value", () => {
  it.each([
    ["Equal", "empty", /^Equal\b/],
    ["Not equal", "has-text", /^Not equal\b/],
  ] as const)(
    "%s with no value shows only the %s row, also after a reload",
    async (_name, label, operator) => {
      page = await (await browser.newContext()).newPage();
      await page.goto(
        `${baseUrl}/#table=${table.name}&schema=public&view=table`,
      );
      await expectLabels(["empty", "has-text", "null"]);

      await filterTextEmpty(operator);

      await expectLabels([label]);

      await page.reload();

      await expectLabels([label]);
    },
  );
});
