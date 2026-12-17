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
import { formatDatatypeName } from "../../../lib/datatype-display";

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
  const typeNames: SqlColumnTypeNames = {};

  for (const [schemaName, schema] of Object.entries(introspection.schemas)) {
    const tables: SqlColumnTypeNames[string] = {};

    for (const [tableName, table] of Object.entries(schema.tables)) {
      const columns: Record<string, string> = {};

      for (const [columnName, column] of Object.entries(table.columns)) {
        const typeName = formatDatatypeName(column.datatype);

        // The header shows native types in lowercase and keeps the casing of
        // user-defined types, such as a Postgres enum named `OrderStatus`.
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
  const schemas: Record<string, SQLNamespace> = {};
  const sortedSchemaNames = Object.keys(namespace).sort((left, right) =>
    left.localeCompare(right),
  );

  for (const schemaName of sortedSchemaNames) {
    const tables = namespace[schemaName] ?? {};
    const normalizedTables: Record<string, SQLNamespace> = {};
    const sortedTableNames = Object.keys(tables).sort((left, right) =>
      left.localeCompare(right),
    );

    for (const tableName of sortedTableNames) {
      const columns = [...(tables[tableName] ?? [])]
        .sort((left, right) => left.localeCompare(right))
        .map((columnName) => {
          const option = createNameCompletion(columnName, "column");
          const typeName =
            columnTypeNames?.[schemaName]?.[tableName]?.[columnName];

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
 * Builds keyword, SQL type and built-in suggestions for `sql({
 * keywordCompletion })`, with the same ranking `@codemirror/lang-sql` uses.
 */
export function createSqlKeywordCompletion(
  label: string,
  type: string,
): Completion {
  return {
    boost: -1,
    label,
    type: LANG_SQL_WORD_KINDS[type] ?? "keyword",
  };
}

const LANG_SQL_WORD_KINDS: Record<string, SqlCompletionKind> = {
  keyword: "keyword",
  type: "sql-type",
  // lang-sql calls a dialect's `builtin` words variables. For MySQL and
  // SQLite these are the command-line client's own commands.
  variable: "builtin",
};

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
      apply: identifierQuote + label + closingQuote,
      label,
      type: kind,
    };
  };
}

// lang-sql reads a `.` in a namespace key as a schema separator; `\.` keeps it
// as part of the name.
function escapeNamespaceKey(name: string): string {
  return name.replace(/\./g, "\\.");
}
