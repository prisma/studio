/**
 * Real-browser checks for database defaults in the insert row (PRS-1370,
 * prisma/studio#1498).
 *
 * Saving a new row without touching columns that have a database default must
 * let Postgres fill them in, and a required column with no default must fail
 * instead of being saved as "".
 *
 * Starts its own demo unless STUDIO_E2E_URL is set (see `./demo`).
 */
import { randomUUID } from "node:crypto";

import { type Browser, chromium, type Locator, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

let browser: Browser;
let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let demo: RunningDemo | undefined;
let page: Page;

// A fresh table per run, so the test can run against a shared demo.
const table = `insert_defaults_e2e_${randomUUID().slice(0, 8)}`;
const roleType = `${table}_role`;

async function runSql<Row = Record<string, unknown>>(
  sql: string,
  parameters: unknown[] = [],
): Promise<Row[]> {
  const response = await fetch(`${baseUrl}/api/query`, {
    body: JSON.stringify({ procedure: "query", query: { parameters, sql } }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  const [error, rows] = (await response.json()) as [unknown, Row[]];

  if (error) {
    throw new Error(`SQL failed: ${JSON.stringify(error)}\n${sql}`);
  }

  return rows;
}

const insertCell = (column: string): Locator =>
  page.locator(
    `td[data-grid-visual-row-index="0"][data-grid-column-id="${column}"]`,
  );
const editor = (): Locator => page.locator('[data-studio-cell-editor="true"]');
// The editor's text field by role, so it matches a single-line <input> and a
// multi-line <textarea> alike.
const editorField = (): Locator => editor().getByRole("textbox");

async function openTable() {
  await page.goto(`${baseUrl}/#table=${table}&schema=public&view=table`);
  await page.getByRole("button", { name: "Insert row" }).waitFor();
}

async function insertRow() {
  await page.getByRole("button", { name: "Insert row" }).click();
  await insertCell("weight").waitFor();
}

async function typeInto(column: string, text: string) {
  await insertCell(column).dblclick();
  await editorField().fill(text);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
}

async function save() {
  await page.getByRole("button", { name: /^Save 1 row$/ }).click();
  await page.getByRole("button", { name: "yes, write to db" }).click();
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }
  browser = await chromium.launch();

  await runSql(`create type "public"."${roleType}" as enum ('User', 'Admin')`);
  // Mirrors the prisma/studio#1498 schema: `id` has a Prisma Client-only
  // default (ulid()), so the database has none.
  await runSql(`
    create table "public"."${table}" (
      "id" text primary key,
      "serial_no" serial,
      "weight" integer not null default 0,
      "role" "public"."${roleType}" not null default 'User',
      "created_at" timestamptz not null default now(),
      "token" uuid not null default gen_random_uuid(),
      "display_name" text not null,
      "nickname" text,
      "note" text default 'hello'
    )
  `);
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await runSql(`drop table if exists "public"."${table}"`).catch(() => {});
  await runSql(`drop type if exists "public"."${roleType}"`).catch(() => {});
  await browser?.close();
  demo?.stop();
});

afterEach(async () => {
  await page?.context().close();
});

async function newPage() {
  const context = await browser.newContext({
    viewport: { height: 900, width: 1800 },
  });
  page = await context.newPage();
}

describe("insert row database defaults", () => {
  it("shows what the database will do with each untouched column", async () => {
    await newPage();
    await openTable();
    await insertRow();

    await expect(insertCell("weight").innerText()).resolves.toBe("(default) 0");
    await expect(insertCell("role").innerText()).resolves.toBe(
      "(default) 'User'",
    );
    await expect(insertCell("created_at").innerText()).resolves.toBe(
      "(default) now()",
    );
    await expect(insertCell("token").innerText()).resolves.toBe(
      "(default) gen_random_uuid()",
    );
    await expect(insertCell("serial_no").innerText()).resolves.toBe(
      "(auto-increment)",
    );
    await expect(insertCell("display_name").innerText()).resolves.toBe(
      "(required)",
    );
    await expect(insertCell("id").innerText()).resolves.toBe("(required)");
    await expect(insertCell("nickname").innerText()).resolves.toBe("NULL");
  });

  it("saves a new row without touching default columns, and the database fills them in", async () => {
    await newPage();
    await openTable();
    await insertRow();
    await typeInto("id", "row-with-defaults");
    await typeInto("display_name", "Admins");
    await save();

    // The draft row stays on screen until the insert finishes, so wait
    // for the save itself before reading the database.
    await page.getByText("Row saved successfully").waitFor();

    const [row] = await runSql<Record<string, unknown>>(
      `select "weight", "role"::text as "role", "created_at" is not null as "has_created_at",
              "token"::text as "token", "display_name", "nickname", "serial_no"
       from "public"."${table}" where "id" = $1`,
      ["row-with-defaults"],
    );

    expect(row).toMatchObject({
      display_name: "Admins",
      has_created_at: true,
      nickname: null,
      role: "User",
      weight: 0,
    });
    expect(String(row!.token)).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number(row!.serial_no)).toBeGreaterThan(0);
  });

  it("refuses to save a required column left empty instead of storing an empty string", async () => {
    await newPage();
    await openTable();
    await insertRow();
    await typeInto("id", "row-missing-name");
    await save();

    // Wait for the save to finish either way, then check what was stored.
    const failure = page.getByText('"insert" operation failed');
    await failure.or(page.getByText("Row saved successfully")).waitFor();

    const rows = await runSql(
      `select "display_name" from "public"."${table}" where "id" = $1`,
      ["row-missing-name"],
    );
    expect(rows).toEqual([]);
    await expect(failure.isVisible()).resolves.toBe(true);
    await expect(
      page
        .getByText(/display_name/)
        .first()
        .isVisible(),
    ).resolves.toBe(true);
  });

  it("stores an explicit empty string when the user asks for one", async () => {
    await newPage();
    await openTable();
    await insertRow();
    await typeInto("id", "row-empty-name");
    await insertCell("display_name").dblclick();
    await editor().getByRole("button", { name: "Set to empty string" }).click();
    await expect(insertCell("display_name").innerText()).resolves.toBe(
      "(empty string)",
    );
    await save();

    await page.getByText("Row saved successfully").waitFor();

    const rows = await runSql(
      `select "display_name", "weight" from "public"."${table}" where "id" = $1`,
      ["row-empty-name"],
    );
    expect(rows).toEqual([{ display_name: "", weight: 0 }]);
  });

  it("clearing a typed value with the keyboard leaves the column untouched again", async () => {
    await newPage();
    await openTable();
    await insertRow();
    await typeInto("id", "row-cleared-name");
    await typeInto("display_name", "typo");
    await expect(insertCell("display_name").innerText()).resolves.toBe("typo");

    // Real input: reopen the cell, click into the box, select the text,
    // delete it and press Enter. (Reopening doesn't focus the box yet:
    // PRS-1569.)
    await insertCell("display_name").dblclick();
    await editorField().click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);

    await expect(insertCell("display_name").innerText()).resolves.toBe(
      "(required)",
    );

    await save();
    const failure = page.getByText('"insert" operation failed');
    await failure.or(page.getByText("Row saved successfully")).waitFor();

    const rows = await runSql(
      `select "display_name" from "public"."${table}" where "id" = $1`,
      ["row-cleared-name"],
    );
    expect(rows).toEqual([]);
  });

  it("stores NULL over a column default when the user chooses Set to NULL", async () => {
    await newPage();
    await openTable();
    await insertRow();
    await expect(insertCell("note").innerText()).resolves.toBe(
      "(default) 'hello'",
    );
    await typeInto("id", "row-null-note");
    await typeInto("display_name", "Notes");
    await insertCell("note").dblclick();
    await editor().getByRole("button", { name: "Set to NULL" }).click();
    await expect(insertCell("note").innerText()).resolves.toBe("NULL");
    await save();

    await page.getByText("Row saved successfully").waitFor();

    const rows = await runSql(
      `select "note" from "public"."${table}" where "id" = $1`,
      ["row-null-note"],
    );
    expect(rows).toEqual([{ note: null }]);
  });

  it("reaches Set to NULL and Set to empty string with the down arrow", async () => {
    await newPage();
    await openTable();
    await insertRow();

    const focusedText = () =>
      page.evaluate(
        () =>
          document.activeElement?.getAttribute("aria-label") ??
          document.activeElement?.textContent ??
          "",
      );
    const inputIsFocused = () =>
      editorField().evaluate((field) => field === document.activeElement);

    // Down arrow from the empty input walks the actions, up arrow walks
    // back, and Enter picks one. Tab keeps moving between cells.
    await insertCell("note").dblclick();
    await editorField().click();
    await page.keyboard.press("ArrowDown");
    await expect(focusedText()).resolves.toBe("Set to NULL");
    await page.keyboard.press("ArrowDown");
    await expect(focusedText()).resolves.toBe("Set to empty string");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(inputIsFocused()).resolves.toBe(true);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    await expect(insertCell("note").innerText()).resolves.toBe("NULL");

    // Space picks a focused action too.
    await insertCell("display_name").dblclick();
    await editorField().click();
    await page.keyboard.press("ArrowDown");
    await expect(focusedText()).resolves.toBe("Set to empty string");
    await page.keyboard.press("Space");
    await page.waitForTimeout(200);
    await expect(insertCell("display_name").innerText()).resolves.toBe(
      "(empty string)",
    );
  });

  it("fits Cancel, Set to NULL and Set to empty string on one footer line", async () => {
    await newPage();
    await openTable();
    await insertRow();
    await insertCell("note").dblclick();
    await editor().waitFor();

    const middles = await Promise.all(
      [
        editor().getByRole("button", { name: /Cancel changes/ }),
        editor().getByRole("button", { name: "Set to NULL" }),
        editor().getByRole("button", { name: "Set to empty string" }),
      ].map(async (button) => {
        const box = await button.boundingBox();

        return box ? Math.round(box.y + box.height / 2) : null;
      }),
    );

    expect(middles[0]).not.toBeNull();
    expect(new Set(middles).size).toBe(1);

    // Editors without those actions keep the two-column footer, which also
    // sets the editor's width: the same as before for every other editor.
    await page.keyboard.press("Escape");
    await insertCell("weight").dblclick();
    await editor().waitFor();
    const footerDisplay = await editor()
      .getByRole("button", { name: /Cancel changes/ })
      .evaluate(
        (button) =>
          getComputedStyle(button.parentElement!.parentElement!).display,
      );
    expect(footerDisplay).toBe("grid");
  });

  it("goes back to the default when an explicit NULL is typed over and erased", async () => {
    await newPage();
    await openTable();
    await insertRow();
    await insertCell("note").dblclick();
    await editor().getByRole("button", { name: "Set to NULL" }).click();
    await expect(insertCell("note").innerText()).resolves.toBe("NULL");

    // Real input: reopen the cell, type a character, erase it, press Enter.
    // (Reopening doesn't focus the field yet: PRS-1569.)
    await insertCell("note").dblclick();
    await editorField().click();
    await page.keyboard.type("x");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);

    await expect(insertCell("note").innerText()).resolves.toBe(
      "(default) 'hello'",
    );
  });
});
