import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Adapter, Table } from "../adapter";
import { createNodeSQLiteExecutor } from "../node-sqlite";
import { createSQLiteAdapter } from "./adapter";

/**
 * PRS-1212: SQLite stores dates as text, so a typed date or datetime must be
 * stored exactly as typed, whatever timezone Studio's server runs in.
 */
const STUDIO_PROCESS_TIMEZONES = ["Africa/Johannesburg", "America/New_York"];

describe("sqlite saves dates and datetimes exactly as typed", () => {
  let adapter: Adapter;
  let database: DatabaseSync;
  let table: Table;
  const originalTimezone = process.env.TZ;

  beforeAll(async () => {
    database = new DatabaseSync(":memory:");
    adapter = createSQLiteAdapter({
      executor: createNodeSQLiteExecutor(database),
    });
    database.exec(
      `create table "events" ("id" integer primary key, "day" date, "starts_at" datetime)`,
    );

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    table = introspection.schemas.main!.tables.events!;
  });

  afterAll(() => {
    process.env.TZ = originalTimezone;
    database.close();
  });

  beforeEach(() => {
    database.exec(`delete from "events"`);
    database.exec(
      `insert into "events" values (1, '2000-01-01', '2000-01-01 00:00:00')`,
    );
  });

  function readStored() {
    return database
      .prepare(`select "day", "starts_at" from "events" where "id" = 1`)
      .get() as { day: string; starts_at: string };
  }

  describe.each(STUDIO_PROCESS_TIMEZONES)(
    "with Studio's server running in %s",
    (timezone) => {
      beforeAll(() => {
        process.env.TZ = timezone;
      });

      afterAll(() => {
        process.env.TZ = originalTimezone;
      });

      it("stores a date and a summer-time datetime as typed", async () => {
        const [error] = await adapter.update(
          {
            changes: { day: "2026-03-04", starts_at: "2026-07-15 10:00:00" },
            row: { id: 1 },
            table,
          },
          {},
        );

        expect(error).toBeNull();
        expect(readStored()).toEqual({
          day: "2026-03-04",
          starts_at: "2026-07-15 10:00:00",
        });
      });
    },
  );
});
