/**
 * Benchmark: what a keystroke and opening the editor cost on a 300 KB
 * multi-line text value (5,000 CRLF lines), in a real browser (PRS-1239).
 *
 * Opt-in, as timings vary by machine: set STUDIO_E2E_BENCH=1. Compare
 * branches by running it against each one's demo with STUDIO_E2E_URL, e.g.
 *
 *   STUDIO_RUN_E2E=1 STUDIO_E2E_BENCH=1 STUDIO_E2E_URL=http://localhost:4321 \
 *     pnpm vitest run --project e2e e2e/multiline-text-keystroke.e2e.ts
 *
 * (STUDIO_RUN_E2E=1 is what makes the e2e project pick up its files.)
 *
 * A keystroke is timed from its `keydown` to just after the next frame is
 * painted, so React, style, layout and paint all count. Opening is timed
 * from the double-click's second press to the first frame with the editor.
 * It prints medians and asserts nothing about them.
 */
import { randomUUID } from "node:crypto";

import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

// Its own table per run, created without dropping anything first, so a run
// never touches a table it didn't create.
const TABLE = `multiline_keystroke_bench_${randomUUID().replaceAll("-", "")}`;
const LINES = Number(process.env.STUDIO_E2E_BENCH_LINES ?? 5000);
const RUNS = 4;
const KEYS = 40;
const enabled = process.env.STUDIO_E2E_BENCH === "1";

let baseUrl = process.env.STUDIO_E2E_URL ?? "";
let tableCreated = false;
let demo: RunningDemo | undefined;
let browser: Browser;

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

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;

describe.skipIf(!enabled)("multi-line text editing benchmark", () => {
  beforeAll(async () => {
    if (!baseUrl) {
      demo = await startDemo();
      baseUrl = demo.url;
    }

    browser = await chromium.launch();
    await runSql(
      `create table public.${TABLE} (id integer primary key, body text)`,
    );
    tableCreated = true;
    await runSql(
      `insert into public.${TABLE} values (1, (select string_agg('Line ' || lpad(g::text, 5, '0') || ' of a long multi-line note, with plenty of text.', chr(13) || chr(10)) from generate_series(1, ${LINES}) g))`,
    );
  }, DEMO_START_TIMEOUT_MS + 30_000);

  afterAll(async () => {
    await browser?.close();

    // Only a table this run created is dropped.
    if (tableCreated) {
      await runSql(`drop table if exists public.${TABLE}`).catch(() => {});
    }

    demo?.stop();
  });

  it("times keystrokes and opening the editor", async () => {
    const keystrokes: number[] = [];
    const opens: number[] = [];

    for (let run = 0; run < RUNS; run += 1) {
      const context = await browser.newContext({
        viewport: { height: 900, width: 1440 },
      });
      const page = await context.newPage();
      await page.goto(`${baseUrl}/#table=${TABLE}&schema=public&view=table`);
      const cell = page.locator(
        'td[data-grid-row-index="0"][data-grid-column-id="body"]',
      );
      await cell.waitFor();
      await page.waitForTimeout(500);

      await page.evaluate(() => {
        const timings = { keys: [] as number[], open: [] as number[] };
        const afterPaint = (start: number, into: number[]) =>
          requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () =>
              into.push(performance.now() - start);
            channel.port2.postMessage(0);
          });
        const hasEditor = () =>
          document.querySelector(
            '[data-studio-cell-editor="true"] :is(input, textarea)',
          );

        Object.assign(window, { __benchTimings: timings });
        document.addEventListener(
          "keydown",
          (event) => afterPaint(event.timeStamp, timings.keys),
          true,
        );
        window.addEventListener(
          "mousedown",
          (event) => {
            if (event.detail !== 2) {
              return;
            }

            const start = event.timeStamp;

            if (hasEditor()) {
              afterPaint(start, timings.open);
              return;
            }

            const observer = new MutationObserver(() => {
              if (hasEditor()) {
                observer.disconnect();
                afterPaint(start, timings.open);
              }
            });
            observer.observe(document.body, { childList: true, subtree: true });
          },
          true,
        );
      });

      await cell.dblclick();
      const field = page.locator(
        '[data-studio-cell-editor="true"] :is(input, textarea)',
      );
      await field.waitFor();
      await page.waitForTimeout(500);
      await field.evaluate(
        (element: HTMLInputElement | HTMLTextAreaElement) => {
          element.focus();
          element.setSelectionRange(element.value.length, element.value.length);
        },
      );
      await page.waitForTimeout(200);

      for (let key = 0; key < KEYS; key += 1) {
        await page.keyboard.press(String.fromCharCode(97 + (key % 26)));
        await page.waitForTimeout(120);
      }

      await page.waitForTimeout(300);
      const timings = await page.evaluate(
        () =>
          (
            window as unknown as {
              __benchTimings: { keys: number[]; open: number[] };
            }
          ).__benchTimings,
      );
      // The first two keystrokes of each run warm up.
      keystrokes.push(...timings.keys.slice(2));
      opens.push(...timings.open);
      // Close without saving.
      await page.keyboard.press("Escape");
      await context.close();
    }

    console.info(
      JSON.stringify({
        baseUrl,
        keystrokeMedianMs: Number(median(keystrokes).toFixed(1)),
        keystrokes: keystrokes.length,
        lines: LINES,
        openMedianMs: Math.round(median(opens)),
      }),
    );
    expect(keystrokes.length).toBe(RUNS * (KEYS - 2));
  }, 300_000);
});
