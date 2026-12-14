import { describe, expect, it } from "vitest";

import { countSqliteStatements } from "./sqlite-statements";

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
