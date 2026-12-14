/**
 * Real-browser checks for filtering a bigint column by values above 2^53
 * (PRS-1253). The filter must match the row the user typed, and the URL must
 * keep that exact value so reloading or sharing it shows the same row.
 *
 * Starts its own demo unless STUDIO_E2E_URL is set (see `./demo`).
 */
import { randomUUID } from "node:crypto";

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

let browser: Browser;
let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let demo: RunningDemo | undefined;
let page: Page;

// A fresh table per run, so the test can run against a shared demo.
const table = `bigint_filter_e2e_${randomUUID().slice(0, 8)}`;

async function runSql(sql: string): Promise<void> {
  const response = await fetch(`${baseUrl}/api/query`, {
    body: JSON.stringify({
      procedure: "query",
      query: { parameters: [], sql },
    }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  const [error] = (await response.json()) as [unknown, unknown];

  if (error) {
    throw new Error(`SQL failed: ${JSON.stringify(error)}\n${sql}`);
  }
}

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

/** The `filter` value the page's URL holds, as stored. */
function urlFilterValue(): unknown {
  const hash = new URL(page.url()).hash.slice(1);
  const filter = new URLSearchParams(hash).get("filter");
  const parsed = JSON.parse(filter ?? "{}") as {
    filters?: { value?: unknown }[];
  };

  return parsed.filters?.[0]?.value;
}

/** Adds `id = <value>` through the filter UI, typing like a person would. */
async function filterIdEquals(value: string) {
  await page.getByRole("button", { name: "Add filter" }).click();
  await page
    .getByRole("textbox", { name: "Select column to filter" })
    .fill("id");
  await page.getByRole("button", { exact: true, name: "id bigint" }).click();
  await page.getByRole("button", { name: /^Equal\b/ }).click();
  await page.getByRole("textbox", { name: "Filter value for id" }).click();
  await page.keyboard.type(value);
  await page.keyboard.press("Enter");
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  await runSql(
    `create table "public"."${table}" (id bigint primary key, label text not null)`,
  );
  await runSql(`
    insert into "public"."${table}" (id, label) values
      (9007199254740992, '992'),
      (9007199254740993, '993'),
      (9223372036854775807, 'max')
  `);
  browser = await chromium.launch();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  await runSql(`drop table if exists "public"."${table}"`).catch(() => {});
  demo?.stop();
});

afterEach(async () => {
  await page?.context().close();
});

describe("filtering a bigint column above 2^53", () => {
  it.each([
    ["993", "9007199254740993"],
    ["992", "9007199254740992"],
    ["max", "9223372036854775807"],
  ])(
    "shows the %s row for id = %s, also after a reload",
    async (label, value) => {
      page = await (await browser.newContext()).newPage();
      await page.goto(`${baseUrl}/#table=${table}&schema=public&view=table`);
      await expectLabels(["992", "993", "max"]);

      await filterIdEquals(value);

      await expectLabels([label]);
      expect(String(urlFilterValue())).toBe(value);

      await page.reload();

      await expectLabels([label]);
      expect(String(urlFilterValue())).toBe(value);
    },
  );
});
