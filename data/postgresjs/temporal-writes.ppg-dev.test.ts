import { startPrismaDevServer } from "@prisma/dev";
import postgres, { type Sql } from "postgres";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import type { Adapter, Table } from "../adapter";
import { createPostgresAdapter } from "../postgres-core/adapter";
import { createPostgresJSExecutor } from "./index";

type PrismaDevServer = Awaited<ReturnType<typeof startPrismaDevServer>>;

/**
 * PRS-1212: a date or timestamp saved from Studio must reach Postgres exactly
 * as typed. The process running Studio's server must not change it, whatever
 * timezone that process runs in. Node applies a new `process.env.TZ` at once,
 * so each block below runs Studio's save path in a different zone.
 */
const STUDIO_PROCESS_TIMEZONES = ["Africa/Johannesburg", "America/New_York"];

describe("postgresjs saves dates and timestamps exactly as typed (ppg-dev)", () => {
  let prismaDevServer: PrismaDevServer;
  let client: Sql;
  let adapter: Adapter;
  let table: Table;
  const originalTimezone = process.env.TZ;

  /**
   * ppg-dev runs a single database session, and a connection that has just
   * had a query rejected can answer the next queries out of step (seen with
   * plain postgres.js, no Studio code). So every test saves through its own
   * connection and reads back through a fresh one.
   */
  async function withFreshClient<T>(run: (sql: Sql) => Promise<T>) {
    const sql = postgres(prismaDevServer.database.connectionString, {
      max: 1,
    });

    try {
      return await run(sql);
    } finally {
      await sql.end();
    }
  }

  beforeAll(async () => {
    prismaDevServer = await startPrismaDevServer({
      name: `studio-temporal-writes-${process.pid}`,
    });

    table = await withFreshClient(async (sql) => {
      await sql.unsafe(`
        create table "public"."events" (
          id integer primary key,
          day date,
          starts_at timestamp,
          starts_at_tz timestamptz,
          day_list date[],
          starts_at_list timestamp[]
        );
      `);

      const [introspectionError, introspection] = await createPostgresAdapter({
        executor: createPostgresJSExecutor(sql),
      }).introspect({});

      if (introspectionError) {
        throw introspectionError;
      }

      return introspection.schemas.public!.tables.events!;
    });
  }, 60_000);

  afterAll(async () => {
    process.env.TZ = originalTimezone;
    await prismaDevServer?.close();
  });

  beforeEach(async () => {
    // The session is shared, so reset the zone that one test below changes.
    await withFreshClient(async (sql) => {
      await sql.unsafe(`set time zone 'UTC'`);
      await sql.unsafe(`delete from "public"."events"`);
      await sql.unsafe(`
        insert into "public"."events" (id, day, starts_at, starts_at_tz)
        values (1, '2000-01-01', '2000-01-01 00:00:00', '2000-01-01 00:00:00+00')
      `);
    });

    client = postgres(prismaDevServer.database.connectionString, { max: 1 });
    adapter = createPostgresAdapter({
      executor: createPostgresJSExecutor(client),
    });
  });

  afterEach(async () => {
    await client?.end();
  });

  async function readStored(id = 1) {
    const [row] = await withFreshClient((sql) =>
      sql.unsafe<{ day: string; starts_at: string; starts_at_tz: string }[]>(
        `select day::text as day, starts_at::text as starts_at, starts_at_tz::text as starts_at_tz
         from "public"."events" where id = $1`,
        [id],
      ),
    );

    return row!;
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

      it("stores a summer-time timestamp as typed", async () => {
        expect(await save({ starts_at: "2026-07-15 10:00:00" })).toBeNull();
        expect((await readStored()).starts_at).toBe("2026-07-15 10:00:00");
      });

      it("stores a winter-time timestamp as typed", async () => {
        expect(await save({ starts_at: "2026-01-15 10:00:00" })).toBeNull();
        expect((await readStored()).starts_at).toBe("2026-01-15 10:00:00");
      });

      it("stores a timestamptz with an offset as that moment", async () => {
        expect(
          await save({ starts_at_tz: "2026-07-15 10:00:00+02:00" }),
        ).toBeNull();
        expect((await readStored()).starts_at_tz).toBe(
          "2026-07-15 08:00:00+00",
        );
      });

      it("reads a timestamptz without an offset in the database session's zone, not the server's", async () => {
        await client.unsafe("set time zone 'Asia/Tokyo'");

        expect(await save({ starts_at_tz: "2026-07-15 10:00:00" })).toBeNull();

        // 10:00 in Tokyo is 01:00 UTC. Compared as a moment, so the reading
        // session's zone doesn't matter.
        const [epochRow] = await withFreshClient((sql) =>
          sql.unsafe<{ epoch: string }[]>(
            `select extract(epoch from starts_at_tz)::bigint::text as epoch
             from "public"."events" where id = 1`,
          ),
        );
        expect(Number(epochRow!.epoch) * 1000).toBe(
          Date.UTC(2026, 6, 15, 1, 0, 0),
        );
      });

      it("stores a date as typed", async () => {
        expect(await save({ day: "2026-03-04" })).toBeNull();
        expect((await readStored()).day).toBe("2026-03-04");
      });

      it("rejects 30 February instead of storing 2 March", async () => {
        expect(await save({ day: "2026-02-30" })).toBeInstanceOf(Error);
        expect((await readStored()).day).toBe("2000-01-01");
      });

      // Passes on the old serializer too: a JS Date can't read month 13, so it
      // was already passed through (PRS-1249). Kept to guard that path.
      it("rejects month 13 instead of rolling it over", async () => {
        expect(await save({ day: "2026-13-01" })).toBeInstanceOf(Error);
        expect((await readStored()).day).toBe("2000-01-01");
      });

      it("does not read a slash date through JavaScript's month/day rules", async () => {
        // Postgres's own DateStyle decides; JavaScript must not convert it
        // first (which also shifted it by a day east of UTC).
        expect(await save({ day: "04/03/2026" })).toBeNull();
        const [expectedRow] = await withFreshClient((sql) =>
          sql.unsafe<{ expected: string }[]>(
            "select '04/03/2026'::date::text as expected",
          ),
        );
        expect((await readStored()).day).toBe(expectedRow!.expected);
      });

      it("stores date[] and timestamp[] items as typed, and rejects an impossible one", async () => {
        expect(
          await save({
            day_list: ["2026-03-04"],
            starts_at_list: ["2026-07-15 10:00:00"],
          }),
        ).toBeNull();

        const [stored] = await withFreshClient((sql) =>
          sql.unsafe<{ day_list: string; starts_at_list: string }[]>(
            `select day_list::text as day_list, starts_at_list::text as starts_at_list
             from "public"."events" where id = 1`,
          ),
        );
        expect(stored).toEqual({
          day_list: "{2026-03-04}",
          starts_at_list: '{"2026-07-15 10:00:00"}',
        });

        expect(await save({ day_list: ["2026-02-30"] })).toBeInstanceOf(Error);
      });

      it("inserts a new row exactly as typed", async () => {
        const [error] = await adapter.insert(
          {
            rows: [
              {
                day: "2026-03-04",
                id: 2,
                starts_at: "2026-07-15 10:00:00",
                starts_at_tz: "2026-07-15 10:00:00+02:00",
              },
            ],
            table,
          },
          {},
        );

        expect(error).toBeNull();

        const row = await readStored(2);

        expect(row).toEqual({
          day: "2026-03-04",
          starts_at: "2026-07-15 10:00:00",
          starts_at_tz: "2026-07-15 08:00:00+00",
        });
      });

      it("still converts a real JavaScript Date parameter", async () => {
        const executor = createPostgresJSExecutor(client);
        const [error] = await executor.execute({
          parameters: [new Date("2026-07-15T10:00:00.000Z")],
          sql: `update "public"."events" set starts_at_tz = $1 where id = 1`,
        });

        expect(error).toBeNull();
        expect((await readStored()).starts_at_tz).toBe(
          "2026-07-15 10:00:00+00",
        );
      });
    },
  );
});
