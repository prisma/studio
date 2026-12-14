import { describe, expect, it } from "vitest";

import {
  countSqliteStatements,
  isTransactionControl,
} from "./sqlite-statements";

describe("countSqliteStatements", () => {
  it.each([
    ["", 0],
    ["  -- only a comment\n /* and another */ ", 0],
    [";;", 0],
    ["select 1", 1],
    ["select 1;", 1],
    ["select 1; -- trailing comment", 1],
    ["select 1; select 2", 2],
    ["select ';' as a", 1],
    ["select 'it''s; fine'", 1],
    ['select 1 as "a;b"', 1],
    ["select 1 as [a;b]", 1],
    ["select 1 as `a;b`", 1],
    ["select 1 -- ; select 2", 1],
    ["select 1 /* ; */", 1],
    // SQLite block comments do not nest: the first `*/` ends the comment.
    ["select 1 /* /* */ ; select 2", 2],
    // SQLite has no dollar-quoting: `$` is an identifier character.
    ["select 1 as x$$; select 2", 2],
    ["select $$;$$", 2],
    // Bind parameters are single tokens, including a TCL-style (...) suffix.
    ["select $a(b;c)", 1],
    ["select $a('); insert into log values(1) --'", 2],
    ["select :name, @name, $name, ?1, ?", 1],
    ["select :a::b; select 2", 2],
    // SQLite's whitespace is ASCII only: a non-breaking space doesn't end a
    // `$a(...)` suffix, so the quote and `;` after it belong to the parameter.
    ["select $a(\u00a0';) as p, 'x;y' as s", 1],
  ])("counts %j as %i statement(s)", (sql, expected) => {
    expect(countSqliteStatements(sql)).toBe(expected);
  });

  it("treats a trigger body as part of one CREATE TRIGGER statement", () => {
    const trigger = `create temp trigger log_insert after insert on t begin
      insert into log values (new.id);
      update counts set n = n + 1;
    end;`;

    expect(countSqliteStatements(trigger)).toBe(1);
    expect(countSqliteStatements(`${trigger} select 1`)).toBe(2);
    expect(
      countSqliteStatements(
        "explain create trigger tr after insert on t begin select 1; end",
      ),
    ).toBe(1);
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
    "reads %s as a plain identifier, not an Object.prototype member",
    (name) => {
      expect(countSqliteStatements(`select 1 as ${name};`)).toBe(1);
      expect(countSqliteStatements(`select ${name} from t; select 2`)).toBe(2);
    },
  );

  it("does not treat a column named trigger or end as a trigger", () => {
    expect(countSqliteStatements('select "trigger"; select end from t')).toBe(
      2,
    );
    expect(
      countSqliteStatements("create table trigger_log(end); select 1"),
    ).toBe(2);
  });
});

describe("countSqliteStatements on hostile input", () => {
  it("reads a long run of colons in linear time", () => {
    const started = performance.now();

    expect(countSqliteStatements(":".repeat(40_000))).toBe(1);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("isTransactionControl", () => {
  it.each([
    ["begin", true],
    ["COMMIT", true],
    ["  end transaction", true],
    ["rollback to savepoint a", true],
    ["savepoint a", true],
    ["release a", true],
    [";commit", true],
    ["; ;  /* first */ ;\n-- then\nCOMMIT", true],
    ["/* a */ /* b */ commit", true],
    ["select 1", false],
    ["insert into t values (1)", false],
    ["/* commit */ select 1", false],
    ["-- commit\nselect 1", false],
    ["select 'commit'", false],
    ["committed_at", false],
  ])("%j -> %s", (sql, expected) => {
    expect(isTransactionControl(sql)).toBe(expected);
  });

  it("scans many leading comments in linear time", () => {
    const started = performance.now();

    expect(isTransactionControl(`${"/*x*/".repeat(26)}select 1`)).toBe(false);
    expect(isTransactionControl(`${"/*x*/".repeat(26)}commit`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
