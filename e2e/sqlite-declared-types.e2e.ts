/**
 * Real-browser checks for SQLite column type labels in the grid header
 * (issue #1386): the header shows the type the user declared, and SQLite's
 * affinity is only shown, in a hover tooltip, when it differs.
 *
 * By default this starts its own `pnpm demo:sqlite` on a free port, seeded
 * from `demo/sqlite-dev/seed.sql`. Set STUDIO_SQLITE_E2E_URL to run against a
 * SQLite demo that is already running, for example one started before the
 * change to show these tests fail there.
 *
 * First run on a new machine: `pnpm exec playwright install chromium`.
 */
import { request as httpRequest } from "node:http";

import { type Browser, chromium, type Locator, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DEMO_START_TIMEOUT_MS, type RunningDemo, startDemo } from "./demo";

// Fail fast (instead of the 30 s default) when a label is not a tooltip.
const ACTION_TIMEOUT_MS = 5_000;

let baseUrl = process.env.STUDIO_SQLITE_E2E_URL ?? "";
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

async function closeTooltip() {
  await page.keyboard.press("Escape");
  await page.getByRole("tooltip").waitFor({ state: "detached" });
}

beforeAll(async () => {
  if (!baseUrl) {
    demo = await startDemo({}, { script: "demo:sqlite" });
    baseUrl = demo.url;
  }

  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { height: 600, width: 2560 } });
  await page.goto(`${baseUrl}/#table=column_types&schema=main&view=table`);
  await header("created_at").waitFor();
}, DEMO_START_TIMEOUT_MS + 30_000);

afterAll(async () => {
  await browser?.close();
  demo?.stop();
});

afterEach(async () => {
  await closeTooltip();
});

describe("SQLite column type labels", () => {
  it("labels each column with its declared type, not its affinity", async () => {
    const expected: Record<string, string> = {
      anything: "blob",
      avatar: "blob",
      birthday: "date",
      created_at: "datetime",
      email: "varchar(255)",
      id: "integer",
      is_active: "boolean",
      notes: "text",
      price: "decimal(10,2)",
      quantity: "integer",
      stripe_customer_id: "character varying(64)",
      updated_at: "datetime",
    };

    const actual: Record<string, string> = {};

    for (const column of Object.keys(expected)) {
      // Header text is "<column name> <type label>"; the label is lowercased
      // with CSS, like every other dialect's header.
      const text = await header(column).innerText();
      actual[column] = text.replace(column, "").trim();
    }

    expect(actual).toEqual(expected);
  });

  it("shows the affinity in a tooltip when it differs from the declared type", async () => {
    await typeLabel("created_at").hover({ timeout: ACTION_TIMEOUT_MS });
    const tooltip = page.getByRole("tooltip");

    await expect(tooltip.innerText()).resolves.toContain("datetime");
    await expect(tooltip.innerText()).resolves.toContain(
      "SQLite affinity: NUMERIC",
    );

    // Mixed-case declared types are shown exactly as written in the tooltip.
    await closeTooltip();
    await typeLabel("updated_at").hover({ timeout: ACTION_TIMEOUT_MS });
    await expect(page.getByRole("tooltip").innerText()).resolves.toContain(
      "DateTime",
    );
  });

  it("does not add a tooltip when the declared type is the affinity", async () => {
    for (const column of ["quantity", "notes", "avatar"]) {
      // The closest tab stop around the type is the header cell itself.
      expect(
        await typeLabel(column).evaluate(
          (element) => element.closest("[tabindex]")?.tagName,
        ),
      ).toBe("TH");

      await typeLabel(column).hover();
      await page.waitForTimeout(900);
      expect(await page.getByRole("tooltip").count(), column).toBe(0);
    }
  });

  it("opens the affinity tooltip from the keyboard", async () => {
    await header("created_at").focus();
    await page.keyboard.press("Tab");

    expect(
      await typeTrigger("created_at").evaluate(
        (element) => element === document.activeElement,
      ),
    ).toBe(true);

    const tooltip = page.getByRole("tooltip");

    await tooltip.waitFor({ timeout: ACTION_TIMEOUT_MS });
    expect(await tooltip.textContent()).toContain("SQLite affinity: NUMERIC");
  });

  it("falls back to the affinity for an untyped column and says so", async () => {
    await typeLabel("anything").hover({ timeout: ACTION_TIMEOUT_MS });

    await expect(page.getByRole("tooltip").innerText()).resolves.toContain(
      "No declared type",
    );
    await expect(page.getByRole("tooltip").innerText()).resolves.toContain(
      "SQLite affinity: BLOB",
    );
  });

  it("keeps the column name readable when the declared type is long", async () => {
    // In a default-width (200 px) column, a long declared type must give way
    // to the column name instead of both being cut off.
    const nameIsClipped = await header("stripe_customer_id").evaluate((th) => {
      const name = Array.from(th.querySelectorAll("span")).find(
        (span) => span.textContent === "stripe_customer_id",
      );

      if (!name) {
        throw new Error("column name span not found");
      }

      return name.scrollWidth > name.clientWidth;
    });

    expect(nameIsClipped).toBe(false);
  });
});

/**
 * The SQLite demo is what reviewers use for QA, so its query endpoint must not
 * silently change or drop what Studio asked for, and must not be writable from
 * other origins.
 */
describe("SQLite header icon tooltips", () => {
  it("wraps a long foreign key reference instead of clipping it", async () => {
    const parent = `parent_${"w".repeat(110)}`;
    const run = async (sql: string) => {
      const response = await fetch(`${baseUrl}/api/query`, {
        body: JSON.stringify({
          procedure: "query",
          query: { parameters: [], sql },
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
      const [error] = (await response.json()) as [unknown];

      expect(error).toBeNull();
    };

    await run(`create table if not exists ${parent} (id integer primary key)`);
    await run(
      `create table if not exists fk_child (id integer primary key, parent_id integer references ${parent}(id))`,
    );

    const tab = await browser.newPage({
      viewport: { height: 600, width: 1440 },
    });

    try {
      await tab.goto(`${baseUrl}/#table=fk_child&schema=main&view=table`);
      const th = tab.locator('th[data-grid-header-column-id="parent_id"]');

      await th.waitFor();
      await th.focus();
      await tab.keyboard.press("Tab");

      const tooltip = tab.getByRole("tooltip");

      await tooltip.waitFor({ timeout: ACTION_TIMEOUT_MS });
      expect(await tooltip.textContent()).toContain(`${parent}.id`);

      // The visible tooltip box (not Radix's hidden copy for screen readers).
      const content = tab.locator(
        "[data-radix-popper-content-wrapper] > [data-side]",
      );
      const clipped = await content.evaluate(
        (element) => element.scrollWidth > element.clientWidth + 1,
      );

      expect(clipped).toBe(false);
    } finally {
      await tab.close();
    }
  });
});

describe("SQLite demo query endpoint", () => {
  type Query = { parameters: unknown[]; sql: string };

  const query = (sql: string, parameters: unknown[] = []): Query => ({
    parameters,
    sql,
  });

  async function post(
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return await fetch(`${baseUrl}/api/query`, {
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...headers },
      method: "POST",
    });
  }

  it("rejects requests from another origin", async () => {
    const response = await post(
      { procedure: "query", query: query("select 1 as one") },
      { Origin: "https://evil.example" },
    );

    expect(response.status).toBe(403);
  });

  /** Posts with a forged Host header, which `fetch` does not allow. */
  async function postWithHost(
    host: string,
    headers: Record<string, string> = {},
  ): Promise<number> {
    const url = new URL(`${baseUrl}/api/query`);
    const body = JSON.stringify({
      procedure: "query",
      query: query("select 1 as one"),
    });

    return await new Promise((resolve, reject) => {
      const req = httpRequest(
        // Pass the URL itself: its `hostname` keeps IPv6 brackets ("[::1]"),
        // which node:http would look up as a DNS name.
        url,
        {
          headers: {
            "Content-Type": "application/json",
            ...headers,
            Host: host,
          },
          method: "POST",
        },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );

      req.on("error", reject);
      req.end(body);
    });
  }

  it("rejects requests addressed to another host name", async () => {
    const { port } = new URL(baseUrl);
    const otherHost = `other.example:${port}`;

    await expect(
      postWithHost(otherHost, { Origin: `http://${otherHost}` }),
    ).resolves.toBe(403);
    await expect(postWithHost(otherHost)).resolves.toBe(403);
    // Written as browsers send them: no port when it's HTTP's default, 80.
    const authority = (host: string) =>
      new URL(`http://${host}:${port || 80}`).host;

    await expect(postWithHost(authority("localhost"))).resolves.toBe(200);
    await expect(postWithHost(authority("127.0.0.1"))).resolves.toBe(200);
  });

  it("rejects an opaque or unparseable Origin with a 403", async () => {
    for (const origin of ["null", "not a url", "http://["]) {
      const response = await post(
        { procedure: "query", query: query("select 1 as one") },
        { Origin: origin },
      );

      expect(response.status, `Origin: ${origin}`).toBe(403);
    }
  });

  it.each([
    ["a JSON array", []],
    ["JSON null", null],
    ["no procedure", { query: query("select 1") }],
    ["an unknown procedure", { procedure: "drop" }],
    ["a query without SQL", { procedure: "query", query: { parameters: [] } }],
    [
      "a query whose parameters are not a list",
      { procedure: "query", query: { parameters: "1", sql: "select ?" } },
    ],
    ["a sequence that is missing", { procedure: "sequence" }],
    [
      "a sequence with one query",
      { procedure: "sequence", sequence: [query("select 1")] },
    ],
    ["a transaction without a list", { procedure: "transaction", queries: {} }],
    [
      "a transaction with a malformed query",
      { procedure: "transaction", queries: [query("select 1"), { sql: 1 }] },
    ],
    ["sql-lint without SQL", { procedure: "sql-lint" }],
  ])("answers a body with %s with a 400", async (_case, body) => {
    const response = await post(body);

    expect(response.status).toBe(400);
  });

  it("keeps answering well-formed sequence and transaction requests", async () => {
    const sequence = await post({
      procedure: "sequence",
      sequence: [query("select 1 as a"), query("select 2 as b")],
    });

    expect(sequence.status).toBe(200);
    expect(await sequence.json()).toEqual([
      [null, [{ a: 1 }]],
      [null, [{ b: 2 }]],
    ]);

    const transaction = await post({
      procedure: "transaction",
      queries: [query("select 1 as a"), query("select 2 as b")],
    });

    expect(transaction.status).toBe(200);
    expect(await transaction.json()).toEqual([null, [[{ a: 1 }], [{ b: 2 }]]]);
  });

  it("rejects requests that are not JSON", async () => {
    const response = await post(
      { procedure: "query", query: query("select 1 as one") },
      { "Content-Type": "text/plain" },
    );

    expect(response.status).toBe(415);
  });

  it("answers malformed JSON with a 400", async () => {
    const response = await post("{not json");

    expect(response.status).toBe(400);
  });

  it("refuses several statements in one query instead of running only the first", async () => {
    const response = await post({
      procedure: "query",
      query: query("select 1 as a; select 2 as b"),
    });
    const [error, rows] = (await response.json()) as [
      { message: string } | null,
      unknown,
    ];

    expect(rows).toBeUndefined();
    expect(error?.message).toMatch(/one statement/i);
  });

  it.each([
    [
      "a block comment SQLite has already closed",
      "select 1 /* /* */ ; select 2",
    ],
    ["an identifier that ends in $$", "select 1 as x$$; select 2"],
  ])("refuses a second statement after %s", async (_case, sql) => {
    const response = await post({ procedure: "query", query: query(sql) });
    const [error, rows] = (await response.json()) as [
      { message: string } | null,
      unknown,
    ];

    expect(rows).toBeUndefined();
    expect(error?.message).toMatch(/one statement/i);
  });

  it.each([
    ["a bracketed identifier", "select 1 as [a;b]"],
    ["a backtick identifier", "select 1 as `a;b`"],
  ])("runs one statement with a semicolon inside %s", async (_case, sql) => {
    const response = await post({ procedure: "query", query: query(sql) });
    const [error, rows] = (await response.json()) as [unknown, unknown[]];

    expect(error).toBeNull();
    expect(rows).toEqual([{ "a;b": 1 }]);
  });

  it("runs a query whose identifier is named like an Object.prototype member", async () => {
    const response = await post({
      procedure: "query",
      query: query("select 1 as constructor;"),
    });
    const [error, rows] = (await response.json()) as [unknown, unknown[]];

    expect(error).toBeNull();
    expect(rows).toEqual([{ constructor: 1 }]);
  });

  it("returns rows whose column names are numbers, as in select 1", async () => {
    const response = await post({
      procedure: "query",
      query: query('select 1, 2 as "0", 3 as v, 4 as "__proto__"'),
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(
      '[null,[{"0":2,"1":1,"v":3,"__proto__":4}]]',
    );
  });

  it("keeps integers above 2^53 exact", async () => {
    const response = await post({
      procedure: "query",
      query: query("select 9007199254740993 as big, 42 as small"),
    });
    const [error, rows] = (await response.json()) as [
      unknown,
      { big: unknown; small: unknown }[],
    ];

    expect(error).toBeNull();
    expect(rows[0]).toEqual({ big: "9007199254740993", small: 42 });
  });

  it("refuses object parameters it cannot bind instead of storing NULL", async () => {
    const response = await post({
      procedure: "query",
      query: query("select ? as value", [{ unexpected: true }]),
    });
    const [error] = (await response.json()) as [{ message: string } | null];

    expect(error?.message).toMatch(/parameter/i);
  });

  it("returns the original error when SQLite already ended the transaction", async () => {
    // INSERT OR ROLLBACK ends the transaction itself on a conflict, so the
    // demo's own ROLLBACK then fails; the conflict is what gets reported.
    await post({
      procedure: "query",
      query: query(
        "create table if not exists tx_conflict (id integer primary key)",
      ),
    });
    const response = await post({
      procedure: "transaction",
      queries: [
        query("insert or replace into tx_conflict values (1)"),
        query("insert or rollback into tx_conflict values (1)"),
      ],
    });

    expect(response.status).toBe(200);
    const [error] = (await response.json()) as [{ message: string } | null];

    expect(error?.message).toMatch(/UNIQUE constraint failed/);
  });

  it.each([
    ["commit", 101],
    // SQLite skips empty statements, so these still commit.
    [";commit", 102],
    ["; ;  /* first */ ;\n-- then\nCOMMIT", 103],
  ])(
    "refuses transaction control inside a transaction batch: %j",
    async (control, id) => {
      await post({
        procedure: "query",
        query: query(
          "create table if not exists tx_probe (id integer primary key)",
        ),
      });
      const response = await post({
        procedure: "transaction",
        queries: [
          query(`insert into tx_probe values (${id})`),
          query(control),
          query("select * from no_such_table"),
        ],
      });
      const [error] = (await response.json()) as [{ message: string } | null];

      expect(error?.message).toMatch(/transaction control/i);

      const check = await post({
        procedure: "query",
        query: query(`select count(*) as n from tx_probe where id = ${id}`),
      });

      expect(await check.json()).toEqual([null, [{ n: 0 }]]);
    },
  );

  it("leaves a transaction it didn't open alone when its own BEGIN fails", async () => {
    await post({
      procedure: "query",
      query: query(
        "create table if not exists tx_probe (id integer primary key)",
      ),
    });
    await post({ procedure: "query", query: query("begin") });

    try {
      await post({
        procedure: "query",
        query: query("insert into tx_probe values (202)"),
      });
      const response = await post({
        procedure: "transaction",
        queries: [query("select 1 as one")],
      });
      const [error] = (await response.json()) as [{ message: string } | null];

      expect(error?.message).toMatch(/within a transaction/);

      const check = await post({
        procedure: "query",
        query: query("select count(*) as n from tx_probe where id = 202"),
      });

      expect(await check.json()).toEqual([null, [{ n: 1 }]]);
    } finally {
      await post({ procedure: "query", query: query("rollback") });
    }
  });

  it("refuses Buffer parameters whose bytes aren't 0-255", async () => {
    const bad = await post({
      procedure: "query",
      query: query("select hex(?) as h", [
        { data: [300, -1, 1.5], type: "Buffer" },
      ]),
    });
    const [error] = (await bad.json()) as [{ message: string } | null];

    expect(error?.message).toMatch(/parameter/i);

    const good = await post({
      procedure: "query",
      query: query("select hex(?) as h", [
        { data: [0, 127, 255], type: "Buffer" },
      ]),
    });

    expect(await good.json()).toEqual([null, [{ h: "007FFF" }]]);
  });

  it("returns infinite values as text instead of null", async () => {
    const response = await post({
      procedure: "query",
      query: query("select 1e999 as up, -1e999 as down, 1.5 as finite"),
    });

    expect(await response.json()).toEqual([
      null,
      [{ down: "-Infinity", finite: 1.5, up: "Infinity" }],
    ]);
  });

  it("tells the SQLite adapter that sql-lint is not supported, so it falls back to EXPLAIN", async () => {
    const response = await post({
      procedure: "sql-lint",
      sql: "select 1",
    });

    expect(response.ok).toBe(false);
    await expect(response.text()).resolves.toMatch(/not supported/i);
  });
});
