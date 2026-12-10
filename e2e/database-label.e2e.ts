/**
 * Real-browser checks for the connected-database label (#353, #1187).
 *
 * These cover what the happy-dom unit tests cannot see: the tooltip opening on
 * real hover and keyboard focus, real Enter presses reaching the table view,
 * the real browser tab title, a long label truncating in the real sidebar
 * layout, and what actually reaches the page.
 *
 * By default this starts its own demos on free ports. With STUDIO_E2E_URL set,
 * only the default-demo checks run, against that demo.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type Browser, chromium, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

const SECRETS = [
  "postgres:postgres",
  "s3cr3t",
  "api_key",
  "sk_live",
  "sslmode",
];

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function openStudio(url: string): Promise<Page> {
  const context = await browser.newContext({
    viewport: { height: 900, width: 1440 },
  });
  const page = await context.newPage();
  await page.goto(`${url}/#table=organizations&schema=public&view=table`);
  await page.getByTestId("studio-database-label").waitFor();
  return page;
}

const databaseRow = (page: Page): Locator =>
  page.getByTestId("studio-database");

async function expectNoSecrets(page: Page, url: string) {
  const html = await page.content();
  const config = await (await fetch(`${url}/api/config`)).text();

  for (const secret of SECRETS) {
    expect(html).not.toContain(secret);
    expect(config).not.toContain(secret);
  }
}

describe("with the demo's own database", () => {
  let demo: RunningDemo | undefined;
  let url = process.env.STUDIO_E2E_URL ?? "";

  beforeAll(async () => {
    if (!url) {
      demo = await startDemo();
      url = demo.url;
    }
  }, DEMO_START_TIMEOUT_MS + 30_000);

  afterAll(() => {
    demo?.stop();
  });

  it("names the database in the sidebar and the browser tab title", async () => {
    const page = await openStudio(url);
    const label = await page.getByTestId("studio-database-label").innerText();

    // Announced as a heading, like "Studio" and "Tables".
    expect(
      await page.getByRole("heading", { level: 2, name: "Database" }).count(),
    ).toBe(1);

    const [, host] = /^template1 · (localhost:\d+)$/.exec(label) ?? [];

    // The database name leads, so the sidebar and narrow tabs keep the part
    // that differs when they cut text from the end.
    expect(host).toBeTruthy();
    await expect
      .poll(() => page.title())
      .toBe(`template1 · ${host} · Prisma Studio`);
    await expectNoSecrets(page, url);
    await page.context().close();
  });

  it("shows the engine and database name on hover and on keyboard focus", async () => {
    const page = await openStudio(url);
    const label = page.getByTestId("studio-database-label");

    await label.hover();
    await expect
      .poll(() => page.getByRole("tooltip").innerText())
      .toContain("PostgreSQL database template1");

    await page.keyboard.press("Escape");
    await page.getByRole("tooltip").waitFor({ state: "detached" });

    await databaseRow(page).focus();
    await expect
      .poll(() => page.getByRole("tooltip").innerText())
      .toContain("PostgreSQL database template1");
    await page.context().close();
  });

  it("is plain text, not a button, and Enter on it leaves the table alone", async () => {
    const page = await openStudio(url);
    const row = databaseRow(page);

    expect(await row.evaluate((node) => node.tagName)).toBe("DIV");
    expect(await row.getAttribute("role")).toBeNull();
    expect(await row.locator("button").count()).toBe(0);
    expect(await page.getByRole("button", { name: /template1/ }).count()).toBe(
      0,
    );

    // A focused grid cell, then keyboard focus on the label.
    const cell = page.locator(
      'td[data-grid-row-index="2"][data-grid-column-id="name"]',
    );
    await cell.click();
    await page.waitForTimeout(400);
    expect(await cell.getAttribute("data-focused")).toBe("true");
    await row.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(200);

    expect(await page.locator('[data-studio-cell-editor="true"]').count()).toBe(
      0,
    );
    expect(await cell.getAttribute("data-focused")).toBe("true");
    await page.context().close();
  });
});

describe.skipIf(Boolean(process.env.STUDIO_E2E_URL))(
  "with a host label and the tab title left to the host",
  () => {
    const hostLabel =
      "Acme Analytics / customer-events-warehouse-production-eu-central (postgres://admin:s3cr3t@db.example.com:5432/app?api_key=sk_live_123)";
    const cleanLabel =
      "Acme Analytics / customer-events-warehouse-production-eu-central (db.example.com:5432/app)";
    let demo: RunningDemo;

    beforeAll(async () => {
      demo = await startDemo({
        STUDIO_DEMO_DATABASE_LABEL: hostLabel,
        STUDIO_DEMO_DOCUMENT_TITLE: "0",
      });
    }, DEMO_START_TIMEOUT_MS + 30_000);

    afterAll(() => {
      demo?.stop();
    });

    it("cleans the label, truncates it, and shows it in full on hover", async () => {
      const page = await openStudio(demo.url);
      const label = page.getByTestId("studio-database-label");

      expect(await label.innerText()).toBe(cleanLabel);
      expect(
        await label.evaluate((node) => node.scrollWidth > node.clientWidth),
      ).toBe(true);

      await label.hover();
      await expect
        .poll(() => page.getByRole("tooltip").innerText())
        .toContain(cleanLabel);
      await expectNoSecrets(page, demo.url);
      await page.context().close();
    });

    it("leaves the tab title alone when the host doesn't opt in", async () => {
      const page = await openStudio(demo.url);

      expect(await page.title()).toBe("Studio + ppg demo (direct tcp)");
      await page.context().close();
    });
  },
);

describe.skipIf(Boolean(process.env.STUDIO_E2E_URL))(
  "with a key=value connection string as the host label",
  () => {
    let demo: RunningDemo;

    beforeAll(async () => {
      demo = await startDemo({
        STUDIO_DEMO_DATABASE_LABEL:
          "Host=db.internal;Port=5432;Database=app;Username=admin;Password=s3cr3t",
      });
    }, DEMO_START_TIMEOUT_MS + 30_000);

    afterAll(() => {
      demo?.stop();
    });

    it("shows only the host, port and database, in the sidebar and the tab title", async () => {
      const page = await openStudio(demo.url);

      expect(await page.getByTestId("studio-database-label").innerText()).toBe(
        "app · db.internal:5432",
      );
      await expect
        .poll(() => page.title())
        .toBe("app · db.internal:5432 · Prisma Studio");

      const html = await page.content();
      const config = await (await fetch(`${demo.url}/api/config`)).text();

      for (const secret of ["s3cr3t", "Password=", "Username="]) {
        expect(html).not.toContain(secret);
        expect(config).not.toContain(secret);
      }
      // The user name may appear in table data, so check where the label goes.
      expect(await page.title()).not.toContain("admin");
      expect(config).not.toContain("admin");
      await page.context().close();
    });
  },
);
