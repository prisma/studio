import {
  type Compilable,
  type DialectAdapter,
  DummyDriver,
  type Expression,
  type ExpressionBuilder,
  expressionBuilder,
  type ExpressionWrapper,
  type InsertObject,
  Kysely,
  type KyselyPlugin,
  OperationNodeTransformer,
  type PluginTransformQueryArgs,
  type PluginTransformResultArgs,
  type PrimitiveValueListNode,
  type QueryCompiler,
  type QueryResult as KyselyQueryResult,
  type RootOperationNode,
  sql,
  type SqlBool,
  type UnknownRow,
  type UpdateObject,
  ValueListNode,
  ValueNode,
  type WhereInterface,
} from "kysely";

import { normalizeSqlWhereClause } from "../lib/sql-filter";
import type {
  Column,
  ColumnFilter,
  DataType,
  FilterGroup,
  FilterOperator,
  SqlFilter,
  Table,
} from "./adapter";
import { bytesToHexDigits, isBytesDataType, readBytes } from "./bytes";
import { isUuidColumn, isUuidLiteral } from "./uuid";

export interface BuilderRequirements {
  Adapter: { new (): DialectAdapter };
  noParameters?: boolean;
  QueryCompiler: { new (): QueryCompiler };
}

export function getBuilder<DB>(requirements: BuilderRequirements): Kysely<DB> {
  return new Kysely({
    dialect: {
      createAdapter: () => new requirements.Adapter(),
      createDriver: () => new DummyDriver(),
      // @ts-expect-error - we don't need built-in introspection in this case
      createIntrospector: () => null,
      createQueryCompiler: () => new requirements.QueryCompiler(),
    },
    plugins: [
      ...(requirements.noParameters ? [new ImmediateValuePlugin()] : []),
    ],
  });
}

/**
 * A plugin that transforms all values to immediate values. This means their injected into the SQL string instead of populating the parameters array.
 * In some situations, a database driver might not support parameters, and this plugin can be used to work around that.
 */
class ImmediateValuePlugin implements KyselyPlugin {
  readonly #transformer = new ImmediateValueTransformer();

  transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    return this.#transformer.transformNode(args.node);
  }

  transformResult(
    args: PluginTransformResultArgs,
  ): Promise<KyselyQueryResult<UnknownRow>> {
    return Promise.resolve(args.result);
  }
}

class ImmediateValueTransformer extends OperationNodeTransformer {
  protected override transformPrimitiveValueList(
    node: PrimitiveValueListNode,
  ): PrimitiveValueListNode {
    return ValueListNode.create(
      node.values.map(ValueNode.createImmediate),
    ) as never;
  }

  override transformValue(node: ValueNode): ValueNode {
    return { ...super.transformValue(node), immediate: true };
  }
}

declare const queryType: unique symbol;
export interface Query<T = Record<string, unknown>> {
  [queryType]?: T;
  parameters: readonly unknown[];
  sql: string;
  transformations?: Partial<Record<keyof T, "json-parse">>;
}

export function asQuery<T>(query: string | Query<unknown>): Query<T> {
  if (typeof query === "string") {
    return { parameters: [], sql: query } as never;
  }

  return query as never;
}

export type QueryResult<T> =
  T extends Query<infer R>
    ? R[]
    : T extends (...args: any[]) => Query<infer R>
      ? R[]
      : never;

export interface CompileOptions<T> {
  /**
   * A mapping of column names to transformations that should be applied to the result.
   * Currently supported transformation is "json-parse", which parses a JSON string into an object.
   */
  transformations?: Partial<Record<keyof T, "json-parse">>;
}

export function compile<T = Record<string, unknown>>(
  compileable: Compilable<T>,
  options?: CompileOptions<T>,
): Query<T> {
  const compiledQuery = compileable.compile();

  return {
    parameters: compiledQuery.parameters,
    sql: compiledQuery.sql,
    transformations: options?.transformations,
  };
}

/**
 * Applies a filter to the given rows based on the primary key columns of the table.
 *
 * @example db.selectFrom("users").$call(applyInferredRowFilters(rows, columns)).selectAll()
 */
export function applyInferredRowFilters(
  rows: Record<string, unknown>[],
  columns: Table["columns"],
  options: { bytesExpression?: BytesExpressionBuilder } = {},
) {
  const rowFilters = inferRowFilters(rows, columns, options);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return <QB extends WhereInterface<any, any>>(qb: QB): QB =>
    qb.where((eb) => {
      return eb.or(
        rowFilters.map((rowFilter) => {
          return eb.and(
            rowFilter.map(([columnName, value]) =>
              eb(
                columnName,
                value === null ? "is" : Array.isArray(value) ? "in" : "=",
                value,
              ),
            ),
          );
        }),
      );
    }) as never;
}

/**
 * Part of a filter that predicts a match.
 * ie. ... WHERE $ColumName = $Value ...
 */

type RowFilterPredicate = [
  ColumnName: string | Expression<any>,
  Value: unknown,
];

/**
 * A row filter is comprised of one or more predicates.
 */
type RowFilter = RowFilterPredicate[];

/**
 * Row filters is simply a set of multiple {@link RowFilter}.
 */
type RowFilters = RowFilter[];

/**
 * Infers the filter that is necessary to uniquely identify a given row
 * individually.
 */
export function inferFilterObject(
  row: Record<string, unknown>,
  columns: Table["columns"],
): Record<string, unknown> {
  const filter: Record<string, unknown> = {};

  for (const column of Object.values(columns)) {
    const { name: columnName, pkPosition } = column;

    if (pkPosition == null) {
      continue;
    }

    filter[columnName] = row[columnName] ?? null;
  }

  return filter;
}

/**
 * Infers the filter that is necessary to uniquely identify multiple rows
 * individually.
 *
 * Elegantly infers the best possible statement to filter with.
 * TODO: if we ever support MSSQL, we'll need to drop to dumb (... and ...) or (... and ...) like in the old way just for MSSQL.
 *
 * For single column primary key:
 *
 * 1. if only 1 row: col = value
 * 2. if multiple rows: col IN (value1, value2, ...)
 *
 * For composite primary key:
 *
 * 1. if only 1 row: (col1, col2, ...) = (value1, value2, ...)
 * 2. if multiple rows: (col1, col2, ...) IN ((value1a, value2a, ...), (value1b, value2b, ...), ...)
 */
export function inferRowFilters(
  rows: Record<string, unknown>[],
  columns: Table["columns"],
  options: { bytesExpression?: BytesExpressionBuilder } = {},
): RowFilters {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const refs: ExpressionWrapper<any, any, any>[] = [];
  const values: unknown[] = [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const eb = expressionBuilder<any, any>();

  for (const row of rows) {
    const valuesForRow: unknown[] = [];

    for (const column of Object.values(columns)) {
      const { name: columnName, pkPosition } = column;

      if (pkPosition == null) {
        continue;
      }

      const pkIndex = pkPosition - 1;

      if (row === rows.at(0)) {
        refs[pkIndex] = eb.ref(columnName);
      }

      valuesForRow[pkIndex] = transformValue(
        row[columnName] ?? null,
        column,
        true,
        options,
      );
    }

    values.push(
      refs.length === 1 ? valuesForRow.at(0)! : tupleFrom(valuesForRow),
    );
  }

  const lhs = refs.length === 1 ? refs.at(0)! : tupleFrom(refs);
  const rhs = values.length === 1 ? values.at(0)! : values;

  return [[[lhs, rhs]]];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function tupleFrom(items: unknown[]): Expression<any> {
  return sql`(${sql.join(items, sql`, `)})`;
}

/**
 * Turns lowercase hex digits (validated by the caller) into the dialect's
 * expression for exactly those bytes, e.g. PostgreSQL's `decode($1, 'hex')`.
 */
export type BytesExpressionBuilder = (
  hexDigits: string,
  column: Column,
) => Expression<unknown>;

export interface ApplyWriteTransformationsProps<C extends "insert" | "update"> {
  /**
   * Writes a bytes value (the Buffer JSON the cell editor stages, or a value
   * as the grid received it) to a binary column. Parameters cross the BFF as
   * JSON, so the bytes travel as hex text that the database decodes itself.
   */
  bytesExpression: BytesExpressionBuilder;
  columns: Table["columns"];
  context: C;
  values: C extends "update"
    ? Record<string, unknown>
    : Record<string, unknown> | Record<string, unknown>[];
  supportsDefaultKeyword: boolean;
}

export function applyTransformations<C extends "insert" | "update">(
  props: ApplyWriteTransformationsProps<C>,
): C extends "update"
  ? () => UpdateObject<any, any>
  : () => InsertObject<any, any> | InsertObject<any, any>[] {
  const { values } = props;

  return () =>
    Array.isArray(values)
      ? values.map((row) => transformValues({ ...props, values: row }))
      : transformValues({ ...props, values });
}

interface TransformValuesProps {
  bytesExpression: BytesExpressionBuilder;
  columns: Table["columns"];
  context: "insert" | "update";
  supportsDefaultKeyword: boolean;
  values: Record<string, unknown>;
}

function transformValues(
  props: TransformValuesProps,
): InsertObject<unknown, never> | UpdateObject<unknown, never> {
  const { bytesExpression, columns, context, supportsDefaultKeyword, values } =
    props;

  // In an insert, `undefined` means the user never touched the cell. Such a
  // column is left out of the statement so the database decides: it applies
  // its own default, stores NULL, or rejects the row. Studio never invents a
  // value for it. Updates keep their own rules (see `transformValue`).
  const valueEntries = Object.entries(values).filter(
    ([, value]) => context !== "insert" || value !== undefined,
  );

  if (context === "insert" && valueEntries.length === 0) {
    // `INSERT INTO t (first) VALUES (DEFAULT)` is how a row with no values is
    // written in one multi-row statement. Dialects without the `DEFAULT`
    // keyword (SQLite) never get here: they insert such rows with
    // `DEFAULT VALUES` instead (see `groupRowsByTouchedColumns`).
    return {
      [Object.keys(columns).at(0)!]: supportsDefaultKeyword
        ? sql`default`
        : null,
    };
  }

  return Object.fromEntries(
    valueEntries.map(([key, value]) => [
      key,
      context === "insert"
        ? transformInsertValue(value, columns[key]!, bytesExpression)
        : transformValue(value, columns[key]!, supportsDefaultKeyword, {
            bytesExpression,
          }),
    ]),
  ) as InsertObject<unknown, never> | UpdateObject<unknown, never>;
}

/**
 * Splits rows into runs that touch the same set of columns, keeping their
 * order. Dialects without a `DEFAULT` keyword in `VALUES` (SQLite) must insert
 * each run separately: in one multi-row statement every row lists the same
 * columns, and a column one row leaves untouched would be written as NULL
 * instead of getting its default.
 */
export function groupRowsByTouchedColumns(
  rows: Record<string, unknown>[],
): Record<string, unknown>[][] {
  const groups: Record<string, unknown>[][] = [];
  let previousKey: string | undefined;

  for (const row of rows) {
    const key = JSON.stringify(
      Object.keys(row)
        .filter((column) => row[column] !== undefined)
        .sort(),
    );

    if (key === previousKey) {
      groups.at(-1)!.push(row);
    } else {
      groups.push([row]);
      previousKey = key;
    }
  }

  return groups;
}

/**
 * Returns whether a row leaves every column untouched.
 */
export function isUntouchedRow(row: Record<string, unknown>): boolean {
  return Object.values(row).every((value) => value === undefined);
}

/**
 * An insert sends exactly what the user entered: `null` is NULL, and an empty
 * string is an empty string, even where the column is nullable or has a
 * default.
 */
function transformInsertValue(
  value: unknown,
  column: Column,
  bytesExpression: BytesExpressionBuilder,
): ReturnType<typeof transformValue> {
  if (value === null) {
    return expressionBuilder().lit(null);
  }

  return transformValue(value, column, true, {
    bytesExpression,
    literalEmptyString: true,
  });
}

function transformValue(
  value: unknown,
  column: Column,
  supportsDefaultKeyword = true,
  options: {
    bytesExpression?: BytesExpressionBuilder;
    literalEmptyString?: boolean;
  } = {},
): Expression<any> {
  const { datatype, defaultValue, nullable } = column;

  const eb = expressionBuilder();

  if (!options.literalEmptyString) {
    if (value === null || (value === "" && nullable)) {
      return eb.lit(null);
    }

    if ((value === "" || value === undefined) && defaultValue != null) {
      return supportsDefaultKeyword ? sql`default` : eb.lit(null);
    }
  }

  // Bytes in a binary column are written as the bytes themselves. Without
  // this, the Buffer JSON reached the database as an object parameter and
  // was stored as the JSON's text, or rejected (PRS-1463).
  if (options.bytesExpression && isBytesDataType(datatype)) {
    const bytes = readBytes(value);

    if (bytes != null) {
      return options.bytesExpression(bytesToHexDigits(bytes), column);
    }
  }

  if (datatype.isArray && Array.isArray(value)) {
    return eb.cast(
      getArrayValueExpression(value),
      getArrayTypeCastTarget(datatype),
    );
  }

  if (!datatype.isNative) {
    return eb.cast(eb.val(value), getUserDefinedTypeCastTarget(datatype));
  }

  return eb.val(value);
}

function getArrayValueExpression(value: unknown[]): Expression<any> {
  return sql`array[${sql.join(
    value.map((item) =>
      Array.isArray(item) ? getArrayValueExpression(item) : sql`${item}`,
    ),
    sql`, `,
  )}]`;
}

function getArrayTypeCastTarget(datatype: DataType): Expression<any> {
  if (!datatype.isNative) {
    return getUserDefinedTypeCastTarget(datatype);
  }

  return sql.raw(datatype.name);
}

function getUserDefinedTypeCastTarget(datatype: DataType): Expression<any> {
  const { isArray, name, schema } = datatype;

  if (!isArray) {
    return sql.id(schema, name);
  }

  const arraySuffixMatch = name.match(/(\[\])+$/);

  if (!arraySuffixMatch) {
    return sql.id(schema, name);
  }

  const arraySuffix = arraySuffixMatch[0];
  const baseName = name.slice(0, -arraySuffix.length);

  if (baseName.length === 0) {
    return sql.id(schema, name);
  }

  return sql`${sql.id(schema, baseName)}${sql.raw(arraySuffix)}`;
}

export function getSelectFilterExpression(
  filters: (ColumnFilter | FilterGroup | SqlFilter)[],
  columns: Table["columns"],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): (eb: ExpressionBuilder<any, any>) => Expression<SqlBool> {
  if (filters.length === 0) return (eb) => eb.lit(true); // no filters, always true

  const orGroupsOfAndBuilders: ((
    eb: ExpressionBuilder<any, any>,
  ) => Expression<SqlBool>)[][] = [];

  let currentAndGroupBuilders: ((
    eb: ExpressionBuilder<any, any>,
  ) => Expression<SqlBool>)[] = [];

  for (let i = 0; i < filters.length; i++) {
    currentAndGroupBuilders.push(
      buildBaseExpressionBuilder(filters[i]!, columns),
    );

    // &n AND group ends if it's the last filter, or the item is followed by an 'or'
    if (i === filters.length - 1 || filters[i]!.after === "or") {
      orGroupsOfAndBuilders.push(currentAndGroupBuilders);
      currentAndGroupBuilders = []; // start a new group
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (eb: ExpressionBuilder<any, any>) => {
    const andExpressions = orGroupsOfAndBuilders.map((group) => {
      return eb.and(group.map((builder) => builder(eb)));
    });

    return eb.or(andExpressions);
  };
}

const TEXT_MATCH_OPERATORS = new Set([
  "ilike",
  "like",
  "not ilike",
  "not like",
]);

/**
 * The trimmed UUID a filter on a uuid column compares against, or `null` when
 * the column is not a uuid column or the value is not a UUID literal (those
 * keep the generic comparison, so a malformed value cannot error the query).
 */
function getUuidFilterValue(column: Column, value: unknown): string | null {
  if (!isUuidColumn(column) || typeof value !== "string") {
    return null;
  }

  const trimmedValue = value.trim();

  return isUuidLiteral(trimmedValue) ? trimmedValue : null;
}

/**
 * Whether a filter compares a text column with an empty value. `t = ''` and
 * `t != ''` must compare against the empty string: the write-time rules in
 * `transformValue` would turn it into NULL (no row ever matches) or into the
 * column's DEFAULT (a query error). Other column types keep those rules,
 * except that a filter never compares with DEFAULT (see
 * `getFilterValueExpression`).
 */
function isEmptyTextComparison(
  column: Column,
  operator: FilterOperator,
  value: unknown,
): boolean {
  if (value !== "" || (operator !== "=" && operator !== "!=")) {
    return false;
  }

  const { datatype } = column;

  // `citext` is an extension type, so it is not native. A non-native raw
  // column such as a domain is compared as text, so `''` cannot error it.
  return (
    !datatype.isArray &&
    (datatype.group === "string" || datatype.group === "raw") &&
    /char|clob|text/i.test(datatype.name)
  );
}

/**
 * The value a column filter compares against. A filter never compares with
 * `default`: where the write-time rules in `transformValue` would turn an
 * empty value into the column's DEFAULT (a query error), it compares with
 * NULL instead. The filter then finds no row and `is` / `is not` check for
 * NULL, exactly as an empty value already does on a nullable column.
 */
function getFilterValueExpression(
  column: Column,
  operator: FilterOperator,
  value: unknown,
): ReturnType<typeof transformValue> {
  if (isEmptyTextComparison(column, operator, value)) {
    return expressionBuilder().val("");
  }

  if ((value === "" || value === undefined) && column.defaultValue != null) {
    return expressionBuilder().lit(null);
  }

  return transformValue(value, column);
}

// Helper to build an expression builder for a single filter or a group
function buildBaseExpressionBuilder(
  spec: ColumnFilter | FilterGroup | SqlFilter,
  columns: Table["columns"],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): (eb: ExpressionBuilder<any, any>) => Expression<SqlBool> {
  if (spec.kind === "ColumnFilter") {
    return (eb) => {
      const { column, operator, value } = spec;
      const columnMeta = columns[column]!;
      const isTextMatchOperator = TEXT_MATCH_OPERATORS.has(operator);

      if (isTextMatchOperator) {
        const searchPattern =
          typeof value === "string" ? value : String(value ?? "");

        return eb(eb.cast(column, "text"), operator, searchPattern);
      }

      const uuidValue = getUuidFilterValue(columnMeta, value);

      if (uuidValue !== null) {
        // Compare as a uuid rather than as text, so letter case does not
        // matter and the database can use the column's index.
        return eb(column, operator, uuidValue);
      }

      return eb(
        columnMeta.datatype.group === "raw" ? eb.cast(column, "text") : column,
        operator,
        getFilterValueExpression(columnMeta, operator, value),
      );
    };
  }

  if (spec.kind === "SqlFilter") {
    const normalizedClause = normalizeSqlWhereClause(spec.sql);

    return (eb) =>
      normalizedClause.length > 0
        ? sql<SqlBool>`(${sql.raw(normalizedClause)})`
        : eb.lit(true);
  }

  return getSelectFilterExpression(spec.filters, columns);
}
