/**
 * Real-browser checks that a selected row stands out in light and dark mode
 * (PRS-1509), in both views that share the grid: the table view and the SQL
 * view's result grid.
 *
 * The test selects a row with its selector cell, hovers another row the way a
 * pointer would, and reads the painted colours from a screenshot, so it
 * measures what a person sees rather than one element's computed style.
 *
 * Thresholds (WCAG contrast ratio between two fills):
 * - Selected vs unselected row: at least 1.25:1, and more than a hovered row
 *   differs from an unselected one. Selection is a lasting state, so it must
 *   stand out more than the passing hover tint. 1.25:1 is what light mode
 *   already shows, which reads as a clear selected state.
 * - Selected vs hovered row: at least 1.15:1, again light mode's existing
 *   level, so the two states can't be mistaken for each other.
 * - Text in the muted colour (`--muted-foreground`, used for "(empty
 *   string)" and column defaults) on the selected fill: at least 4.5:1, the
 *   WCAG AA minimum for normal text, so a stronger tint can't make it
 *   unreadable.
 *
 * Nothing is written to the database.
 *
 * By default this starts its own `pnpm demo:ppg` on a free port. Set
 * STUDIO_E2E_URL (e.g. http://localhost:4321) to run against a demo that is
 * already running, for example a `main` build to show a test fails there.
 * Set STUDIO_E2E_SCREENSHOT_DIR to save screenshots of each case.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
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

const SCREENSHOT_DIR = process.env.STUDIO_E2E_SCREENSHOT_DIR;

type Scheme = "dark" | "light";
type View = "sql" | "table";
type Rgb = [number, number, number];

const SELECTED_ROW = 1;
const PLAIN_ROW = 2;
const HOVERED_ROW = 3;
const COLUMN = "name";
const PINNED_COLUMN = "tier";

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let demo: RunningDemo | undefined;
let browser: Browser;
let context: BrowserContext | undefined;

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo();
    baseUrl = demo.url;
  }

  browser = await chromium.launch();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  demo?.stop();
});

afterEach(async () => {
  await context?.close();
  context = undefined;
});

const cell = (page: Page, row: number, column: string): Locator =>
  page.locator(
    `td[data-grid-row-index="${row}"][data-grid-column-id="${column}"]`,
  );

async function openGrid(scheme: Scheme, view: View): Promise<Page> {
  context = await browser.newContext({
    colorScheme: scheme,
    viewport: { height: 900, width: 1440 },
  });
  const page = await context.newPage();

  if (view === "table") {
    // `tier` is pinned so the test also covers a pinned data column.
    await page.goto(
      `${baseUrl}/#table=organizations&schema=public&view=table&pin=${PINNED_COLUMN}`,
    );
  } else {
    await page.goto(`${baseUrl}/#view=sql&schema=public`);
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("select * from organizations order by id");
    await page.getByRole("button", { name: "Run SQL" }).click();
  }

  await cell(page, HOVERED_ROW, COLUMN).waitFor();
  await expect
    .poll(() =>
      page
        .getByTestId("studio-root")
        .evaluate((root) => root.classList.contains("dark")),
    )
    .toBe(scheme === "dark");

  return page;
}

/**
 * Reads one painted pixel from a cell's empty top-right corner, away from its
 * text and its border.
 */
async function paintedFill(page: Page, target: Locator): Promise<Rgb> {
  const box = await target.boundingBox();

  if (!box) {
    throw new Error("Cell is not on screen");
  }

  const png = await page.screenshot({
    clip: { height: 1, width: 1, x: box.x + box.width - 6, y: box.y + 4 },
  });

  return await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const paint = canvas.getContext("2d", { willReadFrequently: true })!;
    paint.drawImage(image, 0, 0);
    const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
    return [r!, g!, b!] as Rgb;
  }, png.toString("base64"));
}

/** A Studio theme token in the active theme, as sRGB. */
async function themeToken(page: Page, token: string): Promise<Rgb> {
  return await page.getByTestId("studio-root").evaluate((root, name) => {
    const probe = document.createElement("div");
    root.appendChild(probe);
    probe.style.color = `var(${name})`;
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const paint = canvas.getContext("2d", { willReadFrequently: true })!;
    paint.fillStyle = getComputedStyle(probe).color;
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
    probe.remove();
    return [r!, g!, b!] as Rgb;
  }, token);
}

/** Moves the pointer in from the page's top-left corner, like a person. */
async function moveTo(page: Page, target: Locator) {
  const box = await target.boundingBox();

  if (!box) {
    throw new Error("Cell is not on screen");
  }

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 12,
  });
}

/** Waits until the cell's background transition (if any) has finished. */
async function settled(target: Locator) {
  await target.evaluate((element) =>
    Promise.all(
      [element, element.parentElement!].flatMap((node) =>
        node
          .getAnimations()
          .map((animation) => animation.finished.catch(() => undefined)),
      ),
    ),
  );
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
function luminance([r, g, b]: Rgb): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

async function screenshot(page: Page, name: string) {
  if (!SCREENSHOT_DIR) {
    return;
  }

  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    clip: { height: 450, width: 1440, x: 0, y: 0 },
    path: join(SCREENSHOT_DIR, `${name}.png`),
  });
}

describe.each<View>(["table", "sql"])("selected row in the %s view", (view) => {
  describe.each<Scheme>(["dark", "light"])("in %s mode", (scheme) => {
    it("stands out from unselected and hovered rows", async () => {
      const page = await openGrid(scheme, view);
      const selectedCell = cell(page, SELECTED_ROW, COLUMN);
      const plainCell = cell(page, PLAIN_ROW, COLUMN);
      const hoveredCell = cell(page, HOVERED_ROW, COLUMN);

      await page.mouse.move(5, 5);
      const unselected = await paintedFill(page, selectedCell);

      await moveTo(page, cell(page, SELECTED_ROW, "__ps_select"));
      await page.mouse.down();
      await page.mouse.up();
      await expect
        .poll(() =>
          selectedCell.evaluate(
            (element) => element.closest("tr")?.dataset.rowSelected ?? null,
          ),
        )
        .toBe("true");

      await moveTo(page, hoveredCell);
      await settled(hoveredCell);
      await settled(selectedCell);
      const selected = await paintedFill(page, selectedCell);
      const plain = await paintedFill(page, plainCell);
      const hovered = await paintedFill(page, hoveredCell);
      const mutedText = await themeToken(page, "--muted-foreground");
      await screenshot(page, `row-selection-${view}-${scheme}`);

      // The selected row's own fill changed from what it was unselected.
      expect(selected).not.toEqual(unselected);
      expect(contrast(selected, plain)).toBeGreaterThanOrEqual(1.25);
      expect(contrast(selected, plain)).toBeGreaterThan(
        contrast(hovered, plain),
      );
      expect(contrast(selected, hovered)).toBeGreaterThanOrEqual(1.15);
      expect(contrast(mutedText, selected)).toBeGreaterThanOrEqual(4.5);

      // Hovering the selected row keeps its selected fill in every cell,
      // including pinned ones: the row-selector cell (always pinned) and, in
      // the table view, a pinned data column.
      const pinnedCells = [
        cell(page, SELECTED_ROW, "__ps_select"),
        ...(view === "table" ? [cell(page, SELECTED_ROW, PINNED_COLUMN)] : []),
      ];
      await moveTo(page, selectedCell);
      await settled(selectedCell);
      expect(await paintedFill(page, selectedCell)).toEqual(selected);

      for (const pinnedCell of pinnedCells) {
        await settled(pinnedCell);
        expect(await paintedFill(page, pinnedCell)).toEqual(selected);
      }
    });
  });
});
