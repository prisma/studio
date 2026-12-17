import { randomBytes, randomUUID } from "node:crypto";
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

// Its own table, dropped afterwards: with STUDIO_BENCH_DATABASE_URL the
// database outlives the run.
const table: TableRef = {
  database: "main",
  markerColumn: "name",
  schema: "public",
  table: `target_check_${randomBytes(6).toString("hex")}`,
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

    try {
      await sql`create table ${sql(table.table)} (id int primary key, name text)`;
      await sql`insert into ${sql(table.table)} values (1, 'first'), (2, 'second')`;
    } finally {
      await sql.end({ timeout: 5 });
    }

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

    if (database) {
      const sql = createBenchSqlClient(database.connectionString, { max: 1 });

      try {
        await sql`drop table if exists ${sql(table.table)}`;
      } finally {
        await sql.end({ timeout: 5 });
      }

      await database.close();
    }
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

  it("cancels the query in PostgreSQL when Chromium abandons its request", async () => {
    const admin = createBenchSqlClient(database.connectionString, { max: 1 });
    // Marks this test's query, so the checks count only that one.
    const marker = `studio-bench-target-test-${randomUUID()}`;
    const activeSleeps = async () => {
      const [row] = await admin<{ count: number }[]>`
        select count(*)::int as count from pg_stat_activity
        where state = 'active' and pid <> pg_backend_pid()
          and query like ${`%${marker}%`}`;
      return row?.count ?? 0;
    };
    const waitFor = async (condition: () => Promise<boolean>, ms: number) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        if (await condition()) return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    };
    const context = await session.newContext(browser);
    // Another session sleeping on the same server, as on a shared
    // STUDIO_BENCH_DATABASE_URL server. The checks must not count it.
    const bystanderSql = `select pg_sleep(120) /* studio-bench-bystander-${randomUUID()} */`;
    const bystander = createBenchSqlClient(database.connectionString, {
      max: 1,
    });
    const bystanderSleep = bystander.unsafe(bystanderSql);
    bystanderSleep.catch(() => undefined);

    try {
      expect(
        await waitFor(
          async () =>
            (
              await admin<{ count: number }[]>`
                select count(*)::int as count from pg_stat_activity
                where state = 'active' and query = ${bystanderSql}`
            )[0]?.count === 1,
          5_000,
        ),
      ).toBe(true);
      const page = await context.newPage();
      await session.driver.gotoDatabase(page, "main");
      // The page's own token and fetch, as Studio sends its requests.
      await page.evaluate((sql) => {
        const token =
          document
            .querySelector('meta[name="studio-bench-token"]')
            ?.getAttribute("content") ?? "";
        const controller = new AbortController();
        (window as unknown as { abandon: () => void }).abandon = () =>
          controller.abort();
        void fetch("/api/query?db=main", {
          body: JSON.stringify({
            procedure: "query",
            query: { parameters: [], sql },
          }),
          headers: {
            "Content-Type": "application/json",
            "x-studio-bench-token": token,
          },
          method: "POST",
          signal: controller.signal,
        }).catch(() => undefined);
      }, `select pg_sleep(30) /* ${marker} */`);
      expect(
        await waitFor(async () => (await activeSleeps()) === 1, 5_000),
      ).toBe(true);

      await page.evaluate(() =>
        (window as unknown as { abandon: () => void }).abandon(),
      );

      // Without cancellation the sleep would hold its connection for 30 s.
      expect(
        await waitFor(async () => (await activeSleeps()) === 0, 3_000),
      ).toBe(true);
    } finally {
      await context.close();
      bystanderSleep.cancel();
      await bystander.end({ timeout: 5 });
      await admin.end({ timeout: 5 });
    }
  }, 60_000);
});
