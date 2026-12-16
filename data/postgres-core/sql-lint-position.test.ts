import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Adapter } from "../adapter";
import type { Executor } from "../executor";
import { createPGLiteExecutor } from "../pglite";
import { createPostgresAdapter } from "./adapter";

/**
 * Lints each query against a real Postgres (PGlite) and checks where the
 * diagnostic lands, written as the query with the marked part between « and ».
 * `«»` with nothing between is a zero-width point.
 *
 * Postgres reports a 1-based position in characters, and `length + 1` for
 * "syntax error at end of input" (PRS-1759).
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
    "end of input on the last line of a multi-line query",
    "select *\nfrom task\nwhere",
    "select *\nfrom task\nwhere«»",
  ],
  [
    // A trailing comment is part of the statement, and Postgres reports end
    // of input after it.
    "end of input after a trailing comment",
    "select * from -- note",
    "select * from -- note«»",
  ],
  // Characters outside the BMP before the error.
  [
    "two emoji before an unknown column",
    "select '😀😀' as x, nope from task",
    "select '😀😀' as x, «nope» from task",
  ],
  [
    "an emoji on an earlier line",
    "select '😀' as x,\n  '🎉🎉🎉' as y,\n  nope\nfrom task",
    "select '😀' as x,\n  '🎉🎉🎉' as y,\n  «nope»\nfrom task",
  ],
  [
    "a joined emoji sequence before the error",
    "select '👩‍👩‍👧' as x, nope from task",
    "select '👩‍👩‍👧' as x, «nope» from task",
  ],
  [
    "a lone surrogate before the error",
    "select '\uD83D' as x, nope from task",
    "select '\uD83D' as x, «nope» from task",
  ],
  [
    "an emoji before end of input",
    "select '😀' as x from task where",
    "select '😀' as x from task where«»",
  ],
  [
    "an emoji in a quoted unknown column",
    'select "😀" from task',
    'select «"😀"» from task',
  ],
  // Cases that already landed correctly.
  ["a mid-line syntax error", "select * form task", "select * «form» task"],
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
  ["an unterminated string", "select 'abc", "select «'»abc"],
];

function mark(sql: string, range: { from: number; to: number }): string {
  return `${sql.slice(0, range.from)}«${sql.slice(range.from, range.to)}»${sql.slice(range.to)}`;
}

describe("postgres sql lint positions against a real database", () => {
  let pglite: PGlite;
  let executorLintAdapter: Adapter;
  let explainFallbackAdapter: Adapter;

  beforeAll(async () => {
    pglite = new PGlite();
    await pglite.exec(
      "create table task (id int primary key, title text not null)",
    );

    const executor = createPGLiteExecutor(pglite);
    // Uses the executor's own lint (EXPLAIN (FORMAT JSON) prefix).
    executorLintAdapter = createPostgresAdapter({ executor });
    // No executor lint: the adapter falls back to an EXPLAIN prefix.
    const executeOnly: Executor = {
      execute: (query, options) => executor.execute(query, options),
    };
    explainFallbackAdapter = createPostgresAdapter({ executor: executeOnly });
    // Booting PGlite can take well over the default 10 s hook timeout when the
    // whole suite runs in parallel.
  }, 120_000);

  afterAll(async () => {
    await pglite.close();
  });

  describe.each([
    ["the executor's lint", () => executorLintAdapter],
    ["the EXPLAIN fallback", () => explainFallbackAdapter],
  ])("through %s", (_label, getAdapter) => {
    it.each(CASES)("marks %s", async (_name, sql, marked) => {
      const [error, result] = await getAdapter().sqlLint!(
        { schemaVersion: "v1", sql },
        { abortSignal: new AbortController().signal },
      );

      expect(error).toBeNull();
      expect(result?.diagnostics).toHaveLength(1);
      expect(mark(sql, result!.diagnostics[0]!)).toBe(marked);
    });
  });
});
