/**
 * Real-browser checks for filtering and searching UUID columns (PRS-1280).
 *
 * Postgres stores any 8-4-4-4-12 hex string as a `uuid`: the nil UUID, the
 * max UUID, UUIDv7 and IDs whose version or variant bits are not RFC 4122.
 * Studio must let people filter and search by every value it shows them.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 * Set STUDIO_E2E_SCREENSHOT_DIR to save a screenshot of each check.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import {
  type Browser,
  type BrowserContext,
  chromium,
  type Locator,
  type Page,
} from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const DEMO_START_TIMEOUT_MS = 240_000;
const TABLE = "uuid_filter_e2e";
const SCREENSHOT_DIR = process.env.STUDIO_E2E_SCREENSHOT_DIR;

const ROWS = [
  { id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301", label: "v4" },
  { id: "01932c07-2a4b-7c3e-8f5a-1b2c3d4e5f60", label: "v7" },
  { id: "00000000-0000-0000-0000-000000000000", label: "nil" },
  { id: "ffffffff-ffff-ffff-ffff-ffffffffffff", label: "max" },
  { id: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11", label: "uppercase" },
  { id: "12345678-1234-0234-c234-123456789abc", label: "non-rfc" },
] as const;

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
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

/** Runs one SQL statement through the demo's own query endpoint. */
async function runSql(sql: string): Promise<void> {
  const response = await fetch(`${baseUrl}/api/query`, {
    body: JSON.stringify({
      procedure: "query",
      query: { parameters: [], sql },
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const [error] = (await response.json()) as [unknown, unknown];

  if (!response.ok || error) {
    throw new Error(`SQL failed: ${sql}\n${JSON.stringify(error)}`);
  }
}

async function seedUuidTable() {
  await runSql(
    `create table if not exists public.${TABLE} (id uuid primary key, label text not null)`,
  );
  await runSql(
    `insert into public.${TABLE} (id, label) values ${ROWS.map(
      (row) => `('${row.id}', '${row.label}')`,
    ).join(", ")} on conflict (id) do nothing`,
  );
}

const labelCells = (): Locator =>
  page.locator('td[data-grid-column-id="label"]');

async function visibleLabels(): Promise<string[]> {
  return (await labelCells().allTextContents()).map((text) => text.trim());
}

/** Waits until the grid shows exactly the expected labels. */
async function expectLabels(expected: string[]) {
  await expect
    .poll(async () => (await visibleLabels()).sort(), { timeout: 10_000 })
    .toEqual([...expected].sort());
}

async function openTable() {
  await page.goto(`${baseUrl}/#table=${TABLE}&schema=public&view=table`);
  await expectLabels(ROWS.map((row) => row.label));
}

async function screenshot(name: string) {
  if (!SCREENSHOT_DIR) {
    return;
  }

  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`) });
}

/** Adds `id = <value>` through the filter UI, typing like a person would. */
async function filterIdEquals(value: string) {
  await page.getByRole("button", { name: "Add filter" }).click();
  await page
    .getByRole("textbox", { name: "Select column to filter" })
    .fill("id");
  await page.getByRole("button", { exact: true, name: "id uuid" }).click();
  await page.getByRole("button", { name: /^Equal\b/ }).click();

  const valueInput = page.getByRole("textbox", {
    name: "Filter value for id",
  });
  await valueInput.click();
  await page.keyboard.type(value);
  await page.keyboard.press("Enter");
}

function filterPill(): Locator {
  return page.locator("[data-filter-syntax-state]").first();
}

async function globalSearch(term: string) {
  const input = page.getByRole("textbox", { name: "Global search" });

  if (!(await input.isVisible())) {
    await page.getByRole("button", { name: "Global search" }).click();
  }

  await input.click();
  await page.keyboard.type(term);
}

beforeAll(async () => {
  if (!baseUrl) {
    baseUrl = await startDemo();
  }

  await seedUuidTable();
  browser = await chromium.launch();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();

  if (demo?.pid) {
    process.kill(-demo.pid, "SIGTERM");
  }
});

afterEach(async () => {
  await context?.close();
});

async function newPage() {
  context = await browser.newContext({
    viewport: { height: 720, width: 1280 },
  });
  page = await context.newPage();
}

describe("filtering a uuid column", () => {
  it.each([
    ["nil", "00000000-0000-0000-0000-000000000000"],
    ["max", "ffffffff-ffff-ffff-ffff-ffffffffffff"],
    ["v7", "01932c07-2a4b-7c3e-8f5a-1b2c3d4e5f60"],
    ["non-rfc", "12345678-1234-0234-c234-123456789abc"],
    ["v4", "3f2504e0-4f89-41d3-9a0c-0305e82c3301"],
    ["uppercase", "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11"],
    ["nil", "  00000000-0000-0000-0000-000000000000  "],
  ])("finds the %s row for id = %j", async (label, value) => {
    await newPage();
    await openTable();

    await filterIdEquals(value);

    await expect(
      filterPill().getAttribute("data-filter-syntax-state"),
    ).resolves.toBe("valid");
    await expectLabels([label]);
    await screenshot(
      `filter-${label}${value !== value.trim() ? "-padded" : ""}`,
    );
  });

  it.each([["not-a-uuid"], ["00000000-0000-0000-0000-00000000000"]])(
    "rejects %j with a clear message and keeps every row",
    async (value) => {
      await newPage();
      await openTable();

      await filterIdEquals(value);

      await expect(
        filterPill().getAttribute("data-filter-syntax-state"),
      ).resolves.toBe("invalid");
      await expect(
        filterPill().getAttribute("data-filter-syntax-message"),
      ).resolves.toBe("UUID filters must use a valid UUID value.");
      await expectLabels(ROWS.map((row) => row.label));
      await screenshot(`filter-rejected-${value.length}`);
    },
  );
});

describe("full-table search on a uuid column", () => {
  it.each([
    ["nil", "00000000-0000-0000-0000-000000000000"],
    ["max", "ffffffff-ffff-ffff-ffff-ffffffffffff"],
    ["v7", "01932c07-2a4b-7c3e-8f5a-1b2c3d4e5f60"],
    ["uppercase", "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11"],
  ])("finds the %s row for %j", async (label, value) => {
    await newPage();
    await openTable();

    await globalSearch(value);

    await expectLabels([label]);
    await screenshot(`search-${label}`);
  });
});
