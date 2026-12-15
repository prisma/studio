/**
 * Real-browser check for sorting by a column whose name holds a space
 * (PRS-1615). Clicking the header's sort button must show the rows in order
 * instead of an error.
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
const table = `sort_column_names_e2e_${randomUUID().slice(0, 8)}`;
const column = "first name";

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

/** The `first name` cells in the order the grid shows them. */
async function visibleNames(): Promise<string[]> {
  const cells = page.locator(`td[data-grid-column-id="${column}"]`);
  const texts = await cells.allTextContents();

  return texts.map((text) => text.trim());
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  await runSql(
    `create table "public"."${table}" (id integer primary key, "${column}" text not null)`,
  );
  await runSql(`
    insert into "public"."${table}" (id, "${column}") values
      (1, 'carol'),
      (2, 'alice'),
      (3, 'bob')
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

describe("sorting by a column whose name holds a space", () => {
  it.each([
    ["Sort ascending", ["alice", "bob", "carol"]],
    ["Sort descending", ["carol", "bob", "alice"]],
  ] as const)("%s shows the rows in order", async (button, expected) => {
    page = await (await browser.newContext()).newPage();
    await page.goto(
      `${baseUrl}/#table=${table}&schema=public&view=table&sort=id:asc`,
    );
    await expect
      .poll(visibleNames, { timeout: 10_000 })
      .toEqual(["carol", "alice", "bob"]);

    // Come in from the page body below the grid, as a pointer would, so the
    // header's hover controls appear the way they do for a person.
    const header = page.locator(`th[data-grid-header-column-id="${column}"]`);
    const box = (await header.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 300);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
      steps: 10,
    });

    if (button === "Sort descending") {
      // The header button cycles: ascending first, then descending.
      await header.getByRole("button", { name: "Sort ascending" }).click();
      await expect
        .poll(visibleNames, { timeout: 10_000 })
        .toEqual(["alice", "bob", "carol"]);
    }

    await header.getByRole("button", { name: button }).click();

    await expect.poll(visibleNames, { timeout: 10_000 }).toEqual(expected);
    expect(
      new URLSearchParams(new URL(page.url()).hash.slice(1)).get("sort"),
    ).toBe(`${column}:${button === "Sort ascending" ? "asc" : "desc"}`);
  });
});
