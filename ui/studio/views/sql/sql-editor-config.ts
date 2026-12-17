import type { Completion } from "@codemirror/autocomplete";
import {
  MySQL,
  PostgreSQL,
  type SQLDialect,
  SQLite,
  type SQLNamespace,
} from "@codemirror/lang-sql";

import type {
  AdapterIntrospectResult,
  SqlEditorDialect,
} from "../../../../data/adapter";
import { describeColumnType } from "../../../lib/datatype-display";

/**
 * What an SQL autocomplete suggestion is. Studio sets these as the
 * completion's `type`, so the icon renderer can tell a table from a SQL type:
 * `@codemirror/lang-sql` gives schemas, tables and SQL types the same `"type"`.
 */
export type SqlCompletionKind =
  | "alias"
  | "builtin"
  | "column"
  | "keyword"
  | "other"
  | "schema"
  | "sql-type"
  | "table";

/**
 * Column type names to show next to column suggestions, by schema, table and
 * column name.
 */
export type SqlColumnTypeNames = Record<
  string,
  Record<string, Record<string, string>>
>;

export function getCodeMirrorDialect(
  dialect: SqlEditorDialect | undefined,
): SQLDialect {
  if (dialect === "mysql") {
    return MySQL;
  }

  if (dialect === "sqlite") {
    return SQLite;
  }

  return PostgreSQL;
}

/**
 * The type of every introspected column, named as the grid's column header
 * shows it.
 */
export function getSqlColumnTypeNames(
  introspection: Pick<AdapterIntrospectResult, "schemas">,
): SqlColumnTypeNames {
  const typeNames = createDictionary<SqlColumnTypeNames[string]>();

  for (const [schemaName, schema] of Object.entries(introspection.schemas)) {
    const tables = createDictionary<Record<string, string>>();

    for (const [tableName, table] of Object.entries(schema.tables)) {
      const columns = createDictionary<string>();

      for (const [columnName, column] of Object.entries(table.columns)) {
        // The same label as the grid's column header: the declared type, or
        // a SQLite column's affinity when it has none. The header shows
        // native types in lowercase and keeps the casing of user-defined
        // types, such as a Postgres enum named `OrderStatus`.
        const typeName = describeColumnType(column.datatype).label;

        columns[columnName] = column.datatype.isNative
          ? typeName.toLowerCase()
          : typeName;
      }

      tables[tableName] = columns;
    }

    typeNames[schemaName] = tables;
  }

  return typeNames;
}

/**
 * Builds the schema namespace for `sql({ schema })`. Every schema, table and
 * column is a completion with Studio's kind as its `type`, sorted by name.
 */
export function toCodeMirrorSqlNamespace(
  namespace: Record<string, Record<string, string[]>>,
  dialect: SQLDialect,
  columnTypeNames?: SqlColumnTypeNames,
): SQLNamespace {
  const createNameCompletion = createNameCompleter(dialect);
  const schemas = createDictionary<SQLNamespace>();
  const sortedSchemaNames = Object.keys(namespace).sort((left, right) =>
    left.localeCompare(right),
  );

  for (const schemaName of sortedSchemaNames) {
    const tables = namespace[schemaName] ?? {};
    const normalizedTables = createDictionary<SQLNamespace>();
    const sortedTableNames = Object.keys(tables).sort((left, right) =>
      left.localeCompare(right),
    );

    for (const tableName of sortedTableNames) {
      const columns = [...(tables[tableName] ?? [])]
        .sort((left, right) => left.localeCompare(right))
        .map((columnName) => {
          const option = createNameCompletion(columnName, "column");
          const typeName = ownValue(
            ownValue(ownValue(columnTypeNames, schemaName), tableName),
            columnName,
          );

          return typeName ? { ...option, detail: typeName } : option;
        });

      normalizedTables[escapeNamespaceKey(tableName)] = {
        children: columns,
        self: createNameCompletion(tableName, "table"),
      };
    }

    schemas[escapeNamespaceKey(schemaName)] = {
      children: normalizedTables,
      self: createNameCompletion(schemaName, "schema"),
    };
  }

  return schemas;
}

/**
 * Returns the builder for keyword, SQL type and built-in suggestions that
 * `sql({ keywordCompletion })` takes, with the ranking `@codemirror/lang-sql`
 * uses.
 *
 * lang-sql calls every word that is not a keyword or a type a variable: the
 * literals `true`, `false`, `null` and `unknown`, and a dialect's `builtin`
 * words, which for MySQL and SQLite are command-line client commands. Its
 * command list also overrides SQL keywords such as SQLite's `explain`, so a
 * word only counts as a command when it is not a keyword of the dialect.
 */
export function createSqlKeywordCompleter(
  dialect: SQLDialect,
): (label: string, type: string) => Completion {
  const keywords = splitWords(dialect.spec.keywords);

  for (const keyword of SQL_KEYWORDS_MISSING_FROM_LANG_SQL.get(dialect) ?? []) {
    keywords.add(keyword);
  }
  const commands = splitWords(dialect.spec.builtin);

  return (label, type) => {
    const word = label.toLowerCase();
    const kind: SqlCompletionKind =
      type === "type"
        ? "sql-type"
        : type === "variable" && commands.has(word) && !keywords.has(word)
          ? "builtin"
          : "keyword";

    return { boost: -1, label, type: kind };
  };
}

// SQL keywords that lang-sql only lists as client commands for a dialect.
const SQL_KEYWORDS_MISSING_FROM_LANG_SQL = new Map<SQLDialect, string[]>([
  [SQLite, ["explain"]],
]);

function splitWords(words: string | undefined): Set<string> {
  return new Set((words ?? "").split(" ").filter(Boolean));
}

const SQL_COMPLETION_KINDS = new Set<string>([
  "alias",
  "builtin",
  "column",
  "keyword",
  "schema",
  "sql-type",
  "table",
] satisfies SqlCompletionKind[]);

/** The kind of a suggestion in the SQL editor's autocomplete list. */
export function getSqlCompletionKind(
  completion: Pick<Completion, "type">,
): SqlCompletionKind {
  const { type } = completion;

  if (type === "constant") {
    // lang-sql suggests the aliases of the current query as constants.
    return "alias";
  }

  if (type && SQL_COMPLETION_KINDS.has(type)) {
    return type as SqlCompletionKind;
  }

  return "other";
}

// Matches lang-sql's own name completions: a name that is not a plain
// identifier is inserted quoted.
function createNameCompleter(
  dialect: SQLDialect,
): (label: string, kind: SqlCompletionKind) => Completion {
  const identifierQuote = dialect.spec.identifierQuotes?.[0] ?? '"';
  const closingQuote = identifierQuote === "[" ? "]" : identifierQuote;
  const plainIdentifier = new RegExp(
    "^[a-z_][a-z_\\d]*$",
    dialect.spec.caseInsensitiveIdentifiers ? "i" : "",
  );

  return (label, kind) => {
    if (plainIdentifier.test(label)) {
      return { label, type: kind };
    }

    return {
      // A quote inside the name is written twice, as SQL escapes it.
      apply:
        identifierQuote +
        label.replaceAll(closingQuote, closingQuote + closingQuote) +
        closingQuote,
      label,
      type: kind,
    };
  };
}

// Dictionaries keyed by database names, which can be anything, `__proto__`
// included, so they have no prototype to collide with.
function createDictionary<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

function ownValue<T>(
  dictionary: Record<string, T> | undefined,
  key: string,
): T | undefined {
  return dictionary && Object.hasOwn(dictionary, key)
    ? dictionary[key]
    : undefined;
}

// lang-sql reads a `.` in a namespace key as a schema separator; `\.` keeps it
// as part of the name.
function escapeNamespaceKey(name: string): string {
  return name.replace(/\./g, "\\.");
}
