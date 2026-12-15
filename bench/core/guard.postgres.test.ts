import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  DISPOSABLE_DATABASE_COMMENT,
  NotDisposableDatabaseError,
} from "./guard";
import {
  type BenchDatabase,
  createBenchSqlClient,
  openBenchDatabase,
} from "./postgres";

/**
 * Runs against a real PostgreSQL server that the harness starts from the
 * embedded-postgres binaries, so each refusal is checked against real
 * catalog behaviour.
 */
describe("disposable database guard", () => {
  let harnessDatabase: BenchDatabase;
  let admin: Sql;

  const urlFor = (database: string, password?: string) => {
    const url = new URL(harnessDatabase.connectionString);
    url.pathname = `/${database}`;
    if (password !== undefined) url.password = password;
    return url.toString();
  };

  beforeAll(async () => {
    harnessDatabase = await openBenchDatabase();
    admin = createBenchSqlClient(urlFor("postgres"), { max: 1 });

    await admin.unsafe("create database unmarked");
    await admin.unsafe("create database wrong_comment");
    await admin.unsafe(
      "comment on database wrong_comment is 'prisma-studio-bench: keep'",
    );
    await admin.unsafe("create database marked_by_hand");
    await admin.unsafe(
      `comment on database marked_by_hand is '${DISPOSABLE_DATABASE_COMMENT}'`,
    );
  }, 120_000);

  afterAll(async () => {
    await admin?.end({ timeout: 5 });
    await harnessDatabase?.close();
  });

  it("accepts the database the harness created and marked", async () => {
    expect(harnessDatabase.createdByHarness).toBe(true);
    expect(harnessDatabase.postgresVersion).toMatch(/^\d+\.\d+/);

    const [row] = await admin<{ comment: string }[]>`
      select shobj_description(oid, 'pg_database') as comment
      from pg_database where datname = 'studio_bench'
    `;
    expect(row?.comment).toBe(DISPOSABLE_DATABASE_COMMENT);
  });

  it("accepts a database someone marked disposable by hand", async () => {
    const database = await openBenchDatabase({
      connectionString: urlFor("marked_by_hand"),
    });

    expect(database.createdByHarness).toBe(false);
    expect(database.label).not.toContain(harnessDatabase.secrets[0]);
  });

  it("refuses a database without the disposable comment", async () => {
    await expect(
      openBenchDatabase({ connectionString: urlFor("unmarked") }),
    ).rejects.toThrow(
      new NotDisposableDatabaseError(
        `Refusing to use database "unmarked": it is not marked disposable. The benchmark drops and creates tables, so it only runs on a database it created or one marked with: COMMENT ON DATABASE "unmarked" IS '${DISPOSABLE_DATABASE_COMMENT}';`,
      ),
    );
  });

  it("refuses a database with a different comment", async () => {
    await expect(
      openBenchDatabase({ connectionString: urlFor("wrong_comment") }),
    ).rejects.toThrow(/"wrong_comment": it is not marked disposable/);
  });

  it("refuses the system databases even when they are marked", async () => {
    await admin.unsafe(
      `comment on database postgres is '${DISPOSABLE_DATABASE_COMMENT}'`,
    );

    try {
      await expect(
        openBenchDatabase({ connectionString: urlFor("postgres") }),
      ).rejects.toThrow(/"postgres": it is a system database/);
    } finally {
      await admin.unsafe("comment on database postgres is null");
    }
  });

  it("refuses when it cannot read the comment, without echoing the password", async () => {
    const wrongPassword = "wrong-Pa55word";
    const error = await openBenchDatabase({
      connectionString: urlFor("marked_by_hand", wrongPassword),
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(NotDisposableDatabaseError);
    expect(String(error)).toMatch(/could not read its comment/);
    expect(String(error)).not.toContain(wrongPassword);
  });

  it("refuses connection strings that are not Postgres URLs naming a database", async () => {
    const cases: Array<[string, RegExp]> = [
      ["not a url", /not a valid URL/],
      ["mysql://root:pw@127.0.0.1:3306/studio", /must start with postgres/],
      ["postgres://user:pw@127.0.0.1:5432", /must name a database/],
      ["postgres://user:pw@127.0.0.1:5432/template1", /system database/],
    ];

    for (const [connectionString, message] of cases) {
      const error = await openBenchDatabase({ connectionString }).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(NotDisposableDatabaseError);
      expect(String(error)).toMatch(message);
      expect(String(error)).not.toContain("pw@");
    }
  });
});
