import { describe, expect, it } from "vitest";

import type { Column, FilterOperator, Table } from "../../data/adapter";
import {
  attachAiSourceToEditingFilter,
  createAppliedFilterFromEditing,
  createEditingColumnFilter,
  createEditingSqlFilter,
  type EditingSqlFilter,
  getEditingFilterIssue,
  getEditingFilterSyntaxIssue,
  getSupportedFilterOperatorsForColumn,
  mergeEditingFilterUiMetadata,
} from "./filter-utils";

function createColumn(args: {
  affinity?: string;
  format?: string;
  group: Column["datatype"]["group"];
  isArray?: boolean;
  name: string;
  options?: string[];
  typeName?: string;
}): Column {
  return {
    datatype: {
      affinity: args.affinity,
      format: args.format,
      group: args.group,
      isArray: args.isArray ?? false,
      isNative: true,
      name: args.typeName ?? args.name,
      options: args.options ?? [],
      schema: "pg_catalog",
    },
    defaultValue: null,
    fkColumn: null,
    fkSchema: null,
    fkTable: null,
    isAutoincrement: false,
    isComputed: false,
    isRequired: false,
    name: args.name,
    nullable: true,
    pkPosition: null,
    schema: "public",
    table: "users",
  };
}

function createTable(): Table {
  return {
    columns: {
      attachment: createColumn({
        group: "string",
        name: "attachment",
        typeName: "bytea",
      }),
      created_at: createColumn({
        group: "datetime",
        name: "created_at",
        typeName: "timestamptz",
      }),
      custom_opaque: createColumn({
        group: "raw",
        name: "custom_opaque",
        typeName: "ltree",
      }),
      custom_text: createColumn({
        group: "raw",
        name: "custom_text",
        typeName: "varchar2",
      }),
      enabled: createColumn({
        group: "boolean",
        name: "enabled",
        typeName: "bool",
      }),
      id: createColumn({
        group: "string",
        name: "id",
        typeName: "uuid",
      }),
      metadata: createColumn({
        group: "json",
        name: "metadata",
        typeName: "jsonb",
      }),
      nickname: createColumn({
        group: "string",
        name: "nickname",
        typeName: "text",
      }),
      regions: createColumn({
        group: "string",
        isArray: true,
        name: "regions",
        typeName: "text[]",
      }),
      role: createColumn({
        group: "enum",
        name: "role",
        options: ["admin", "member"],
        typeName: "role",
      }),
      score: createColumn({
        group: "numeric",
        name: "score",
        typeName: "int8",
      }),
      scores: createColumn({
        group: "numeric",
        isArray: true,
        name: "scores",
        typeName: "int8[]",
      }),
      start_time: createColumn({
        group: "time",
        name: "start_time",
        typeName: "time",
      }),
    },
    name: "users",
    schema: "public",
  };
}

function makeFilter(
  column: string,
  operator: FilterOperator | "",
  draftValue: string,
) {
  const filter = createEditingColumnFilter(column);

  filter.operator = operator;
  filter.draftValue = draftValue;
  filter.value = draftValue;

  return filter;
}

describe("filter syntax validation", () => {
  const table = createTable();

  it.each([
    [
      "nickname",
      ["=", "!=", "is", "is not", "like", "not like", "ilike", "not ilike"],
    ],
    [
      "custom_text",
      ["=", "!=", "is", "is not", "like", "not like", "ilike", "not ilike"],
    ],
    [
      "role",
      ["=", "!=", "is", "is not", "like", "not like", "ilike", "not ilike"],
    ],
    ["id", ["=", "!=", "is", "is not"]],
    ["attachment", ["=", "!=", "is", "is not"]],
    ["enabled", ["=", "!=", "is", "is not"]],
    ["score", ["=", "!=", ">", ">=", "<", "<=", "is", "is not"]],
    ["created_at", ["=", "!=", ">", ">=", "<", "<=", "is", "is not"]],
    ["start_time", ["=", "!=", ">", ">=", "<", "<=", "is", "is not"]],
    ["metadata", ["=", "!=", "is", "is not"]],
    [
      "regions",
      ["=", "!=", "is", "is not", "like", "not like", "ilike", "not ilike"],
    ],
    ["scores", ["=", "!=", "is", "is not"]],
    ["custom_opaque", ["=", "!=", "is", "is not"]],
  ] as const)(
    "exposes the correct operator set for %s",
    (columnName, expectedOperators) => {
      expect(
        getSupportedFilterOperatorsForColumn(table.columns[columnName]!),
      ).toEqual(expectedOperators);
    },
  );

  it.each([
    ["nickname", "like", "%abba%"],
    ["custom_text", "ilike", "%abba%"],
    ["role", "=", "admin"],
    ["role", "ilike", "%adm%"],
    ["id", "=", "4f9d4af6-3ce2-4f3d-b4e6-cf8d0f510d4a"],
    ["id", "=", "019d6991-4380-76ba-b4eb-35c36b72d7f2"],
    ["attachment", "!=", "0xDEADBEEF"],
    ["enabled", "=", "true"],
    ["score", ">", "12.5"],
    ["created_at", ">=", "2026-03-09T08:15:30.000Z"],
    ["start_time", "<", "09:15:30"],
    ["metadata", "=", '{"tier":"pro"}'],
    ["regions", "=", '["emea","apac"]'],
    ["regions", "like", "%emea%"],
    ["scores", "!=", "[1,2,3]"],
    ["custom_opaque", "=", "north.branch"],
    ["nickname", "is", "null"],
  ] as const)(
    "accepts relevant %s filters for %s",
    (columnName, operator, value) => {
      expect(
        getEditingFilterSyntaxIssue(
          makeFilter(columnName, operator, value),
          table.columns,
        ),
      ).toBeNull();
    },
  );

  it.each([
    ["nickname", ">", "abba"],
    ["custom_text", ">=", "abba"],
    ["role", "<", "admin"],
    ["id", "like", "%4f9d%"],
    ["attachment", "ilike", "%dead%"],
    ["enabled", ">", "true"],
    ["score", "ilike", "%12%"],
    ["created_at", "like", "%2026%"],
    ["start_time", "not like", "%09%"],
    ["metadata", "like", "%tier%"],
    ["regions", ">", '["emea"]'],
    ["scores", "ilike", "%1%"],
    ["custom_opaque", "<", "north.branch"],
  ] as const)(
    "rejects irrelevant %s filters for %s",
    (columnName, operator, value) => {
      expect(
        getEditingFilterSyntaxIssue(
          makeFilter(columnName, operator, value),
          table.columns,
        ),
      ).toEqual(
        expect.objectContaining({
          code: "invalid-operator-for-type",
        }),
      );
    },
  );

  it("uses the draft value for syntax validation instead of the coerced value", () => {
    const filter = createEditingColumnFilter("enabled");

    filter.operator = "=";
    filter.draftValue = "maybe";
    filter.value = false;

    expect(getEditingFilterSyntaxIssue(filter, table.columns)).toEqual(
      expect.objectContaining({
        code: "invalid-boolean",
      }),
    );
  });

  it("accepts SQL filters with a non-empty WHERE clause fragment", () => {
    const filter = createEditingSqlFilter(
      "WHERE lower(nickname) like '%abba%'",
    );

    expect(getEditingFilterSyntaxIssue(filter, table.columns)).toBeNull();
  });

  it("rejects empty SQL filters and SQL filters with internal statement separators", () => {
    expect(
      getEditingFilterSyntaxIssue(
        createEditingSqlFilter("WHERE"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "missing-sql",
      }),
    );

    expect(
      getEditingFilterSyntaxIssue(
        createEditingSqlFilter("nickname = 'abba'; select 1"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "invalid-sql-fragment",
      }),
    );
  });

  it("preserves valid SQL filters in the applied filter tree and omits invalid SQL drafts", () => {
    const appliedFilter = createAppliedFilterFromEditing(
      {
        after: "and",
        filters: [
          createEditingSqlFilter("WHERE lower(nickname) like '%abba%'"),
          createEditingSqlFilter("WHERE"),
        ],
        id: "editing",
        kind: "FilterGroup",
      },
      table.columns,
    );

    expect(appliedFilter).toEqual(
      expect.objectContaining({
        after: "and",
        filters: [
          expect.objectContaining({
            after: "and",
            kind: "SqlFilter",
            sql: "WHERE lower(nickname) like '%abba%'",
          }),
        ],
        id: "editing",
        kind: "FilterGroup",
      }),
    );
  });

  it("preserves SQL filters with async lint warnings in the applied tree and strips lint metadata", () => {
    const appliedFilter = createAppliedFilterFromEditing(
      {
        after: "and",
        filters: [
          {
            ...createEditingSqlFilter("WHERE lower(nickname) like '%abba%'"),
            lint: {
              issue: null,
              requestKey: "schema-v1::abba",
              status: "valid",
            },
          },
          {
            ...createEditingSqlFilter("WHERE lower(nickname) like ('%abba%'"),
            lint: {
              issue: {
                code: "sql-lint-error",
                message: 'syntax error at or near "("',
              },
              requestKey: "schema-v1::broken",
              status: "invalid",
            },
          },
        ],
        id: "editing",
        kind: "FilterGroup",
      },
      table.columns,
    );

    expect(appliedFilter.filters).toHaveLength(2);

    for (const [index, appliedSqlFilter] of appliedFilter.filters.entries()) {
      if (appliedSqlFilter.kind !== "SqlFilter") {
        throw new Error(`Expected SQL filter at index ${index}`);
      }

      expect(Object.hasOwn(appliedSqlFilter, "lint")).toBe(false);
    }

    expect(appliedFilter.filters[0]).toEqual(
      expect.objectContaining({
        sql: "WHERE lower(nickname) like '%abba%'",
      }),
    );
    expect(appliedFilter.filters[1]).toEqual(
      expect.objectContaining({
        sql: "WHERE lower(nickname) like ('%abba%'",
      }),
    );
  });

  it("surfaces async SQL lint failures as filter issues after synchronous syntax passes", () => {
    const filter: EditingSqlFilter = {
      ...createEditingSqlFilter("WHERE lower(nickname) like ('%abba%'"),
      lint: {
        issue: {
          code: "sql-lint-error",
          message: 'syntax error at or near "("',
        },
        requestKey: "schema-v1::broken",
        status: "invalid" as const,
      },
    };

    expect(getEditingFilterSyntaxIssue(filter, table.columns)).toBeNull();
    expect(getEditingFilterIssue(filter, table.columns)).toEqual({
      code: "sql-lint-error",
      message: 'syntax error at or near "("',
    });
  });

  it("reports each value-syntax failure category", () => {
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("missing", "=", "x"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "unknown-column",
      }),
    );
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("nickname", "", "x"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "missing-operator",
      }),
    );
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("nickname", "is", "abba"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "null-check-only",
      }),
    );
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("enabled", "=", "maybe"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "invalid-boolean",
      }),
    );
    for (const value of ["infinity", "-infinity", "Infinity", " -INFINITY "]) {
      expect(
        getEditingFilterSyntaxIssue(
          makeFilter("created_at", ">", value),
          table.columns,
        ),
      ).toBeNull();
    }
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("created_at", "=", "+infinity-ish"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "invalid-datetime",
      }),
    );
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("created_at", "=", "not-a-date"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "invalid-datetime",
      }),
    );
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("role", "=", "owner"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "invalid-enum",
      }),
    );
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("metadata", "=", "abba"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "invalid-json",
      }),
    );
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("score", "=", "NaN"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "invalid-number",
      }),
    );
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("start_time", "=", "99:15"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "invalid-time",
      }),
    );
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("regions", "=", "emea"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "invalid-array",
      }),
    );
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("id", "=", "not-a-uuid"),
        table.columns,
      ),
    ).toEqual(
      expect.objectContaining({
        code: "invalid-uuid",
      }),
    );
  });

  it("accepts only date/time filter values Postgres reads without guessing (PRS-1212)", () => {
    // Filter values reach Postgres as typed. Postgres reads these forms
    // differently from JavaScript (`GMT+0100` became 8 March 14:00 UTC) or
    // not at all, so they are rejected instead of silently misread.
    for (const value of [
      "2026-03-04 10:00 GMT+0100",
      "Wed Mar 04 2026 10:00:00 GMT+0100 (Central European Standard Time)",
      "Mar 4 2026",
      "04/03/2026",
      "2026-02-30",
    ]) {
      expect(
        getEditingFilterSyntaxIssue(
          makeFilter("created_at", "=", value),
          table.columns,
        ),
      ).toEqual(expect.objectContaining({ code: "invalid-datetime" }));
    }

    for (const value of [
      "2026-03-04",
      "2026-03-04 10:00",
      "2026-09-01T12:11:00.000Z",
      "2026-03-04 10:00+02:00",
    ]) {
      expect(
        getEditingFilterSyntaxIssue(
          makeFilter("created_at", "=", value),
          table.columns,
        ),
      ).toBeNull();
    }
  });

  it("checks a date/time filter value against the column's own range (PRS-1212)", () => {
    const columns = {
      day: createColumn({
        format: "YYYY-MM-DD",
        group: "datetime",
        name: "day",
        typeName: "date",
      }),
      starts_at: createColumn({
        format: "YYYY-MM-DD HH:mm:ss.SSS",
        group: "datetime",
        name: "starts_at",
        typeName: "timestamp",
      }),
    };

    // A date can hold year 300000; a timestamp only goes up to 294276.
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("day", "=", "300000-01-01"),
        columns,
      ),
    ).toBeNull();
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("starts_at", "=", "300000-01-01"),
        columns,
      ),
    ).toEqual(expect.objectContaining({ code: "invalid-datetime" }));
    expect(
      getEditingFilterSyntaxIssue(
        makeFilter("starts_at", ">", "2026-03-04"),
        columns,
      ),
    ).toBeNull();
  });

  it("checks a date/time filter value against the column's own kind, like the cell editor (PRS-1212)", () => {
    const columns = {
      day: createColumn({
        format: "YYYY-MM-DD",
        group: "datetime",
        name: "day",
        typeName: "date",
      }),
      starts_at: createColumn({
        format: "YYYY-MM-DD HH:mm:ss.SSS",
        group: "datetime",
        name: "starts_at",
        typeName: "timestamp",
      }),
      starts_at_tz: createColumn({
        format: "YYYY-MM-DD HH:mm:ss.SSSZZ",
        group: "datetime",
        name: "starts_at_tz",
        typeName: "timestamptz",
      }),
    };
    const issueFor = (column: string, value: string) =>
      getEditingFilterSyntaxIssue(makeFilter(column, "=", value), columns);
    const invalid: unknown = expect.objectContaining({
      code: "invalid-datetime",
    });

    // A timestamp column has no timezone: Postgres would silently drop it.
    expect(issueFor("starts_at", "2026-03-04 10:00+02:00")).toEqual(invalid);
    // The offset doesn't bring this back into a timestamp's range.
    expect(issueFor("starts_at", "294277-01-01 00:00+15:00")).toEqual(invalid);
    expect(issueFor("starts_at", "2026-03-04")).toBeNull();
    expect(issueFor("starts_at", "2026-03-04 10:00")).toBeNull();

    // A date column holds no time.
    expect(issueFor("day", "2026-03-04 10:00")).toEqual(invalid);
    expect(issueFor("day", "2026-03-04")).toBeNull();

    // timestamptz filters may omit the offset; Postgres reads them in the
    // session's zone (how filters treat that is PRS-1460).
    expect(issueFor("starts_at_tz", "2026-03-04 10:00+02:00")).toBeNull();
    expect(issueFor("starts_at_tz", "2026-03-04 10:00")).toBeNull();
    expect(issueFor("starts_at_tz", "2026-03-04")).toBeNull();
  });

  it("drops syntactically invalid filters when serializing applied filters with column metadata", () => {
    const validFilter = makeFilter("score", ">", "12.5");
    const invalidFilter = makeFilter("nickname", ">", "acme");
    const appliedFilter = createAppliedFilterFromEditing(
      {
        after: "and",
        filters: [validFilter, invalidFilter],
        id: "editing",
        kind: "FilterGroup",
      },
      table.columns,
    );

    expect(appliedFilter.filters).toEqual([
      expect.objectContaining({
        column: "score",
        operator: ">",
        value: "12.5",
      }),
    ]);
    expect(appliedFilter.filters[0]).not.toHaveProperty("draftValue");
  });

  it("attaches AI request metadata to non-group filters and strips it from the applied filter tree", () => {
    const editingFilterWithAiSource = attachAiSourceToEditingFilter(
      {
        after: "and",
        filters: [
          makeFilter("nickname", "ilike", "%abba%"),
          createEditingSqlFilter("WHERE lower(nickname) like '%abba%'"),
        ],
        id: "editing",
        kind: "FilterGroup",
      },
      "find abba",
    );
    const appliedFilter = createAppliedFilterFromEditing(
      editingFilterWithAiSource,
      table.columns,
    );

    expect(editingFilterWithAiSource.filters).toEqual([
      expect.objectContaining({
        aiSource: {
          query: "find abba",
        },
      }),
      expect.objectContaining({
        aiSource: {
          query: "find abba",
        },
      }),
    ]);
    expect(appliedFilter.filters[0]).not.toHaveProperty("aiSource");
    expect(appliedFilter.filters[1]).not.toHaveProperty("aiSource");
  });

  it("reapplies AI request metadata by filter id when editing filters resync from URL state", () => {
    const syncedFilter = mergeEditingFilterUiMetadata({
      currentFilter: {
        after: "and",
        filters: [
          {
            after: "and",
            column: "nickname",
            id: "nickname-filter",
            kind: "ColumnFilter",
            operator: "ilike",
            value: "%abba%",
          },
        ],
        id: "editing",
        kind: "FilterGroup",
      },
      previousFilter: {
        after: "and",
        filters: [
          {
            ...makeFilter("nickname", "ilike", "%abba%"),
            aiSource: {
              query: "find abba",
            },
            id: "nickname-filter",
          },
        ],
        id: "editing",
        kind: "FilterGroup",
      },
    });

    expect(syncedFilter.filters[0]).toEqual(
      expect.objectContaining({
        aiSource: {
          query: "find abba",
        },
      }),
    );
  });
});

describe("uuid filter validation (PRS-1280)", () => {
  const table = createTable();

  it.each([
    ["nil", "00000000-0000-0000-0000-000000000000"],
    ["max", "ffffffff-ffff-ffff-ffff-ffffffffffff"],
    ["v4", "3f2504e0-4f89-41d3-9a0c-0305e82c3301"],
    ["v7", "01932c07-2a4b-7c3e-8f5a-1b2c3d4e5f60"],
    ["non-rfc version and variant", "12345678-1234-0234-c234-123456789abc"],
    ["uppercase", "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11"],
    ["surrounding spaces", "  00000000-0000-0000-0000-000000000000  "],
  ])("accepts a %s uuid", (_name, value) => {
    expect(
      getEditingFilterSyntaxIssue(makeFilter("id", "=", value), table.columns),
    ).toBeNull();
  });

  it.each([
    ["not a uuid", "not-a-uuid"],
    ["one character short", "00000000-0000-0000-0000-00000000000"],
    ["one character long", "00000000-0000-0000-0000-0000000000000"],
    ["non-hex digits", "g0000000-0000-0000-0000-000000000000"],
    ["braces", "{00000000-0000-0000-0000-000000000000}"],
    ["no hyphens", "00000000000000000000000000000000"],
  ])("rejects %s", (_name, value) => {
    expect(
      getEditingFilterSyntaxIssue(makeFilter("id", "=", value), table.columns),
    ).toEqual({
      code: "invalid-uuid",
      message: "UUID filters must use a valid UUID value.",
    });
  });
});
