/**
 * Real-browser checks for the connected-database label (#353, #1187).
 *
 * These cover what the happy-dom unit tests cannot see: the tooltip opening on
 * real hover and keyboard focus, the real browser tab title, a long label
 * truncating in the real sidebar layout, and what actually reaches the page.
 *
 * By default this starts its own demos on free ports. With STUDIO_E2E_URL set,
 * only the default-demo checks run, against that demo.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type Browser, chromium, type Page } from "playwright";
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

    expect(label).toMatch(/^localhost:\d+\/template1$/);
    await expect.poll(() => page.title()).toBe(`${label} · Prisma Studio`);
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

    await label.focus();
    await expect
      .poll(() => page.getByRole("tooltip").innerText())
      .toContain("PostgreSQL database template1");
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
