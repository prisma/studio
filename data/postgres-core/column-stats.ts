import { sql } from "kysely";

import type { Column, ColumnStats } from "../adapter";
import type { BuilderRequirements, Query } from "../query";
import { getPostgreSQLBuilder } from "./builder";

/**
 * How long Studio waits for the statistics before giving up. The query only
 * reads the catalog, so anything slower means the database is busy.
 */
export const COLUMN_STATS_TIMEOUT_MS = 5_000;

/** The most common values Studio lists; the rest count as other values. */
export const MAX_COMMON_VALUES = 10;

export interface ColumnStatsRow {
  analyzed_at: number | string | null;
  has_stats: boolean | null;
  most_common_freqs: unknown;
  most_common_vals: unknown;
  n_distinct: number | string | null;
  null_frac: number | string | null;
  relkind: string | null;
  reltuples: number | string | null;
}

/**
 * One catalog query: the column's `pg_stats` row, the table's estimated row
 * count and when it was last analysed. It never touches the table itself.
 *
 * `pg_stats` keeps a separate row (`inherited = true`) for a table's
 * inheritance or partition children together. Studio's table view reads the
 * parent with its children, so that row is the one to use whenever the
 * table has children; a partitioned table only has that row.
 *
 * That row's negative `n_distinct` is a share of the parent's and children's
 * rows together, so the row count adds up the whole inheritance tree
 * (partitioned parents hold no rows of their own). It is unknown (-1) when
 * any table in the tree was never analysed or vacuumed.
 *
 * `most_common_vals` is an `anyarray`, which no function can unnest, so it
 * is printed as text and read back as `text[]`.
 */
export function getColumnStatsQuery(
  column: Pick<Column, "name" | "schema" | "table">,
  requirements?: Omit<BuilderRequirements, "Adapter" | "QueryCompiler">,
): Query<ColumnStatsRow> {
  const builder = getPostgreSQLBuilder(requirements);
  const compiled = sql<ColumnStatsRow>`
    select
      s.attname is not null as has_stats,
      s.null_frac::float8 as null_frac,
      s.n_distinct::float8 as n_distinct,
      to_json((s.most_common_vals::text)::text[]) as most_common_vals,
      to_json(s.most_common_freqs::float8[]) as most_common_freqs,
      c.relkind::text as relkind,
      case when s.inherited then (
        with recursive tree(oid) as (
          select c.oid
          union all
          select i.inhrelid from pg_catalog.pg_inherits i join tree on i.inhparent = tree.oid
        )
        select case when bool_or(t_cls.reltuples < 0) then -1 else sum(t_cls.reltuples) end
        from tree join pg_catalog.pg_class t_cls on t_cls.oid = tree.oid
        where t_cls.relkind <> 'p'
      ) else c.reltuples end::float8 as reltuples,
      (extract(epoch from greatest(t.last_analyze, t.last_autoanalyze)) * 1000)::float8 as analyzed_at
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    left join pg_catalog.pg_stats s
      on s.schemaname = n.nspname
      and s.tablename = c.relname
      and s.attname = ${column.name}
      and s.inherited = (c.relkind = 'p' or c.relhassubclass)
    left join pg_catalog.pg_stat_user_tables t on t.relid = c.oid
    where n.nspname = ${column.schema}
      and c.relname = ${column.table}
    limit 1
  `.compile(builder);

  return {
    parameters: compiled.parameters,
    sql: compiled.sql,
  };
}

/**
 * Turns the catalog row into what the UI shows. Returns `null` when the
 * column has no statistics: the table was never analysed, or the user may
 * not read the column (`pg_stats` hides those rows).
 */
export function parseColumnStatsRow(
  row: ColumnStatsRow | undefined,
): ColumnStats | null {
  if (!row || row.has_stats === false || row.has_stats === null) {
    return null;
  }

  const nullFraction = clampFraction(toNumber(row.null_frac) ?? 0);
  const nDistinct = toNumber(row.n_distinct);
  const rowCount = toNumber(row.reltuples);
  const values = toArray(row.most_common_vals);
  const freqs = toArray(row.most_common_freqs).map(toNumber);

  // Element types with their own array delimiter (such as `box`) do not read
  // back as `text[]` one-to-one; show no values rather than mismatched ones.
  const mostCommonValues =
    values.length === freqs.length
      ? values.slice(0, MAX_COMMON_VALUES).map((value, index) => ({
          fraction: clampFraction(freqs[index] ?? 0),
          value: String(value),
        }))
      : [];

  let distinctCount: number | null = null;

  if (nDistinct !== null && nDistinct > 0) {
    distinctCount = Math.round(nDistinct);
  } else if (nDistinct !== null && nDistinct < 0 && rowCount !== null) {
    // A negative value is minus the share of rows that are distinct.
    distinctCount = rowCount >= 0 ? Math.round(-nDistinct * rowCount) : null;
  }

  const listedFraction = mostCommonValues.reduce(
    (sum, entry) => sum + entry.fraction,
    0,
  );
  // Sampled shares rarely add up to exactly 1; round away float noise.
  const otherValuesFraction = clampFraction(
    Math.round((1 - nullFraction - listedFraction) * 10_000) / 10_000,
  );
  const otherValuesCount =
    distinctCount === null
      ? null
      : Math.max(0, distinctCount - mostCommonValues.length);

  // A column whose values all differ is stored as -(1 - null_frac): exactly
  // -1 without NULLs. Postgres keeps it as a float4, so allow for rounding.
  const isEveryValueUnique =
    nDistinct !== null &&
    nDistinct < 0 &&
    Math.abs(nDistinct + (1 - nullFraction)) < 1e-4;

  return {
    distinctCount,
    isEveryValueUnique,
    mostCommonValues,
    nullFraction,
    otherValuesCount,
    otherValuesFraction,
  };
}

export function isViewRow(row: ColumnStatsRow | undefined) {
  return row?.relkind === "v";
}

export function parseAnalyzedAt(row: ColumnStatsRow | undefined) {
  const value = toNumber(row?.analyzed_at ?? null);

  return value === null ? null : Math.round(value);
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const number = typeof value === "number" ? value : Number(value);

  return Number.isFinite(number) ? number : null;
}

function toArray(value: unknown): unknown[] {
  if (typeof value === "string") {
    try {
      return toArray(JSON.parse(value));
    } catch {
      return [];
    }
  }

  return Array.isArray(value) ? value : [];
}

function clampFraction(value: number) {
  return Math.min(1, Math.max(0, value));
}
