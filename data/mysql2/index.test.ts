import { format } from "mysql2";
import type { Pool } from "mysql2/promise";
import { describe, expect, it } from "vitest";

import type { Query } from "../query";
import { createMySQL2Executor } from "./index";

/**
 * A pool that records the SQL a MySQL server would receive. Like mysql2, it
 * fills `?` placeholders on the client with mysql2's own `format()` before
 * sending the statement.
 */
function createRecordingPool() {
  const received: string[] = [];

  // mysql2's promise API turns a formatting error into a rejected promise.
  const query = (sql: string, values?: unknown[]) => {
    try {
      received.push(format(sql, (values ?? []) as never));
    } catch (error: unknown) {
      return Promise.reject(error as Error);
    }

    return Promise.resolve([[], []]);
  };

  const connection = {
    beginTransaction: () => Promise.resolve(),
    commit: () => Promise.resolve(),
    query,
    release: () => undefined,
    rollback: () => Promise.resolve(),
  };

  const pool = {
    format: (sql: string, values?: unknown[]) =>
      format(sql, (values ?? []) as never),
    getConnection: () => Promise.resolve(connection),
    query,
  };

  return { pool: pool as unknown as Pool, received };
}

type Path =
  | "execute"
  | "execute with abort signal"
  | "sequence"
  | "transaction";

const PATHS: Path[] = [
  "execute",
  "execute with abort signal",
  "sequence",
  "transaction",
];

async function run(path: Path, query: Query<unknown>): Promise<string> {
  const { pool, received } = createRecordingPool();
  const executor = createMySQL2Executor(pool);

  if (path === "execute") {
    const [error] = await executor.execute(query);
    expect(error).toBeNull();
  } else if (path === "execute with abort signal") {
    const [error] = await executor.execute(query, {
      abortSignal: new AbortController().signal,
    });
    expect(error).toBeNull();
  } else if (path === "sequence") {
    const [[error]] = await executor.executeSequence([query, query]);
    expect(error).toBeNull();
  } else {
    const [error] = await executor.executeTransaction!([query]);
    expect(error).toBeNull();
  }

  expect(new Set(received).size).toBe(1);

  return received[0]!;
}

function query(sql: string, parameters: unknown[]): Query<unknown> {
  return { parameters, sql } as Query<unknown>;
}

describe.each(PATHS)("mysql2 executor (%s)", (path) => {
  it.each([
    ["a?b", "select `a?b` from `t` where `id` = 'x`y'"],
    ["it's", "select `it's` from `t` where `id` = 'x`y'"],
    ["c -- d", "select `c -- d` from `t` where `id` = 'x`y'"],
    ["e # f", "select `e # f` from `t` where `id` = 'x`y'"],
    ["g /* h", "select `g /* h` from `t` where `id` = 'x`y'"],
    ['say "hi', "select `say \"hi` from `t` where `id` = 'x`y'"],
    ["a``?", "select `a``?` from `t` where `id` = 'x`y'"],
  ])("leaves column name %# as written", async (name, expected) => {
    const sent = await run(
      path,
      query(`select \`${name}\` from \`t\` where \`id\` = ?`, ["x`y"]),
    );

    expect(sent).toBe(expected);
  });

  it("fills every placeholder after such column names, in order", async () => {
    const sent = await run(
      path,
      query(
        "update `t` set `a?b` = ?, `it's` = ?, `c -- d` = ? where `e # f` = ? and `g /* h` = ?",
        [1, "two", null, true, "five"],
      ),
    );

    expect(sent).toBe(
      "update `t` set `a?b` = 1, `it's` = 'two', `c -- d` = NULL where `e # f` = true and `g /* h` = 'five'",
    );
  });

  it("leaves placeholders in strings and comments alone", async () => {
    const sent = await run(
      path,
      query(
        "select '?', 'it''s ?', 'a\\'?', \"?\", ? -- ?\n, ? # ?\n, /* ? */ ?",
        [1, 2, 3],
      ),
    );

    expect(sent).toBe(
      "select '?', 'it''s ?', 'a\\'?', \"?\", 1 -- ?\n, 2 # ?\n, /* ? */ 3",
    );
  });

  it("starts line comments where MySQL does", async () => {
    expect(await run(path, query("select 2--?", [1]))).toBe("select 2--1");
    expect(await run(path, query("select ? --\x7f ?\n, ?", [1, 2]))).toBe(
      "select 1 --\x7f ?\n, 2",
    );
  });

  it("escapes values exactly like mysql2 does", async () => {
    const values = [
      'it\'s a \\ "quote" \n\0',
      42,
      -1.5,
      12345678901234567890n,
      null,
      undefined,
      false,
      new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 6)),
      Buffer.from("cafe", "hex"),
      new Uint8Array([1, 2]),
      { key: "value" },
      ["a", 1],
    ];
    const sql = `insert into \`t\` values (${values.map(() => "?").join(", ")})`;

    expect(await run(path, query(sql, values))).toBe(format(sql, values));
  });

  it("fills name placeholders as mysql2 does", async () => {
    const sql = "select ?? from ??? where `a` = ?";
    const values = ["col`umn", "x"];

    expect(await run(path, query(sql, values))).toBe(format(sql, values));
  });

  it("leaves extra placeholders unfilled, as mysql2 does", async () => {
    const sql = "select ? , ?";

    expect(await run(path, query(sql, [1]))).toBe(format(sql, [1]));
  });

  it("sends a query without parameters unchanged", async () => {
    const sql = "select '?', `a?b` from `t` where x = ?";

    expect(await run(path, query(sql, []))).toBe(sql);
  });
});

describe("mysql2 executor sequence", () => {
  it("keeps the first result when the second statement's values can't be formatted", async () => {
    const { pool } = createRecordingPool();
    const executor = createMySQL2Executor(pool);
    const unformattable = {
      toSqlString: () => {
        throw new Error("cannot format");
      },
    };

    const [first, second] = await executor.executeSequence([
      query("select 1", []),
      query("select ?", [unformattable]),
    ]);

    expect(first).toEqual([null, []]);
    expect(second?.[0]).toBeInstanceOf(Error);
    expect((second?.[0] as Error).message).toBe("cannot format");
  });
});
