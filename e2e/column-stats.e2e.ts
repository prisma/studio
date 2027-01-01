/**
 * Real-browser checks for column stats (PRS-1924): the chart button in a
 * column header opens Postgres's own statistics for that column.
 *
 * They use their own tables (`column_stats_e2e_<random id>` with a known,
 * skewed distribution that the test analyses, and `column_stats_raw_<id>`
 * that is never analysed), dropped at the end, so no other table is written
 * to. One test reads the seeded `team_members` table, which the demo seed
 * analyses because autovacuum never runs in Prisma Postgres dev.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 * Set STUDIO_E2E_SCREENSHOT_DIR to save light and dark screenshots.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  type Browser,
  type BrowserContext,
  chromium,
  type Locator,
  type Page,
} from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";
import { ownTable } from "./own-table";

const ID = randomUUID().replaceAll("-", "");
const TABLE = `column_stats_e2e_${ID}`;
const RAW_TABLE = `column_stats_raw_${ID}`;
const SCREENSHOT_DIR = process.env.STUDIO_E2E_SCREENSHOT_DIR;

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
const table = ownTable((sql) => runSql(sql), TABLE);
const rawTable = ownTable((sql) => runSql(sql), RAW_TABLE);
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext | undefined;

/** Runs SQL through the demo's own query endpoint and returns the rows. */
async function runSql<Row = Record<string, unknown>>(
  sql: string,
): Promise<Row[]> {
  const response = await fetch(`${baseUrl}/api/query`, {
    body: JSON.stringify({
      procedure: "query",
      query: { parameters: [], sql },
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const [error, rows] = (await response.json()) as [unknown, Row[]];

  if (!response.ok || error) {
    throw new Error(`SQL failed: ${sql}\n${JSON.stringify(error)}`);
  }

  return rows;
}

async function openTable(
  name: string,
  colorScheme: "dark" | "light" = "light",
): Promise<Page> {
  context = await browser.newContext({
    colorScheme,
    viewport: { height: 900, width: 1440 },
  });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/#table=${name}&schema=public&view=table`);
  await page.locator('td[data-grid-row-index="0"]').first().waitFor();

  return page;
}

const headerOf = (page: Page, column: string): Locator =>
  page.locator(`th[data-grid-header-column-id="${column}"]`);

/** Moves the pointer onto the header from the table body, like a person. */
async function hoverHeader(page: Page, column: string) {
  const box = (await headerOf(page, column).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 12,
  });
}

async function openStats(page: Page, column: string): Promise<Locator> {
  await hoverHeader(page, column);
  await headerOf(page, column)
    .getByRole("button", { name: "Column stats" })
    .click();
  const popover = page.getByTestId("column-stats-popover");
  await popover.waitFor();
  await popover.getByText("Reading statistics…").waitFor({ state: "hidden" });
  // Let the open animation finish so screenshots show the settled popover.
  await popover.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );

  return popover;
}

async function rowTexts(popover: Locator): Promise<string[]> {
  const texts = await popover.getByTestId("column-stats-row").allTextContents();

  return texts.map((text) => text.trim());
}

async function screenshot(page: Page, name: string) {
  if (!SCREENSHOT_DIR) {
    return;
  }

  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`) });
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  browser = await chromium.launch();

  // 200 rows: 100 DE, 40 US, 20 FR, 20 values that appear once, 20 NULL.
  await table.create("id serial primary key, country text");
  await runSql(`
    insert into public.${TABLE} (country)
    select case
      when g <= 100 then 'DE'
      when g <= 140 then 'US'
      when g <= 160 then 'FR'
      when g <= 180 then 'once-' || g
      else null
    end
    from generate_series(1, 200) g
  `);
  await runSql(`analyze public.${TABLE}`);

  await rawTable.create("id serial primary key, label text");
  await runSql(`insert into public.${RAW_TABLE} (label) values ('a'), ('b')`);
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  await table.drop();
  await rawTable.drop();
  demo?.stop();
});

afterEach(async () => {
  await context?.close();
  context = undefined;
});

describe("column stats", () => {
  it("shows the NULL share, distinct count and most common values", async () => {
    const page = await openTable(TABLE);
    const popover = await openStats(page, "country");

    expect(await popover.textContent()).toContain("country · text");
    expect(await popover.textContent()).toContain("estimate");
    expect(
      await popover.getByTestId("column-stats-distinct").textContent(),
    ).toBe("23");
    expect(await rowTexts(popover)).toEqual([
      "DE50%",
      "US20%",
      "FR10%",
      "20 other values10%",
      "NULL10%",
    ]);
    expect(await popover.textContent()).toContain(
      "From Postgres statistics, updated just now. Covers the whole table, not the current filter.",
    );
    await screenshot(page, "column-stats-light");
  });

  it("looks right in dark mode", async () => {
    const page = await openTable(TABLE, "dark");
    await expect
      .poll(() =>
        page
          .getByTestId("studio-root")
          .evaluate((root) => root.classList.contains("dark")),
      )
      .toBe(true);
    const popover = await openStats(page, "country");

    expect(await rowTexts(popover)).toContain("NULL10%");
    await screenshot(page, "column-stats-dark");
  });

  it("reads the seeded demo table, which the seed analyses", async () => {
    const page = await openTable("team_members");
    const popover = await openStats(page, "is_oncall");

    expect(
      await popover.getByTestId("column-stats-distinct").textContent(),
    ).toBe("2");
    expect(await popover.textContent()).not.toContain("No statistics yet");
  });

  it("can be reached with the keyboard", async () => {
    const page = await openTable(TABLE);
    const header = headerOf(page, "country");

    await header.getByRole("button", { name: "Pin column" }).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
      )
      .toBe("Column stats");
    // The controls fade in when focus enters them.
    await expect
      .poll(() =>
        header
          .getByTestId("column-header-controls")
          .evaluate((element) => getComputedStyle(element).opacity),
      )
      .toBe("1");

    await page.keyboard.press("Enter");
    await page.getByTestId("column-stats-popover").waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("column-stats-popover").waitFor({ state: "hidden" });
  });

  it("does not move the column when dragging inside the popover", async () => {
    const page = await openTable(TABLE);
    const columnOrder = () =>
      page
        .locator("th[data-grid-header-column-id]")
        .evaluateAll((headers) =>
          headers.map((header) =>
            header.getAttribute("data-grid-header-column-id"),
          ),
        );
    const before = await columnOrder();
    const popover = await openStats(page, "country");

    // Press on a value label and drag, as when selecting text to copy it.
    const label = (await popover
      .getByText("DE", { exact: true })
      .boundingBox())!;
    await page.mouse.move(label.x + 2, label.y + label.height / 2);
    await page.mouse.down();
    await page.mouse.move(label.x - 300, label.y + label.height / 2, {
      steps: 15,
    });
    await page.mouse.up();

    expect(await columnOrder()).toEqual(before);
  });

  it("says there are no statistics for a table that was never analysed", async () => {
    const page = await openTable(RAW_TABLE);
    const popover = await openStats(page, "label");

    expect(await popover.textContent()).toContain("No statistics yet");
    expect(await popover.textContent()).toContain(
      "They appear after Postgres next analyses this table.",
    );
  });

  it("is not offered for SQL view results", async () => {
    context = await browser.newContext({
      viewport: { height: 900, width: 1440 },
    });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/#schema=public&view=sql`);
    await page.locator(".cm-content").first().click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(`select country from public.${TABLE}`);
    await page.getByRole("button", { name: "Run SQL" }).click();

    await headerOf(page, "country").waitFor({ timeout: 15_000 });
    await hoverHeader(page, "country");
    expect(
      await headerOf(page, "country")
        .getByRole("button", { name: "Column stats" })
        .count(),
    ).toBe(0);
  });
});
