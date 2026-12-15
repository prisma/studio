import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { type Browser, chromium } from "playwright";
import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isBenchDependencyInstalled } from "../../core/bench-dependencies";
import {
  type BenchDatabase,
  createBenchSqlClient,
  openBenchDatabase,
} from "../../core/postgres";
import type { BenchTarget, TableRef, TargetSession } from "../types";
import { createLocalTarget } from "./index";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
// It builds the package and starts Chromium, so it is a heavy local suite.
const canRun =
  process.env.STUDIO_INCLUDE_HEAVY_LOCAL_TESTS === "1" &&
  isBenchDependencyInstalled("embedded-postgres") &&
  existsSync(chromium.executablePath());

const table: TableRef = {
  database: "main",
  markerColumn: "name",
  schema: "public",
  table: "target_check",
};

/**
 * The local target end to end: `pnpm build` as the benchmark runs it, the page
 * bundled from `dist/`, served by the benchmark host, in Chromium, against a
 * real PostgreSQL server. Runs with `STUDIO_INCLUDE_HEAVY_LOCAL_TESTS=1` once
 * `pnpm bench:install` has run and Playwright's Chromium is installed.
 */
describe.skipIf(!canRun)("local target on PostgreSQL", () => {
  let database: BenchDatabase;
  let target: BenchTarget;
  let session: TargetSession;
  const logLines: string[] = [];
  let browser: Browser;

  beforeAll(async () => {
    database = await openBenchDatabase();
    const sql: Sql = createBenchSqlClient(database.connectionString, {
      max: 1,
    });
    await sql`create table target_check (id int primary key, name text)`;
    await sql`insert into target_check values (1, 'first'), (2, 'second')`;
    await sql.end();

    target = createLocalTarget({
      databaseLabel: database.label,
      databases: {
        main: database.connectionString,
        manyTables: database.connectionString,
      },
      repoRoot,
    });
    session = await target.start({ log: (line) => logLines.push(line) });
    browser = await chromium.launch();
  }, 300_000);

  afterAll(async () => {
    await browser?.close();
    await session?.stop();
    await database?.close();
  });

  it("serves the minified production build of Studio", async () => {
    const initialJs = session
      .bundle!.files.filter((file) => file.kind === "js" && file.initial)
      .map((file) => file.path);
    const context = await session.newContext(browser);

    try {
      const page = await context.newPage();
      await session.driver.gotoDatabase(page, "main");
      const sources = await page.evaluate(
        (paths) =>
          Promise.all(
            paths.map((path) => fetch(path).then((answer) => answer.text())),
          ),
        initialJs,
      );

      expect(sources.length).toBeGreaterThan(0);
      for (const source of sources) {
        // React's development build carries this warning; production does not.
        expect(source).not.toContain(
          "Each child in a list should have a unique",
        );
        expect(source.split("\n").length).toBeLessThan(source.length / 1000);
      }
    } finally {
      await context.close();
    }
  }, 60_000);

  it("shows a table's rows from PostgreSQL, with no credential in its label, log or page", async () => {
    const context = await session.newContext(browser);

    try {
      const page = await context.newPage();
      await session.driver.gotoTable(page, table);
      await page.locator(session.driver.firstRowOf(table)).waitFor();

      expect(
        await page.locator('td[data-grid-column-id="name"]').allTextContents(),
      ).toEqual(["first", "second"]);
      // Credentials stay out of everything the target shows or prints.
      const shown = [target.label, ...logLines, await page.content()];
      expect(database.secrets.length).toBeGreaterThan(0);
      expect(
        database.secrets.filter((secret) =>
          shown.some((text) => text.includes(secret)),
        ),
      ).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
