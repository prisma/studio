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
