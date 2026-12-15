import { describe, expect, it } from "vitest";

import type { Table } from "../adapter";
import { mockIntrospect } from "./adapter";
import { getSelectQuery } from "./dml";

// Sorting by a column must work whatever its name holds. A space or a `.` in
// the name must not change what the sort refers to (PRS-1615). Rows coming
// back in order on a real server is covered in `column-names.test.ts`.
describe("mysql-core sorts by columns with any name", () => {
  const users = mockIntrospect().schemas.studio.tables.users;

  function tableWithColumn(name: string): Table {
    return {
      ...users,
      columns: { ...users.columns, [name]: { ...users.columns.name!, name } },
    };
  }

  it.each([
    ["first name", "order by `first name` desc"],
    ["a.b", "order by `a.b` desc"],
    ["back`tick name", "order by `back``tick name` desc"],
  ] as const)("orders by %j as one column", (column, orderBy) => {
    const query = getSelectQuery({
      pageIndex: 0,
      pageSize: 25,
      sortOrder: [{ column, direction: "desc" }],
      table: tableWithColumn(column),
    });

    expect(query.sql).toContain(orderBy);
  });
});
