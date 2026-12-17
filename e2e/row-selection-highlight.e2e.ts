/**
 * Real-browser checks of how the grid marks selection, in light and dark mode
 * and in both views that share the grid: the table view and the SQL view's
 * result grid (cell ranges only exist in the table view).
 *
 * The grid has two fills:
 * - Hover ("the pointer is here"): a quiet neutral grey.
 * - Selection ("you chose this"): a quiet tint of the cyan accent, the same
 *   for selected rows and selected cell ranges.
 *
 * The tests select with the pointer, move it the way a person would, and read
 * the painted colours from a screenshot, so they measure what a person sees
 * rather than one element's computed style.
 *
 * Colours are compared in OKLab, a perceptual colour space. A difference
 * ("gap") of 1 is 0.01 OKLab units; about 2 is the smallest step most people
 * notice between two flat fills. Thresholds:
 * - Selected vs unselected row: a gap of at least 2, so selection is visible,
 *   and at most 7, so it stays a quiet tint rather than a heavy band (the old
 *   grey was 15 in dark mode and 8 in light mode).
 * - Selected fill: chroma of at least 0.8 with a hue between 180 and 240
 *   degrees, i.e. visibly cyan. The hovered fill stays neutral (chroma below
 *   0.5), so the two states differ by hue even where their lightness is
 *   close.
 * - Hovered vs unselected row: a smaller gap than selected vs unselected, so
 *   the passing hover never outshines a lasting selection. Selected vs
 *   hovered: a gap of at least 1.2, mostly hue, so the two never collapse
 *   into one fill.
 * - Text in the muted colour (`--muted-foreground`, used for "(empty
 *   string)" and column defaults) on the selected fill: at least 4.5:1, the
 *   WCAG AA minimum for normal text.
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

/** sRGB to OKLab, scaled by 100 so a gap of about 2 is just noticeable. */
function oklab([r, g, b]: Rgb): [number, number, number] {
  const linear = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(
    0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb,
  );
  const m = Math.cbrt(
    0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb,
  );
  const s = Math.cbrt(
    0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb,
  );

  return [
    100 * (0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s),
    100 * (1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s),
    100 * (0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s),
  ];
}

/** Perceptual difference between two fills (OKLab distance x 100). */
function gap(a: Rgb, b: Rgb): number {
  const [p, q] = [oklab(a), oklab(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

function chroma(colour: Rgb): number {
  const [, a, b] = oklab(colour);
  return Math.hypot(a, b);
}

/** OKLab hue angle in degrees, 0-360. */
function hue(colour: Rgb): number {
  const [, a, b] = oklab(colour);
  return (Math.atan2(b, a) * (180 / Math.PI) + 360) % 360;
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

describe.each<View>(["table", "sql"])("selection in the %s view", (view) => {
  describe.each<Scheme>(["dark", "light"])("in %s mode", (scheme) => {
    it("marks a selected row with a quiet cyan tint, distinct from hover", async () => {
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
      // Visible, but a quiet tint rather than a heavy band.
      expect(gap(selected, plain)).toBeGreaterThanOrEqual(2);
      expect(gap(selected, plain)).toBeLessThanOrEqual(7);
      // Selection is cyan; hover is neutral grey.
      expect(chroma(selected)).toBeGreaterThanOrEqual(0.8);
      expect(hue(selected)).toBeGreaterThanOrEqual(180);
      expect(hue(selected)).toBeLessThanOrEqual(240);
      expect(chroma(hovered)).toBeLessThan(0.5);
      // The passing hover never outshines a lasting selection, and the two
      // fills never collapse into one. They are close in lightness, so most
      // of this gap is hue.
      expect(gap(hovered, plain)).toBeLessThan(gap(selected, plain));
      expect(gap(selected, hovered)).toBeGreaterThanOrEqual(1.2);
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

    // Only the table view can stage edits. The page is closed afterwards, so
    // the staged edit is discarded and nothing is saved.
    it.runIf(view === "table")(
      "keeps an unsaved edit's fill unchanged when its row is selected",
      async () => {
        const page = await openGrid(scheme, view);
        const editedCell = cell(page, PLAIN_ROW, COLUMN);

        // Focus the cell, then click it again to open its editor.
        await moveTo(page, editedCell);
        await page.mouse.down();
        await page.mouse.up();
        await page.mouse.down();
        await page.mouse.up();
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.type("Staged edit");
        await page.keyboard.press("Enter");
        await page.keyboard.press("Escape");
        await expect
          .poll(() =>
            editedCell.evaluate((element) =>
              element.classList.contains("ps-staged-cell"),
            ),
          )
          .toBe(true);

        await page.mouse.move(5, 5, { steps: 12 });
        await settled(editedCell);
        const unselected = await paintedFill(page, editedCell);

        await moveTo(page, cell(page, PLAIN_ROW, "__ps_select"));
        await page.mouse.down();
        await page.mouse.up();
        await expect
          .poll(() =>
            editedCell.evaluate(
              (element) => element.closest("tr")?.dataset.rowSelected ?? null,
            ),
          )
          .toBe("true");
        await page.mouse.move(5, 5, { steps: 12 });
        await settled(editedCell);
        await screenshot(page, `staged-selection-${view}-${scheme}`);

        // The edit keeps its own fill rather than mixing with the tint.
        expect(await paintedFill(page, editedCell)).toEqual(unselected);
      },
    );

    // Only the table view has cell ranges: in the SQL view's result grid a
    // click doesn't focus a cell and Shift-click doesn't select a range.
    it.runIf(view === "table")(
      "marks a selected cell range with the same tint as a selected row",
      async () => {
        const page = await openGrid(scheme, view);
        const rangeCell = cell(page, PLAIN_ROW, COLUMN);
        const pinnedRangeCell = cell(page, PLAIN_ROW, PINNED_COLUMN);

        // Select a row first, to read the row fill, then a cell range, which
        // replaces the row selection.
        await moveTo(page, cell(page, SELECTED_ROW, "__ps_select"));
        await page.mouse.down();
        await page.mouse.up();
        await moveTo(page, cell(page, HOVERED_ROW, "regions"));
        await settled(cell(page, SELECTED_ROW, COLUMN));
        const rowFill = await paintedFill(
          page,
          cell(page, SELECTED_ROW, COLUMN),
        );

        // Focus the range's first cell, in the pinned column, without opening
        // its editor, then Shift-click the last one. The range covers the
        // pinned column and the columns up to COLUMN.
        await moveTo(page, cell(page, PLAIN_ROW - 1, PINNED_COLUMN));
        await page.mouse.down();
        await page.mouse.up();
        await moveTo(page, cell(page, PLAIN_ROW + 1, COLUMN));
        await page.keyboard.down("Shift");
        await page.mouse.down();
        await page.mouse.up();
        await page.keyboard.up("Shift");
        await expect
          .poll(() => rangeCell.getAttribute("data-selected"))
          .toBe("true");

        await expect
          .poll(() => pinnedRangeCell.getAttribute("data-selected"))
          .toBe("true");

        await page.mouse.move(5, 5, { steps: 12 });
        await settled(rangeCell);
        await settled(pinnedRangeCell);
        await screenshot(page, `cell-selection-${view}-${scheme}`);

        expect(await paintedFill(page, rangeCell)).toEqual(rowFill);
        expect(await paintedFill(page, pinnedRangeCell)).toEqual(rowFill);

        // Under the pointer the range keeps its tint, pinned cell included.
        await moveTo(page, rangeCell);
        await settled(rangeCell);
        await settled(pinnedRangeCell);
        expect(await paintedFill(page, rangeCell)).toEqual(rowFill);
        expect(await paintedFill(page, pinnedRangeCell)).toEqual(rowFill);
      },
    );
  });
});
