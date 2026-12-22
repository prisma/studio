/**
 * Real-browser checks that the SQL editor works when Studio renders under
 * `React.StrictMode` (prisma/studio#1563), as it does in a Next.js dev host.
 *
 * The demo opts into StrictMode with the `?strict=1` page query parameter.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const DEMO_START_TIMEOUT_MS = 240_000;
const RESULT_TIMEOUT_MS = 15_000;

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let demo: ChildProcess | undefined;
let browser: Browser;
let page: Page | undefined;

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

async function openSqlView(args: { strict: boolean }): Promise<Page> {
  const nextPage = await browser.newPage({
    viewport: { height: 900, width: 1440 },
  });
  page = nextPage;
  await nextPage.goto(
    `${baseUrl}/${args.strict ? "?strict=1" : ""}#view=sql&schema=public`,
  );
  await nextPage.locator(".cm-content").waitFor();
  await expect(
    nextPage.evaluate(
      () => document.documentElement.dataset.studioDemoStrictMode,
    ),
  ).resolves.toBe(String(args.strict));

  return nextPage;
}

async function runSql(target: Page, sql: string) {
  await target.locator(".cm-content").click();
  await target.keyboard.press("ControlOrMeta+a");
  await target.keyboard.type(sql);
  await target.getByRole("button", { name: "Run SQL" }).click();
}

const runButton = (target: Page) =>
  target.getByRole("button", { name: "Run SQL" });
const cancelButton = (target: Page) =>
  target.getByRole("button", { name: "Cancel" });

beforeAll(async () => {
  if (!baseUrl) {
    baseUrl = await startDemo();
  }

  browser = await chromium.launch();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();

  if (demo?.pid) {
    process.kill(-demo.pid, "SIGTERM");
  }
});

afterEach(async () => {
  await page?.close();
  page = undefined;
});

describe("SQL editor under React.StrictMode", () => {
  it("shows rows and returns to Run SQL after a run", async () => {
    const target = await openSqlView({ strict: true });

    await runSql(
      target,
      "select id, name from organizations order by id limit 5",
    );

    await target
      .getByText("5 row(s) returned", { exact: false })
      .waitFor({ timeout: RESULT_TIMEOUT_MS });
    await runButton(target).waitFor();
    expect(await cancelButton(target).count()).toBe(0);
    expect(await target.locator('td[data-grid-column-id="name"]').count()).toBe(
      5,
    );
  });

  it("cancels a slow query and can run again", async () => {
    const target = await openSqlView({ strict: true });

    await runSql(target, "select pg_sleep(5)");
    await cancelButton(target).click();
    await target
      .getByText("Query cancelled.")
      .waitFor({ timeout: RESULT_TIMEOUT_MS });
    await runButton(target).waitFor();

    await runSql(target, "select 1 as one");
    await target
      .getByText("1 row(s) returned", { exact: false })
      .waitFor({ timeout: RESULT_TIMEOUT_MS });
    expect(await cancelButton(target).count()).toBe(0);
  });

  it("removes the previous rows while a query runs and after it is cancelled or fails", async () => {
    const target = await openSqlView({ strict: false });
    const summary = target.getByTestId("sql-result-summary");
    const rows = target.locator('td[data-grid-column-id="a"]');

    for (const ending of ["cancel", "error"]) {
      await runSql(target, "select 1 as a");
      await summary.waitFor({ timeout: RESULT_TIMEOUT_MS });
      expect(await rows.count()).toBe(1);

      if (ending === "cancel") {
        await runSql(target, "select pg_sleep(5)");
        await target.getByTestId("sql-result-running-state").waitFor();
        expect(await summary.count()).toBe(0);
        expect(await rows.count()).toBe(0);
        await cancelButton(target).click();
        await target
          .getByText("Query cancelled.")
          .waitFor({ timeout: RESULT_TIMEOUT_MS });
      } else {
        await runSql(target, "select 1 / 0");
        await target
          .getByTestId("sql-feedback-panel")
          .getByText("division by zero", { exact: false })
          .waitFor({ timeout: RESULT_TIMEOUT_MS });
      }

      await runButton(target).waitFor();
      expect(await summary.count()).toBe(0);
      expect(await rows.count()).toBe(0);
    }
  });

  it("still runs SQL with StrictMode off", async () => {
    const target = await openSqlView({ strict: false });

    await runSql(target, "select 1 as one");
    await target
      .getByText("1 row(s) returned", { exact: false })
      .waitFor({ timeout: RESULT_TIMEOUT_MS });
    expect(await cancelButton(target).count()).toBe(0);
  });
});
