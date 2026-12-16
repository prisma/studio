import { describe, expect, it, vi } from "vitest";

import type { Executor } from "../executor";
import {
  createLintDiagnosticsFromSQLiteError,
  lintSQLiteWithExplainFallback,
} from "./sql-lint";

describe("sqlite-core/sql-lint", () => {
  it("maps missing-table diagnostics to token ranges", () => {
    const sql = "select * from main.missing_table";
    const diagnostics = createLintDiagnosticsFromSQLiteError({
      error: new Error("no such table: main.missing_table"),
      sql,
    });

    expect(diagnostics).toEqual([
      {
        code: undefined,
        from: sql.indexOf("main.missing_table"),
        message: "no such table: main.missing_table",
        severity: "error",
        source: "sqlite",
        to: sql.indexOf("main.missing_table") + "main.missing_table".length,
      },
    ]);
  });

  it("maps near-token syntax errors to token ranges", () => {
    const sql = "select * form organizations";
    const diagnostics = createLintDiagnosticsFromSQLiteError({
      error: new Error('near "form": syntax error'),
      sql,
    });

    expect(diagnostics).toEqual([
      {
        code: undefined,
        from: sql.indexOf("form"),
        message: 'near "form": syntax error',
        severity: "error",
        source: "sqlite",
        to: sql.indexOf("form") + "form".length,
      },
    ]);
  });

  it("returns validation diagnostics for invalid SQL without hitting the executor", async () => {
    const execute = vi.fn<Executor["execute"]>(() => {
      return Promise.resolve([null, [] as never]);
    });

    const [error, result] = await lintSQLiteWithExplainFallback(
      {
        execute,
      } as Executor,
      { sql: "   " },
      { abortSignal: new AbortController().signal },
    );

    expect(error).toBeNull();
    expect(result?.diagnostics).toEqual([
      expect.objectContaining({
        message: "Type a SQL statement to lint.",
        severity: "info",
      }),
    ]);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("sqlite-core/sql-lint end of input", () => {
  it.each(["incomplete input", "SQLITE_ERROR: incomplete input"])(
    "marks %j as a point at the end of the statement",
    (message) => {
      const sql = "select * from";
      const [diagnostic] = createLintDiagnosticsFromSQLiteError({
        error: new Error(message),
        positionOffset: 3,
        sql,
      });

      expect(diagnostic).toMatchObject({
        from: 3 + sql.length,
        to: 3 + sql.length,
      });
    },
  );

  it("does not read a name in another error as end of input", () => {
    const sql = "select * from x";
    const [diagnostic] = createLintDiagnosticsFromSQLiteError({
      error: new Error("no such table: incomplete input"),
      sql,
    });

    expect(diagnostic).not.toMatchObject({ from: sql.length, to: sql.length });
  });
});

describe("sqlite-core/sql-lint token ranges", () => {
  it("marks the missing table as a whole word, not inside a comment or longer name", () => {
    const sql =
      "-- orders report\nselect * from orders_archive join orders using (id)";
    const [diagnostic] = createLintDiagnosticsFromSQLiteError({
      error: new Error("no such table: orders"),
      sql,
    });
    const from = sql.lastIndexOf("orders");

    expect(diagnostic).toMatchObject({ from, to: from + "orders".length });
  });

  it("marks the table name when its qualifier is quoted", () => {
    const sql = 'select * from "main".missing_table';
    const [diagnostic] = createLintDiagnosticsFromSQLiteError({
      error: new Error("no such table: main.missing_table"),
      sql,
    });
    const from = sql.indexOf("missing_table");

    expect(diagnostic).toMatchObject({
      from,
      to: from + "missing_table".length,
    });
  });
});
