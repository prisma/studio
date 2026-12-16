import { DatabaseSync } from "node:sqlite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter } from "../adapter";
import { createNodeSQLiteExecutor } from "../node-sqlite";
import { createSQLiteAdapter } from "./adapter";

/**
 * Lints each query against a real SQLite database and checks where the
 * diagnostic lands, written as the query with the marked part between « and ».
 * `«»` with nothing between is a zero-width point.
 *
 * SQLite reports an unfinished statement as "incomplete input" with no
 * position, so it is marked at the end of the statement (PRS-1759).
 */
const CASES: Array<[name: string, sql: string, marked: string]> = [
  // End of input.
  ["end of input after FROM", "select * from ", "select * from«» "],
  [
    "end of input after WHERE",
    "select * from task where",
    "select * from task where«»",
  ],
  [
    "end of input in the first of two statements",
    "select * from;\nselect 1",
    "select * from«»;\nselect 1",
  ],
  [
    "end of input after an emoji on an earlier line",
    "select '😀' as x\nfrom task\nwhere",
    "select '😀' as x\nfrom task\nwhere«»",
  ],
  [
    "end of input after a trailing comment",
    "select * from -- note",
    "select * from -- note«»",
  ],
  ["end of input after UNION", "select 1 union", "select 1 union«»"],
  // A name that reads "incomplete input" is not an unfinished statement.
  [
    "a bracket-quoted name that reads incomplete input",
    "select 1 union [incomplete input]",
    "select 1 union «[incomplete input]»",
  ],
  // Cases that already landed correctly.
  [
    "two emoji before an unknown column",
    "select '😀😀' as x, nope from task",
    "select '😀😀' as x, «nope» from task",
  ],
  ["an unknown column", "select nope from task", "select «nope» from task"],
  ["an unknown table", "select * from nope", "select * from «nope»"],
  [
    "an error on line 3",
    "select id,\n  title\nfrom nope",
    "select id,\n  title\nfrom «nope»",
  ],
  [
    "a leading comment and blank lines",
    "-- note\n\n\n  select nope from task",
    "-- note\n\n\n  select «nope» from task",
  ],
  [
    "an error in the second statement",
    "select 1;\nselect nope from task",
    "select 1;\nselect «nope» from task",
  ],
  [
    "é before the error",
    "select 'é' as x, nope from task",
    "select 'é' as x, «nope» from task",
  ],
  [
    "日本語 before the error",
    "select '日本語' as x, nope from task",
    "select '日本語' as x, «nope» from task",
  ],
];

function mark(sql: string, range: { from: number; to: number }): string {
  return `${sql.slice(0, range.from)}«${sql.slice(range.from, range.to)}»${sql.slice(range.to)}`;
}

describe("sqlite sql lint positions against a real database", () => {
  let adapter: Adapter;
  let database: DatabaseSync;

  beforeAll(() => {
    database = new DatabaseSync(":memory:");
    database.exec(
      "create table task (id integer primary key, title text not null)",
    );
    adapter = createSQLiteAdapter({
      executor: createNodeSQLiteExecutor(database),
    });
  });

  afterAll(() => {
    database.close();
  });

  it.each(CASES)("marks %s", async (_name, sql, marked) => {
    const [error, result] = await adapter.sqlLint!(
      { schemaVersion: "v1", sql },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();
    expect(result?.diagnostics).toHaveLength(1);
    expect(mark(sql, result!.diagnostics[0]!)).toBe(marked);
  });
});
