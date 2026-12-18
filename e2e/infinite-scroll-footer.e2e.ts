/**
 * Real-browser checks of the table footer with infinite scroll (PRS-1673).
 *
 * With infinite scroll on, the footer kept its page controls ("1 of 5",
 * page arrows, rows per page) even after every row had loaded, although
 * none of them applied. These tests open a 120-row table, turn infinite
 * scroll on, scroll to the end, and check that the footer shows the switch
 * and the row count without page controls, and that the page controls come
 * back when infinite scroll is turned off, with the switch staying in place,
 * also in a narrow window where the paged footer wraps onto two lines.
 *
 * They use their own table (`infinite_footer_e2e_<random id>`), created once
 * and dropped at the end, so no other table is touched. Nothing is written to
 * it from the grid.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 * Set STUDIO_E2E_SCREENSHOT_DIR to save screenshots of the footer.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  type Browser,
  type BrowserContext,
  chromium,
  type Locator,
  type Page,
} from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";
import { ownTable } from "./own-table";

const SUFFIX = randomUUID().replaceAll("-", "");
const SCREENSHOT_DIR = process.env.STUDIO_E2E_SCREENSHOT_DIR;
const ROW_COUNT = 120;

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
const table = ownTable((sql) => runSql(sql), `infinite_footer_e2e_${SUFFIX}`);
/** A table whose row count ("2,600 rows") is wide enough to leave the card. */
const wideTable = ownTable(
  (sql) => runSql(sql),
  `infinite_footer_wide_e2e_${SUFFIX}`,
);
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext | undefined;
let page: Page;

const cell = (row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );
const pageControls = (): Locator =>
  page.getByRole("group", { name: "Pagination" });
/** The "N" of the footer's "page of N". */
const pageCount = (): Locator =>
  pageControls()
    .getByText("of", { exact: true })
    .locator("xpath=following-sibling::span[1]");
const infiniteScrollSwitch = (): Locator =>
  page.getByRole("switch", { name: "Infinite scroll" });
const rowCountLabel = (): Locator => page.getByTestId("data-grid-row-count");
const rowCountTooltip = (): Locator =>
  page.getByRole("tooltip").filter({ hasText: /^120 rows$/ });
const isRowCountFocused = (): Promise<boolean> =>
  rowCountLabel().evaluate((el) => el === document.activeElement);
/**
 * How far the footer's ancestors are scrolled sideways, added up. Focusing an
 * element outside a clipped box scrolls that box, which shifts the card.
 */
const footerScrollLeft = (): Promise<number> =>
  rowCountLabel().evaluate((el) => {
    let total = 0;
    for (let node = el.parentElement; node; node = node.parentElement) {
      total += node.scrollLeft;
    }
    return total + (document.scrollingElement?.scrollLeft ?? 0);
  });
/** Whether the row count is cut short with an ellipsis. */
const isRowCountTruncated = (): Promise<boolean> =>
  rowCountLabel().evaluate((el) => el.scrollWidth > el.clientWidth);

/** How many lines the "Infinite scroll" label's text is laid out on. */
function infiniteScrollLabelLineCount(): Promise<number> {
  return page
    .locator("label")
    .filter({ hasText: /^Infinite scroll$/ })
    .evaluate((label) => {
      const range = document.createRange();
      range.selectNodeContents(label);
      return new Set(
        [...range.getClientRects()].map((rect) => Math.round(rect.top)),
      ).size;
    });
}

/** Runs SQL through the demo's own query endpoint and returns the rows. */
async function runSql<Row = Record<string, unknown>>(
  sql: string,
): Promise<Row[]> {
  const response = await fetch(`${baseUrl}/api/query`, {
    body: JSON.stringify({
      procedure: "query",
      query: { parameters: [], sql },
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const [error, rows] = (await response.json()) as [unknown, Row[]];

  if (!response.ok || error) {
    throw new Error(`SQL failed: ${sql}\n${JSON.stringify(error)}`);
  }

  return rows;
}

async function openTable(
  width = 1440,
  options: { hasTouch?: boolean; tableName?: string } = {},
) {
  context = await browser.newContext({
    hasTouch: options.hasTouch ?? false,
    viewport: { height: 900, width },
  });
  page = await context.newPage();
  await page.goto(
    `${baseUrl}/#table=${options.tableName ?? table.name}&schema=public&view=table`,
  );
  await cell(0, "n").waitFor();
}

/** Scrolls the grid with the mouse wheel until the last row has loaded. */
async function scrollToLastRow() {
  const box = await cell(0, "n").boundingBox();
  await page.mouse.move(box!.x + 50, box!.y + 200, { steps: 5 });

  await expect
    .poll(
      async () => {
        await page.mouse.wheel(0, 4000);
        return await cell(ROW_COUNT - 1, "n").count();
      },
      { timeout: 20_000 },
    )
    .toBe(1);
  await expect.poll(() => cell(ROW_COUNT - 1, "n").textContent()).toBe("120");
}

async function screenshot(name: string) {
  if (!SCREENSHOT_DIR) {
    return;
  }

  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`) });
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  browser = await chromium.launch();

  await table.create("n integer primary key");
  await runSql(
    `insert into public.${table.name} select i from generate_series(1, ${ROW_COUNT}) as i`,
  );
  await wideTable.create("n integer primary key");
  await runSql(
    `insert into public.${wideTable.name} select i from generate_series(1, 2600) as i`,
  );
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  await table.drop();
  await wideTable.drop();
  demo?.stop();
});

afterEach(async () => {
  await context?.close();
  context = undefined;
});

/**
 * Resizes the window one pixel at a time and, at each width, compares the row
 * count's Tab stop with what the browser shows: it must have one exactly while
 * at least its first digit and the ellipsis are visible. Returns the widths
 * where they disagree, and those where it has a Tab stop.
 */
async function sweepRowCountTabStops(from: number, to: number) {
  const missed: number[] = [];
  const extra: number[] = [];
  const tabStops: number[] = [];

  for (let width = from; width <= to; width++) {
    await page.setViewportSize({ height: 900, width });
    await page.waitForTimeout(150);
    // Measures, in the count's own font, the narrowest text the browser
    // still shows a digit in: its first character and "…".
    const state = await rowCountLabel().evaluate((el) => {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      // CSS `zoom` scales boxes but not `clientWidth`.
      const scale = box.width / (el as HTMLElement).offsetWidth;
      const probe = el.cloneNode() as HTMLElement;
      probe.textContent = `${el.textContent[0]}\u2026`;
      probe.style.cssText =
        "position:absolute;visibility:hidden;width:auto;padding:0;display:inline-block";
      el.parentElement!.append(probe);
      const digitAndEllipsis = probe.getBoundingClientRect().width;
      probe.remove();
      return {
        showsDigit:
          el.scrollWidth > el.clientWidth &&
          (el.clientWidth -
            parseFloat(style.paddingLeft) -
            parseFloat(style.paddingRight)) *
            scale >=
            digitAndEllipsis,
        tabStop: el.getAttribute("tabindex") === "0",
      };
    });
    if (state.showsDigit && !state.tabStop) {
      missed.push(width);
    }
    if (!state.showsDigit && state.tabStop) {
      extra.push(width);
    }
    if (state.tabStop) {
      tabStops.push(width);
    }
  }

  return { extra, missed, tabStops };
}

describe("the table footer with infinite scroll", () => {
  it("shows page controls while paging", async () => {
    await openTable();

    await expect(pageControls().isVisible()).resolves.toBe(true);
    await expect(page.getByLabel("Page number").inputValue()).resolves.toBe(
      "1",
    );
    await expect.poll(() => pageCount().textContent()).toBe("5");
    await expect.poll(() => rowCountLabel().textContent()).toBe("120 rows");
  });

  it("drops the page controls once infinite scroll is on, and keeps the row count", async () => {
    await openTable();

    await infiniteScrollSwitch().click();
    await scrollToLastRow();
    await screenshot("infinite-scroll-footer-all-rows-loaded");

    await expect(pageControls().count()).resolves.toBe(0);
    await expect(page.getByLabel("Page number").count()).resolves.toBe(0);
    await expect(
      page.getByRole("button", { name: "Rows per page" }).count(),
    ).resolves.toBe(0);
    await expect(
      page
        .getByRole("button", {
          name: /^Go to (first|previous|next|last) page$/,
        })
        .count(),
    ).resolves.toBe(0);
    await expect(
      infiniteScrollSwitch().getAttribute("aria-checked"),
    ).resolves.toBe("true");
    await expect.poll(() => rowCountLabel().textContent()).toBe("120 rows");
  });

  it("brings the page controls back when infinite scroll is turned off", async () => {
    await openTable();
    const footerHeight = () =>
      rowCountLabel()
        .locator("..")
        .boundingBox()
        .then((box) => box?.height);
    const pagedFooterHeight = await footerHeight();
    const switchBox = await infiniteScrollSwitch().boundingBox();
    const switchCenter = {
      x: switchBox!.x + switchBox!.width / 2,
      y: switchBox!.y + switchBox!.height / 2,
    };

    await page.mouse.move(switchCenter.x, switchCenter.y - 200, { steps: 5 });
    await page.mouse.move(switchCenter.x, switchCenter.y, { steps: 5 });
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => pageControls().count()).toBe(0);
    // Dropping the page controls must leave the switch where it was, so a
    // second click on the same spot turns infinite scroll off again, and
    // must not change the height of a one-line footer, or the grid would
    // jump.
    await expect(infiniteScrollSwitch().boundingBox()).resolves.toEqual(
      switchBox,
    );
    await expect(footerHeight()).resolves.toBe(pagedFooterHeight);

    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => pageControls().count()).toBe(1);
    await expect(
      infiniteScrollSwitch().getAttribute("aria-checked"),
    ).resolves.toBe("false");

    // The switch also works from the keyboard in both directions.
    await infiniteScrollSwitch().focus();
    await page.keyboard.press("Space");
    await expect.poll(() => pageControls().count()).toBe(0);
    await page.keyboard.press("Space");
    await expect.poll(() => pageControls().count()).toBe(1);
    await screenshot("infinite-scroll-footer-turned-off");

    await expect(
      infiniteScrollSwitch().getAttribute("aria-checked"),
    ).resolves.toBe("false");
    await expect(page.getByLabel("Page number").inputValue()).resolves.toBe(
      "1",
    );
    await expect.poll(() => pageCount().textContent()).toBe("5");
    await page.getByRole("button", { name: "Go to next page" }).click();
    await expect.poll(() => cell(0, "n").textContent()).toBe("26");
  });

  // In a narrow window the paged footer wraps onto two lines. The footer
  // sits at the bottom of the grid, so if the switch were on the top line,
  // dropping the page controls would move it down, and a second click on
  // the same spot would land on the grid instead.
  it.each([420, 700])(
    "keeps the switch in place in a %dpx window, where the paged footer wraps",
    async (width) => {
      await openTable(width);
      const footerHeight = () =>
        rowCountLabel()
          .locator("..")
          .boundingBox()
          .then((box) => box!.height);
      // The row count sits on the switch's line: their vertical centres
      // match.
      const rowCountOffset = async () => {
        const [label, toggle] = await Promise.all([
          rowCountLabel().boundingBox(),
          infiniteScrollSwitch().boundingBox(),
        ]);
        return Math.abs(
          label!.y + label!.height / 2 - (toggle!.y + toggle!.height / 2),
        );
      };
      const pagedFooterHeight = await footerHeight();
      const switchBox = await infiniteScrollSwitch().boundingBox();
      const switchCenter = {
        x: switchBox!.x + switchBox!.width / 2,
        y: switchBox!.y + switchBox!.height / 2,
      };

      // The page controls must have wrapped onto their own line, or this
      // width does not test the wrapped footer.
      const controlsBox = await pageControls().boundingBox();
      expect(
        controlsBox!.y + controlsBox!.height <= switchBox!.y ||
          switchBox!.y + switchBox!.height <= controlsBox!.y,
      ).toBe(true);
      await expect(infiniteScrollLabelLineCount()).resolves.toBe(1);
      // At 700px there is room for the whole row count next to the wrapped
      // page controls, so it must not be cut short.
      if (width >= 700) {
        await expect(
          rowCountLabel().evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).resolves.toBe(true);
      }

      await page.mouse.move(switchCenter.x + 150, switchCenter.y - 200, {
        steps: 5,
      });
      await page.mouse.move(switchCenter.x, switchCenter.y, { steps: 5 });
      await page.mouse.down();
      await page.mouse.up();
      await expect.poll(() => pageControls().count()).toBe(0);
      await expect(
        infiniteScrollSwitch().getAttribute("aria-checked"),
      ).resolves.toBe("true");
      // The footer is now one line, so it is shorter, but the switch has
      // not moved.
      await expect(footerHeight()).resolves.toBeLessThan(pagedFooterHeight);
      await expect(infiniteScrollSwitch().boundingBox()).resolves.toEqual(
        switchBox,
      );
      await expect(rowCountOffset()).resolves.toBeLessThan(1);
      // The label stays on one line; the row count gives way instead. Only
      // its display is cut short: its text is still the whole count.
      await expect(infiniteScrollLabelLineCount()).resolves.toBe(1);
      await expect(rowCountLabel().textContent()).resolves.toBe("120 rows");
      const [labelBox, countBox] = await Promise.all([
        page
          .locator("label")
          .filter({ hasText: /^Infinite scroll$/ })
          .boundingBox(),
        rowCountLabel().boundingBox(),
      ]);
      expect(countBox!.x).toBeGreaterThanOrEqual(labelBox!.x + labelBox!.width);
      await screenshot(`infinite-scroll-footer-${width}px-on`);

      // A second click on the same spot turns infinite scroll off again.
      await page.mouse.down();
      await page.mouse.up();
      await expect.poll(() => pageControls().count()).toBe(1);
      await expect(
        infiniteScrollSwitch().getAttribute("aria-checked"),
      ).resolves.toBe("false");
      await expect(infiniteScrollSwitch().boundingBox()).resolves.toEqual(
        switchBox,
      );
      await expect(footerHeight()).resolves.toBe(pagedFooterHeight);
      await expect(rowCountOffset()).resolves.toBeLessThan(1);
      await screenshot(`infinite-scroll-footer-${width}px-off`);

      // From the keyboard, focus stays on the switch while the controls
      // drop and come back.
      await page.keyboard.press("Space");
      await expect.poll(() => pageControls().count()).toBe(0);
      await expect(
        infiniteScrollSwitch().evaluate((el) => el === document.activeElement),
      ).resolves.toBe(true);
      await page.keyboard.press("Space");
      await expect.poll(() => pageControls().count()).toBe(1);
      await expect(
        infiniteScrollSwitch().evaluate((el) => el === document.activeElement),
      ).resolves.toBe(true);
      await expect(infiniteScrollSwitch().boundingBox()).resolves.toEqual(
        switchBox,
      );
    },
  );

  describe("a row count cut short in a 420px window", () => {
    async function turnOnInfiniteScroll() {
      await infiniteScrollSwitch().click();
      await expect.poll(() => pageControls().count()).toBe(0);
      await expect.poll(isRowCountTruncated).toBe(true);
    }

    it("shows its full value when reached with Tab", async () => {
      await openTable(420);
      await turnOnInfiniteScroll();

      // The switch has focus after the click; the count is the next stop.
      await page.keyboard.press("Tab");
      await expect.poll(isRowCountFocused).toBe(true);
      await expect.poll(() => rowCountTooltip().isVisible()).toBe(true);
      await screenshot("infinite-scroll-footer-420px-count-focused");

      // Escape closes the tooltip, and focus stays on the count.
      await page.keyboard.press("Escape");
      await expect.poll(() => rowCountTooltip().count()).toBe(0);
      await expect(isRowCountFocused()).resolves.toBe(true);

      // Shift+Tab goes back to the switch, as before.
      await page.keyboard.press("Shift+Tab");
      await expect(
        infiniteScrollSwitch().evaluate((el) => el === document.activeElement),
      ).resolves.toBe(true);
    });

    it("keeps focus when the window grows until the whole count fits", async () => {
      await openTable(420);
      await turnOnInfiniteScroll();
      await page.keyboard.press("Tab");
      await expect.poll(isRowCountFocused).toBe(true);
      await expect.poll(() => rowCountTooltip().isVisible()).toBe(true);

      // The count no longer needs a tooltip, but it still has focus, so it
      // keeps its Tab stop instead of sending focus to the page.
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect.poll(isRowCountTruncated).toBe(false);
      await expect.poll(() => rowCountTooltip().count()).toBe(0);
      await expect(isRowCountFocused()).resolves.toBe(true);

      // Shift+Tab still goes back to the switch, and then the count, which
      // fits, is no longer a Tab stop.
      await page.keyboard.press("Shift+Tab");
      await expect(
        infiniteScrollSwitch().evaluate((el) => el === document.activeElement),
      ).resolves.toBe(true);
      await expect
        .poll(() => rowCountLabel().getAttribute("tabindex"))
        .toBeNull();
    });

    it("shows its tooltip again when a focused count that fit is cut short again", async () => {
      await openTable(420);
      await turnOnInfiniteScroll();
      await page.keyboard.press("Tab");
      await expect.poll(() => rowCountTooltip().isVisible()).toBe(true);

      await page.setViewportSize({ width: 1280, height: 800 });
      await expect.poll(() => rowCountTooltip().count()).toBe(0);

      await page.setViewportSize({ width: 420, height: 800 });
      await expect.poll(isRowCountTruncated).toBe(true);
      await expect(isRowCountFocused()).resolves.toBe(true);
      await expect.poll(() => rowCountTooltip().isVisible()).toBe(true);

      // Escape still closes it, and it stays closed while nothing changes.
      await page.keyboard.press("Escape");
      await expect.poll(() => rowCountTooltip().count()).toBe(0);
      await page.waitForTimeout(300);
      await expect(rowCountTooltip().count()).resolves.toBe(0);
    });

    it("keeps focus when the window is resized while another app has focus", async () => {
      await openTable(420);
      await turnOnInfiniteScroll();
      await page.keyboard.press("Tab");
      await expect.poll(isRowCountFocused).toBe(true);

      // Headless Chromium can't really lose window focus, so this sends the
      // blur the browser fires on the focused element when the user switches
      // to another app: the count stays the active element.
      await rowCountLabel().dispatchEvent("blur");
      await rowCountLabel().dispatchEvent("focusout");
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect.poll(isRowCountTruncated).toBe(false);
      await expect(isRowCountFocused()).resolves.toBe(true);
      await expect(rowCountLabel().getAttribute("tabindex")).resolves.toBe("0");
    });

    it("keeps focus when the window shrinks until no digit shows", async () => {
      await openTable(420);
      await turnOnInfiniteScroll();
      await page.keyboard.press("Tab");
      await expect.poll(isRowCountFocused).toBe(true);

      await page.setViewportSize({ width: 380, height: 800 });
      await expect.poll(() => rowCountTooltip().count()).toBe(0);
      await expect(isRowCountFocused()).resolves.toBe(true);

      await page.keyboard.press("Shift+Tab");
      await expect
        .poll(() => rowCountLabel().getAttribute("tabindex"))
        .toBeNull();
    });

    it("closes its tooltip with Escape without clearing the cell selection", async () => {
      await openTable(420);
      await turnOnInfiniteScroll();
      const selected = page.locator("td[data-selected]");
      await cell(1, "n").click();
      await cell(3, "n").click({ modifiers: ["Shift"] });
      const selectedBefore = await selected.count();
      expect(selectedBefore).toBeGreaterThan(1);

      // Reached with Tab...
      await infiniteScrollSwitch().focus();
      await page.keyboard.press("Tab");
      await expect.poll(() => rowCountTooltip().isVisible()).toBe(true);
      await page.keyboard.press("Escape");
      await expect.poll(() => rowCountTooltip().count()).toBe(0);
      await expect(selected.count()).resolves.toBe(selectedBefore);

      // ...and opened by hovering, while focus is elsewhere.
      await cell(3, "n").focus();
      const box = (await rowCountLabel().boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y - 300, { steps: 5 });
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
        steps: 5,
      });
      await expect.poll(() => rowCountTooltip().isVisible()).toBe(true);
      await page.keyboard.press("Escape");
      await expect.poll(() => rowCountTooltip().count()).toBe(0);
      await expect(selected.count()).resolves.toBe(selectedBefore);

      // With no tooltip open, Escape still clears the selection.
      await page.keyboard.press("Escape");
      await expect.poll(() => selected.count()).toBe(0);
    });

    it("shows its full value when the pointer moves onto it", async () => {
      await openTable(420);
      await turnOnInfiniteScroll();
      const box = (await rowCountLabel().boundingBox())!;

      await page.mouse.move(box.x + box.width / 2, box.y - 300, { steps: 5 });
      await expect.poll(() => rowCountTooltip().count()).toBe(0);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
        steps: 5,
      });
      await expect.poll(() => rowCountTooltip().isVisible()).toBe(true);
    });

    it("shows its full value when tapped", async () => {
      await openTable(420, { hasTouch: true });
      await infiniteScrollSwitch().tap();
      await expect.poll(() => pageControls().count()).toBe(0);
      await expect.poll(isRowCountTruncated).toBe(true);

      await rowCountLabel().tap();
      await expect.poll(() => rowCountTooltip().isVisible()).toBe(true);
      // The tap did not change the switch.
      await expect(
        infiniteScrollSwitch().getAttribute("aria-checked"),
      ).resolves.toBe("true");
    });
  });

  it("adds no Tab stop for a row count with no visible text in a 600px window", async () => {
    await openTable(600, { tableName: wideTable.name });
    // The wrapped page controls leave the row count no room: it is squeezed
    // to its padding, so none of its text is visible.
    await expect.poll(isRowCountTruncated).toBe(true);
    await expect(
      rowCountLabel().evaluate((el) => {
        const style = getComputedStyle(el);
        return (
          el.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight)
        );
      }),
    ).resolves.toBeLessThan(1);

    await page.getByRole("button", { name: "Go to last page" }).focus();
    await page.keyboard.press("Tab");
    await expect(footerScrollLeft()).resolves.toBe(0);
    await expect(isRowCountFocused()).resolves.toBe(false);
    await expect(rowCountLabel().getAttribute("tabindex")).resolves.toBeNull();
  });

  it("does not scroll the footer when Tab leaves the switch in a 375px window", async () => {
    await openTable(375, { tableName: wideTable.name });
    await infiniteScrollSwitch().click();
    await expect.poll(() => pageControls().count()).toBe(0);
    const switchBox = await infiniteScrollSwitch().boundingBox();

    await infiniteScrollSwitch().focus();
    await page.keyboard.press("Tab");
    await expect(footerScrollLeft()).resolves.toBe(0);
    await expect(isRowCountFocused()).resolves.toBe(false);
    // The switch is still where it was, fully in view.
    await expect(infiniteScrollSwitch().boundingBox()).resolves.toEqual(
      switchBox,
    );
  });

  it.each([
    { from: 405, infinite: true, to: 430 },
    { from: 640, infinite: false, to: 656 },
  ])(
    "has a Tab stop exactly while a digit still shows (infinite scroll $infinite, $from-$to px)",
    async ({ from, infinite, to }) => {
      await openTable(from, { tableName: wideTable.name });
      if (infinite) {
        await infiniteScrollSwitch().click();
        await expect.poll(() => pageControls().count()).toBe(0);
      }

      const { extra, missed, tabStops } = await sweepRowCountTabStops(from, to);

      expect(missed).toEqual([]);
      expect(extra).toEqual([]);
      expect(tabStops.length).toBeGreaterThan(0);
    },
  );

  it("has a Tab stop exactly while a digit still shows in a page zoomed out with CSS", async () => {
    await openTable(400, { tableName: wideTable.name });
    await infiniteScrollSwitch().click();
    await expect.poll(() => pageControls().count()).toBe(0);
    // A host page can scale Studio with CSS `zoom`. Zoomed out, the page
    // still fits the window, so focusing the count scrolls nothing.
    await page.evaluate(() => {
      document.documentElement.style.zoom = "0.9";
    });

    const { extra, missed, tabStops } = await sweepRowCountTabStops(360, 400);

    expect(missed).toEqual([]);
    expect(extra).toEqual([]);
    expect(tabStops.length).toBeGreaterThan(0);

    // Where it has a Tab stop, Tab reaches it and shows the full count.
    await page.setViewportSize({ height: 900, width: tabStops[0]! });
    await expect.poll(() => rowCountLabel().getAttribute("tabindex")).toBe("0");
    await infiniteScrollSwitch().focus();
    await page.keyboard.press("Tab");
    await expect.poll(isRowCountFocused).toBe(true);
    await expect
      .poll(() =>
        page
          .getByRole("tooltip")
          .filter({ hasText: /^2,600 rows$/ })
          .isVisible(),
      )
      .toBe(true);
    await expect(footerScrollLeft()).resolves.toBe(0);
  });

  it("has a Tab stop exactly while a digit still shows in a page zoomed in with CSS", async () => {
    await openTable(500, { tableName: wideTable.name });
    await infiniteScrollSwitch().click();
    await expect.poll(() => pageControls().count()).toBe(0);
    // Zoomed in, the page is taller than the window, and focusing anything
    // below the fold scrolls the page (which closes tooltips), so this only
    // checks where the count has a Tab stop.
    await page.evaluate(() => {
      document.documentElement.style.zoom = "1.1";
    });

    const { extra, missed, tabStops } = await sweepRowCountTabStops(440, 480);

    expect(missed).toEqual([]);
    expect(extra).toEqual([]);
    expect(tabStops.length).toBeGreaterThan(0);
  });

  it("adds no Tab stop while the whole row count fits", async () => {
    await openTable(1440);
    await infiniteScrollSwitch().click();
    await expect.poll(() => pageControls().count()).toBe(0);
    await expect(isRowCountTruncated()).resolves.toBe(false);
    await expect(rowCountLabel().getAttribute("tabindex")).resolves.toBeNull();

    await page.keyboard.press("Tab");
    await expect(isRowCountFocused()).resolves.toBe(false);
    await expect.poll(() => page.getByRole("tooltip").count()).toBe(0);
  });
});
