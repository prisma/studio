/**
 * Real-browser checks for column header details on PostgreSQL: a type label
 * that is cut off shows the full type in a tooltip, on hover and on keyboard
 * focus, and the header icons and type labels that have a tooltip can be
 * reached with Tab. A type that fits gets no tooltip and no tab stop.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL to run against a demo that is already running.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { type Browser, chromium, type Locator, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

const ACTION_TIMEOUT_MS = 5_000;

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let demo: RunningDemo | undefined;
let browser: Browser;
let page: Page;

const header = (column: string): Locator =>
  page.locator(`th[data-grid-header-column-id="${column}"]`);
const typeLabel = (column: string): Locator =>
  header(column).locator("[data-column-type-label]");
/** The column name and type together: the tooltip trigger and tab stop. */
const typeTrigger = (column: string): Locator =>
  header(column).locator("[data-column-type-trigger]");
// Matches the name span before and after this change, so tests that hover
// the name also show what happened without it.
const columnName = (column: string): Locator =>
  header(column).locator("span.font-medium").first();

/** Whether the closest focusable element around `locator` is the header cell itself. */
async function hasNoOwnTabStop(locator: Locator): Promise<boolean> {
  return await locator.evaluate(
    (element) => element.closest("[tabindex]")?.tagName === "TH",
  );
}
const tooltip = (): Locator => page.getByRole("tooltip");

/** Whether the element's text is wider than the element (it shows an ellipsis). */
async function isClipped(locator: Locator): Promise<boolean> {
  return await locator.evaluate(
    (element) => element.scrollWidth > element.clientWidth,
  );
}

/**
 * Scrolls the grid until `column`'s header is rendered. The grid only renders
 * the columns in view, and all_data_types has dozens (sorted by name).
 */
async function scrollToColumn(column: string) {
  await page.evaluate(async (id) => {
    const selector = `th[data-grid-header-column-id="${id}"]`;
    let scroller = document.querySelector<HTMLElement>(
      "th[data-grid-header-column-id]",
    );

    while (scroller && scroller.scrollWidth <= scroller.clientWidth + 1) {
      scroller = scroller.parentElement;
    }

    if (!scroller) {
      throw new Error("No horizontally scrollable grid found");
    }

    for (let left = 0; left <= scroller.scrollWidth; left += 400) {
      scroller.scrollLeft = left;
      await new Promise((resolve) => setTimeout(resolve, 250));

      if (document.querySelector(selector)) {
        document
          .querySelector(selector)
          ?.scrollIntoView({ block: "nearest", inline: "center" });
        await new Promise((resolve) => setTimeout(resolve, 250));
        return;
      }
    }

    throw new Error(`Column ${id} never rendered`);
  }, column);
  await header(column).waitFor();
}

/**
 * Focuses the header cell, then presses Tab with the real keyboard until
 * `target` has focus (icons such as "Required" come before the type label).
 */
async function tabIntoHeader(column: string, target: Locator) {
  await scrollToColumn(column);
  await header(column).focus();

  for (let presses = 0; presses < 6; presses += 1) {
    await page.keyboard.press("Tab");

    if (
      await target.evaluate((element) => element === document.activeElement)
    ) {
      return;
    }
  }

  throw new Error(`Tab never reached the target in ${column}'s header`);
}

async function closeTooltip() {
  await page.keyboard.press("Escape");
  await page.mouse.move(0, 0);
  await tooltip().waitFor({ state: "detached" });
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { height: 900, width: 1440 } });
  await page.goto(`${baseUrl}/#table=all_data_types&schema=public&view=table`);
  await header("id").waitFor();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  demo?.stop();
});

afterEach(async () => {
  await closeTooltip();
});

describe("PostgreSQL column header details", () => {
  it("shows the full type of a truncated type label when the pointer reaches the column", async () => {
    await scrollToColumn("datemultirange_col");
    const label = typeLabel("datemultirange_col");

    expect(await isClipped(label)).toBe(true);

    // Come in the way a person would: over the cut-off type at the right
    // edge. The pin/sort pill appears there on hover and covers it...
    const typeBox = (await label.boundingBox())!;
    const typePoint = {
      x: typeBox.x + typeBox.width / 2,
      y: typeBox.y + typeBox.height / 2,
    };

    await page.mouse.move(typePoint.x, typePoint.y);
    await page.waitForTimeout(300);
    expect(
      await page.evaluate(
        ({ x, y }) =>
          document
            .elementFromPoint(x, y)
            ?.closest('[data-testid="column-header-controls"]') != null,
        typePoint,
      ),
    ).toBe(true);

    // ...so the reader moves left onto the column name, which shows it.
    const nameBox = (await columnName("datemultirange_col").boundingBox())!;

    await page.mouse.move(
      nameBox.x + nameBox.width / 2,
      nameBox.y + nameBox.height / 2,
      { steps: 8 },
    );

    // Not straight away: a pointer only passing over the header opens nothing.
    await page.waitForTimeout(200);
    expect(await tooltip().count()).toBe(0);

    await tooltip().waitFor({ timeout: ACTION_TIMEOUT_MS });
    expect(await tooltip().textContent()).toBe("datemultirange");
  });

  it("reaches a truncated type label with Tab and shows the full type", async () => {
    const trigger = typeTrigger("datemultirange_col");

    await tabIntoHeader("datemultirange_col", trigger);
    await tooltip().waitFor({ timeout: ACTION_TIMEOUT_MS });
    expect(await tooltip().textContent()).toBe("datemultirange");

    // The keyboard focus is visible: a focus ring, not just the tooltip.
    const focusRing = await trigger.evaluate((element) => {
      const style = getComputedStyle(element);

      return { boxShadow: style.boxShadow, outline: style.outlineStyle };
    });

    expect(focusRing.boxShadow !== "none" || focusRing.outline !== "none").toBe(
      true,
    );
  });

  it("adds no tooltip and no tab stop for a type that fits", async () => {
    await scrollToColumn("bool_col");
    const label = typeLabel("bool_col");

    expect(await isClipped(label)).toBe(false);
    expect(await hasNoOwnTabStop(label)).toBe(true);
    expect(await hasNoOwnTabStop(columnName("bool_col"))).toBe(true);

    await columnName("bool_col").hover();
    await page.waitForTimeout(900);
    expect(await tooltip().count()).toBe(0);
  });

  it("reaches a header icon with Tab and names it", async () => {
    await tabIntoHeader(
      "id",
      header("id").getByRole("img", { name: "Primary key" }),
    );

    await tooltip().waitFor({ timeout: ACTION_TIMEOUT_MS });
    expect(await tooltip().textContent()).toBe("Primary key");
    expect(
      await page.evaluate(() =>
        document.activeElement?.getAttribute("aria-label"),
      ),
    ).toBe("Primary key");
  });

  it("closes a header tooltip with Escape without clearing the cell selection", async () => {
    await scrollToColumn("id");
    const selected = page.locator("td[data-selected]");
    const firstCell = page.locator(
      'td[data-grid-row-index="0"][data-grid-column-id="bigint_col"]',
    );

    await firstCell.click();
    await page
      .locator('td[data-grid-row-index="2"][data-grid-column-id="bit_col"]')
      .click({ modifiers: ["Shift"] });
    const selectedBefore = await selected.count();

    expect(selectedBefore).toBeGreaterThan(1);

    // A header icon...
    await tabIntoHeader(
      "id",
      header("id").getByRole("img", { name: "Primary key" }),
    );
    await tooltip().waitFor({ timeout: ACTION_TIMEOUT_MS });
    await page.keyboard.press("Escape");
    await tooltip().waitFor({ state: "detached" });
    expect(await selected.count()).toBe(selectedBefore);

    // ...and a cut-off name and type.
    await tabIntoHeader(
      "datemultirange_col",
      typeTrigger("datemultirange_col"),
    );
    await tooltip().waitFor({ timeout: ACTION_TIMEOUT_MS });
    await page.keyboard.press("Escape");
    await tooltip().waitFor({ state: "detached" });
    // The grid only renders columns in view: scroll back to the selection.
    await scrollToColumn("id");
    expect(await selected.count()).toBe(selectedBefore);

    // Escape from the grid still clears the selection. (Clicking the focused
    // cell again would open its editor, so click another one.)
    await page
      .locator('td[data-grid-row-index="4"][data-grid-column-id="bigint_col"]')
      .click();
    await page.keyboard.press("Escape");
    expect(await selected.count()).toBe(0);
  });

  it.each([
    [
      "a header icon",
      "id",
      ["id", "bigint_col"],
      () => header("id").getByRole("img", { name: "Primary key" }),
    ],
    [
      "the name and type",
      "datemultirange_col",
      ["date_col", "daterange_col"],
      () => typeTrigger("datemultirange_col"),
    ],
  ])(
    "clears the selection on a second Escape once %s tooltip is closed",
    async (_what, column, [fromColumn, toColumn], trigger) => {
      await scrollToColumn(column);
      const selected = page.locator("td[data-selected]");

      await page
        .locator(
          `td[data-grid-row-index="0"][data-grid-column-id="${fromColumn}"]`,
        )
        .click();
      await page
        .locator(
          `td[data-grid-row-index="2"][data-grid-column-id="${toColumn}"]`,
        )
        .click({ modifiers: ["Shift"] });
      const selectedBefore = await selected.count();

      expect(selectedBefore).toBeGreaterThan(1);

      await tabIntoHeader(column, trigger());
      await tooltip().waitFor({ timeout: ACTION_TIMEOUT_MS });

      // The first Escape only closes the tooltip...
      await page.keyboard.press("Escape");
      await tooltip().waitFor({ state: "detached" });
      expect(await selected.count()).toBe(selectedBefore);

      // ...and the next one clears the selection, as Escape does elsewhere.
      await page.keyboard.press("Escape");
      expect(await selected.count()).toBe(0);
    },
  );

  it("keeps the cell selection when Escape closes a tooltip opened by hovering", async () => {
    await scrollToColumn("datemultirange_col");
    const selected = page.locator("td[data-selected]");

    await page
      .locator('td[data-grid-row-index="0"][data-grid-column-id="date_col"]')
      .click();
    await page
      .locator(
        'td[data-grid-row-index="2"][data-grid-column-id="daterange_col"]',
      )
      .click({ modifiers: ["Shift"] });
    const selectedBefore = await selected.count();

    expect(selectedBefore).toBeGreaterThan(1);

    // Hover only: focus stays in the grid.
    await columnName("datemultirange_col").hover();
    await tooltip().waitFor({ timeout: ACTION_TIMEOUT_MS });
    await page.keyboard.press("Escape");
    await tooltip().waitFor({ state: "detached" });

    expect(await selected.count()).toBe(selectedBefore);

    // Clean up: Escape with no tooltip open clears the selection as before.
    await page.mouse.move(0, 0);
    await page.keyboard.press("Escape");
    expect(await selected.count()).toBe(0);
  });

  it.each([
    [
      "a header icon",
      "id",
      () => header("id").getByRole("img", { name: "Primary key" }),
    ],
    [
      "a cut-off name",
      "datemultirange_col",
      () => columnName("datemultirange_col"),
    ],
  ])(
    "cancels a column drag that starts on %s when Escape is pressed",
    async (_where, column, grab) => {
      await scrollToColumn(column);
      const order = () =>
        page.evaluate(() =>
          [...document.querySelectorAll("th[data-grid-header-column-id]")].map(
            (th) => th.getAttribute("data-grid-header-column-id"),
          ),
        );
      const before = await order();
      const box = (await grab().boundingBox())!;

      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 260, box.y + box.height / 2, {
        steps: 12,
      });
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.waitForTimeout(400);

      expect(await order()).toEqual(before);
    },
  );

  it("shows a cut-off column name and its type in the SQL view", async () => {
    const sqlPage = await browser.newPage({
      viewport: { height: 900, width: 1440 },
    });
    const longName = "a_rather_long_column_name_that_is_long_and_longer";

    try {
      await sqlPage.goto(`${baseUrl}/#schema=public&view=sql`);
      await sqlPage.locator(".cm-content").first().click();
      await sqlPage.keyboard.press("ControlOrMeta+a");
      await sqlPage.keyboard.type(`select 1 as a, 'x' as ${longName}, 2 as b`);
      await sqlPage.getByRole("button", { name: "Run SQL" }).click();

      const name = sqlPage
        .locator(`th[data-grid-header-column-id="${longName}"]`)
        .locator("span.font-medium")
        .first();

      await name.waitFor({ timeout: 15_000 });
      expect(
        await name.evaluate(
          (element) => element.scrollWidth > element.clientWidth,
        ),
      ).toBe(true);

      await name.hover();
      const sqlTooltip = sqlPage.getByRole("tooltip");

      await sqlTooltip.waitFor({ timeout: ACTION_TIMEOUT_MS });
      expect(await sqlTooltip.textContent()).toContain(longName);
      expect(await sqlTooltip.textContent()).toContain("text");
    } finally {
      await sqlPage.close();
    }
  });
});
