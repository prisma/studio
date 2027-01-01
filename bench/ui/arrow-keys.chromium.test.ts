import { existsSync } from "node:fs";

import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createStudioDriver } from "../targets/studio-driver";
import type { AppDriver, TargetSession } from "../targets/types";
import { UI_DATASETS } from "./datasets";
import type { RunValues } from "./scenario";
import { createScenarios } from "./scenarios";

// Needs Playwright's Chromium (`pnpm exec playwright install chromium`).
const canRun = existsSync(chromium.executablePath());

const ORIGIN = "http://arrow-keys.test";
/** Room for focus to move once per keydown of a held key. */
const COLUMNS = 45;

/** Moves the grid makes per arrow key before it ignores that key. */
type Moves = Partial<Record<"ArrowDown" | "ArrowRight", number>>;

/**
 * A stand-in for Studio's grid of the 71-column table, with its cell
 * attributes and column names. Focus moves one cell per arrow key, and like
 * Studio the grid ignores a repeat within 50 ms of its last move.
 */
function gridPage(moves: Moves): string {
  return `
    <style>td { min-width: 20px; }</style>
    <table></table>
    <script>
      const names = Array.from({ length: ${COLUMNS} }, (_, index) =>
        index === 0 ? "id" : "c" + String(index).padStart(2, "0") + "_text");
      document.querySelector("table").innerHTML = Array.from(
        { length: 500 },
        (_, row) => "<tr>" + names.map((name) =>
          '<td data-grid-row-index="' + row + '" data-grid-column-id="' + name +
          '">x</td>').join("") + "</tr>",
      ).join("");
      const left = { ArrowDown: Infinity, ArrowRight: Infinity, ...${JSON.stringify(moves)} };
      let focused = null;
      let lastMove = -Infinity;
      const focus = (cell) => {
        focused?.removeAttribute("data-focused");
        cell.setAttribute("data-focused", "true");
        focused = cell;
      };
      addEventListener("mousedown", (event) => focus(event.target.closest("td")));
      addEventListener("keydown", (event) => {
        if (!focused || !(event.key in left)) return;
        event.preventDefault();
        const now = Date.now();
        if (left[event.key] <= 0 || (event.repeat && now - lastMove < 50)) return;
        left[event.key] -= 1;
        lastMove = now;
        focus(
          event.key === "ArrowDown"
            ? focused.parentElement.nextElementSibling.cells[focused.cellIndex]
            : focused.nextElementSibling,
        );
      });
    </script>`;
}

let browser: Browser;

async function runScenario(id: string, moves: Moves = {}): Promise<RunValues> {
  const driver: AppDriver = {
    ...createStudioDriver({ urlFor: () => `${ORIGIN}/` }),
    setRowsPerPage: () => Promise.resolve(),
  };
  const session: TargetSession = {
    driver,
    async newContext(target) {
      const context = await target.newContext({
        viewport: { height: 900, width: 1440 },
      });

      await context.route(`${ORIGIN}/`, (route) =>
        route.fulfill({ body: gridPage(moves), contentType: "text/html" }),
      );
      return context;
    },
    stop: () => Promise.resolve(),
  };
  const scenario = createScenarios().find((item) => item.id === id)!;

  return await scenario.run({
    browser,
    datasets: UI_DATASETS,
    driver,
    log: () => undefined,
    session,
  });
}

describe.skipIf(!canRun)("arrow-key scenarios in Chromium", () => {
  beforeAll(async () => {
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
  });

  it("times eight moves down and eight to the right", async () => {
    const values = await runScenario("grid.arrow-keys.r25");

    expect(values[""]).toHaveLength(16);
  });

  it.each([
    ["ArrowRight does nothing", { ArrowRight: 0 }, "right 8 columns (0)"],
    ["one ArrowRight does nothing", { ArrowRight: 7 }, "right 8 columns (7)"],
    ["ArrowDown does nothing", { ArrowDown: 0 }, "down 8 rows (0)"],
  ])(
    "fails when %s, rather than time presses that did no work",
    async (_, moves, message) => {
      await expect(runScenario("grid.arrow-keys.r25", moves)).rejects.toThrow(
        `focus moved ${message}`,
      );
    },
  );

  // The held-key scenario sends each key for 1.3 s and measures the display
  // first: about 4.3 s in all, too close to the default limit of 5 s.
  it("accepts a held-key grid that skips fast repeats, as Studio does", async () => {
    const values = await runScenario("grid.arrow-keys-held.r500");

    expect(values[""]).toBeGreaterThan(0);
  }, 20_000);

  it.each([0, 1])(
    "fails when a held ArrowRight moves focus %i times, rather than record idle frames",
    async (moves) => {
      await expect(
        runScenario("grid.arrow-keys-held.r500", { ArrowRight: moves }),
      ).rejects.toThrow(`focus moved right 2 to 40 columns (${moves})`);
    },
    20_000,
  );
});
