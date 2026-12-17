/**
 * Scenario contract and the helpers scenarios share.
 *
 * A scenario performs one run (a warmup or a measured run) and returns a value
 * or a list of values per metric. The runner repeats it, then summarises each
 * metric across the measured runs. Scenarios only use `AppDriver`, so they run
 * unchanged on every target.
 */
import type { Browser, Locator, Page } from "playwright";

import type { MetricKind, MetricUnit } from "../core/format";
import type {
  AppDriver,
  BenchDatabase,
  TableRef,
  TargetCapability,
  TargetSession,
} from "../targets/types";
import { Probe } from "./probe";

export interface UiDatasets {
  /** The table with millions of rows. */
  big: UiTable;
  /** The 71-column table, with enough rows for a second page of 500. */
  wide: UiTable;
  /** A table whose rows hold large text and JSON values. */
  largeValues: UiTable;
  /** A database with 1,500 extra tables. */
  manyTables: { database: BenchDatabase; dataset: string; schema: string };
}

export interface UiTable extends TableRef {
  /** Dataset name in the results file's `datasets`. */
  dataset: string;
}

export interface MetricSpec {
  /** Appended to the scenario id; empty for the scenario's main metric. */
  name: string;
  unit: MetricUnit;
  kind: MetricKind;
  /**
   * Run values recorded in the metric's `details` instead of as metrics of
   * their own: one entry per measured run under each name.
   */
  details?: readonly string[];
}

export type RunValues = Record<string, number | number[]>;

export interface ScenarioContext {
  browser: Browser;
  datasets: UiDatasets;
  driver: AppDriver;
  session: TargetSession;
  log: (line: string) => void;
}

export interface Scenario {
  /** Stable dotted id without the `ui.` prefix, for example `grid.row-click.r500`. */
  id: string;
  title: string;
  dataset(datasets: UiDatasets): string | undefined;
  metrics: MetricSpec[];
  requires?: TargetCapability[];
  /** Overrides the run counts, for example for sizes that never vary. */
  runs?: { measured: number; warmup: number };
  run(context: ScenarioContext): Promise<RunValues>;
}

/** Runs `body` in a fresh browser context, so no run reuses another's cache. */
export async function withPage<T>(
  context: ScenarioContext,
  body: (page: Page, probe: Probe) => Promise<T>,
): Promise<T> {
  const browserContext = await context.session.newContext(context.browser);

  try {
    const page = await browserContext.newPage();
    const probe = await Probe.attach(page, context.driver.probeSelectors);

    return await body(page, probe);
  } finally {
    await browserContext.close();
  }
}

/** Opens `table`, switches to `rowsPerPage` and waits until all is quiet. */
export async function openTable(
  context: ScenarioContext,
  page: Page,
  probe: Probe,
  table: TableRef,
  rowsPerPage: number,
): Promise<void> {
  const { driver } = context;

  await driver.gotoTable(page, table);
  await driver.waitForRows(page);
  await driver.setRowsPerPage(page, rowsPerPage);
  await driver.cell(page, rowsPerPage - 1, 0).waitFor({ timeout: 60_000 });
  await probe.settle();
}

/**
 * Clicks `target` the way a person does: the pointer travels from where it
 * is in several steps, crossing whatever is in between, then presses and
 * releases. Playwright's `click()` would jump straight onto the element.
 */
export async function pointAndClick(
  page: Page,
  target: Locator,
): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();

  if (!box) {
    throw new Error("Click target is not visible");
  }

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 8,
  });
  await page.mouse.down();
  await page.mouse.up();
}

/**
 * Sends `count` inputs `intervalMs` apart on a fixed clock, as a held key
 * repeats: each goes out on time whether or not the page has handled the
 * one before. Awaiting each would slow the
 * input down to the page's pace whenever the page is busy, hiding the jank
 * it should show. Resolves once the page has received every input, with the
 * most any input went out past its slot, in ms: a starved benchmark
 * process sends late inputs in a burst, so the frames would describe
 * different input.
 */
export async function sendOnSchedule(
  count: number,
  intervalMs: number,
  send: () => Promise<void>,
): Promise<number> {
  const sent: Promise<void>[] = [];
  const start = performance.now();
  let maxLateMs = 0;

  for (let index = 0; index < count; index++) {
    const due = start + index * intervalMs;
    const wait = due - performance.now();

    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }

    maxLateMs = Math.max(maxLateMs, performance.now() - due);
    const input = send();
    // Handled by Promise.all below; this keeps an early failure from being
    // reported as unhandled while later inputs are still being sent.
    input.catch(() => undefined);
    sent.push(input);
  }

  await Promise.all(sent);

  return maxLateMs;
}

/**
 * Scrolls `scroller` by `x` and `y` px with one synthetic scroll gesture from
 * its middle, at `speed` px/s, and resolves with how long the gesture took,
 * in ms. Chromium sends the gesture's wheel events itself: it paces them at
 * the display's frame rate and merges them while the page is busy, as it
 * does for a trackpad, so the page sees one scroll rather than a queue of
 * separate wheel scrolls. The gesture has no momentum. The call returns once
 * Chromium has handled the whole gesture, so a busy page makes it take
 * longer.
 */
export async function scrollGesture(
  page: Page,
  scroller: Locator,
  { speed, x, y }: { speed: number; x: number; y: number },
): Promise<number> {
  const box = await scroller.boundingBox();

  if (!box) {
    throw new Error("Scroll target is not visible");
  }

  const cdp = await page.context().newCDPSession(page);

  try {
    const start = performance.now();

    await cdp.send("Input.synthesizeScrollGesture", {
      gestureSourceType: "mouse",
      preventFling: true,
      speed,
      x: box.x + box.width / 2,
      // A gesture's distances point the way the content moves, the opposite
      // of the scroll.
      xDistance: -x,
      y: box.y + box.height / 2,
      yDistance: -y,
    });

    return performance.now() - start;
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/** Moves the pointer onto the middle of `target` in steps, without clicking. */
export async function pointAt(page: Page, target: Locator): Promise<void> {
  const box = await target.boundingBox();

  if (!box) {
    throw new Error("Pointer target is not visible");
  }

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 8,
  });
}
