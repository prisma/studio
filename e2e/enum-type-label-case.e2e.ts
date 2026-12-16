/**
 * Real-browser check that a PostgreSQL enum type keeps its casing in the
 * table's column headers (PRS-1501).
 *
 * Prisma creates enums as quoted, mixed-case types (`"OrderStatus"`). The
 * header lowercased every type label on screen, so it showed `orderstatus`
 * while the schema visualizer showed `OrderStatus`. Only a real browser
 * applies CSS `text-transform`, so this reads the label's `innerText`.
 *
 * It uses its own enum type and table (`*_e2e_<random id>`), created once and
 * dropped at the end, so nothing else is touched. Nothing is written from the
 * grid.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show the test fails there.
 * Set STUDIO_E2E_SCREENSHOT_DIR to save a screenshot of the header.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { type Browser, chromium, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";
import { ownTable } from "./own-table";

const SUFFIX = randomUUID().replaceAll("-", "").slice(0, 12);
const ENUM_TYPE = `OrderStatus_e2e_${SUFFIX}`;
const SCREENSHOT_DIR = process.env.STUDIO_E2E_SCREENSHOT_DIR;

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
const table = ownTable((sql) => runSql(sql), `enum_case_e2e_${SUFFIX}`);
let isEnumCreated = false;
let demo: RunningDemo | undefined;
let browser: Browser;
let page: Page;

const typeLabel = (column: string): Locator =>
  page.locator(
    `th[data-grid-header-column-id="${column}"] [data-column-type-label]`,
  );

/** Runs SQL through the demo's own query endpoint and returns the rows. */
async function runSql(sql: string): Promise<unknown[]> {
  const response = await fetch(`${baseUrl}/api/query`, {
    body: JSON.stringify({
      procedure: "query",
      query: { parameters: [], sql },
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const [error, rows] = (await response.json()) as [unknown, unknown[]];

  if (!response.ok || error) {
    throw new Error(`SQL failed: ${sql}\n${JSON.stringify(error)}`);
  }

  return rows;
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  browser = await chromium.launch();

  await runSql(
    `create type public."${ENUM_TYPE}" as enum ('PENDING', 'SHIPPED')`,
  );
  isEnumCreated = true;
  await table.create(
    `id integer, status public."${ENUM_TYPE}", history public."${ENUM_TYPE}"[]`,
  );

  page = await browser.newPage({ viewport: { height: 900, width: 1440 } });
  await page.goto(`${baseUrl}/#table=${table.name}&schema=public&view=table`);
  await typeLabel("status").waitFor();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  await table.drop();

  if (isEnumCreated) {
    await runSql(`drop type if exists public."${ENUM_TYPE}"`).catch(() => {});
  }

  demo?.stop();
});

describe("PostgreSQL enum type labels in column headers", () => {
  it("shows a mixed-case enum type with its original casing", async () => {
    if (SCREENSHOT_DIR) {
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await page
        .locator(`th[data-grid-header-column-id="status"]`)
        .screenshot({ path: join(SCREENSHOT_DIR, "enum-header.png") });
    }

    expect(await typeLabel("status").innerText()).toBe(ENUM_TYPE);
    expect(await typeLabel("history").innerText()).toBe(`${ENUM_TYPE}[]`);
  });

  it("still shows native types in lowercase", async () => {
    expect(await typeLabel("id").innerText()).toBe("integer");
  });
});
