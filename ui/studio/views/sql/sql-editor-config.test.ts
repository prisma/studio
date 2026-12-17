import {
  type Completion,
  CompletionContext,
  type CompletionSource,
} from "@codemirror/autocomplete";
import {
  MySQL,
  PostgreSQL,
  sql,
  type SQLDialect,
  SQLite,
  type SQLNamespace,
} from "@codemirror/lang-sql";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";

import {
  createSqlKeywordCompleter,
  getCodeMirrorDialect,
  getSqlColumnTypeNames,
  getSqlCompletionKind,
  type SqlColumnTypeNames,
  type SqlCompletionKind,
  toCodeMirrorSqlNamespace,
} from "./sql-editor-config";

const DIALECTS = [
  { defaultSchema: "public", dialect: PostgreSQL, name: "PostgreSQL" },
  { defaultSchema: "app", dialect: MySQL, name: "MySQL" },
  { defaultSchema: "main", dialect: SQLite, name: "SQLite" },
];

function createNamespace(
  defaultSchema: string,
): Record<string, Record<string, string[]>> {
  return {
    [defaultSchema]: {
      incidents: ["status", "id", "created_at"],
    },
    reporting: {
      daily: ["day"],
    },
  };
}

function createState(args: {
  defaultSchema: string;
  dialect: SQLDialect;
  doc: string;
  schema: SQLNamespace;
  studioKeywords?: boolean;
}): EditorState {
  return EditorState.create({
    doc: args.doc,
    extensions: sql({
      defaultSchema: args.defaultSchema,
      dialect: args.dialect,
      keywordCompletion: args.studioKeywords
        ? createSqlKeywordCompleter(args.dialect)
        : undefined,
      schema: args.schema,
    }),
  });
}

/** Runs every SQL completion source at the end of `doc`, as Ctrl+Space does. */
async function complete(state: EditorState): Promise<Completion[]> {
  const pos = state.doc.length;
  const sources = state.languageDataAt<CompletionSource>("autocomplete", pos);
  const context = new CompletionContext(state, pos, true);
  const options: Completion[] = [];

  for (const source of sources) {
    const result = await source(context);

    if (!result) {
      continue;
    }

    const typed = state.sliceDoc(result.from, pos).toLowerCase();
    options.push(
      ...result.options.filter((option) =>
        option.label.toLowerCase().startsWith(typed),
      ),
    );
  }

  return options;
}

async function kindsOf(args: {
  defaultSchema: string;
  dialect: SQLDialect;
  doc: string;
}): Promise<Map<string, SqlCompletionKind[]>> {
  const state = createState({
    ...args,
    schema: toCodeMirrorSqlNamespace(
      createNamespace(args.defaultSchema),
      args.dialect,
    ),
    studioKeywords: true,
  });
  const kinds = new Map<string, SqlCompletionKind[]>();

  for (const option of await complete(state)) {
    kinds.set(option.label, [
      ...(kinds.get(option.label) ?? []),
      getSqlCompletionKind(option),
    ]);
  }

  return kinds;
}

describe("sql-editor-config", () => {
  it("maps adapter dialects to codemirror SQL dialects", () => {
    expect(getCodeMirrorDialect("postgresql")).toBe(PostgreSQL);
    expect(getCodeMirrorDialect("mysql")).toBe(MySQL);
    expect(getCodeMirrorDialect("sqlite")).toBe(SQLite);
    expect(getCodeMirrorDialect(undefined)).toBe(PostgreSQL);
  });

  it("normalizes schema namespace deterministically", () => {
    expect(
      toCodeMirrorSqlNamespace(
        {
          zoo: {
            animals: ["name", "id"],
          },
          public: {
            users: ["name", "id"],
          },
        },
        PostgreSQL,
      ),
    ).toEqual({
      public: {
        children: {
          users: {
            children: [
              { label: "id", type: "column" },
              { label: "name", type: "column" },
            ],
            self: { label: "users", type: "table" },
          },
        },
        self: { label: "public", type: "schema" },
      },
      zoo: {
        children: {
          animals: {
            children: [
              { label: "id", type: "column" },
              { label: "name", type: "column" },
            ],
            self: { label: "animals", type: "table" },
          },
        },
        self: { label: "zoo", type: "schema" },
      },
    });
  });

  it("adds a column's type name as the suggestion's detail when given", () => {
    const namespace = toCodeMirrorSqlNamespace(
      { public: { users: ["id", "name"] } },
      PostgreSQL,
      { public: { users: { id: "uuid" } } },
    );

    expect(namespace).toMatchObject({
      public: {
        children: {
          users: {
            children: [
              { detail: "uuid", label: "id", type: "column" },
              { label: "name", type: "column" },
            ],
          },
        },
      },
    });
  });

  it("keeps the type of a column named __proto__", () => {
    const typeNames = getSqlColumnTypeNames(
      JSON.parse(
        JSON.stringify({
          schemas: {
            public: {
              name: "public",
              tables: {
                t: {
                  columns: {
                    ["__proto__"]: {
                      datatype: {
                        isNative: true,
                        name: "text",
                        schema: "pg_catalog",
                      },
                      name: "__proto__",
                    },
                  },
                  name: "t",
                  schema: "public",
                },
              },
            },
          },
        }),
      ) as never,
    );

    expect(Object.hasOwn(typeNames.public!.t!, "__proto__")).toBe(true);
    expect(typeNames.public!.t!["__proto__"]).toBe("text");
  });

  it("names column types as the grid's column header does", () => {
    const column = (
      name: string,
      datatype: {
        affinity?: string;
        isNative: boolean;
        name: string;
        schema: string;
      },
    ) => ({ datatype, name }) as never;

    expect(
      getSqlColumnTypeNames({
        schemas: {
          public: {
            name: "public",
            tables: {
              incidents: {
                columns: {
                  id: column("id", {
                    isNative: true,
                    name: "int4",
                    schema: "pg_catalog",
                  }),
                  quantity: column("quantity", {
                    isNative: true,
                    name: "INTEGER",
                    schema: "main",
                  }),
                  status: column("status", {
                    isNative: false,
                    name: "IncidentStatus",
                    schema: "public",
                  }),
                  // A SQLite column declared without a type: the header
                  // shows its affinity.
                  payload: column("payload", {
                    affinity: "BLOB",
                    isNative: true,
                    name: "",
                    schema: "main",
                  }),
                },
                name: "incidents",
                schema: "public",
              },
            },
          },
        },
      }),
    ).toEqual({
      public: {
        incidents: {
          id: "integer",
          payload: "blob",
          quantity: "integer",
          status: "IncidentStatus",
        },
      },
    });
  });

  describe.each(DIALECTS)(
    "suggestion kinds on $name",
    ({ defaultSchema, dialect }) => {
      it("tells a table from a SQL type", async () => {
        const kinds = await kindsOf({ defaultSchema, dialect, doc: "in" });

        expect(kinds.get("incidents")).toEqual(["table"]);
        expect(kinds.get("integer")).toEqual(["sql-type"]);
        expect(kinds.get("inner")).toEqual(["keyword"]);
      });

      it("marks schemas, tables and keywords in a FROM clause", async () => {
        const kinds = await kindsOf({
          defaultSchema,
          dialect,
          doc: "select * from re",
        });

        expect(kinds.get("reporting")).toEqual(["schema"]);
        expect(kinds.get("references")).toEqual(["keyword"]);
      });

      it("marks columns after a table name", async () => {
        const kinds = await kindsOf({
          defaultSchema,
          dialect,
          doc: "select incidents.",
        });

        expect(Object.fromEntries(kinds)).toEqual({
          created_at: ["column"],
          id: ["column"],
          status: ["column"],
        });
      });

      it("marks tables in another schema", async () => {
        const kinds = await kindsOf({
          defaultSchema,
          dialect,
          doc: "select * from reporting.",
        });

        expect(Object.fromEntries(kinds)).toEqual({ daily: ["table"] });
      });

      it("marks an alias of the current query", async () => {
        const kinds = await kindsOf({
          defaultSchema,
          dialect,
          doc: "select * from incidents inc where in",
        });

        expect(kinds.get("inc")).toEqual(["alias"]);
        expect(kinds.get("incidents")).toEqual(["table"]);
      });
    },
  );

  it.each([
    { dialect: MySQL, name: "MySQL" },
    { dialect: SQLite, name: "SQLite" },
  ])("marks $name command-line built-ins", async ({ dialect }) => {
    const kinds = await kindsOf({
      defaultSchema: "main",
      dialect,
      doc: "promp",
    });

    expect(kinds.get("prompt")).toEqual(["builtin"]);
  });

  describe.each(DIALECTS)(
    "SQL literals on $name",
    ({ defaultSchema, dialect }) => {
      it.each(["true", "false", "null", "unknown"])(
        "marks %s as a keyword, not a command",
        async (word) => {
          const kinds = await kindsOf({
            defaultSchema,
            dialect,
            doc: `select ${word.slice(0, -1)}`,
          });

          expect(kinds.get(word)).toEqual(["keyword"]);
        },
      );
    },
  );

  it("marks a SQLite command that is also SQL as a keyword", async () => {
    // `explain` is in both lang-sql's SQLite keywords and its sqlite3 client
    // commands (`.explain`); in the editor it is SQL.
    const kinds = await kindsOf({
      defaultSchema: "main",
      dialect: SQLite,
      doc: "explai",
    });

    expect(kinds.get("explain")).toEqual(["keyword"]);
  });

  it("marks a schema named after a keyword apart from the keyword", async () => {
    const state = createState({
      defaultSchema: "public",
      dialect: PostgreSQL,
      doc: "select * from publi",
      schema: toCodeMirrorSqlNamespace(createNamespace("public"), PostgreSQL),
      studioKeywords: true,
    });
    const publicKinds = (await complete(state))
      .filter((option) => option.label === "public")
      .map(getSqlCompletionKind)
      .sort();

    expect(publicKinds).toEqual(["keyword", "schema"]);
  });

  it("gives keyword suggestions lang-sql's boost of -1", () => {
    expect(createSqlKeywordCompleter(PostgreSQL)("select", "keyword")).toEqual({
      boost: -1,
      label: "select",
      type: "keyword",
    });
  });

  it.each([
    { expected: "alias", type: "constant" },
    { expected: "other", type: undefined },
    { expected: "other", type: "text" },
    { expected: "other", type: "type" },
  ] satisfies { expected: SqlCompletionKind; type: string | undefined }[])(
    "maps completion type $type to $expected",
    ({ expected, type }) => {
      expect(getSqlCompletionKind({ type })).toBe(expected);
    },
  );

  describe.each(DIALECTS)(
    "inserted names on $name",
    ({ defaultSchema, dialect }) => {
      const names = ["users", "Users", "user name", "order-items", "_x1"];

      it("quotes names exactly as lang-sql does", async () => {
        const plain = {
          [defaultSchema]: Object.fromEntries(
            names.map((name) => [name, [...names]]),
          ),
        };
        const toInserted = (options: Completion[]) =>
          options
            .map((option) => `${option.label} -> ${String(option.apply)}`)
            .sort();

        for (const doc of [
          "select * from ",
          `select * from ${defaultSchema}.`,
          'select * from "',
          "select users.",
        ]) {
          const langSqlState = createState({
            defaultSchema,
            dialect,
            doc,
            schema: plain,
          });
          const studioState = createState({
            defaultSchema,
            dialect,
            doc,
            schema: toCodeMirrorSqlNamespace(plain, dialect),
          });

          expect(toInserted(await complete(studioState))).toEqual(
            toInserted(await complete(langSqlState)),
          );
        }
      });

      it("doubles an identifier quote inside a name", async () => {
        const opening = dialect.spec.identifierQuotes?.[0] ?? '"';
        const names = ['say"hi', "say`hi"];
        const state = createState({
          defaultSchema,
          dialect,
          doc: "select * from ",
          schema: toCodeMirrorSqlNamespace(
            { [defaultSchema]: { [names[0]!]: ["id"], [names[1]!]: ["id"] } },
            dialect,
          ),
        });
        const inserted = Object.fromEntries(
          (await complete(state))
            .filter((option) => names.includes(option.label))
            .map((option) => [option.label, option.apply]),
        );

        expect(inserted).toEqual(
          Object.fromEntries(
            names.map((name) => [
              name,
              opening + name.replaceAll(opening, opening + opening) + opening,
            ]),
          ),
        );
      });

      it("suggests a table and a column named __proto__", async () => {
        // JSON.parse keeps `__proto__` as an own key, as introspection does.
        const namespace = JSON.parse(
          `{"${defaultSchema}": {"__proto__": ["__proto__"]}}`,
        ) as Record<string, Record<string, string[]>>;
        const typeNames = JSON.parse(
          `{"${defaultSchema}": {"__proto__": {"__proto__": "text"}}}`,
        ) as SqlColumnTypeNames;
        const schema = toCodeMirrorSqlNamespace(namespace, dialect, typeNames);
        const tables = await complete(
          createState({
            defaultSchema,
            dialect,
            doc: "select * from ",
            schema,
          }),
        );
        // lang-sql itself offers no columns after `__proto__.`, so read the
        // column completion from the namespace.
        const table = (
          schema as Record<string, { children: Record<string, unknown> }>
        )[defaultSchema]!.children["__proto__"] as { children: Completion[] };

        expect(
          tables
            .filter((option) => option.label === "__proto__")
            .map((option) => option.type),
        ).toEqual(["table"]);
        expect(
          table.children.map((option) => [
            option.label,
            option.type,
            option.detail,
          ]),
        ).toEqual([["__proto__", "column", "text"]]);
      });

      it("keeps a dot inside a table name", async () => {
        const kinds = await kindsOf({
          defaultSchema,
          dialect,
          doc: "select * from ",
        });
        const state = createState({
          defaultSchema,
          dialect,
          doc: "select * from ev",
          schema: toCodeMirrorSqlNamespace(
            { [defaultSchema]: { "events.2024": ["id"] } },
            dialect,
          ),
          studioKeywords: true,
        });
        const events = (await complete(state)).filter(
          (option) => getSqlCompletionKind(option) === "table",
        );

        expect(kinds.get("incidents")).toEqual(["table"]);
        expect(events.map((option) => option.label)).toEqual(["events.2024"]);
      });
    },
  );
});
