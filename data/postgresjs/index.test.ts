import type { Sql } from "postgres";
import { describe, expect, it, vi } from "vitest";

import { createPostgresJSExecutor } from "./index";

function createPostgresJsMock(args?: {
  beginImpl?: (
    callback: (tx: {
      unsafe: (sql: string, parameters?: unknown) => Promise<unknown>;
    }) => unknown,
  ) => Promise<unknown>;
}): {
  begin: ReturnType<typeof vi.fn>;
  postgresjs: Sql;
  reserve: ReturnType<typeof vi.fn>;
  unsafe: ReturnType<typeof vi.fn>;
} {
  const beginImpl =
    args?.beginImpl ??
    (async (
      callback: (tx: {
        unsafe: (sql: string, parameters?: unknown) => Promise<unknown>;
      }) => unknown,
    ) => {
      await callback({
        unsafe: vi.fn().mockResolvedValue([]),
      });
    });

  const begin = vi.fn(beginImpl);
  const reserve = vi.fn();
  const unsafe = vi.fn();

  return {
    begin,
    postgresjs: {
      begin,
      options: createPostgresJsDefaultTemporalOptions(),
      reserve,
      unsafe,
    } as unknown as Sql,
    reserve,
    unsafe,
  };
}

// Mirrors postgres.js's built-in `date` type, which parses date, timestamp and
// timestamptz text with `new Date(text)` and serializes parameters of those
// types with `new Date(value).toISOString()`.
function createPostgresJsDefaultTemporalOptions(): Pick<
  Sql["options"],
  "parsers" | "serializers"
> {
  const parseDate = (text: string) => new Date(text);
  const serializeDate = (value: unknown) =>
    (value instanceof Date ? value : new Date(value as string)).toISOString();

  return {
    parsers: { 1082: parseDate, 1114: parseDate, 1184: parseDate },
    serializers: {
      1082: serializeDate,
      1114: serializeDate,
      1184: serializeDate,
    },
  };
}

describe("postgresjs executor", () => {
  it("keeps temporal text that a JS Date cannot represent instead of producing an Invalid Date", () => {
    const { postgresjs } = createPostgresJsMock();

    createPostgresJSExecutor(postgresjs);

    const { parsers } = postgresjs.options;

    for (const oid of [1082, 1114, 1184]) {
      expect(parsers[oid]?.("infinity")).toBe("infinity");
      expect(parsers[oid]?.("-infinity")).toBe("-infinity");
    }

    expect(parsers[1114]?.("2000-01-01 00:00:00 BC")).toBe(
      "2000-01-01 00:00:00 BC",
    );
    expect(parsers[1082]?.("2026-11-28")).toEqual(new Date("2026-11-28"));
  });

  it("canonicalizes timestamp text without losing fractional digits", () => {
    const { postgresjs } = createPostgresJsMock();

    createPostgresJSExecutor(postgresjs);

    const { parsers } = postgresjs.options;

    expect(parsers[1114]?.("2026-12-07 09:15:30.123456")).toBe(
      "2026-12-07T09:15:30.123456Z",
    );
    expect(parsers[1114]?.("2026-12-07 09:15:30.1")).toBe(
      "2026-12-07T09:15:30.1Z",
    );
    expect(parsers[1114]?.("2026-11-28 09:30:00")).toBe("2026-11-28T09:30:00Z");
    // Postgres prints years below 1000 zero-padded; the canonical form must
    // not round-trip them through `Date`, which turns 0-99 into 1900-1999.
    expect(parsers[1114]?.("0027-05-05 10:00:00")).toBe("0027-05-05T10:00:00Z");
  });

  it("canonicalizes timestamptz text into its exact UTC instant", () => {
    const { postgresjs } = createPostgresJsMock();

    createPostgresJSExecutor(postgresjs);

    const { parsers } = postgresjs.options;

    expect(parsers[1184]?.("2026-11-28 09:30:00+00")).toBe(
      "2026-11-28T09:30:00Z",
    );
    expect(parsers[1184]?.("2026-03-29 01:59:59.999999+01")).toBe(
      "2026-03-29T00:59:59.999999Z",
    );
    expect(parsers[1184]?.("2026-03-29 01:59:59.999999+05:45")).toBe(
      "2026-03-28T20:14:59.999999Z",
    );
    expect(parsers[1184]?.("2026-03-29 01:59:59.999999-05")).toBe(
      "2026-03-29T06:59:59.999999Z",
    );
    expect(parsers[1184]?.("0027-05-05 10:00:00+01")).toBe(
      "0027-05-05T09:00:00Z",
    );
    // The UTC instant falls in year 0, still within the four-digit range.
    expect(parsers[1184]?.("0001-01-01 00:30:00+01")).toBe(
      "0000-12-31T23:30:00Z",
    );
    // Converting to UTC would expand the year to +100000, and toISOString's
    // expanded-year format would be mangled by the fixed-width slicing.
    expect(parsers[1184]?.("9999-12-31 23:30:00.123456-01")).toBe(
      "9999-12-31 23:30:00.123456-01",
    );
  });

  it("sends temporal text that a JS Date cannot represent to Postgres unchanged", () => {
    const { postgresjs } = createPostgresJsMock();

    createPostgresJSExecutor(postgresjs);

    const { serializers } = postgresjs.options;

    for (const oid of [1082, 1114, 1184]) {
      expect(serializers[oid]?.("infinity")).toBe("infinity");
      expect(serializers[oid]?.("-infinity")).toBe("-infinity");
    }

    expect(serializers[1082]?.("2000-01-01 BC")).toBe("2000-01-01 BC");
    expect(serializers[1114]?.(new Date("2026-11-28T09:30:00.000Z"))).toBe(
      "2026-11-28T09:30:00.000Z",
    );
  });

  it("sends strings bound as timestamp values to Postgres unchanged", () => {
    const { postgresjs } = createPostgresJsMock();

    createPostgresJSExecutor(postgresjs);

    const { serializers } = postgresjs.options;

    // postgres.js learns a bound parameter's type from the server and
    // serializes strings of temporal types with `new Date(value).toISOString()`,
    // which silently truncates microseconds. They must travel as text instead
    // so a displayed value round-trips byte-for-byte.
    for (const oid of [1114, 1184]) {
      expect(serializers[oid]?.("2026-12-07T09:15:30.123456Z")).toBe(
        "2026-12-07T09:15:30.123456Z",
      );
      expect(serializers[oid]?.("2026-03-29 01:59:59.999999+01")).toBe(
        "2026-03-29 01:59:59.999999+01",
      );
    }
  });

  it("wraps the temporal parsers and serializers only once when several executors share a client", () => {
    const { postgresjs } = createPostgresJsMock();

    createPostgresJSExecutor(postgresjs);
    const wrappedParser = postgresjs.options.parsers[1114];
    const wrappedSerializer = postgresjs.options.serializers[1114];
    createPostgresJSExecutor(postgresjs);

    expect(postgresjs.options.parsers[1114]).toBe(wrappedParser);
    expect(postgresjs.options.serializers[1114]).toBe(wrappedSerializer);
  });

  it("passes infinite temporal text through result normalization unchanged", async () => {
    const { postgresjs, unsafe } = createPostgresJsMock();
    const result = Object.assign(
      [
        {
          date_col: "-infinity",
          timestamp_col: "infinity",
          timestamp_list_col: ["infinity", new Date("2026-11-28T09:30:00")],
          timestamptz_col: "-infinity",
        },
      ],
      {
        columns: [
          { name: "date_col", type: 1082 },
          { name: "timestamp_col", type: 1114 },
          { name: "timestamp_list_col", type: 1115 },
          { name: "timestamptz_col", type: 1184 },
        ],
      },
    );

    unsafe.mockResolvedValue(result);

    const executor = createPostgresJSExecutor(postgresjs);
    const [error, rows] = await executor.execute({
      parameters: [],
      sql: "select 1",
    });

    expect(error).toBeNull();
    expect(rows?.[0]).toEqual({
      date_col: "-infinity",
      timestamp_col: "infinity",
      timestamp_list_col: ["infinity", new Date("2026-11-28T09:30:00")],
      timestamptz_col: "-infinity",
    });
  });

  it("normalizes date columns from wall-clock Date values and leaves timestamp strings alone", async () => {
    // Simulates a host ahead of UTC, where the local calendar date of the
    // instant differs from the UTC date. Stored date values must keep their
    // wall-clock fields.
    class SimulatedLocalDateValue extends Date {
      override getDate() {
        return 1;
      }

      override getFullYear() {
        return 2025;
      }

      override getMonth() {
        return 0;
      }
    }

    const { postgresjs, unsafe } = createPostgresJsMock();
    const result = Object.assign(
      [
        {
          date_col: new SimulatedLocalDateValue("2024-12-31T18:00:00.000Z"),
          id: 1,
          timestamp_col: "2025-01-01T00:00:00.000Z",
          timestamp_list_col: ["2025-01-01T00:00:00.000Z"],
          timestamptz_col: "2025-01-01T01:00:00.000Z",
        },
      ],
      {
        columns: [
          { name: "id", type: 23 },
          { name: "date_col", type: 1082 },
          { name: "timestamp_col", type: 1114 },
          { name: "timestamp_list_col", type: 1115 },
          { name: "timestamptz_col", type: 1184 },
        ],
      },
    );

    unsafe.mockResolvedValue(result);

    const executor = createPostgresJSExecutor(postgresjs);
    const [error, rows] = await executor.execute({
      parameters: [],
      sql: "select 1",
    });

    expect(error).toBeNull();
    expect(rows?.[0]).toEqual({
      date_col: "2025-01-01",
      id: 1,
      timestamp_col: "2025-01-01T00:00:00.000Z",
      timestamp_list_col: ["2025-01-01T00:00:00.000Z"],
      timestamptz_col: "2025-01-01T01:00:00.000Z",
    });
  });

  it("executes queries with a transaction-local search path when schema is provided", async () => {
    const result = [{ id: 1 }];
    const txUnsafe = vi.fn((sql: string) => {
      if (sql.startsWith("select set_config")) {
        return Promise.resolve([]);
      }

      return Promise.resolve(result);
    });
    const { begin, postgresjs, unsafe } = createPostgresJsMock({
      beginImpl: (callback) => Promise.resolve(callback({ unsafe: txUnsafe })),
    });
    const executor = createPostgresJSExecutor(postgresjs);

    const [error, rows] = await executor.execute(
      {
        parameters: [],
        sql: "select * from order_items",
      },
      {
        schema: "test_app",
      },
    );

    expect(error).toBeNull();
    expect(rows).toEqual(result);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(unsafe).not.toHaveBeenCalled();
    expect(txUnsafe).toHaveBeenNthCalledWith(
      1,
      "select set_config('search_path', $1, true)",
      ['"test_app", public'],
    );
    expect(txUnsafe).toHaveBeenNthCalledWith(
      2,
      "select * from order_items",
      [],
    );
  });

  it("returns validation diagnostics without touching the database for invalid SQL", async () => {
    const { begin, postgresjs } = createPostgresJsMock();
    const executor = createPostgresJSExecutor(postgresjs);

    if (!executor.lintSql) {
      throw new Error("Expected postgresjs executor to expose lintSql");
    }

    const [error, result] = await executor.lintSql({ sql: "   " });

    expect(error).toBeNull();
    expect(result?.diagnostics).toEqual([
      expect.objectContaining({
        message: "Type a SQL statement to lint.",
        severity: "info",
      }),
    ]);
    expect(begin).not.toHaveBeenCalled();
  });

  it("runs lint query with transaction-local timeouts and returns no diagnostics on success", async () => {
    const txUnsafe = vi.fn().mockResolvedValue([]);
    const { postgresjs } = createPostgresJsMock({
      beginImpl: async (callback) => {
        await callback({ unsafe: txUnsafe });
      },
    });
    const executor = createPostgresJSExecutor(postgresjs);

    if (!executor.lintSql) {
      throw new Error("Expected postgresjs executor to expose lintSql");
    }

    const [error, result] = await executor.lintSql({ sql: "select 1;" });

    expect(error).toBeNull();
    expect(result?.diagnostics).toEqual([]);
    expect(txUnsafe).toHaveBeenCalledWith(
      "set local statement_timeout = '1000ms'",
    );
    expect(txUnsafe).toHaveBeenCalledWith("set local lock_timeout = '100ms'");
    expect(txUnsafe).toHaveBeenCalledWith(
      "set local idle_in_transaction_session_timeout = '1000ms'",
    );
    expect(txUnsafe).toHaveBeenCalledWith("EXPLAIN (FORMAT JSON) select 1");
  });

  it("runs lint query with selected schema search path", async () => {
    const txUnsafe = vi.fn().mockResolvedValue([]);
    const { postgresjs } = createPostgresJsMock({
      beginImpl: async (callback) => {
        await callback({ unsafe: txUnsafe });
      },
    });
    const executor = createPostgresJSExecutor(postgresjs);

    if (!executor.lintSql) {
      throw new Error("Expected postgresjs executor to expose lintSql");
    }

    const [error, result] = await executor.lintSql({
      schema: "test_app",
      sql: "select * from order_items;",
    });

    expect(error).toBeNull();
    expect(result?.diagnostics).toEqual([]);
    expect(txUnsafe).toHaveBeenCalledWith(
      "select set_config('search_path', $1, true)",
      ['"test_app", public'],
    );
    expect(txUnsafe).toHaveBeenCalledWith(
      "EXPLAIN (FORMAT JSON) select * from order_items",
    );
  });

  it("maps postgres errors to lint diagnostics", async () => {
    const txUnsafe = vi.fn((sql: string) => {
      if (sql.startsWith("EXPLAIN")) {
        const error = new Error(
          'relation "public.missing_table" does not exist',
        ) as Error & {
          code?: string;
        };
        error.code = "42P01";
        return Promise.reject(error);
      }

      return Promise.resolve([]);
    });
    const { postgresjs } = createPostgresJsMock({
      beginImpl: async (callback) => {
        await callback({ unsafe: txUnsafe });
      },
    });
    const executor = createPostgresJSExecutor(postgresjs);

    if (!executor.lintSql) {
      throw new Error("Expected postgresjs executor to expose lintSql");
    }

    const [error, result] = await executor.lintSql({
      sql: "select * from public.missing_table",
    });

    expect(error).toBeNull();
    expect(result?.diagnostics).toEqual([
      expect.objectContaining({
        code: "42P01",
        message: 'relation "public.missing_table" does not exist',
        severity: "error",
      }),
    ]);
  });

  it("maps postgres positions from the EXPLAIN query back to the editor SQL", async () => {
    const sql = "-- recent orders\nselect * from orders o where o.paid = true";
    const statement = sql.slice(sql.indexOf("select"));
    const txUnsafe = vi.fn((query: string) => {
      if (query.startsWith("EXPLAIN")) {
        const error = new Error('relation "orders" does not exist') as Error & {
          code?: string;
          position?: string;
        };
        error.code = "42P01";
        // Postgres counts the position within the EXPLAIN query it received.
        error.position = String(query.indexOf("orders") + 1);
        return Promise.reject(error);
      }

      return Promise.resolve([]);
    });
    const { postgresjs } = createPostgresJsMock({
      beginImpl: async (callback) => {
        await callback({ unsafe: txUnsafe });
      },
    });
    const executor = createPostgresJSExecutor(postgresjs);

    if (!executor.lintSql) {
      throw new Error("Expected postgresjs executor to expose lintSql");
    }

    const [error, result] = await executor.lintSql({ sql });
    const relationFrom = sql.indexOf("orders", sql.indexOf("from"));

    expect(error).toBeNull();
    expect(txUnsafe).toHaveBeenCalledWith(`EXPLAIN (FORMAT JSON) ${statement}`);
    expect(result?.diagnostics).toEqual([
      expect.objectContaining({
        code: "42P01",
        from: relationFrom,
        to: relationFrom + "orders".length,
      }),
    ]);
  });

  it("lints multiple statements and maps error offsets to full SQL", async () => {
    const txUnsafe = vi.fn((sql: string) => {
      if (sql.includes("all_data_typesfail")) {
        const error = new Error(
          'relation "public.all_data_typesfail" does not exist',
        ) as Error & { code?: string };
        error.code = "42P01";
        return Promise.reject(error);
      }

      return Promise.resolve([]);
    });
    const { begin, postgresjs } = createPostgresJsMock({
      beginImpl: async (callback) => {
        await callback({ unsafe: txUnsafe });
      },
    });
    const executor = createPostgresJSExecutor(postgresjs);

    if (!executor.lintSql) {
      throw new Error("Expected postgresjs executor to expose lintSql");
    }

    const sql = "select 1;\nselect * from public.all_data_typesfail";
    const relationFrom = sql.indexOf("public.all_data_typesfail");
    const relationTo = relationFrom + "public.all_data_typesfail".length;
    const [error, result] = await executor.lintSql({ sql });

    expect(error).toBeNull();
    expect(begin).toHaveBeenCalledTimes(2);
    expect(result?.diagnostics).toEqual([
      expect.objectContaining({
        code: "42P01",
        from: relationFrom,
        message: 'relation "public.all_data_typesfail" does not exist',
        to: relationTo,
      }),
    ]);
  });
});
