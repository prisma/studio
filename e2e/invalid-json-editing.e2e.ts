/**
 * Real-browser checks for typing invalid JSON into a JSON cell (PRS-1223).
 *
 * They use their own table (`invalid_json_e2e_<random id>`), dropped at the
 * end, so no seeded table is written to.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 */
import { randomUUID } from "node:crypto";

import {
  type Browser,
  type BrowserContext,
  chromium,
  type Locator,
  type Page,
} from "playwright";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";
import { ownTable } from "./own-table";

const TABLE = `invalid_json_e2e_${randomUUID().replaceAll("-", "")}`;
const INVALID_JSON = '{"a": 1,';

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
const table = ownTable((sql) => runSql(sql), TABLE);
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let pageErrors: string[] = [];

const cell = (row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );
const editor = (): Locator => page.locator('[data-studio-cell-editor="true"]');
const field = (): Locator => editor().locator("textarea");
const alert = (): Locator => editor().getByRole("alert");
const stagedCells = (): Locator => page.locator("td.ps-staged-cell");

async function runSql(sql: string): Promise<unknown> {
  const response = await fetch(`${baseUrl}/api/query`, {
    body: JSON.stringify({
      procedure: "query",
      query: { parameters: [], sql },
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const [error, rows] = (await response.json()) as [unknown, unknown];

  if (!response.ok || error) {
    throw new Error(`SQL failed: ${sql}\n${JSON.stringify(error)}`);
  }

  return rows;
}

/** Opens row 1's JSON cell and replaces its text by typing. */
async function typeIntoJsonCell(text: string) {
  await cell(0, "doc").dblclick();
  await field().waitFor();
  await field().click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(text);
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  browser = await chromium.launch();
  await table.create("id int primary key, doc jsonb, note text");
  await runSql(
    `insert into public.${TABLE} (id, doc, note) values (1, '{"a": 1}', 'x'), (2, '{"b": 2}', 'y')`,
  );
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await table.drop();
  await browser?.close();
  demo?.stop();
});

beforeEach(async () => {
  context = await browser.newContext({
    viewport: { height: 900, width: 1440 },
  });
  page = await context.newPage();
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`${baseUrl}/#view=table&schema=public&table=${TABLE}`);
  await cell(1, "doc").waitFor();
});

afterEach(async () => {
  await context?.close();
});

describe("invalid JSON in a JSON cell", () => {
  for (const key of ["Enter", "ControlOrMeta+Enter", "Tab"]) {
    it(`${key} explains the problem, keeps the text and stages nothing`, async () => {
      await typeIntoJsonCell(INVALID_JSON);
      await page.keyboard.press(key);

      await alert().waitFor({ timeout: 5_000 });
      expect(await alert().textContent()).toContain("Not valid JSON");
      expect(await field().inputValue()).toBe(INVALID_JSON);
      expect(
        await field().evaluate((node) => node === document.activeElement),
      ).toBe(true);
      expect(await stagedCells().count()).toBe(0);
      expect(pageErrors).toEqual([]);
    });
  }

  it("clicking another cell keeps the editor open with the text", async () => {
    await typeIntoJsonCell(INVALID_JSON);
    await cell(1, "note").click();

    await alert().waitFor({ timeout: 5_000 });
    expect(await field().inputValue()).toBe(INVALID_JSON);
    expect(await stagedCells().count()).toBe(0);
    expect(pageErrors).toEqual([]);
  });

  it("stages the value once the JSON is fixed", async () => {
    await typeIntoJsonCell(INVALID_JSON);
    await page.keyboard.press("Enter");
    await alert().waitFor({ timeout: 5_000 });

    await page.keyboard.type(' "b": 2}');
    expect(await alert().count()).toBe(0);
    await page.keyboard.press("Enter");

    await stagedCells().waitFor();
    expect(await editor().count()).toBe(0);
    expect(await cell(0, "doc").textContent()).toContain('"b"');
    expect(pageErrors).toEqual([]);
  });

  it("Escape still cancels", async () => {
    await typeIntoJsonCell(INVALID_JSON);
    await page.keyboard.press("Enter");
    await alert().waitFor({ timeout: 5_000 });
    await page.keyboard.press("Escape");

    await editor().waitFor({ state: "detached" });
    expect(await stagedCells().count()).toBe(0);
  });
});
