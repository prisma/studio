import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";

import {
  assertDisposableDatabase,
  assertUsableConnectionString,
  DISPOSABLE_DATABASE_COMMENT,
  markDatabaseDisposable,
  NotDisposableDatabaseError,
} from "./guard";

/** A postgres.js stand-in whose tagged-template queries return `rows`. */
function createFakeSql(
  result: Array<{ comment: string | null; name: string }> | Error,
): Sql & { statements: string[] } {
  const statements: string[] = [];
  const sql = (() =>
    result instanceof Error
      ? Promise.reject(result)
      : Promise.resolve(result)) as unknown as Sql & { statements: string[] };

  sql.statements = statements;
  sql.unsafe = ((statement: string) => {
    statements.push(statement);
    return Promise.resolve([]);
  }) as unknown as Sql["unsafe"];

  return sql;
}

describe("assertDisposableDatabase", () => {
  it("accepts a database with the disposable comment", async () => {
    await expect(
      assertDisposableDatabase(
        createFakeSql([
          { name: "studio_bench", comment: DISPOSABLE_DATABASE_COMMENT },
        ]),
      ),
    ).resolves.toBeUndefined();
  });

  it.each([
    ["no comment", null],
    ["a different comment", "prisma-studio-bench: keep"],
    ["the marker with extra text", `${DISPOSABLE_DATABASE_COMMENT} (old)`],
  ])("refuses a database with %s", async (_, comment) => {
    await expect(
      assertDisposableDatabase(createFakeSql([{ name: "app", comment }])),
    ).rejects.toThrow(
      new NotDisposableDatabaseError(
        `Refusing to use database "app": it is not marked disposable. The benchmark drops and creates tables, so it only runs on a database it created or one marked with: COMMENT ON DATABASE "app" IS '${DISPOSABLE_DATABASE_COMMENT}';`,
      ),
    );
  });

  it("refuses a system database even when it is marked", async () => {
    await expect(
      assertDisposableDatabase(
        createFakeSql([
          { name: "postgres", comment: DISPOSABLE_DATABASE_COMMENT },
        ]),
      ),
    ).rejects.toThrow(/"postgres": it is a system database/);
  });

  it("refuses when the comment cannot be read or the database is missing", async () => {
    await expect(
      assertDisposableDatabase(
        createFakeSql(new Error("permission denied for table pg_database")),
      ),
    ).rejects.toThrow(
      "Refusing to use this database: could not read its comment to check that it is disposable (permission denied for table pg_database).",
    );
    await expect(assertDisposableDatabase(createFakeSql([]))).rejects.toThrow(
      /could not find it in pg_database/,
    );
  });
});

describe("assertUsableConnectionString", () => {
  it("accepts a Postgres URL that names a database", () => {
    expect(() =>
      assertUsableConnectionString(
        "postgresql://bench:pw@localhost:5432/studio_bench",
      ),
    ).not.toThrow();
  });

  it.each([
    ["not a url", /not a valid URL/],
    ["mysql://root:pw@127.0.0.1:3306/studio", /must start with postgres/],
    ["postgres://user:pw@127.0.0.1:5432", /must name a database/],
    ["postgres://user:pw@127.0.0.1:5432/", /must name a database/],
    ["postgres://user:pw@127.0.0.1:5432/template1", /system database/],
    ["postgres:/user:pw@127.0.0.1/studio_bench", /must name a host/],
    ["postgres:user:pw@127.0.0.1/studio_bench", /must name a host/],
    [
      "postgres://user:pw@127.0.0.1/studio_bench?database=postgres",
      /database in the URL path/,
    ],
    [
      "postgres://user:pw@127.0.0.1/studio_bench?DBNAME=app",
      /database in the URL path/,
    ],
    [
      "postgres://user:pw@no-such-host.invalid,127.0.0.1:5432/studio_bench",
      /must name one host/,
    ],
    [
      "postgres://user:pw@127.0.0.1%2C127.0.0.2:5432/studio_bench",
      /must name one host/,
    ],
    [
      "postgres://user:pw@127.0.0.1%2c127.0.0.2/studio_bench",
      /must name one host/,
    ],
    [
      "postgres://user:pw@127.0.0.1%zz/studio_bench",
      /host in STUDIO_BENCH_DATABASE_URL is not valid percent-encoding/,
    ],
    [
      "postgres://user:pw%zz@127.0.0.1/studio_bench",
      /password in STUDIO_BENCH_DATABASE_URL is not valid percent-encoding/,
    ],
    [
      "postgres://user:pw@127.0.0.1/%E0%A4%A",
      /database name in STUDIO_BENCH_DATABASE_URL is not valid percent-encoding/,
    ],
  ])("refuses %s without repeating it", (connectionString, message) => {
    let error: unknown;

    try {
      assertUsableConnectionString(connectionString);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(NotDisposableDatabaseError);
    expect(String(error)).toMatch(message);
    expect(String(error)).not.toContain("pw@");
  });
});

describe("markDatabaseDisposable", () => {
  it("quotes the database name in the comment statement", async () => {
    const sql = createFakeSql([]);

    await markDatabaseDisposable(sql, 'bench"db');

    expect(sql.statements).toEqual([
      `comment on database "bench""db" is '${DISPOSABLE_DATABASE_COMMENT}'`,
    ]);
  });

  it("never marks a system database", async () => {
    const sql = createFakeSql([]);

    await expect(markDatabaseDisposable(sql, "template1")).rejects.toThrow(
      NotDisposableDatabaseError,
    );
    expect(sql.statements).toEqual([]);
  });
});
