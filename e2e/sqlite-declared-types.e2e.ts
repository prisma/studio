/**
 * Real-browser checks for SQLite column type labels in the grid header
 * (issue #1386): the header shows the type the user declared, and SQLite's
 * affinity is only shown, in a hover tooltip, when it differs.
 *
 * By default this starts its own `pnpm demo:sqlite` on a free port, seeded
 * from `demo/sqlite-dev/seed.sql`. Set STUDIO_SQLITE_E2E_URL to run against a
 * SQLite demo that is already running, for example one started before the
 * change to show these tests fail there.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";

import { type Browser, chromium, type Locator, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const DEMO_START_TIMEOUT_MS = 120_000;
// Fail fast (instead of the 30 s default) when a label is not a tooltip.
const ACTION_TIMEOUT_MS = 5_000;

let baseUrl = process.env.STUDIO_SQLITE_E2E_URL ?? "";
let demo: ChildProcess | undefined;
let browser: Browser;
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
  const child = spawn("pnpm", ["demo:sqlite"], {
    detached: true,
    env: { ...process.env, STUDIO_DEMO_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  demo = child;

  return await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error(`SQLite demo did not start in time:\n${output}`));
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
      reject(new Error(`SQLite demo exited early (${code}):\n${output}`));
    });
  });
}

const header = (column: string): Locator =>
  page.locator(`th[data-grid-header-column-id="${column}"]`);
const typeLabel = (column: string): Locator =>
  header(column).locator("[data-column-type-label]");

async function closeTooltip() {
  await page.keyboard.press("Escape");
  await page.getByRole("tooltip").waitFor({ state: "detached" });
}

beforeAll(async () => {
  if (!baseUrl) {
    baseUrl = await startDemo();
  }

  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { height: 600, width: 2560 } });
  await page.goto(`${baseUrl}/#table=column_types&schema=main&view=table`);
  await header("created_at").waitFor();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();

  if (demo?.pid) {
    process.kill(-demo.pid, "SIGTERM");
  }
});

afterEach(async () => {
  await closeTooltip();
});

describe("SQLite column type labels", () => {
  it("labels each column with its declared type, not its affinity", async () => {
    const expected: Record<string, string> = {
      anything: "blob",
      avatar: "blob",
      birthday: "date",
      created_at: "datetime",
      email: "varchar(255)",
      id: "integer",
      is_active: "boolean",
      notes: "text",
      price: "decimal(10,2)",
      quantity: "integer",
      updated_at: "datetime",
    };

    const actual: Record<string, string> = {};

    for (const column of Object.keys(expected)) {
      // Header text is "<column name> <type label>"; the label is lowercased
      // with CSS, like every other dialect's header.
      const text = await header(column).innerText();
      actual[column] = text.replace(column, "").trim();
    }

    expect(actual).toEqual(expected);
  });

  it("shows the affinity in a tooltip when it differs from the declared type", async () => {
    await typeLabel("created_at").hover({ timeout: ACTION_TIMEOUT_MS });
    const tooltip = page.getByRole("tooltip");

    await expect(tooltip.innerText()).resolves.toContain("datetime");
    await expect(tooltip.innerText()).resolves.toContain(
      "SQLite affinity: NUMERIC",
    );

    // Mixed-case declared types are shown exactly as written in the tooltip.
    await closeTooltip();
    await typeLabel("updated_at").hover({ timeout: ACTION_TIMEOUT_MS });
    await expect(page.getByRole("tooltip").innerText()).resolves.toContain(
      "DateTime",
    );
  });

  it("does not add a tooltip when the declared type is the affinity", async () => {
    for (const column of ["quantity", "notes", "avatar"]) {
      await expect(
        typeLabel(column).getAttribute("data-state", {
          timeout: ACTION_TIMEOUT_MS,
        }),
      ).resolves.toBeNull();
    }
  });

  it("falls back to the affinity for an untyped column and says so", async () => {
    await typeLabel("anything").hover({ timeout: ACTION_TIMEOUT_MS });

    await expect(page.getByRole("tooltip").innerText()).resolves.toContain(
      "No declared type",
    );
    await expect(page.getByRole("tooltip").innerText()).resolves.toContain(
      "SQLite affinity: BLOB",
    );
  });
});
