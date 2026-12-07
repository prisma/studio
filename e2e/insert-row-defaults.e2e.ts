/**
 * Real-browser checks for insert-row database default handling (PRS-1370).
 *
 * These cover what the data-layer tests cannot see: the placeholders the
 * insert grid previews before anything is staged ("(default value)" vs
 * "(required)" vs the old "(empty string)"), and the save flows around them.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";

import {
  type Browser,
  type BrowserContext,
  chromium,
  type Locator,
  type Page,
} from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const DEMO_START_TIMEOUT_MS = 240_000;

let baseUrl = (process.env.STUDIO_E2E_URL ?? "").replace(/\/+$/, "");
let demo: ChildProcess | undefined;
let browser: Browser;
let context: BrowserContext;
let page: Page;

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") {
          resolve(address.port);
        } else {
          reject(new Error("Could not find a free port"));
        }
      });
    });
  });
}

async function startDemo(): Promise<string> {
  const port = await getFreePort();
  const child = spawn("pnpm", ["demo:ppg"], {
    detached: true,
    env: { ...process.env, STUDIO_DEMO_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  demo = child;

  return await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error(`Demo did not start in time:\n${output}`));
    }, DEMO_START_TIMEOUT_MS);
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      const match = /Studio demo running at (http:\/\/\S+)/.exec(output);

      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };

    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Demo exited early (${code}):\n${output}`));
    });
  });
}

beforeAll(async () => {
  if (!baseUrl) {
    baseUrl = await startDemo();
  }
  browser = await chromium.launch();
  context = await browser.newContext();
  page = await context.newPage();
});

afterAll(async () => {
  await browser?.close();

  if (demo?.pid) {
    process.kill(-demo.pid, "SIGTERM");
  }
});

// Staged rows render before the persisted rows, but a staged cell only carries
// `data-grid-visual-row-index` (never `data-grid-row-index`), so the visual
// index alone is ambiguous with persisted rows — the class is the discriminator.
const stagedCell = (column: string): Locator =>
  page.locator(
    `td.ps-staged-cell[data-grid-visual-row-index="0"][data-grid-column-id="${column}"]:not([data-grid-row-index])`,
  );

const editorInput = (): Locator =>
  page.locator('[data-studio-cell-editor="true"] input');

async function openStagedCellEditor(column: string): Promise<void> {
  await stagedCell(column).dblclick();
  await editorInput().waitFor();
}

async function insertRow(): Promise<void> {
  await page.getByRole("button", { name: "Insert row" }).click();
  await stagedCell("id").waitFor();
}

async function openOrganizationsTable(): Promise<void> {
  await page.goto(`${baseUrl}/#table=organizations&schema=public&view=table`);
  // The insert control renders whether or not the table has rows, so an
  // empty demo table cannot strand the readiness wait.
  await page.getByRole("button", { name: "Insert row" }).waitFor();
}

async function discardStagedRow(): Promise<void> {
  await page.getByRole("button", { name: "Discard edits" }).click();
  await page.getByRole("button", { name: "yes, discard" }).click();
  await stagedCell("id").waitFor({ state: "detached" });
}

async function stagedCellText(column: string): Promise<string> {
  return ((await stagedCell(column).textContent()) ?? "").trim();
}

let insertedRowId: string | undefined;

async function deleteCommittedRow(rowId: string): Promise<void> {
  const row = page
    .locator("tr")
    .filter({ has: page.locator(`td:has-text("${rowId}")`) });

  await row.locator('td[data-grid-column-id="__ps_select"]').click();
  await page.getByRole("button", { name: "Delete 1 row" }).click();
  await page.getByRole("button", { name: "delete", exact: true }).click();
  await row.waitFor({ state: "detached" });
}

describe("insert row defaults (PRS-1370)", () => {
  afterEach(async () => {
    const staged = await stagedCell("id")
      .isVisible()
      .catch(() => false);

    if (staged) {
      await discardStagedRow();
    }

    // A failure after the insert committed would leave the row behind, and
    // its per-run id would let the next run past the primary key anyway —
    // best effort removal keeps a long-running demo clean.
    if (insertedRowId !== undefined) {
      await deleteCommittedRow(insertedRowId).catch(() => {});
      insertedRowId = undefined;
    }
  });

  it("shows (default value) for untouched columns with database defaults and (required) for the rest", async () => {
    await openOrganizationsTable();
    await insertRow();

    // "organizations": id/name/tier are NOT NULL without defaults;
    // regions/settings/created_at have database defaults.
    await expect.poll(() => stagedCellText("id")).toBe("(required)");
    await expect.poll(() => stagedCellText("name")).toBe("(required)");
    await expect.poll(() => stagedCellText("tier")).toBe("(required)");
    await expect.poll(() => stagedCellText("regions")).toBe("(default value)");
    await expect.poll(() => stagedCellText("settings")).toBe("(default value)");
    await expect
      .poll(() => stagedCellText("created_at"))
      .toBe("(default value)");

    await discardStagedRow();
  });

  it("fails loudly when required columns are left untouched instead of storing placeholders", async () => {
    await openOrganizationsTable();
    await insertRow();

    await page.getByRole("button", { name: "Save 1 row" }).click();
    await page.getByRole("button", { name: "yes, write to db" }).click();

    await page
      .getByText('"insert" operation failed', { exact: false })
      .waitFor();

    // The staged row is kept so nothing is silently lost or mis-stored.
    await stagedCell("id").waitFor();

    await page
      .getByRole("button", { name: "Dismiss notification" })
      .click()
      .catch(() => {});

    await discardStagedRow();
  });

  it("applies the database defaults for columns the user left untouched", async () => {
    await openOrganizationsTable();
    await insertRow();

    // A per-run id keeps reruns and a long-running demo from colliding on
    // the primary key.
    const rowId = `e2e-insert-defaults-${Date.now()}`;
    insertedRowId = rowId;

    // id/name are text inputs; tier is CHECK-constraint text (no native pg
    // enum), so it also edits as a text input.
    await openStagedCellEditor("id");
    await editorInput().fill(rowId);
    await page.keyboard.press("Enter");
    await editorInput().waitFor({ state: "detached" });

    await openStagedCellEditor("name");
    await editorInput().fill("E2E Defaults Row");
    await page.keyboard.press("Enter");
    await editorInput().waitFor({ state: "detached" });

    await openStagedCellEditor("tier");
    await editorInput().fill("free");
    await page.keyboard.press("Enter");
    await editorInput().waitFor({ state: "detached" });

    await page.getByRole("button", { name: "Save 1 row" }).click();
    await page.getByRole("button", { name: "yes, write to db" }).click();

    await page.getByText("Row saved successfully", { exact: false }).waitFor();
    await stagedCell("id").waitFor({ state: "detached" });

    // Cleanup: delete the inserted row through the UI.
    await deleteCommittedRow(rowId);
    insertedRowId = undefined;
  });
});
