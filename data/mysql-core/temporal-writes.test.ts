import { createPool, type Pool } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Adapter, Table } from "../adapter";
import { createMySQL2Executor } from "../mysql2";
import { createMySQLAdapter } from "./adapter";

const MYSQL_TEST_URL = process.env.STUDIO_MYSQL_TEST_URL;
const describeMysql = MYSQL_TEST_URL ? describe : describe.skip;

/**
 * PRS-1212: a date or datetime saved from Studio must reach MySQL exactly as
 * typed, whatever timezone Studio's server runs in. Node applies a new
 * `process.env.TZ` at once, so each block runs the save path in another zone.
 * Values are read back as text, so the read path (PRS-1256) can't hide or
 * cause a difference.
 */
const STUDIO_PROCESS_TIMEZONES = ["Africa/Johannesburg", "America/New_York"];

describeMysql("mysql saves dates and datetimes exactly as typed", () => {
  let adapter: Adapter;
  let pool: Pool;
  let table: Table;
  const originalTimezone = process.env.TZ;

  beforeAll(async () => {
    pool = createPool(MYSQL_TEST_URL!);
    adapter = createMySQLAdapter({ executor: createMySQL2Executor(pool) });

    await pool.query("DROP TABLE IF EXISTS studio_temporal_writes");
    await pool.query(`
      CREATE TABLE studio_temporal_writes (
        id INT PRIMARY KEY,
        day DATE,
        starts_at DATETIME
      )
    `);

    const [error, introspection] = await adapter.introspect({});

    if (error) {
      throw error;
    }

    const schema = Object.values(introspection.schemas).find(
      (candidate) => candidate.tables.studio_temporal_writes,
    );

    // Vitess introspects the keyspace under its physical name (vt_studio_0)
    // but only accepts the logical one in queries, so write to the database
    // the connection URL names. On MySQL the two are the same.
    const databaseName = new URL(MYSQL_TEST_URL!).pathname.slice(1);
    const introspected = schema!.tables.studio_temporal_writes!;

    table = {
      ...introspected,
      columns: Object.fromEntries(
        Object.entries(introspected.columns).map(([name, column]) => [
          name,
          { ...column, schema: databaseName },
        ]),
      ),
      schema: databaseName,
    };
  });

  afterAll(async () => {
    process.env.TZ = originalTimezone;
    await pool?.query("DROP TABLE IF EXISTS studio_temporal_writes");
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM studio_temporal_writes");
    await pool.query(
      "INSERT INTO studio_temporal_writes (id, day, starts_at) VALUES (1, '2000-01-01', '2000-01-01 00:00:00')",
    );
  });

  async function readStored() {
    const [rows] = await pool.query(
      "SELECT CAST(day AS CHAR) AS day, CAST(starts_at AS CHAR) AS starts_at FROM studio_temporal_writes WHERE id = 1",
    );

    return (rows as Array<{ day: string; starts_at: string }>)[0]!;
  }

  async function save(changes: Record<string, unknown>) {
    const [error] = await adapter.update(
      { changes, row: { id: 1 }, table },
      {},
    );

    return error;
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

      it("stores a date as typed", async () => {
        expect(await save({ day: "2026-03-04" })).toBeNull();
        expect((await readStored()).day).toBe("2026-03-04");
      });

      it("stores a summer-time datetime as typed", async () => {
        expect(await save({ starts_at: "2026-07-15 10:00:00" })).toBeNull();
        expect((await readStored()).starts_at).toBe("2026-07-15 10:00:00");
      });

      it("rejects 30 February instead of storing another date", async () => {
        // MySQL's default strict mode rejects it. A non-strict server would
        // store 0000-00-00; the date editor blocks the value before that.
        expect(await save({ day: "2026-02-30" })).toBeInstanceOf(Error);
        expect((await readStored()).day).toBe("2000-01-01");
      });
    },
  );
});
